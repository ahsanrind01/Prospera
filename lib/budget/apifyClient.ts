import { ApifyClient } from 'apify-client';
import { z } from 'zod';
import { logger } from '../core/logger';
import { apifyBudgetTracker } from './apifyBudgetTracker';
import { isPlausibleBusinessEmail } from '../leadEngine/emailSanity';

export type ApifyFailureCode =
  | 'auth_failure'
  | 'quota_exceeded'
  | 'rate_limited'
  | 'timeout'
  | 'empty_result'
  | 'invalid_response'
  | 'execution_failed';

export class ApifyRunError extends Error {
  constructor(
    message: string,
    public readonly failureCode: ApifyFailureCode = 'execution_failed',
    public readonly cause?: unknown
  ) {
    super(message);
    this.name = 'ApifyRunError';
  }
}

export function classifyApifyError(error: unknown): ApifyFailureCode {
  const msg = String((error as any)?.message || error || '').toLowerCase();
  if (/401|unauthori[sz]ed|token is invalid|required token|no named apify account/.test(msg)) {
    return 'auth_failure';
  }
  if (/403|quota|credit|budget|payment|exhausted/.test(msg)) {
    return 'quota_exceeded';
  }
  if (/429|rate.?limit/.test(msg)) {
    return 'rate_limited';
  }
  if (/timeout|timed out|408|polling limit/.test(msg)) {
    return 'timeout';
  }
  if (/empty result|0 places|no places/.test(msg)) {
    return 'empty_result';
  }
  if (/invalid response|schema validation|malformed/.test(msg)) {
    return 'invalid_response';
  }
  return 'execution_failed';
}

export interface ApifyOpeningHours {
  day: string;
  hours: string;
}

export const ApifyGoogleMapsItemSchema = z.object({
  title: z.string().optional(),
  name: z.string().optional(),
  placeId: z.string().optional(),
  cid: z.string().optional(),
  id: z.string().optional(),
  address: z.string().optional(),
  formattedAddress: z.string().optional(),
  phone: z.string().optional(),
  phoneUnformatted: z.string().optional(),
  website: z.string().nullable().optional(),
  location: z.object({
    lat: z.number().optional(),
    lng: z.number().optional(),
  }).optional(),
  lat: z.number().optional(),
  lng: z.number().optional(),
  latitude: z.number().optional(),
  longitude: z.number().optional(),
  categoryName: z.string().optional(),
  categories: z.array(z.string()).optional(),
  totalScore: z.number().optional(),
  stars: z.number().optional(),
  rating: z.number().optional(),
  reviewsCount: z.number().optional(),
  userRatingsTotal: z.number().optional(),
  businessStatus: z.string().optional(),
  city: z.string().optional(),
  state: z.string().optional(),
  countryCode: z.string().optional(),
  country: z.string().optional(),
  postalCode: z.string().optional(),
  url: z.string().optional(),
  googleMapsUrl: z.string().optional(),
  imageUrl: z.string().optional(),
  thumbnailUrl: z.string().optional(),
  image: z.string().optional(),
  // OPTION A contact-extraction fields. These are declared explicitly (rather
  // than relying on `.passthrough()`) so the shape is type-visible and a
  // future refactor cannot silently drop email extraction. Every field is
  // optional and nullable because the actor omits them when Google does not
  // publish contact data for a place.
  email: z.string().nullable().optional(),
  contactEmail: z.string().nullable().optional(),
  businessEmail: z.string().nullable().optional(),
  emails: z.union([z.array(z.string()), z.array(z.record(z.string(), z.any()))]).nullable().optional(),
  contact: z.record(z.string(), z.any()).nullable().optional(),
  contactInfo: z.record(z.string(), z.any()).nullable().optional(),
  contactData: z.record(z.string(), z.any()).nullable().optional(),
  placeDetail: z.record(z.string(), z.any()).nullable().optional(),
  details: z.record(z.string(), z.any()).nullable().optional(),
  about: z.record(z.string(), z.any()).nullable().optional(),
  editorials: z.record(z.string(), z.any()).nullable().optional(),
  editorial_summary: z.string().nullable().optional(),
  editorialSummary: z.string().nullable().optional(),
}).passthrough();

export type ApifyMapsResult = z.infer<typeof ApifyGoogleMapsItemSchema> & {
  openingHours?: ApifyOpeningHours[] | any;
  price?: string;
  priceLevel?: string;
  popularTimesHistogram?: any;
  popularTimesLiveText?: string;
  popularTimesLivePercent?: number;
  popularTimesAvailable?: boolean;
  [key: string]: any;
};

const APIFY_NUMERIC_FIELDS = [
  'lat', 'lng', 'latitude', 'longitude', 'totalScore', 'stars', 'rating',
  'reviewsCount', 'userRatingsTotal', 'popularTimesLivePercent',
] as const;

/**
 * Apify actors commonly emit null for optional fields and occasionally encode
 * numeric values as strings. Normalize only those provider-shape differences
 * before schema validation; preserve all other type errors as hard failures.
 */
