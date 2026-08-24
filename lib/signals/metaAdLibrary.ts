import { ApifyClient } from 'apify-client';
import { getApifyAccountTokens } from '../apifyClient';
import { apifyBudgetTracker } from '../apifyBudgetTracker';
import { getPersistentCache, setPersistentCache } from '../persistentCache';
import { normalizeName } from '../dedupe';
import { logger } from '../logger';
import { HarvestedSignal } from '../../src/types';
import { AdLibraryLookupResult, AdvertiserCandidate } from './types';

/**
 * Stage 1 — external, quota'd (Apify credits). Meta/Facebook Ad Library lookup.
 *
 * Reality this codes around: the official Graph `ads_archive` endpoint is gated
 * behind an approved app and, outside the EU, reliably returns only
 * political/issue ads — usually nothing for a Pakistani salon or solar installer.
 * The public web Ad Library shows all ads. So the PRIMARY path is an Apify
 * Facebook Ads Library actor (reusing the finder's account failover + budget),
 * and the SECONDARY path is the official API only when a token is present.
 *
 * Matching is deterministic — never an LLM guess. Absence of ads is never itself
 * a signal; an unmatched lookup emits no money signal.
 */

const CACHE_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 7 days
/** Override with APIFY_AD_LIBRARY_ACTOR. Resolved value is logged on every run. */
const DEFAULT_AD_LIBRARY_ACTOR = 'curious_coder/facebook-ads-library-scraper';

function isLiveApify(): boolean {
  const hasUsableToken = getApifyAccountTokens().length > 0;
  return process.env.RUN_LIVE_APIFY_TESTS === 'true' || (process.env.APIFY_USE_MOCKS !== 'true' && hasUsableToken);
}

function nowIso(): string {
  return new Date().toISOString();
}

function hostOf(url: string | null | undefined): string | null {
  if (!url) return null;
  try {
    return new URL(url.startsWith('http') ? url : `https://${url}`).hostname.replace(/^www\./i, '').toLowerCase();
  } catch {
    return null;
  }
}

/** Normalized ad record, tolerant of the differing shapes across Ad Library actors. */
interface AdRecord {
  pageName: string;
  pageId: string;
  pageUrl: string;
  landingUrls: string[];
  adText: string;
  snapshotUrl: string | null;
  startTime: string | null;
  stopTime: string | null;
  pageLocation: string;
}

function firstString(item: Record<string, any>, keys: string[]): string | null {
  for (const key of keys) {
    const value = key.split('.').reduce<any>((acc, part) => (acc == null ? acc : acc[part]), item);
    if (typeof value === 'string' && value.trim()) return value.trim();
    if (Array.isArray(value) && typeof value[0] === 'string' && value[0].trim()) return value[0].trim();
  }
  return null;
}

function collectStrings(item: Record<string, any>, keys: string[]): string[] {
  const out: string[] = [];
  for (const key of keys) {
    const value = key.split('.').reduce<any>((acc, part) => (acc == null ? acc : acc[part]), item);
    if (typeof value === 'string' && value.trim()) out.push(value.trim());
    else if (Array.isArray(value)) for (const entry of value) if (typeof entry === 'string' && entry.trim()) out.push(entry.trim());
  }
  return out;
}

/** Defensively normalize one raw actor/API item into an AdRecord. */
function normalizeAdItem(raw: unknown): AdRecord | null {
  if (!raw || typeof raw !== 'object') return null;
  const item = raw as Record<string, any>;
  const pageName = firstString(item, ['pageName', 'page_name', 'pageInfo.name', 'advertiser.name', 'page.name', 'snapshot.page_name']) || '';
  const pageId = firstString(item, ['pageId', 'page_id', 'pageInfo.id', 'page.id', 'snapshot.page_id']) || '';
  const pageUrl = firstString(item, ['pageUrl', 'page_url', 'pageInfo.url', 'page.url']) || (pageId ? `https://www.facebook.com/${pageId}` : '');
  const snapshotUrl = firstString(item, ['adSnapshotUrl', 'ad_snapshot_url', 'snapshot.url', 'url']);
  const startTime = firstString(item, ['adDeliveryStartTime', 'ad_delivery_start_time', 'startDate', 'start_date', 'snapshot.start_date', 'startDateFormatted']);
  const stopTime = firstString(item, ['adDeliveryStopTime', 'ad_delivery_stop_time', 'endDate', 'end_date', 'snapshot.end_date']);
  const landingUrls = collectStrings(item, ['snapshot.link_url', 'linkUrl', 'link_url', 'adCreativeLinkUrls', 'landingUrl']).filter(Boolean);
  const adText = collectStrings(item, ['adCreativeBodies', 'ad_creative_bodies', 'snapshot.body.text', 'bodies', 'adText', 'text', 'snapshot.caption']).join(' — ');
  const pageLocation = firstString(item, ['pageLocation', 'page_location', 'snapshot.page_categories', 'location']) || '';
  if (!pageName && !pageId) return null;
  return { pageName, pageId, pageUrl, landingUrls, adText, snapshotUrl, startTime, stopTime, pageLocation };
}

