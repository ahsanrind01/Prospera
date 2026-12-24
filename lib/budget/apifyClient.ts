import { ApifyClient } from 'apify-client';
import { logger } from '../core/logger';
import type { SearchPlace } from '../leadEngine/place';
import { apifyBudgetTracker, getApifyAccountTokens, type ApifyBudgetBucket } from './apifyBudgetTracker';

/** Why Apify gave no rows. The message is written for the run log. */
export class ApifyRunError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ApifyRunError';
  }
}

export interface ApifyControl {
  /** Asked before the start and between two looks at the run. */
  shouldCancel?: () => Promise<boolean>;
  onProgress?: (message: string, data?: Record<string, unknown>) => void;
}

export interface ApifyRows {
  rows: Array<Record<string, unknown>>;
  costUsd: number;
  /** False when the run ended early. What it found until then is still here. */
  complete: boolean;
  runId: string;
  datasetId: string | null;
  readAt: string;
}

interface Job {
  actorId: string;
  input: Record<string, unknown>;
  /** The start of a sentence, for example "The Google Maps search". */
  what: string;
  bucket: ApifyBudgetBucket;
  row: 'place' | 'review';
  maxRows: number;
  waitMs: number;
}

const FINISHED = ['SUCCEEDED', 'FAILED', 'TIMED-OUT', 'ABORTED'];
const PAGE = 1000;

const setting = (name: string, fallback: number) => (Number(process.env[name]) > 0 ? Number(process.env[name]) : fallback);
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const reason = (error: unknown) => String((error as Error)?.message || error).replace(/\.$/, '');

async function readRows(client: ApifyClient, datasetId: string): Promise<ApifyRows['rows']> {
  const rows: ApifyRows['rows'] = [];
  for (let offset = 0; ; offset += PAGE) {
    const { items } = await client.dataset(datasetId).listItems({ offset, limit: PAGE });
    // One odd row costs one row, not the whole search.
    rows.push(...(items as unknown[]).filter((item): item is Record<string, unknown> => Boolean(item) && typeof item === 'object' && !Array.isArray(item)));
    if (items.length < PAGE) return rows;
  }
}

/**
 * Starts an actor, waits for it and reads its rows. The money is set aside
 * before the start, and the real price is booked at the end. The next account
 * is tried only when a run could not start, so nothing is paid for twice.
 */
async function runActor(job: Job, control: ApifyControl): Promise<ApifyRows> {
  const accounts = getApifyAccountTokens();
  if (!accounts.length) throw new ApifyRunError('No Apify token is set (APIFY_API_TOKEN)');
  const expectedUsd = apifyBudgetTracker.estimateActorCost(job.row, job.maxRows);

  let refusal = 'its budget for this month is used up';
  for (const account of accounts) {
    if (await control.shouldCancel?.()) throw new ApifyRunError('The search was cancelled');
    const reservation = apifyBudgetTracker.tryReserve(account.name, expectedUsd, job.bucket);
    if (!reservation) continue;

    const client = new ApifyClient({ token: account.token });
    let run;
    try {
      run = await client.actor(job.actorId).start(job.input);
    } catch (error) {
      apifyBudgetTracker.settleReservation(reservation, 0);
      refusal = reason(error);
      logger.warn({ account: account.name, actorId: job.actorId, err: refusal }, '[Apify] The run could not start');
      continue;
    }

    let costUsd = expectedUsd;
    try {
      const startedAt = Date.now();
      let stopped = false;
      while (!FINISHED.includes(run.status)) {
        if (await control.shouldCancel?.()) {
          run = await client.run(run.id).abort().catch(() => run!);
          costUsd = run.usageTotalUsd ?? costUsd;
          throw new ApifyRunError('The search was cancelled');
        }
        const waited = Date.now() - startedAt;
        if (stopped && waited > job.waitMs + 30_000) break;
        if (!stopped && waited > job.waitMs) {
          stopped = true;
          control.onProgress?.(`${job.what} takes too long. It is stopped now, and what it found is kept.`);
          run = await client.run(run.id).abort().catch(() => run!);
          continue;
        }
        await pause(setting('APIFY_POLL_MS', 5000));
        run = (await client.run(run.id).get()) || run;
      }
      const rows = run.defaultDatasetId ? await readRows(client, run.defaultDatasetId) : [];
      // Apify says what the run cost. Until it does, the list price of the rows counts.
      costUsd = run.usageTotalUsd || (rows.length ? apifyBudgetTracker.estimateActorCost(job.row, rows.length) : 0);
      const complete = run.status === 'SUCCEEDED';
      if (!complete && !rows.length) {
        throw new ApifyRunError(`${job.what} ${stopped ? 'took too long' : `ended with ${run.status}`} and brought nothing${run.statusMessage ? ` (${reason(run.statusMessage)})` : ''}`);
      }
      return { rows, costUsd, complete, runId: run.id, datasetId: run.defaultDatasetId || null, readAt: new Date().toISOString() };
    } finally {
      apifyBudgetTracker.settleReservation(reservation, costUsd);
    }
  }
  throw new ApifyRunError(`${job.what} could not start at Apify: ${refusal}`);
}

/** Finds businesses of one kind in one place on Google Maps. */
export async function runGoogleMapsSearch(term: string, place: SearchPlace, limit: number, control: ApifyControl = {}): Promise<ApifyRows> {
  const search = (words: string, where: Record<string, unknown>) => runActor({
    actorId: process.env.APIFY_GOOGLE_MAPS_ACTOR_ID?.trim() || 'compass/crawler-google-places',
    // The detail page costs extra. Website, phone, hours, rating and booking link come without it.
    input: { searchStringsArray: [words], ...where, maxCrawledPlacesPerSearch: limit, language: 'en', scrapePlaceDetailPage: false },
    what: 'The Google Maps search', bucket: 'maps_discovery', row: 'place', maxRows: limit, waitMs: setting('APIFY_MAPS_WAIT_MS', 300_000),
  }, control);

  const found = await search(term, { city: place.city, ...(place.country === 'US' && place.state ? { state: place.state } : {}), countryCode: place.country.toLowerCase() });
  if (found.rows.length) return found;
  // The provider may not know the borders of a small town. The words still find it.
  const byWords = await search(`${term} in ${place.label}`, {});
  return { ...byWords, costUsd: found.costUsd + byWords.costUsd };
}

/** Reads Google reviews of known places, a fixed number for each. */
export function runGoogleReviews(
  placeIds: string[],
  options: ApifyControl & { maxReviews: number; sort: 'lowestRanking' | 'newest'; /** Only reviews written after this date. */ since?: string },
): Promise<ApifyRows> {
  const { maxReviews, sort, since } = options;
  return runActor({
    actorId: process.env.APIFY_GOOGLE_REVIEWS_ACTOR_ID?.trim() || 'compass/google-maps-reviews-scraper',
    input: { placeIds, maxReviews, reviewsSort: sort, reviewsOrigin: 'google', personalData: false, language: 'en', ...(since ? { reviewsStartDate: since } : {}) },
    // New businesses come first, so what re-checks may spend is capped on its own.
    what: 'Reading Google reviews', bucket: sort === 'newest' ? 'review_monitoring' : 'lead_reviews', row: 'review', maxRows: placeIds.length * maxReviews, waitMs: 180_000,
  }, options);
}