/**
 * Contact-block keys whose nested null values must also be stripped so the
 * email pickers in agents/finder/mapping.ts do not have to guard against
 * `{ contact: { email: null } }` shapes on every access.
 */
const APIFY_CONTACT_BLOCK_KEYS = [
  'contact', 'contactInfo', 'contactData', 'placeDetail', 'details', 'about', 'editorials',
] as const;

function normalizeApifyMapsItem(raw: unknown): unknown {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return raw;

  const item: Record<string, unknown> = { ...(raw as Record<string, unknown>) };
  for (const [key, value] of Object.entries(item)) {
    if (value === null) delete item[key];
  }

  // OPTION A: strip nulls one level deep inside the known contact blocks.
  // The actor emits `{ contact: { email: null, phone: "..." } }` when only
  // part of the contact panel is published; leaving the null in place makes
  // downstream `typeof value === 'string'` checks read as a miss rather than
  // an absent field, which is correct but hides the distinction in traces.
  for (const blockKey of APIFY_CONTACT_BLOCK_KEYS) {
    const block = item[blockKey];
    if (block && typeof block === 'object' && !Array.isArray(block)) {
      const cleaned: Record<string, unknown> = { ...(block as Record<string, unknown>) };
      for (const [nestedKey, nestedValue] of Object.entries(cleaned)) {
        if (nestedValue === null) delete cleaned[nestedKey];
      }
      item[blockKey] = cleaned;
    }
  }

  // Normalise the `emails` array: drop nulls and empty strings so
  // `emails: [null, "", "info@acme.com"]` resolves cleanly.
  if (Array.isArray(item.emails)) {
    item.emails = (item.emails as unknown[]).filter((entry) => {
      if (entry === null || entry === undefined) return false;
      if (typeof entry === 'string') return entry.trim().length > 0;
      return typeof entry === 'object';
    });
  }

  for (const field of APIFY_NUMERIC_FIELDS) {
    const value = item[field];
    if (typeof value === 'string' && value.trim() !== '') {
      const numberValue = Number(value);
      if (Number.isFinite(numberValue)) item[field] = numberValue;
    }
  }

  if (item.location && typeof item.location === 'object' && !Array.isArray(item.location)) {
    const location: Record<string, unknown> = { ...(item.location as Record<string, unknown>) };
    for (const field of ['lat', 'lng'] as const) {
      const value = location[field];
      if (value === null) delete location[field];
      else if (typeof value === 'string' && value.trim() !== '') {
        const numberValue = Number(value);
        if (Number.isFinite(numberValue)) location[field] = numberValue;
      }
    }
    item.location = location;
  }

  return item;
}

export function validateApifyMapsItems(items: unknown[]): ApifyMapsResult[] {
  const validated: ApifyMapsResult[] = [];
  const failures: Array<{ index: number; error: unknown }> = [];
  for (const [index, raw] of items.entries()) {
    const parsed = ApifyGoogleMapsItemSchema.safeParse(normalizeApifyMapsItem(raw));
    if (parsed.success) {
      validated.push(parsed.data as ApifyMapsResult);
    } else {
      failures.push({ index, error: parsed.error.format() });
    }
  }
  if (failures.length > 0) {
    throw new ApifyRunError(
      `Apify dataset contains ${failures.length} malformed item(s); refusing to ingest unvalidated records`,
      'invalid_response',
      failures
    );
  }
  return validated;
}

function validateApifyReviewItems(items: unknown[]): Array<Record<string, unknown>> {
  return items.filter((item): item is Record<string, unknown> => Boolean(item && typeof item === 'object' && !Array.isArray(item)));
}

export interface ApifyRunResponse {
  results: ApifyMapsResult[];
  costUsd: number;
  provenance: {
    provider: 'apify';
    actorId: string;
    runId: string | null;
    datasetId: string | null;
    retrievedAt: string;
  };
}

export interface ApifyReviewRefreshResponse {
  results: Array<Record<string, unknown>>;
  costUsd: number;
  provenance: {
    provider: 'apify';
    actorId: string;
    runId: string | null;
    datasetId: string | null;
    retrievedAt: string;
  };
}

type ApifyCancellationOptions = {
  localRunId?: string;
  shouldCancel?: () => Promise<boolean>;
};

// A Prospera run can execute more than one Apify query. Keep the provider run
// IDs so the operator's Cancel action can stop every query belonging to it.
const activeApifyRuns = new Map<string, Set<{ runId: string; token: string }>>();
let mapsAccountCursor = 0;
const mapsRunAccountStarts = new Map<string, number>();

const APIFY_ACCOUNT_NAMES = Array.from({ length: 20 }, (_, index) => 'name' + (index + 1)) as string[];

function usableApifyToken(value: string | undefined): value is string {
  return Boolean(value && value.trim() && !/^YOUR_|^MY_|^your_|^my_/i.test(value.trim()));
}

