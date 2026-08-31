import crypto from 'node:crypto';
import { ApifyClient } from 'apify-client';
import { getApifyAccountTokens } from '../budget/apifyClient';
import { apifyBudgetTracker, ApifyBudgetBucket } from '../budget/apifyBudgetTracker';
import { getPersistentCache, setPersistentCache } from '../core/persistentCache';
import { normalizeName } from '../leadEngine/dedupe';
import { logger } from '../core/logger';
import { db } from '../../server/db/database';
import { HarvestedSignal, EnrichmentOutput } from '../../src/types';
import { AdLibraryLookupResult, AdvertiserCandidate } from './types';
import { emitTrace } from '../../orchestrator/telemetryEvents';

/**
 * Budget-Safe Apify Meta Ads Acquisition System
 *
 * Ad activity serves as commercial-activity evidence, NOT proof of actual
 * revenue, ad spend, or ROI. A lead is qualified when:
 * active Meta ads + provable inquiry-loss/pain signal + usable contact route.
 *
 * Workflows:
 * 1. Exact-business verification (gated behind pre-Meta shortlist, budget bucket, & cache)
 * 2. Keyword/city advertiser sweep (bounded discovery for unindexed advertisers)
 */

export const META_ADS_CONFIG = {
  get actorId(): string {
    return process.env.APIFY_META_ADS_ACTOR_ID?.trim() || '';
  },
  get enabled(): boolean {
    return process.env.APIFY_META_ADS_ENABLED === 'true';
  },
  get maxResultsLookup(): number {
    const v = parseInt(process.env.APIFY_META_ADS_MAX_RESULTS_PER_LOOKUP || '15', 10);
    return Math.max(5, Math.min(25, isNaN(v) ? 15 : v));
  },
  get maxResultsSweep(): number {
    const v = parseInt(process.env.APIFY_META_ADS_MAX_RESULTS_PER_SWEEP || '50', 10);
    return Math.max(20, Math.min(100, isNaN(v) ? 50 : v));
  },
  get maxChargeUsd(): number {
    const v = parseFloat(process.env.APIFY_META_ADS_MAX_CHARGE_USD || '0.05');
    return Math.max(0.01, isNaN(v) ? 0.05 : v);
  },
  get positiveCacheDays(): number {
    const v = parseInt(process.env.APIFY_META_ADS_POSITIVE_CACHE_DAYS || '14', 10);
    return Math.max(7, Math.min(30, isNaN(v) ? 14 : v));
  },
  get negativeCacheDays(): number {
    const v = parseInt(process.env.APIFY_META_ADS_NEGATIVE_CACHE_DAYS || '30', 10);
    return Math.max(14, Math.min(60, isNaN(v) ? 30 : v));
  },
  get experimentSampleRate(): number {
    const v = parseFloat(process.env.APIFY_META_ADS_EXPERIMENT_SAMPLE_RATE || '0.10');
    return Math.max(0, Math.min(1, isNaN(v) ? 0.10 : v));
  },
};

function isLiveApify(): boolean {
  const hasUsableToken = getApifyAccountTokens().length > 0;
  return META_ADS_CONFIG.enabled && Boolean(META_ADS_CONFIG.actorId) &&
    (process.env.RUN_LIVE_APIFY_TESTS === 'true' || (process.env.APIFY_USE_MOCKS !== 'true' && hasUsableToken));
}

