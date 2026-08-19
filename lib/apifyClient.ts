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
  maxResults: number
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

  try {
    const client = new ApifyClient({ token });
    logger.info({ searchQuery, city, maxResults, actorId }, '[Apify] Starting Google Maps Scraper actor');

    // Start actor run with input parameters
    const run = await client.actor(actorId).call(
      {
        searchStringsArray: [`${searchQuery} in ${city}`],
        maxCrawledPlacesPerSearch: maxResults,
        language: 'en',
        exportPlaceUrls: false,
        scrapeReviewsPersonalData: false,
      },
      { waitSecs: 120 }
    );

    if (!run || !run.id) {
      throw new ApifyRunError('Failed to start Apify actor run or invalid run response received');
    }

    let finishedRun = run;
    if (
      run.status !== 'SUCCEEDED' &&
      run.status !== 'FAILED' &&
      run.status !== 'TIMED-OUT' &&
      run.status !== 'ABORTED'
    ) {
      finishedRun = await client.run(run.id).waitForFinish({ waitSecs: 120 });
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

    const costUsd =
      typeof finishedRun.usageTotalUsd === 'number'
        ? finishedRun.usageTotalUsd
        : maxResults * 0.005;

    logger.info(
      { itemCount: items.length, costUsd, runId: finishedRun.id },
      '[Apify] Actor run completed successfully'
    );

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
  }
}