/**
 * Maps contact extraction is deliberately opt-in. Discovery should return
 * places quickly; the contact-research stage performs the expensive final
 * email/phone verification. Enable this only when published Maps contacts
 * are specifically needed for a run.
 */
function googleMapsEnrichmentSkipOptional(): Record<string, unknown> {
  const enabled = /^true$/i.test(process.env.APIFY_ENABLE_CONTACT_ENRICHMENT || '') &&
    !/^true$/i.test(process.env.APIFY_DISABLE_CONTACT_ENRICHMENT || '');
  return {
    includeContacts: enabled,
    includeContactInfo: enabled,
    scrapeContacts: enabled,
    scrapeCompanyContacts: enabled,
    ...(enabled ? { scrapePlaceDetailPageFields: ['contact', 'emails', 'social', 'about'], contactExtractMode: 'all' } : {}),
  };
}

/**
 * Counts how many Apify place rows expose any email-shaped field that we
 * can promote into `RawLeadData.detectedEmail`. Used for the OPTION A
 * observability log so operators can see whether turning on the contact
 * enrichment flags changed the actor's output shape.
 *
 * Returns null when key=value path seems empty/garbage — operators see the
 * zero directly instead of getting a misleading sentinel value.
 */
function countExtractedEmails(items: unknown[]): {
  totalRowsWithEmail: number;
  rowsWithContactEmail: number;
  rowsWithEditorialSummary: number;
  rowsWithContactInfoBlock: number;
  rowsWithRejectedEmail: number;
  observedEmailFieldPaths: string[];
} {
  const stats = {
    totalRowsWithEmail: 0,
    rowsWithContactEmail: 0,
    rowsWithEditorialSummary: 0,
    rowsWithContactInfoBlock: 0,
    rowsWithRejectedEmail: 0,
    observedEmailFieldPaths: [] as string[],
  };
  if (!Array.isArray(items) || items.length === 0) return stats;

  const fieldPaths = [
    'email',
    'contactEmail',
    'businessEmail',
    'contact.email',
    'contactInfo.email',
    'contactData.email',
    'placeDetail.contact.email',
    'details.contact.email',
    'about.email',
  ];
  const listPaths = ['emails', 'contactInfo.emails', 'contact.emails'];
  const readPath = (root: any, path: string): unknown =>
    path.split('.').reduce((acc: any, key) => (acc && typeof acc === 'object' ? acc[key] : undefined), root);

  for (const item of items as any[]) {
    if (!item || typeof item !== 'object') continue;
    let acceptedEmail = false;
    let rejectedEmail = false;
    let fromContactBlock = false;

    for (const path of fieldPaths) {
      const value = readPath(item, path);
      if (typeof value !== 'string' || value.trim() === '') continue;
      // Use the SHARED predicate so this count equals what the mapper accepts.
      if (isPlausibleBusinessEmail(value)) {
        if (!acceptedEmail) {
          acceptedEmail = true;
          if (!stats.observedEmailFieldPaths.includes(path)) stats.observedEmailFieldPaths.push(path);
        }
        if (/contact/i.test(path)) fromContactBlock = true;
        break;
      }
      rejectedEmail = true;
    }

    if (!acceptedEmail) {
      for (const path of listPaths) {
        const value = readPath(item, path);
        if (!Array.isArray(value)) continue;
        for (const entry of value) {
          const candidate = typeof entry === 'string'
            ? entry
            : entry && typeof entry === 'object'
              ? String((entry as any).email ?? (entry as any).value ?? (entry as any).address ?? '')
              : '';
          if (!candidate) continue;
          if (isPlausibleBusinessEmail(candidate)) {
            acceptedEmail = true;
            if (!stats.observedEmailFieldPaths.includes(path)) stats.observedEmailFieldPaths.push(path);
            if (/contact/i.test(path)) fromContactBlock = true;
            break;
          }
          rejectedEmail = true;
        }
        if (acceptedEmail) break;
      }
    }

    const editorial = item.editorials?.summary || item.editorial_summary || item.editorialSummary;
    let fromEditorial = false;
    if (typeof editorial === 'string' && editorial) {
      const match = editorial.match(/[^\s@"'<>,]+@[^\s@"'<>,]+\.[^\s@"'<>,]+/);
      if (match && isPlausibleBusinessEmail(match[0])) {
        fromEditorial = true;
        if (!acceptedEmail) {
          acceptedEmail = true;
          if (!stats.observedEmailFieldPaths.includes('editorials.summary')) stats.observedEmailFieldPaths.push('editorials.summary');
        }
      }
    }

    const contactBlock = item.contactInfo || item.contact || item.contactData;
    const hasContactBlock = Boolean(contactBlock && typeof contactBlock === 'object');

    if (acceptedEmail) stats.totalRowsWithEmail++;
    if (rejectedEmail && !acceptedEmail) stats.rowsWithRejectedEmail++;
    if (fromContactBlock) stats.rowsWithContactEmail++;
    if (fromEditorial) stats.rowsWithEditorialSummary++;
    if (hasContactBlock) stats.rowsWithContactInfoBlock++;
  }
  return stats;
}