async function recordMetaLookupAudit(input: {
  runId?: string;
  leadId?: string;
  status: string;
  query?: string;
  country?: string | null;
  bucket?: ApifyBudgetBucket | null;
  source?: string;
  actorId?: string | null;
  providerRunId?: string | null;
  resultCount?: number;
  activeAdCount?: number;
  amountUsd?: number;
  cacheHit?: boolean;
  skipReason?: string;
}): Promise<void> {
  try {
    await db.recordCost({
      id: `meta_lookup_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`,
      runId: input.runId || null,
      leadId: input.leadId || null,
      stage: 'meta_ads_lookup',
      provider: input.source || 'apify',
      amountUsd: Math.max(0, Number(input.amountUsd || 0)),
      units: Math.max(0, Number(input.resultCount || 0)),
      metadata: {
        status: input.status,
        query: input.query || null,
        country: input.country || null,
        bucket: input.bucket || null,
        actorId: input.actorId || null,
        providerRunId: input.providerRunId || null,
        resultCount: input.resultCount || 0,
        activeAdCount: input.activeAdCount || 0,
        cacheHit: Boolean(input.cacheHit),
        skipReason: input.skipReason || null,
      },
      createdAt: new Date().toISOString(),
    });
  } catch (err: any) {
    logger.warn({ err: err?.message || String(err), query: input.query }, '[AdLibrary] Failed to persist lookup audit record');
  }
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

/**
 * Validates that acquisition is restricted to USA and UK only.
 * NEVER falls back to 'PK'. If country cannot be resolved, returns null.
 */
export function resolveTargetCountry(
  country?: string | null,
  city?: string | null,
  address?: string | null
): 'US' | 'GB' | null {
  const raw = (country || '').trim().toUpperCase();
  if (['US', 'USA', 'UNITED STATES', 'UNITED STATES OF AMERICA', 'US-CO', 'US-TX', 'US-CA', 'US-FL', 'US-NY', 'US-IL'].includes(raw)) {
    return 'US';
  }
  if (['GB', 'UK', 'UNITED KINGDOM', 'GREAT BRITAIN', 'ENGLAND', 'SCOTLAND', 'WALES'].includes(raw)) {
    return 'GB';
  }

  const combined = `${city || ''} ${address || ''}`.toUpperCase();
  const usStateRegex = /\b(AL|AK|AZ|AR|CA|CO|CT|DE|FL|GA|HI|ID|IL|IN|IA|KS|KY|LA|ME|MD|MA|MI|MN|MS|MO|MT|NE|NV|NH|NJ|NM|NY|NC|ND|OH|OK|OR|PA|RI|SC|SD|TN|TX|UT|VT|VA|WA|WV|WI|WY)\b/;
  if (usStateRegex.test(combined) || /\b(USA|UNITED STATES)\b/.test(combined)) {
    return 'US';
  }
  if (/\b(LONDON|MANCHESTER|BIRMINGHAM|LEEDS|GLASGOW|EDINBURGH|LIVERPOOL|BRISTOL|UK|UNITED KINGDOM|ENGLAND|SCOTLAND|WALES)\b/.test(combined)) {
    return 'GB';
  }
  if (/\b[A-Z]{1,2}[0-9][A-Z0-9]?\s?[0-9][A-Z]{2}\b/.test(combined)) {
    return 'GB';
  }

  return null;
}

/**
 * Deterministic hash-based experiment sampling.
 * Uses SHA-256(leadId + YYYY-MM + "meta_ads_experiment") to stably select
 * a fixed percentage of near-misses without pseudo-random drift.
 */
export function isMetaAdsExperimentSampled(
  leadId: string,
  periodKey?: string,
  sampleRate?: number
): boolean {
  if (!leadId) return false;
  const period = periodKey || new Date().toISOString().slice(0, 7); // e.g. "2026-08"
  const rate = sampleRate ?? META_ADS_CONFIG.experimentSampleRate;
  if (rate <= 0) return false;
  if (rate >= 1) return true;

  const input = `${leadId}:${period}:meta_ads_experiment`;
  const hash = crypto.createHash('sha256').update(input).digest('hex');
  const value = parseInt(hash.slice(0, 8), 16) % 10000;
  return value < Math.round(rate * 10000);
}

/** Cheap pre-Meta shortlist criteria to gate paid Apify lookups */
export function passesPreMetaShortlist(input: {
  leadPriority?: string;
  detectedPixelOrSoftware?: boolean;
  reviewsCount?: number;
  rating?: number;
  hasWebsite?: boolean;
  socialPresence?: boolean;
}): { passes: boolean; reason: string } {
  if (input.leadPriority === 'P1' || input.leadPriority === 'P2') {
    return { passes: true, reason: `Lead priority is ${input.leadPriority}` };
  }
  if (input.detectedPixelOrSoftware) {
    return { passes: true, reason: 'Website has existing ad pixel or booking software' };
  }
  if (input.reviewsCount && input.reviewsCount >= 10 && (input.rating || 0) >= 3.5) {
    return { passes: true, reason: `Established review footprint (${input.reviewsCount} reviews, ${input.rating}★)` };
  }
  if (input.hasWebsite !== false && input.socialPresence) {
    return { passes: true, reason: 'Active social presence with verified website' };
  }
  return { passes: false, reason: 'Does not meet pre-Meta shortlist criteria' };
}

/** Normalized ad record, tolerant of differing shapes across Ad Library actors. */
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
  if (Number.isFinite(asNumber) && asNumber > 0) return asNumber > 1e12 ? asNumber : asNumber * 1000;
  return null;
}