function parseTime(value: string | null): number | null {
  if (!value) return null;
  const parsed = Date.parse(value);
  if (!Number.isNaN(parsed)) return parsed;
  const asNumber = Number(value);
  if (Number.isFinite(asNumber) && asNumber > 0) return asNumber > 1e12 ? asNumber : asNumber * 1000; // epoch s or ms
  return null;
}

function isActive(record: AdRecord): boolean {
  const stop = parseTime(record.stopTime);
  return stop === null || stop > Date.now();
}

// ---------------------------------------------------------------------------
// Apify primary path
// ---------------------------------------------------------------------------

async function runAdLibraryActorItems(term: string, country: string, limit: number): Promise<unknown[]> {
  const accounts = getApifyAccountTokens();
  const actorId = process.env.APIFY_AD_LIBRARY_ACTOR?.trim() || DEFAULT_AD_LIBRARY_ACTOR;
  logger.info({ actorId, term, country, limit }, '[AdLibrary] Resolved Apify Ad Library actor');
  const estimatedCost = apifyBudgetTracker.estimateCost(limit);

  const actorInput: Record<string, unknown> = {
    // Actors differ in their input keys; supply the common aliases. Unknown
    // keys are ignored by Apify actors.
    searchTerms: [term],
    search: term,
    query: term,
    count: limit,
    maxItems: limit,
    resultsLimit: limit,
    activeStatus: 'active',
    ...(country ? { country, countryCode: country } : {}),
  };

  const execute = async (token: string): Promise<{ items: unknown[]; costUsd: number }> => {
    const client = new ApifyClient({ token });
    const run = await client.actor(actorId).start(actorInput);
    if (!run?.id) throw new Error('Ad Library actor did not return a run ID');
    let finished = run;
    const startedAt = Date.now();
    const terminal = new Set(['SUCCEEDED', 'FAILED', 'TIMED-OUT', 'ABORTED']);
    while (!terminal.has(String(finished.status))) {
      if (Date.now() - startedAt > 150000) throw new Error(`Ad Library actor exceeded the polling limit (run ${run.id})`);
      await new Promise((resolve) => setTimeout(resolve, 5000));
      finished = await client.run(run.id).get() as typeof run;
    }
    if (finished.status !== 'SUCCEEDED') throw new Error(`Ad Library actor failed with status "${finished.status}"`);
    if (!finished.defaultDatasetId) throw new Error('Ad Library actor completed without a dataset');
    const { items } = await client.dataset(finished.defaultDatasetId).listItems({ limit: Math.max(limit, 100) });
    const costUsd = typeof (finished as any).usageTotalUsd === 'number' ? (finished as any).usageTotalUsd : estimatedCost;
    return { items: items as unknown[], costUsd };
  };

  let lastError: unknown;
  for (const [index, account] of accounts.entries()) {
    const reservation = apifyBudgetTracker.tryReserve(account.name, estimatedCost);
    if (!reservation) {
      logger.warn({ account: account.name }, '[AdLibrary] Skipping account: local monthly Apify budget exhausted');
      continue;
    }
    try {
      const { items, costUsd } = await execute(account.token);
      apifyBudgetTracker.settleReservation(reservation, costUsd);
      return items;
    } catch (err) {
      apifyBudgetTracker.settleReservation(reservation, estimatedCost);
      lastError = err;
      const message = String((err as any)?.message || err || '').toLowerCase();
      const canFailover = /401|403|429|502|503|504|quota|credit|budget|rate.?limit|timeout|timed out|network|unauthori[sz]ed|forbidden|payment|token/.test(message);
      if (!canFailover || index === accounts.length - 1) throw err;
      logger.warn({ account: account.name, err: message }, '[AdLibrary] Account failed; trying next named account');
    }
  }
  if (lastError) throw lastError;
  return [];
}