export function getApifyAccountTokens(): { name: string; token: string }[] {
  const configured = APIFY_ACCOUNT_NAMES
    .map((name) => ({ name, token: process.env[`APIFY_${name.toUpperCase()}_API_TOKEN`]?.trim() || '' }))
    .filter((account) => usableApifyToken(account.token))
    .map((account) => ({ name: account.name as string, token: account.token }));
  if (configured.length > 0) return configured;
  if (process.env.APIFY_USE_MOCKS === 'true') {
    return [{ name: 'name1', token: 'mock_token_for_tests' }];
  }
  return [];
}

export async function cancelApifyRuns(localRunId: string): Promise<number> {
  const runIds = activeApifyRuns.get(localRunId);
  if (!runIds || runIds.size === 0) return 0;
  let aborted = 0;
  await Promise.all(Array.from(runIds).map(async ({ runId, token }) => {
    try {
      if (!token) return;
      const client = new ApifyClient({ token });
      await client.run(runId).abort();
      aborted += 1;
      logger.info({ localRunId, apifyRunId: runId }, '[Apify] Actor run aborted by operator');
    } catch (err: any) {
      // A provider run may have completed between the status check and abort.
      // It is already safe to stop consuming its results, so do not fail the
      // local cancellation request.
      logger.warn({ localRunId, apifyRunId: runId, err: err?.message || String(err) }, '[Apify] Could not abort actor run');
    }
  }));
  return aborted;
}

function registerApifyRun(localRunId: string | undefined, apifyRunId: string, token: string): void {
  if (!localRunId) return;
  const runs = activeApifyRuns.get(localRunId) || new Set<{ runId: string; token: string }>();
  runs.add({ runId: apifyRunId, token });
  activeApifyRuns.set(localRunId, runs);
}

function unregisterApifyRun(localRunId: string | undefined, apifyRunId: string): void {
  if (!localRunId) return;
  const runs = activeApifyRuns.get(localRunId);
  for (const run of runs || []) if (run.runId === apifyRunId) runs.delete(run);
  if (runs && runs.size === 0) activeApifyRuns.delete(localRunId);
}

function isTransientApifyError(error: unknown): boolean {
  const message = String((error as any)?.message || error || '').toLowerCase();
  return /\b(502|503|504|408|429)\b|timeout|timed out|eai_again|enotfound|econnreset|socket|network|temporar/.test(message);
}

async function retryTransientApify<T>(
  operation: () => Promise<T>,
  label: string,
  onProgress?: (message: string, data?: Record<string, unknown>) => void,
  shouldCancel?: () => Promise<boolean>,
  attempts = 3
): Promise<T> {
  let lastError: unknown;
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    if (shouldCancel && await shouldCancel()) throw new ApifyRunError(`Apify operation cancelled before ${label}`);
    try {
      return await operation();
    } catch (error) {
      lastError = error;
      if (attempt >= attempts || !isTransientApifyError(error)) throw error;
      const delayMs = Math.min(10_000, 750 * (2 ** (attempt - 1))) + Math.floor(Math.random() * 250);
      onProgress?.(`Apify ${label} temporarily failed; retrying (${attempt + 1}/${attempts})…`, { attempt, delayMs });
      await new Promise((resolve) => setTimeout(resolve, delayMs));
    }
  }
  throw lastError;
}

import fs from 'fs';
import path from 'path';

/**
 * Runs the Apify Google Maps Scraper actor ("compass/crawler-google-places") with budget-safe options.
 * Returns dataset items along with actual run cost in USD.
 * Uses live Apify when APIFY_USE_MOCKS is not true and a usable token exists.
 * RUN_LIVE_APIFY_TESTS can force live mode for integration tests.
 * Throws ApifyRunError on failure.
 */