function isActive(record: AdRecord): boolean {
  const stop = parseTime(record.stopTime);
  return stop === null || stop > Date.now();
}

function buildMetaCacheKey(
  mode: 'exact' | 'sweep',
  term: string,
  city: string,
  country: string,
  limit?: number
): string {
  const actor = META_ADS_CONFIG.actorId.replace(/[^a-zA-Z0-9_-]/g, '_');
  const normTerm = normalizeName(term);
  const normCity = (city || '').trim().toLowerCase();
  const normCountry = (country || '').trim().toLowerCase();
  if (mode === 'exact') {
    return `adlib:${actor}:exact:${normTerm}:${normCity}:${normCountry}:active:all`;
  }
  return `adlib:${actor}:sweep:${normTerm}:${normCity}:${normCountry}:${limit || 50}`;
}

// ---------------------------------------------------------------------------
// Apify Execution Path with Bucket Isolation & Account Failover
// ---------------------------------------------------------------------------

async function runAdLibraryActorItems(
  term: string,
  country: string,
  limit: number,
  bucket: ApifyBudgetBucket
): Promise<{ items: unknown[]; actualCostUsd: number; actorId: string; runId: string | null }> {
  const accounts = getApifyAccountTokens();
  const actorId = META_ADS_CONFIG.actorId;
  if (!actorId) throw new Error('APIFY_META_ADS_ACTOR_ID must be configured before Meta Ads lookups are enabled');
  // Reserve the configured per-run ceiling, not an optimistic result-count
  // estimate. This prevents a successful actor run from exceeding the local
  // monthly bucket when the provider does not return usage details.
  const estimatedCost = apifyBudgetTracker.estimateActorCost('meta_ads', limit);

  const actorInput: Record<string, unknown> = {
    searchTerms: [term],
    search: term,
    query: term,
    count: limit,
    maxItems: limit,
    resultsLimit: limit,
    activeStatus: 'active',
    ...(country ? { country, countryCode: country } : {}),
  };

  const execute = async (token: string): Promise<{ items: unknown[]; costUsd: number; runId: string }> => {
    const client = new ApifyClient({ token });
    const run = await client.actor(actorId).start(actorInput, {
      maxItems: limit,
      maxTotalChargeUsd: META_ADS_CONFIG.maxChargeUsd,
    });
    if (!run?.id) throw new Error('Ad Library actor did not return a run ID');
    let finished = run;
    const startedAt = Date.now();
    const terminal = new Set(['SUCCEEDED', 'FAILED', 'TIMED-OUT', 'ABORTED']);
    while (!terminal.has(String(finished.status))) {
      if (Date.now() - startedAt > 150000) throw new Error(`Ad Library actor exceeded the polling limit (run ${run.id})`);
      await new Promise((resolve) => setTimeout(resolve, 5000));
      finished = (await client.run(run.id).get()) as typeof run;
    }
    if (finished.status !== 'SUCCEEDED') throw new Error(`Ad Library actor failed with status "${finished.status}"`);
    if (!finished.defaultDatasetId) throw new Error('Ad Library actor completed without a dataset');
    const { items } = await client.dataset(finished.defaultDatasetId).listItems({ limit: Math.max(limit, 100) });
    const costUsd = typeof (finished as any).usageTotalUsd === 'number' ? (finished as any).usageTotalUsd : estimatedCost;
    if (typeof (finished as any).usageTotalUsd !== 'number') {
      logger.info({ actorId, runId: run.id, fallbackCostUsd: costUsd }, '[AdLibrary] Exact provider cost not returned; settled with conservative estimate');
    }
    return { items: items as unknown[], costUsd, runId: finished.id };
  };

  let lastError: unknown;
  for (const [index, account] of accounts.entries()) {
    const reservation = apifyBudgetTracker.tryReserve(account.name, estimatedCost, bucket);
    if (!reservation) {
      logger.warn({ account: account.name, bucket }, '[AdLibrary] Skipping account: local monthly Apify budget or bucket cap exhausted');
      continue;
    }
    try {
      const { items, costUsd, runId } = await execute(account.token);
      apifyBudgetTracker.settleReservation(reservation, costUsd);
      return { items, actualCostUsd: costUsd, actorId, runId };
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
  return { items: [], actualCostUsd: 0, actorId, runId: null };
}

async function fetchAdItems(
  term: string,
  country: string,
  limit: number,
  bucket: ApifyBudgetBucket
): Promise<{ items: unknown[]; source: AdLibraryLookupResult['source']; actualCostUsd: number; actorId: string; runId: string | null }> {
  if (isLiveApify()) {
    const { items, actualCostUsd, actorId, runId } = await runAdLibraryActorItems(term, country, limit, bucket);
    return { items, source: 'apify_ad_library', actualCostUsd, actorId, runId };
  }
  return { items: [], source: 'apify_ad_library', actualCostUsd: 0, actorId: META_ADS_CONFIG.actorId, runId: null };
}

// ---------------------------------------------------------------------------
// Public Workflows
// ---------------------------------------------------------------------------

export interface MetaAdLookupInput {
  businessName: string;
  city: string;
  country?: string;
  facebookPageUrl?: string | null;
  facebookPageId?: string | null;
  websiteHost?: string | null;
  leadId?: string;
  runId?: string;
  leadPriority?: string;
  isShortlistEligible?: boolean;
  detectedPixelOrSoftware?: boolean;
  reviewsCount?: number;
  rating?: number;
  hasWebsite?: boolean;
  socialPresence?: boolean;
  forceLookup?: boolean;
}

/**
 * 1. Exact-Business Verification Workflow
 * Evaluates candidate identity, checks pre-Meta shortlist or deterministic sampling,
 * adheres to budget buckets, and caches positive/negative results distinctly.
 */
export async function lookupAdsForBusiness(input: MetaAdLookupInput): Promise<AdLibraryLookupResult> {
  const term = (input.businessName || '').trim();
  const observedAt = nowIso();
  const emptyBase: AdLibraryLookupResult = {
    matched: false,
    matchConfidence: 0,
    activeAdCount: 0,
    earliestActiveStart: null,
    sustainedDays: null,
    landingUrls: [],
    adTexts: [],
    snapshotUrls: [],
    source: 'apify_ad_library',
    observedAt,
  };

  // 1. Identity validation
  if (!term) {
    return { ...emptyBase, skipReason: 'identity_unresolved' };
  }

  // Fail closed. A configured Apify token must never activate paid Meta
  // acquisition while the feature flag is off.
  if (!META_ADS_CONFIG.enabled) {
    await recordMetaLookupAudit({ runId: input.runId, leadId: input.leadId, status: 'skipped', query: term, skipReason: 'feature_disabled' });
    return { ...emptyBase, skipReason: 'feature_disabled', nextReviewAt: new Date(Date.now() + 30 * 86400000).toISOString() };
  }
  if (!META_ADS_CONFIG.actorId) {
    await recordMetaLookupAudit({ runId: input.runId, leadId: input.leadId, status: 'skipped', query: term, skipReason: 'actor_not_configured' });
    return { ...emptyBase, skipReason: 'actor_not_configured', nextReviewAt: new Date(Date.now() + 7 * 86400000).toISOString() };
  }

  // 2. Country validation: US & UK only
  const targetCountry = resolveTargetCountry(input.country, input.city);
  if (!targetCountry) {
    logger.warn({ country: input.country, city: input.city }, '[AdLibrary] Skipped lookup: country is not USA or UK');
    apifyBudgetTracker.recordMetaLookupTelemetry({ skippedReason: 'country_unresolved' });
    return { ...emptyBase, skipReason: 'country_unresolved' };
  }

  // 3. Cache inspection
  const cacheKey = buildMetaCacheKey('exact', term, input.city, targetCountry);
  const cached = getPersistentCache<AdLibraryLookupResult>(cacheKey);
  if (cached) {
    apifyBudgetTracker.recordMetaLookupTelemetry({ cacheHit: true });
    await recordMetaLookupAudit({ runId: input.runId, leadId: input.leadId, status: 'cache_hit', query: term, country: targetCountry, bucket: cached.bucketUsed as ApifyBudgetBucket | null, source: cached.source, actorId: cached.provenance?.actorId, providerRunId: cached.provenance?.runId, resultCount: cached.activeAdCount, activeAdCount: cached.activeAdCount, cacheHit: true });
    if (input.runId && input.leadId) {
      emitTrace({
        runId: input.runId,
        leadId: input.leadId,
        agent: 'signal_harvest',
        status: 'info',
        message: `Meta Ads cache hit for "${term}" (matched: ${cached.matched}, activeAds: ${cached.activeAdCount})`,
        data: { cacheKey, matched: cached.matched, activeAdCount: cached.activeAdCount },
      });
    }
    return cached;
  }

  // 4. Feature enablement & Shortlist / Sampling Gate
  const shortlist = passesPreMetaShortlist(input);
  // Sampling is reserved for leads that failed the normal shortlist. Leads
  // already eligible for verification use the normal Meta budget bucket.
  const isSampled = !shortlist.passes && Boolean(input.leadId && isMetaAdsExperimentSampled(input.leadId));
  const eligible = shortlist.passes || isSampled || Boolean(input.isShortlistEligible) || Boolean(input.forceLookup);

  if (!eligible) {
    apifyBudgetTracker.recordMetaLookupTelemetry({ cacheHit: false, skippedReason: 'not_shortlisted' });
    if (input.runId && input.leadId) {
      emitTrace({
        runId: input.runId,
        leadId: input.leadId,
        agent: 'signal_harvest',
        status: 'info',
        message: `Skipped Meta Ads lookup: ${shortlist.reason}. Retained for Nurture/Warm review.`,
        data: { reason: shortlist.reason },
      });
    }
    await recordMetaLookupAudit({ runId: input.runId, leadId: input.leadId, status: 'skipped', query: term, country: targetCountry, skipReason: 'not_shortlisted' });
    return {
      ...emptyBase,
      skipReason: 'not_shortlisted',
      nextReviewAt: new Date(Date.now() + 30 * 86400000).toISOString(),
    };
  }

  const bucket: ApifyBudgetBucket = isSampled ? 'experiment_sampling' : 'meta_ads';
  if (isSampled) {
    apifyBudgetTracker.recordMetaLookupTelemetry({ experimentSampled: true });
    if (input.runId && input.leadId) {
      emitTrace({
        runId: input.runId,
        leadId: input.leadId,
        agent: 'signal_harvest',
        status: 'info',
        message: `Lead selected for Meta verification via deterministic experiment sampling (bucket: ${bucket}).`,
        data: { bucket, sampleRate: META_ADS_CONFIG.experimentSampleRate },
      });
    }
  }

  // 5. Budget Check
  const estimatedCost = apifyBudgetTracker.estimateActorCost('meta_ads', META_ADS_CONFIG.maxResultsLookup);
  const hasBucketBudget = apifyBudgetTracker.hasBucketBudgetRemaining(bucket, estimatedCost);
  const hasGlobalBudget = apifyBudgetTracker.hasBudgetRemaining(estimatedCost);

  if (!hasBucketBudget || !hasGlobalBudget) {
    apifyBudgetTracker.recordMetaLookupTelemetry({ cacheHit: false, skippedReason: 'budget_exhausted' });
    if (input.runId && input.leadId) {
      emitTrace({
        runId: input.runId,
        leadId: input.leadId,
        agent: 'signal_harvest',
        status: 'info',
        message: `Skipped Meta Ads lookup: monthly budget cap for bucket "${bucket}" reached. Retained for later refresh.`,
        data: { bucket, hasBucketBudget, hasGlobalBudget },
      });
    }
    await recordMetaLookupAudit({ runId: input.runId, leadId: input.leadId, status: 'skipped', query: term, country: targetCountry, bucket, skipReason: 'budget_exhausted' });
    return {
      ...emptyBase,
      skipReason: 'budget_exhausted',
      bucketUsed: bucket,
      nextReviewAt: new Date(Date.now() + 7 * 86400000).toISOString(),
    };
  }

  // 6. Execute Paid Provider Lookup
  if (input.runId && input.leadId) {
    emitTrace({
      runId: input.runId,
      leadId: input.leadId,
      agent: 'signal_harvest',
      status: 'info',
      message: `Starting Apify Meta Ad Library lookup for "${term}" in ${targetCountry} (bucket: ${bucket})`,
      data: { term, country: targetCountry, bucket },
    });
  }

  let items: unknown[] = [];
  let source: AdLibraryLookupResult['source'] = 'apify_ad_library';
  let actualCostUsd = 0;
  let actorId = META_ADS_CONFIG.actorId;
  let providerRunId: string | null = null;

  try {
    const fetchRes = await fetchAdItems(term, targetCountry, META_ADS_CONFIG.maxResultsLookup, bucket);
    items = fetchRes.items;
    source = fetchRes.source;
    actualCostUsd = fetchRes.actualCostUsd;
    actorId = fetchRes.actorId;
    providerRunId = fetchRes.runId;
  } catch (err: any) {
    logger.warn({ err: err?.message || String(err), term }, '[AdLibrary] Provider lookup failed; not caching as negative result');
    apifyBudgetTracker.recordMetaLookupTelemetry({ cacheHit: false, skippedReason: 'provider_failure' });
    if (input.runId && input.leadId) {
      emitTrace({
        runId: input.runId,
        leadId: input.leadId,
        agent: 'signal_harvest',
        status: 'failed',
        message: `Meta Ad Library provider failure: ${err?.message || String(err)}`,
        data: { error: String(err) },
      });
    }
    await recordMetaLookupAudit({ runId: input.runId, leadId: input.leadId, status: 'provider_failure', query: term, country: targetCountry, bucket, source, actorId, providerRunId, skipReason: 'provider_failure' });
    return {
      ...emptyBase,
      skipReason: 'provider_failure',
      nextReviewAt: new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString(),
    };
  }

  // 7. Identity Matching
  const records = items.map(normalizeAdItem).filter((r): r is AdRecord => r !== null);
  const targetName = normalizeName(term);
  const cityToken = (input.city || '').trim().toLowerCase();
  const websiteHost = (input.websiteHost || '').replace(/^www\./i, '').toLowerCase() || null;
  const pageId = (input.facebookPageId || '').trim();

  let hostMatched = false;
  let cityMatched = false;
  let pageIdMatched = false;

  const matchedRecords = records.filter((record) => {
    if (pageId && record.pageId === pageId) {
      pageIdMatched = true;
      return true;
    }
    if (normalizeName(record.pageName) !== targetName) return false;
    const cityHit = Boolean(cityToken) && `${record.adText} ${record.pageLocation}`.toLowerCase().includes(cityToken);
    const hostHit = Boolean(websiteHost) && record.landingUrls.some((url) => hostOf(url) === websiteHost);
    if (hostHit) hostMatched = true;
    if (cityHit) cityMatched = true;
    return cityHit || hostHit || pageIdMatched;
  });

  const activeRecords = matchedRecords.filter(isActive);
  const activeStarts = activeRecords.map((r) => parseTime(r.startTime)).filter((t): t is number => t !== null);
  const earliestActiveStartMs = activeStarts.length ? Math.min(...activeStarts) : null;
  const sustainedDays = earliestActiveStartMs !== null ? Math.floor((Date.now() - earliestActiveStartMs) / 86400000) : null;

  const matched = activeRecords.length > 0;
  const matchConfidence = pageIdMatched ? 1.0 : hostMatched ? 0.95 : cityMatched ? 0.8 : 0.4;

  const result: AdLibraryLookupResult = {
    matched,
    matchConfidence: matched ? matchConfidence : 0,
    activeAdCount: activeRecords.length,
    earliestActiveStart: earliestActiveStartMs !== null ? new Date(earliestActiveStartMs).toISOString() : null,
    sustainedDays,
    landingUrls: Array.from(new Set(matchedRecords.flatMap((r) => r.landingUrls))).slice(0, 10),
    adTexts: matchedRecords.map((r) => r.adText).filter(Boolean).slice(0, 10),
    snapshotUrls: matchedRecords.map((r) => r.snapshotUrl).filter((url): url is string => Boolean(url)).slice(0, 10),
    source,
    observedAt,
    bucketUsed: bucket,
    experimentSampled: isSampled,
    actualCostUsd,
    provenance: {
      actorId,
      runId: providerRunId,
      query: term,
      country: targetCountry,
    },
  };

  // 8. Caching with distinct positive/negative TTLs
  const cacheTtlMs = matched
    ? META_ADS_CONFIG.positiveCacheDays * 86400000
    : META_ADS_CONFIG.negativeCacheDays * 86400000;
  setPersistentCache(cacheKey, result, cacheTtlMs);
  apifyBudgetTracker.recordMetaLookupTelemetry({ cacheHit: false });
  await recordMetaLookupAudit({ runId: input.runId, leadId: input.leadId, status: 'completed', query: term, country: targetCountry, bucket, source, actorId, providerRunId, resultCount: records.length, activeAdCount: activeRecords.length, amountUsd: actualCostUsd });

  if (input.runId && input.leadId) {
    emitTrace({
      runId: input.runId,
      leadId: input.leadId,
      agent: 'signal_harvest',
      status: 'info',
      message: `Meta Ads verification complete for "${term}": ${matched ? `${activeRecords.length} active ad(s)` : 'no active ads'}.`,
      data: {
        stage: 'raw_external_ads',
        matched,
        activeAdCount: activeRecords.length,
        sustainedDays,
        actualCostUsd,
        bucket,
        provider: source,
        providerRunId,
        rawProviderPayload: items,
        normalizedRecords: records,
      },
    });
  }

  return result;
}

/**
 * 2. Keyword/City Advertiser Sweep Workflow
 * Discovers candidate advertisers who run active Meta ads in a given category & city.
 */
export async function discoverAdvertisers(input: {
  keyword: string;
  city?: string;
  country?: string;
  limit?: number;
  runId?: string;
}): Promise<AdvertiserCandidate[]> {
  const keyword = (input.keyword || '').trim();
  const limit = Math.max(1, Math.min(META_ADS_CONFIG.maxResultsSweep, input.limit || 50));
  if (!keyword) return [];

  if (!META_ADS_CONFIG.enabled) {
    logger.info({ keyword, city: input.city }, '[AdLibrary] Advertiser sweep skipped: feature disabled');
    return [];
  }

  const targetCountry = resolveTargetCountry(input.country, input.city);
  if (!targetCountry) {
    logger.info({ keyword, city: input.city, country: input.country }, '[AdLibrary] Advertiser sweep skipped: country unresolved');
    return [];
  }
  const cacheKey = buildMetaCacheKey('sweep', keyword, input.city || 'all', targetCountry, limit);
  const cached = getPersistentCache<AdvertiserCandidate[]>(cacheKey);
  if (cached) return cached;

  const fetchLimit = Math.min(META_ADS_CONFIG.maxResultsSweep, limit * 2);
  const { items, actualCostUsd } = await fetchAdItems(keyword, targetCountry, fetchLimit, 'meta_ads');
  const records = items.map(normalizeAdItem).filter((r): r is AdRecord => r !== null);

  const byPage = new Map<string, AdvertiserCandidate>();
  for (const record of records) {
    const key = record.pageId || normalizeName(record.pageName);
    if (!key) continue;
    const existing = byPage.get(key) || {
      pageName: record.pageName,
      pageId: record.pageId,
      pageUrl: record.pageUrl,
      landingUrls: [],
      activeAdCount: 0,
      adTexts: [],
      city: input.city || null,
      country: targetCountry,
      actualCostUsd,
      observedAt: nowIso(),
    };
    if (isActive(record)) existing.activeAdCount += 1;
    for (const url of record.landingUrls) {
      if (!existing.landingUrls.includes(url)) existing.landingUrls.push(url);
    }
    if (record.adText && existing.adTexts.length < 10) existing.adTexts.push(record.adText);
    byPage.set(key, existing);
  }

  const candidates = Array.from(byPage.values())
    .filter((c) => c.activeAdCount > 0)
    .sort((a, b) => b.activeAdCount - a.activeAdCount)
    .slice(0, limit);

  // Empty sweeps are negative evidence and should be cached longer so a
  // scheduled sweep cannot repeatedly spend on the same empty query.
  const cacheTtlMs = candidates.length > 0
    ? META_ADS_CONFIG.positiveCacheDays * 86400000
    : META_ADS_CONFIG.negativeCacheDays * 86400000;
  setPersistentCache(cacheKey, candidates, cacheTtlMs);
  await recordMetaLookupAudit({ runId: input.runId, status: 'completed', query: keyword, country: targetCountry, bucket: 'meta_ads', source: 'apify_ad_library', resultCount: records.length, activeAdCount: candidates.reduce((sum, candidate) => sum + candidate.activeAdCount, 0), amountUsd: actualCostUsd });
  return candidates;
}

/**
 * Signal Normalization
 * Converts a Meta ad lookup result into standardized commercial activity signals.
 * Active ads represent commercial spend evidence, not proof of revenue or ROI.
 */
export function adSignalsFromLookup(
  result: AdLibraryLookupResult,
  enrichment?: EnrichmentOutput
): HarvestedSignal[] {
  if (!result.matched || result.activeAdCount < 1) return [];
  const sourceUrl = result.snapshotUrls[0] || result.landingUrls[0] || null;
  const base = {
    kind: 'money' as const,
    source: result.source,
    sourceUrl,
    observedAt: result.observedAt,
    corroborated: false,
  };

  const signals: HarvestedSignal[] = [];

  if (result.sustainedDays !== null && result.sustainedDays >= 30) {
    signals.push({
      ...base,
      type: 'meta_sustained_ads',
      strength: 'strong',
      weight: 50,
      detail: `Sustained Meta advertising: ${result.activeAdCount} active ad(s) running for ${result.sustainedDays} days.`,
      value: { activeAdCount: result.activeAdCount, sustainedDays: result.sustainedDays, spendEstimateUsd: null },
    });
  } else {
    signals.push({
      ...base,
      type: 'meta_active_ads',
      strength: 'strong',
      weight: 40,
      detail: `Active Meta advertising: ${result.activeAdCount} active ad(s).`,
      value: { activeAdCount: result.activeAdCount, sustainedDays: result.sustainedDays, spendEstimateUsd: null },
    });
  }

  // Cross-reference with website/enrichment to detect Door #2: ads_to_weak_landing
  if (enrichment) {
    const noBooking = enrichment.bookingDetectionStatus === 'not_detected';
    const independentlyVerifiedWebsite = Boolean(
      (enrichment.websiteCrawl?.pagesInspected || 0) > 0 ||
      enrichment.websiteCrawl?.status === 'complete' ||
      enrichment.websiteQualityStatus === 'measured'
    );
    const brokenWebsite = enrichment.hasWebsite === false ||
      enrichment.websiteExistenceStatus === 'none' ||
      (enrichment.websiteExistenceStatus === 'inaccessible' && !independentlyVerifiedWebsite);
    const poorPerformance = enrichment.pageSpeed?.performanceScore !== undefined && enrichment.pageSpeed.performanceScore < 40;

    if (noBooking || brokenWebsite || poorPerformance) {
      const reasonText = brokenWebsite
        ? 'broken or inaccessible website'
        : noBooking
          ? 'missing booking or capture flow'
          : 'poor mobile performance';

      signals.push({
        kind: 'pain',
        type: 'ads_to_weak_landing',
        strength: 'strong',
        weight: 35,
        detail: `Commercial disconnect: active paid Meta ads drive traffic to a landing page with a ${reasonText}.`,
        value: {
          activeAdCount: result.activeAdCount,
          landingUrls: result.landingUrls,
          weakReason: reasonText,
        },
        source: result.source,
        sourceUrl,
        observedAt: result.observedAt,
        corroborated: false,
      });
    }
  }

  return signals;
}