// ---------------------------------------------------------------------------
// Official Graph API secondary path (only when META_AD_LIBRARY_TOKEN is set)
// ---------------------------------------------------------------------------

async function runGraphApiItems(term: string, country: string): Promise<unknown[]> {
  const token = process.env.META_AD_LIBRARY_TOKEN?.trim();
  if (!token) return [];
  const version = process.env.META_GRAPH_API_VERSION?.trim() || 'v19.0';
  const url = new URL(`https://graph.facebook.com/${version}/ads_archive`);
  url.searchParams.set('search_terms', term);
  url.searchParams.set('ad_reached_countries', JSON.stringify([country || 'PK']));
  url.searchParams.set('ad_active_status', 'ACTIVE');
  url.searchParams.set('fields', 'id,page_id,page_name,ad_delivery_start_time,ad_delivery_stop_time,ad_snapshot_url,publisher_platforms,ad_creative_bodies,ad_creative_link_titles');
  url.searchParams.set('access_token', token);
  const response = await fetch(url.toString());
  if (!response.ok) throw new Error(`Meta Ad Library API returned ${response.status}`);
  const body = await response.json() as { data?: unknown[] };
  return Array.isArray(body.data) ? body.data : [];
}

/** Fetches raw ad records via the primary Apify path, falling back to the Graph API. */
async function fetchAdItems(term: string, country: string, limit: number): Promise<{ items: unknown[]; source: AdLibraryLookupResult['source'] }> {
  if (isLiveApify()) {
    try {
      const items = await runAdLibraryActorItems(term, country, limit);
      if (items.length > 0 || !process.env.META_AD_LIBRARY_TOKEN) return { items, source: 'apify_ad_library' };
    } catch (err) {
      logger.warn({ err: (err as any)?.message || String(err) }, '[AdLibrary] Apify path failed; attempting Graph API fallback');
    }
  }
  if (process.env.META_AD_LIBRARY_TOKEN) {
    const items = await runGraphApiItems(term, country);
    return { items, source: 'meta_ad_library_api' };
  }
  return { items: [], source: 'apify_ad_library' };
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

export async function lookupAdsForBusiness(input: {
  businessName: string;
  city: string;
  country: string;
  facebookPageUrl?: string | null;
  websiteHost?: string | null;
}): Promise<AdLibraryLookupResult> {
  const term = input.businessName.trim();
  const cacheKey = `adlib:lookup:${normalizeName(term)}:${(input.city || '').toLowerCase()}:${(input.country || '').toLowerCase()}`;
  const cached = getPersistentCache<AdLibraryLookupResult>(cacheKey);
  if (cached) return cached;

  const empty: AdLibraryLookupResult = { matched: false, matchConfidence: 0, activeAdCount: 0, earliestActiveStart: null, sustainedDays: null, landingUrls: [], adTexts: [], snapshotUrls: [], source: 'apify_ad_library', observedAt: nowIso() };
  if (!term) return empty;

  const { items, source } = await fetchAdItems(term, input.country, 50);
  const records = items.map(normalizeAdItem).filter((record): record is AdRecord => record !== null);

  const targetName = normalizeName(term);
  const cityToken = (input.city || '').trim().toLowerCase();
  const websiteHost = (input.websiteHost || '').replace(/^www\./i, '').toLowerCase() || null;

  // Deterministic match: normalized page name === normalized business name AND
  // (city appears in ad text / page location OR a landing host equals the site host).
  let hostMatched = false;
  let cityMatched = false;
  const matchedRecords = records.filter((record) => {
    if (normalizeName(record.pageName) !== targetName) return false;
    const cityHit = Boolean(cityToken) && (`${record.adText} ${record.pageLocation}`.toLowerCase().includes(cityToken));
    const hostHit = Boolean(websiteHost) && record.landingUrls.some((url) => hostOf(url) === websiteHost);
    if (hostHit) hostMatched = true;
    if (cityHit) cityMatched = true;
    return cityHit || hostHit;
  });

  const nameOnly = records.some((record) => normalizeName(record.pageName) === targetName);
  if (matchedRecords.length === 0) {
    // Name present but never corroborated by city/host → do not guess.
    const result: AdLibraryLookupResult = { ...empty, source, matchConfidence: nameOnly ? 0.4 : 0 };
    setPersistentCache(cacheKey, result, CACHE_TTL_MS);
    return result;
  }

  const activeRecords = matchedRecords.filter(isActive);
  const activeStarts = activeRecords.map((record) => parseTime(record.startTime)).filter((time): time is number => time !== null);
  const earliestActiveStartMs = activeStarts.length ? Math.min(...activeStarts) : null;
  const sustainedDays = earliestActiveStartMs !== null ? Math.floor((Date.now() - earliestActiveStartMs) / 86400000) : null;

  const result: AdLibraryLookupResult = {
    matched: true,
    matchConfidence: hostMatched ? 1 : cityMatched ? 0.8 : 0.6,
    activeAdCount: activeRecords.length,
    earliestActiveStart: earliestActiveStartMs !== null ? new Date(earliestActiveStartMs).toISOString() : null,
    sustainedDays,
    landingUrls: Array.from(new Set(matchedRecords.flatMap((record) => record.landingUrls))).slice(0, 10),
    adTexts: matchedRecords.map((record) => record.adText).filter(Boolean).slice(0, 10),
    snapshotUrls: matchedRecords.map((record) => record.snapshotUrl).filter((url): url is string => Boolean(url)).slice(0, 10),
    source,
    observedAt: nowIso(),
  };
  setPersistentCache(cacheKey, result, CACHE_TTL_MS);
  return result;
}

export async function discoverAdvertisers(input: {
  keyword: string;
  country: string;
  limit: number;
}): Promise<AdvertiserCandidate[]> {
  const keyword = input.keyword.trim();
  const limit = Math.max(1, Math.min(200, input.limit || 25));
  const cacheKey = `adlib:discover:${keyword.toLowerCase()}:${(input.country || '').toLowerCase()}:${limit}`;
  const cached = getPersistentCache<AdvertiserCandidate[]>(cacheKey);
  if (cached) return cached;
  if (!keyword) return [];

  const { items } = await fetchAdItems(keyword, input.country, limit * 3);
  const records = items.map(normalizeAdItem).filter((record): record is AdRecord => record !== null);

  const byPage = new Map<string, AdvertiserCandidate>();
  for (const record of records) {
    const key = record.pageId || normalizeName(record.pageName);
    if (!key) continue;
    const existing = byPage.get(key) || { pageName: record.pageName, pageId: record.pageId, pageUrl: record.pageUrl, landingUrls: [], activeAdCount: 0, adTexts: [] };
    if (isActive(record)) existing.activeAdCount += 1;
    for (const url of record.landingUrls) if (!existing.landingUrls.includes(url)) existing.landingUrls.push(url);
    if (record.adText && existing.adTexts.length < 10) existing.adTexts.push(record.adText);
    byPage.set(key, existing);
  }

  const candidates = Array.from(byPage.values())
    .filter((candidate) => candidate.activeAdCount > 0)
    .sort((a, b) => b.activeAdCount - a.activeAdCount)
    .slice(0, limit);
  setPersistentCache(cacheKey, candidates, CACHE_TTL_MS);
  return candidates;
}

/**
 * Converts a lookup into money signals. `meta_active_ads` (strong, 40) when
 * activeAdCount ≥ 1, upgraded to `meta_sustained_ads` (strong, 50) when
 * sustainedDays ≥ 30. Emit only the higher of the two.
 */
export function adSignalsFromLookup(result: AdLibraryLookupResult): HarvestedSignal[] {
  if (!result.matched || result.activeAdCount < 1) return [];
  const sourceUrl = result.snapshotUrls[0] || result.landingUrls[0] || null;
  const base = { kind: 'money' as const, source: result.source, sourceUrl, observedAt: result.observedAt, corroborated: false };
  if (result.sustainedDays !== null && result.sustainedDays >= 30) {
    return [{ ...base, type: 'meta_sustained_ads', strength: 'strong', weight: 50, detail: `Sustained Meta advertising: ${result.activeAdCount} active ad(s) running for ${result.sustainedDays} days.`, value: { activeAdCount: result.activeAdCount, sustainedDays: result.sustainedDays } }];
  }
  return [{ ...base, type: 'meta_active_ads', strength: 'strong', weight: 40, detail: `Active Meta advertising: ${result.activeAdCount} active ad(s).`, value: { activeAdCount: result.activeAdCount, sustainedDays: result.sustainedDays } }];
}