async function runGoogleMapsActorWithToken(
  searchQuery: string,
  city: string,
  maxResults: number,
  onProgress?: (message: string, data?: Record<string, unknown>) => void,
  options?: ApifyCancellationOptions,
  tokenOverride?: string
): Promise<ApifyRunResponse> {
  const token = tokenOverride || getApifyAccountTokens()[0]?.token;
  const hasUsableToken = usableApifyToken(token);
  const isLiveTest =
    process.env.RUN_LIVE_APIFY_TESTS === 'true' ||
    (process.env.APIFY_USE_MOCKS !== 'true' && hasUsableToken);

  if (!isLiveTest) {
    logger.info(
      { searchQuery, city, maxResults },
      '[Apify:MOCK] Using mocked fixture response for Google Maps actor (cost $0)'
    );
    try {
      const fixturePath = path.join(process.cwd(), 'eval', 'fixtures', 'apifyMapsSample.json');
      if (fs.existsSync(fixturePath)) {
        const raw = fs.readFileSync(fixturePath, 'utf-8');
        const items = JSON.parse(raw) as ApifyMapsResult[];
        const normalizedCity = city.toLowerCase();
        const cityItems = items.filter((item) => (item.address || item.formattedAddress || '').toLowerCase().includes(normalizedCity));
        // The checked-in fixture is intentionally small and historically only
        // covered Denver. Do not make every other local development search
        // look broken by returning out-of-area records; provide a clearly
        // synthetic, city-matching item instead. Live Apify behavior is
        // unchanged, and the Finder's geographic validation still applies.
        if (cityItems.length === 0) {
          const fixtureCity = city.trim();
          const slug = fixtureCity.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '');
          return {
            results: [{
              title: `${searchQuery} Mock Business`,
              placeId: `mock_${slug}_${searchQuery.toLowerCase().replace(/[^a-z0-9]+/g, '_')}`,
              address: `123 Main Street, ${fixtureCity}`,
              phone: '+1 555-010-0199',
              website: 'https://example.com/mock-business',
              totalScore: 4.5,
              reviewsCount: 25,
              categories: [searchQuery],
              businessStatus: 'OPERATIONAL',
              url: `https://maps.google.com/?q=${encodeURIComponent(`${searchQuery} ${fixtureCity}`)}`,
              isSynthetic: true,
            }],
            costUsd: 0,
            provenance: { provider: 'apify', actorId: 'mock/google-maps', runId: null, datasetId: null, retrievedAt: new Date().toISOString() },
          };
        }
        return {
          results: cityItems.slice(0, maxResults),
          costUsd: 0,
          provenance: { provider: 'apify', actorId: 'mock/google-maps', runId: null, datasetId: null, retrievedAt: new Date().toISOString() },
        };
      }
    } catch (err: any) {
      logger.warn({ err: err.message }, '[Apify:MOCK] Error reading maps fixture, returning fallback mock');
    }
    return {
      results: [
        {
          title: `${searchQuery} Specialist`,
          placeId: `mock_${city.toLowerCase().replace(/\s+/g, '_')}_1`,
          address: `123 Main St, ${city}`,
          phone: '+1 303-555-0100',
          website: 'https://www.exampledentistry.com',
          location: { lat: 39.7392, lng: -104.9903 },
          totalScore: 4.8,
          reviewsCount: 150,
          categories: [searchQuery],
          businessStatus: 'OPERATIONAL',
          openingHours: [{ day: 'Monday', hours: '8:00 AM - 5:00 PM' }],
          url: `https://maps.google.com/?q=${encodeURIComponent(searchQuery)}`,
        },
      ],
      costUsd: 0,
      provenance: { provider: 'apify', actorId: 'mock/google-maps', runId: null, datasetId: null, retrievedAt: new Date().toISOString() },
    };
  }

  const actorId = process.env.APIFY_GOOGLE_MAPS_ACTOR_ID || 'compass/crawler-google-places';


  if (!token) {
    throw new ApifyRunError('No named Apify account token is configured', 'auth_failure');
  }

  let activeProviderRunId: string | undefined;
  try {
    if (options?.shouldCancel && await options.shouldCancel()) {
      throw new ApifyRunError('Apify search cancelled by operator before actor start');
    }
    const client = new ApifyClient({ token });
    logger.info({ searchQuery, city, maxResults, actorId }, '[Apify] Starting Google Maps Scraper actor');
    onProgress?.(`Searching Google Maps for "${searchQuery}" in ${city}. This can take up to a minute.`, { searchQuery, city, maxResults, actorId });

    // Start the actor without blocking on the provider's internal wait. We
    // poll explicitly below so the UI can receive progress while scraping.
    const run = await retryTransientApify(() => client.actor(actorId).start(
      {
        searchStringsArray: [`${searchQuery} in ${city}`],
        maxCrawledPlacesPerSearch: maxResults,
        language: 'en',
        // The actor deprecated exportPlaceUrls. The replacement is inverted:
        // true means scrape the detail page rather than export only URLs.
        scrapePlaceDetailPage: true,
        scrapeReviewsPersonalData: false,
        // OPTION A (per orchestrator decision 2026-08-30): enable the actor's
        // contact-extraction paths so the place-detail payload carries the
        // business's published email, social links, and "About" panel when
        // Google surfaces them. Different Apify versions ship these flags
        // under different names; we send every known variant up-front and
        // let the actor reject what it does not understand. Each accepted
        // flag is logged in the run-time observability record so operators
        // can see which flag the live actor version honours.
        ...googleMapsEnrichmentSkipOptional(),
      }
    ), 'actor start', onProgress, options?.shouldCancel);

    if (!run || !run.id) {
      throw new ApifyRunError('Failed to start Apify actor run or invalid run response received');
    }

    activeProviderRunId = run.id;
    registerApifyRun(options?.localRunId, activeProviderRunId, token);

    let finishedRun = run;
    const startedAt = Date.now();
    const progressTimer = setInterval(() => {
      const elapsedSeconds = Math.max(1, Math.round((Date.now() - startedAt) / 1000));
      onProgress?.(`Google Maps is still searching… ${elapsedSeconds}s elapsed.`, { elapsedSeconds, runId: run.id });
    }, 10000);
    try {
      const terminalStatuses = new Set(['SUCCEEDED', 'FAILED', 'TIMED-OUT', 'ABORTED']);
      while (!terminalStatuses.has(finishedRun.status)) {
        if (options?.shouldCancel && await options.shouldCancel()) {
          await cancelApifyRuns(options.localRunId || '');
          throw new ApifyRunError(`Apify actor run ${run.id} cancelled by operator`);
        }
        // A failed actor should not block the rest of a discovery run for
        // multiple minutes. Keep a one-minute default for healthy runs while
        // allowing operators to raise it for a slow but healthy actor through
        // the environment. Finder opens its circuit after this failure and
        // moves to web/social discovery instead of retrying every variant.
        const configuredPollingLimitMs = Number(process.env.APIFY_MAPS_POLL_TIMEOUT_MS || 60_000);
        const pollingLimitMs = Math.max(
          60_000,
          Math.min(180_000, Number.isFinite(configuredPollingLimitMs) ? configuredPollingLimitMs : 60_000),
        );
        if (Date.now() - startedAt > pollingLimitMs) {
          throw new ApifyRunError(`Apify actor run exceeded the ${Math.round(pollingLimitMs / 1000)} second polling limit (run ${run.id})`);
        }
        await new Promise((resolve) => setTimeout(resolve, 5000));
        finishedRun = await retryTransientApify(() => client.run(run.id).get(), 'run status poll', onProgress, options?.shouldCancel);
      }
    } finally {
      clearInterval(progressTimer);
    }

    if (finishedRun.status !== 'SUCCEEDED') {
      const failureCode = classifyApifyError(`${finishedRun.status} ${finishedRun.statusMessage || ''}`);
      throw new ApifyRunError(
        `Apify actor run failed with status "${finishedRun.status}"${
          finishedRun.statusMessage ? `: ${finishedRun.statusMessage}` : ''
        }`,
        failureCode === 'execution_failed' && finishedRun.status === 'TIMED-OUT' ? 'timeout' : failureCode
      );
    }

    const defaultDatasetId = finishedRun.defaultDatasetId;
    if (!defaultDatasetId) {
      throw new ApifyRunError('Apify run completed but defaultDatasetId is missing', 'invalid_response');
    }

    const datasetClient = client.dataset(defaultDatasetId);
    const allItems: unknown[] = [];
    let offset = 0;
    const pageSize = 1000;
    while (true) {
      const page = await retryTransientApify(
        () => datasetClient.listItems({ offset, limit: pageSize }),
        'dataset download',
        onProgress,
        options?.shouldCancel
      );
      if (!page.items || page.items.length === 0) break;
      allItems.push(...page.items);
      // Continue until the provider returns a short page. The actor's
      // requested max-results value is not a safe pagination boundary: large
      // datasets can contain more records than that request suggests.
      if (page.items.length < pageSize) break;
      offset += page.items.length;
    }

    if (options?.shouldCancel && await options.shouldCancel()) {
      throw new ApifyRunError(`Apify actor run ${run.id} cancelled by operator before results were accepted`, 'timeout');
    }

    const validatedItems = validateApifyMapsItems(allItems);
    if (validatedItems.length === 0) {
      throw new ApifyRunError(`Apify run ${run.id} completed with an empty dataset`, 'empty_result');
    }

    const costUsd =
      typeof finishedRun.usageTotalUsd === 'number'
        ? finishedRun.usageTotalUsd
        : apifyBudgetTracker.estimateActorCost('maps', maxResults);

    logger.info(
      { rawCount: allItems.length, validatedCount: validatedItems.length, costUsd, runId: finishedRun.id },
      '[Apify] Actor run completed successfully'
    );

    // OPTION A observability: emit a structured count of how many place rows
    // came back carrying an email-like field. This is the leading indicator
    // whether the includeContacts-family flags actually moved the actor's
    // output shape so email surfaced from Google directly.
    const emailFieldStats = countExtractedEmails(allItems);
    const emailCoveragePct = allItems.length > 0
      ? Math.round((emailFieldStats.totalRowsWithEmail / allItems.length) * 100)
      : 0;
    const enrichmentFlagState = /^true$/i.test(process.env.APIFY_ENABLE_CONTACT_ENRICHMENT || '') &&
      !/^true$/i.test(process.env.APIFY_DISABLE_CONTACT_ENRICHMENT || '')
      ? 'enabled'
      : 'disabled';
    logger.info(
      { ...emailFieldStats, emailCoveragePct, enrichmentFlagState, runId: finishedRun.id, actorId },
      '[Apify] Contact-extraction flag observability'
    );
    onProgress?.(
      `Google Maps returned ${validatedItems.length} places. ${emailFieldStats.totalRowsWithEmail}/${allItems.length} (${emailCoveragePct}%) carry a usable contact email.`,
      {
        itemCount: validatedItems.length,
        runId: finishedRun.id,
        emailStats: emailFieldStats,
        emailCoveragePct,
        enrichmentFlagState,
      }
    );

    return {
      results: validatedItems,
      costUsd,
      provenance: { provider: 'apify', actorId, runId: finishedRun.id || null, datasetId: defaultDatasetId, retrievedAt: new Date().toISOString() },
    };
  } catch (err: any) {
    if (err instanceof ApifyRunError) {
      throw err;
    }
    const failureCode = classifyApifyError(err);
    throw new ApifyRunError(`Apify execution error: ${err.message || String(err)}`, failureCode, err);
  } finally {
    // The provider run ID is registered after actor start; cleanup is safe
    // when the request was cancelled before that point.
    unregisterApifyRun(options?.localRunId, activeProviderRunId || '');
  }
}

