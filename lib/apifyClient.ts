import { ApifyClient } from 'apify-client';
import { logger } from './logger';

export class ApifyRunError extends Error {
  constructor(message: string, public readonly cause?: unknown) {
    super(message);
    this.name = 'ApifyRunError';
  }
}

export interface ApifyOpeningHours {
  day: string;
  hours: string;
}

export interface ApifyMapsResult {
  title?: string;
  name?: string;
  placeId?: string;
  cid?: string;
  id?: string;
  address?: string;
  formattedAddress?: string;
  phone?: string;
  website?: string;
  location?: { lat?: number; lng?: number };
  lat?: number;
  lng?: number;
  latitude?: number;
  longitude?: number;
  categoryName?: string;
  categories?: string[];
  totalScore?: number;
  stars?: number;
  rating?: number;
  reviewsCount?: number;
  userRatingsTotal?: number;
  openingHours?: ApifyOpeningHours[] | any;
  businessStatus?: 'OPERATIONAL' | 'CLOSED_TEMPORARILY' | 'CLOSED_PERMANENTLY' | string;
  price?: string;
  priceLevel?: string;
  popularTimesHistogram?: any;
  popularTimesLiveText?: string;
  popularTimesLivePercent?: number;
  popularTimesAvailable?: boolean;
  url?: string;
  googleMapsUrl?: string;
  imageUrl?: string;
  thumbnailUrl?: string;
  image?: string;
  [key: string]: any;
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

type ApifyCancellationOptions = {
  localRunId?: string;
  shouldCancel?: () => Promise<boolean>;
};

// A Prospera run can execute more than one Apify query. Keep the provider run
// IDs so the operator's Cancel action can stop every query belonging to it.
const activeApifyRuns = new Map<string, Set<string>>();

export async function cancelApifyRuns(localRunId: string): Promise<number> {
  const runIds = activeApifyRuns.get(localRunId);
  if (!runIds || runIds.size === 0) return 0;
  const token = process.env.APIFY_API_TOKEN;
  if (!token) return 0;
  const client = new ApifyClient({ token });
  let aborted = 0;
  await Promise.all(Array.from(runIds).map(async (runId) => {
    try {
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

function registerApifyRun(localRunId: string | undefined, apifyRunId: string): void {
  if (!localRunId) return;
  const runs = activeApifyRuns.get(localRunId) || new Set<string>();
  runs.add(apifyRunId);
  activeApifyRuns.set(localRunId, runs);
}

function unregisterApifyRun(localRunId: string | undefined, apifyRunId: string): void {
  if (!localRunId) return;
  const runs = activeApifyRuns.get(localRunId);
  runs?.delete(apifyRunId);
  if (runs && runs.size === 0) activeApifyRuns.delete(localRunId);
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
export async function runGoogleMapsActor(
  searchQuery: string,
  city: string,
  maxResults: number,
  onProgress?: (message: string, data?: Record<string, unknown>) => void,
  options?: ApifyCancellationOptions
): Promise<ApifyRunResponse> {
  const token = process.env.APIFY_API_TOKEN;
  const hasUsableToken = Boolean(token && !/^YOUR_|^MY_|^your_|^my_/i.test(token.trim()));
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
    throw new ApifyRunError('APIFY_API_TOKEN is not set in environment');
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
    const run = await client.actor(actorId).start(
      {
        searchStringsArray: [`${searchQuery} in ${city}`],
        maxCrawledPlacesPerSearch: maxResults,
        language: 'en',
        // The actor deprecated exportPlaceUrls. The replacement is inverted:
        // true means scrape the detail page rather than export only URLs.
        scrapePlaceDetailPage: true,
        scrapeReviewsPersonalData: false,
      }
    );

    if (!run || !run.id) {
      throw new ApifyRunError('Failed to start Apify actor run or invalid run response received');
    }

    activeProviderRunId = run.id;
    registerApifyRun(options?.localRunId, activeProviderRunId);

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
        finishedRun = await client.run(run.id).get();
      }
    } finally {
      clearInterval(progressTimer);
    }

    if (finishedRun.status !== 'SUCCEEDED') {
      throw new ApifyRunError(
        `Apify actor run failed with status "${finishedRun.status}"${
          finishedRun.statusMessage ? `: ${finishedRun.statusMessage}` : ''
        }`
      );
    }

    const defaultDatasetId = finishedRun.defaultDatasetId;
    if (!defaultDatasetId) {
      throw new ApifyRunError('Apify run completed but defaultDatasetId is missing');
    }

    const datasetClient = client.dataset(defaultDatasetId);
    const { items } = await datasetClient.listItems();

    if (options?.shouldCancel && await options.shouldCancel()) {
      throw new ApifyRunError(`Apify actor run ${run.id} cancelled by operator before results were accepted`);
    }

    const costUsd =
      typeof finishedRun.usageTotalUsd === 'number'
        ? finishedRun.usageTotalUsd
        : maxResults * 0.005;

    logger.info(
      { itemCount: items.length, costUsd, runId: finishedRun.id },
      '[Apify] Actor run completed successfully'
    );
    onProgress?.(`Google Maps returned ${items.length} places. Checking location and category…`, { itemCount: items.length, runId: finishedRun.id });

    return {
      results: items as ApifyMapsResult[],
      costUsd,
      provenance: { provider: 'apify', actorId, runId: finishedRun.id || null, datasetId: defaultDatasetId, retrievedAt: new Date().toISOString() },
    };
  } catch (err: any) {
    if (err instanceof ApifyRunError) {
      throw err;
    }
    throw new ApifyRunError(`Apify execution error: ${err.message || String(err)}`, err);
  } finally {
    // The provider run ID is registered after actor start; cleanup is safe
    // when the request was cancelled before that point.
    unregisterApifyRun(options?.localRunId, activeProviderRunId || '');
  }
}
