import { ApifyClient } from 'apify-client';
import { z } from 'zod';
import { logger } from './logger';
import { apifyBudgetTracker } from './apifyBudgetTracker';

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

export function validateApifyMapsItems(items: unknown[]): ApifyMapsResult[] {
  const validated: ApifyMapsResult[] = [];
  const failures: Array<{ index: number; error: unknown }> = [];
  for (const [index, raw] of items.entries()) {
    const parsed = ApifyGoogleMapsItemSchema.safeParse(raw);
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

const APIFY_ACCOUNT_NAMES = ['ahsan', 'ehsan', 'shani', 'hammad', 'sadaf', 'ehtasham', 'shami', 'sadaf2', 'sadaf3'] as const;

function usableApifyToken(value: string | undefined): value is string {
  return Boolean(value && value.trim() && !/^YOUR_|^MY_|^your_|^my_/i.test(value.trim()));
}

/** Ordered failover list. The first configured account is tried first. */
export function getApifyAccountTokens(): { name: string; token: string }[] {
  return APIFY_ACCOUNT_NAMES
    .map((name) => ({ name, token: process.env[`APIFY_${name.toUpperCase()}_API_TOKEN`]?.trim() || '' }))
    .filter((account) => usableApifyToken(account.token))
    .map((account) => ({ name: account.name as string, token: account.token }));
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
        if (Date.now() - startedAt > 150000) {
          throw new ApifyRunError(`Apify actor run exceeded the 150 second polling limit (run ${run.id})`);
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
        : maxResults * 0.005;

    logger.info(
      { rawCount: allItems.length, validatedCount: validatedItems.length, costUsd, runId: finishedRun.id },
      '[Apify] Actor run completed successfully'
    );
    onProgress?.(`Google Maps returned ${validatedItems.length} places. Checking location and category…`, { itemCount: validatedItems.length, runId: finishedRun.id });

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

  let lastError: unknown;
  for (const [index, account] of accounts.entries()) {
    const reservation = apifyBudgetTracker.tryReserve(account.name, apifyBudgetTracker.estimateCost(maxResults));
    if (!reservation) {
      onProgress?.(`Skipping Apify account ${account.name}: its local monthly budget is exhausted.`, { provider: 'apify_google_maps', account: account.name, status: 'budget_exhausted' });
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
      apifyBudgetTracker.settleReservation(reservation, apifyBudgetTracker.estimateCost(maxResults));
      lastError = err;
      if (!canFailoverApifyError(err) || index === accounts.length - 1) throw err;
      logger.warn({ account: account.name, nextAccount: accounts[index + 1]?.name, err: (err as any)?.message || String(err) }, '[Apify] Account failed; trying next named account');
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
  const estimatedCost = urls.length * maxReviews * 0.0003;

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
        const reservation = apifyBudgetTracker.tryReserve(account.name, estimatedCost);
        if (!reservation) {
          onProgress?.(`Skipping Apify review account ${account.name}: its local monthly budget is exhausted.`, { provider: 'apify_google_reviews', account: account.name, status: 'budget_exhausted' });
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