function canFailoverApifyError(err: unknown): boolean {
  const message = String((err as any)?.message || err || '').toLowerCase();
  return /401|403|429|502|503|504|quota|credit|budget|rate.?limit|timeout|timed out|eai_again|enotfound|econnreset|network|unauthori[sz]ed|forbidden|payment|required token|token is invalid|failed to start/.test(message);
}

/**
 * Runs one search using the named Apify accounts in deterministic order.
 * A provider failure on one account does not cause the same query to be
 * silently duplicated after a successful run; failover only happens for
 * account/auth/quota/start failures.
 */
export async function runGoogleMapsActor(
  searchQuery: string,
  city: string,
  maxResults: number,
  onProgress?: (message: string, data?: Record<string, unknown>) => void,
  options?: ApifyCancellationOptions
): Promise<ApifyRunResponse> {
  const accounts = getApifyAccountTokens();
  if (accounts.length === 0) {
    return runGoogleMapsActorWithToken(searchQuery, city, maxResults, onProgress, options);
  }

  const estimatedCost = apifyBudgetTracker.estimateActorCost('maps', maxResults);
  // Rotate the preferred starting account between runs. Budget checks still
  // skip exhausted accounts, and the normal failover chain remains available
  // if the selected account cannot start or complete the actor.
  const rotationKey = options?.localRunId;
  let startIndex: number;
  if (rotationKey && mapsRunAccountStarts.has(rotationKey)) {
    startIndex = mapsRunAccountStarts.get(rotationKey)! % accounts.length;
  } else {
    startIndex = mapsAccountCursor % accounts.length;
    mapsAccountCursor = (mapsAccountCursor + 1) % accounts.length;
    if (rotationKey) {
      mapsRunAccountStarts.set(rotationKey, startIndex);
      if (mapsRunAccountStarts.size > 1000) mapsRunAccountStarts.delete(mapsRunAccountStarts.keys().next().value as string);
    }
  }
  const orderedAccounts = [...accounts.slice(startIndex), ...accounts.slice(0, startIndex)];
  let lastError: unknown;
  for (const [index, account] of orderedAccounts.entries()) {
    const reservation = apifyBudgetTracker.tryReserve(account.name, estimatedCost, 'maps_discovery');
    if (!reservation) {
      onProgress?.(`Skipping Apify account ${account.name}: its local monthly budget or maps_discovery bucket is exhausted.`, { provider: 'apify_google_maps', account: account.name, status: 'budget_exhausted' });
      continue;
    }
    try {
      onProgress?.(`Trying Apify account ${account.name}${index > 0 ? ` (failover ${index + 1}/${accounts.length})` : ''}.`, {
        provider: 'apify_google_maps',
        account: account.name,
        accountIndex: index,
      });
      const response = await runGoogleMapsActorWithToken(searchQuery, city, maxResults, onProgress, options, account.token);
      apifyBudgetTracker.settleReservation(reservation, response.costUsd);
      return response;
    } catch (err) {
      apifyBudgetTracker.settleReservation(reservation, estimatedCost);
      lastError = err;
      if (!canFailoverApifyError(err) || index === orderedAccounts.length - 1) throw err;
      logger.warn({ account: account.name, nextAccount: orderedAccounts[index + 1]?.name, err: (err as any)?.message || String(err) }, '[Apify] Account failed; trying next named account');
    }
  }
  throw lastError instanceof Error ? lastError : new ApifyRunError('All configured Apify accounts failed');
}

/**
 * Refreshes recent Google reviews for exact, already-known place URLs.
 * This is intentionally separate from discovery: it never searches for new
 * businesses and is only called by the P1/P2 temporal monitor.
 */
export async function runGoogleReviewsRefresh(
  placeUrls: string[],
  onProgress?: (message: string, data?: Record<string, unknown>) => void,
  options?: { maxReviews?: number; purpose?: 'initial_prequalification' | 'temporal_monitor'; localRunId?: string; shouldCancel?: () => Promise<boolean> },
): Promise<ApifyReviewRefreshResponse> {
  const urls = Array.from(new Set(placeUrls.filter((url) => /^https?:\/\//i.test(url))));
  if (!urls.length) return { results: [], costUsd: 0, provenance: { provider: 'apify', actorId: '', runId: null, datasetId: null, retrievedAt: new Date().toISOString() } };
  const accounts = getApifyAccountTokens();
  const actorId = process.env.APIFY_GOOGLE_REVIEWS_ACTOR_ID?.trim() || 'compass/google-maps-reviews-scraper';
  const maxReviews = Math.max(1, Math.min(100, Number(options?.maxReviews || process.env.APIFY_REVIEW_REFRESH_MAX_REVIEWS || 25)));
  const estimatedCost = apifyBudgetTracker.estimateActorCost('reviews', urls.length * maxReviews);

  const execute = async (token: string, accountName: string): Promise<ApifyReviewRefreshResponse> => {
    const client = new ApifyClient({ token });
    onProgress?.(`${options?.purpose === 'initial_prequalification' ? 'Pre-scoring review sample' : 'Refreshing'} up to ${maxReviews} newest Google reviews for ${urls.length} lead(s) via Apify account ${accountName}.`, { provider: 'apify_google_reviews', account: accountName, places: urls.length, maxReviews, purpose: options?.purpose || 'temporal_monitor' });
    const run = await retryTransientApify(() => client.actor(actorId).start({
      startUrls: urls.map((url) => ({ url })),
      maxReviews,
      reviewsSort: 'newest',
      reviewsOrigin: 'google',
      personalData: false,
      language: process.env.APIFY_REVIEW_REFRESH_LANGUAGE || 'en',
    }), 'review actor start', onProgress, options?.shouldCancel);
    if (!run?.id) throw new ApifyRunError('Apify review refresh did not return a run ID');
    registerApifyRun(options?.localRunId, run.id, token);
    let finished = run;
    const startedAt = Date.now();
    try {
      while (!['SUCCEEDED', 'FAILED', 'TIMED-OUT', 'ABORTED'].includes(String(finished.status))) {
        if (options?.shouldCancel && await options.shouldCancel()) {
          await cancelApifyRuns(options.localRunId || '');
          throw new ApifyRunError(`Google review refresh cancelled by operator (run ${run.id})`, 'timeout');
        }
        if (Date.now() - startedAt > 180000) throw new ApifyRunError(`Google review refresh exceeded the polling limit (run ${run.id})`, 'timeout');
        await new Promise((resolve) => setTimeout(resolve, 5000));
        finished = await retryTransientApify(() => client.run(run.id).get(), 'review status poll', onProgress, options?.shouldCancel);
      }
    } finally {
      unregisterApifyRun(options?.localRunId, run.id);
    }
    if (finished.status !== 'SUCCEEDED') throw new ApifyRunError(`Google review refresh failed with status "${finished.status}"${finished.statusMessage ? `: ${finished.statusMessage}` : ''}`);
    if (!finished.defaultDatasetId) throw new ApifyRunError('Google review refresh completed without a dataset');
    const { items } = await retryTransientApify(
      () => client.dataset(finished.defaultDatasetId!).listItems({ limit: 10000 }),
      'review dataset download',
      onProgress,
      options?.shouldCancel
    );
    const validItems = validateApifyReviewItems(items as unknown[]);
    const costUsd = typeof finished.usageTotalUsd === 'number' ? finished.usageTotalUsd : estimatedCost;
    return { results: validItems, costUsd, provenance: { provider: 'apify', actorId, runId: finished.id || null, datasetId: finished.defaultDatasetId, retrievedAt: new Date().toISOString() } };
  };

  if (!accounts.length) {
    throw new ApifyRunError('No named Apify account token is configured for Google review refresh');
  }
  let lastError: unknown;
  try {
    for (const [index, account] of accounts.entries()) {
      try {
        onProgress?.(`Trying Apify review account ${account.name}${index > 0 ? ` (failover ${index + 1}/${accounts.length})` : ''}.`, { provider: 'apify_google_reviews', account: account.name, accountIndex: index });
        const reservation = apifyBudgetTracker.tryReserve(account.name, estimatedCost, 'review_monitoring');
        if (!reservation) {
          onProgress?.(`Skipping Apify review account ${account.name}: its local monthly budget or review_monitoring bucket is exhausted.`, { provider: 'apify_google_reviews', account: account.name, status: 'budget_exhausted' });
          continue;
        }
        try {
          const response = await execute(account.token, account.name);
          apifyBudgetTracker.settleReservation(reservation, response.costUsd);
          return response;
        } catch (accountError) {
          apifyBudgetTracker.settleReservation(reservation, estimatedCost);
          throw accountError;
        }
      } catch (err) {
        lastError = err;
        if (!canFailoverApifyError(err) || index === accounts.length - 1) throw err;
        logger.warn({ account: account.name, err: (err as any)?.message || String(err) }, '[Apify] Review account failed; trying next named account');
      }
    }
    throw lastError instanceof Error ? lastError : new ApifyRunError('All configured Apify review accounts failed');
  } catch (err) { throw err; }
}
