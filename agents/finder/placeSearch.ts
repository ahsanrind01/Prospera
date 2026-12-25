import { runGoogleMapsSearch } from '../../lib/budget/apifyClient';
import type { SearchPlace } from '../../lib/leadEngine/place';
import { askSerpApi, canSearchForNewBusinesses, KEPT_FOR_LEADS_REASON, rowsOf, serpApiKey, textOf, type Row } from '../../lib/search/serpApi';
import type { LeadSourceObservation, RawLeadData } from '../../src/types';
import { exampleBusinesses } from './examples';
import { fromApify, fromSerpApi } from './placeMapping';

export interface PlaceSearch {
  /** The words to search: "plumber". */
  term: string;
  place: SearchPlace;
  /** What the user asked for, when `term` is another word for it. */
  category?: string;
  limit?: number;
  shouldCancel?: () => Promise<boolean>;
  onProgress?: (message: string, data?: Record<string, unknown>) => void;
}

export interface PlaceSearchResult {
  businesses: RawLeadData[];
  source: 'serpapi' | 'apify' | 'examples' | null;
  costUsd: number;
  /** False when the source stopped before the end. */
  complete: boolean;
  /** Why a source could not be used, for the run log. */
  problems: string[];
}

const PAGE = 20;
/** After page six Google repeats itself, says SerpAPI. */
const MAX_PLACES = 120;

async function readPages(words: string, limit: number, shouldCancel?: () => Promise<boolean>): Promise<{ rows: Row[]; searchId: string | null; problem: string | null }> {
  const rows: Row[] = [];
  let searchId: string | null = null;
  let mapArea: string | null = null;
  for (let start = 0; start < Math.min(limit, MAX_PLACES); start += PAGE) {
    if (await shouldCancel?.()) return { rows, searchId, problem: 'the search was cancelled' };
    if (!canSearchForNewBusinesses()) return { rows, searchId, problem: KEPT_FOR_LEADS_REASON };
    const page = await askSerpApi('google_maps', { type: 'search', q: words, hl: 'en', start: String(start), ...(mapArea ? { ll: mapArea } : {}) });
    if (page.status !== 'completed') return { rows, searchId, problem: page.reason };
    const found = rowsOf(page.value?.local_results);
    rows.push(...found);
    searchId ||= textOf(page.value?.search_metadata?.id) || null;
    const next = textOf(page.value?.serpapi_pagination?.next);
    if (!next || found.length < PAGE) break;
    // The next page has to look at the same part of the map.
    mapArea = URL.canParse(next) ? new URL(next).searchParams.get('ll') : null;
  }
  return { rows, searchId, problem: null };
}

/**
 * Finds businesses on Google Maps. SerpAPI goes first: 20 businesses cost one of
 * 250 free searches a month. Apify is the second source, because its free
 * dollars are the only way to read many reviews, and reviews are the proof.
 */
export async function searchPlaces({ term, place, category = term, limit = 60, shouldCancel, onProgress }: PlaceSearch): Promise<PlaceSearchResult> {
  if (process.env.APIFY_USE_MOCKS === 'true') return { businesses: exampleBusinesses(term, place, category), source: 'examples', costUsd: 0, complete: true, problems: [] };

  const words = `${term} in ${place.label}`;
  const problems: string[] = [];
  const mapped = (rows: Row[], map: typeof fromApify, observation: Omit<LeadSourceObservation, 'sourceKind'>) => rows
    .map((row) => map(row, { term, place, category, observation: { sourceKind: 'google_maps', ...observation } }))
    .filter((raw): raw is RawLeadData => raw !== null)
    .slice(0, limit);

  if (serpApiKey()) {
    onProgress?.(`Searching Google Maps for "${words}".`);
    const { rows, searchId, problem } = await readPages(words, limit, shouldCancel);
    if (problem) problems.push(`SerpAPI: ${problem}`);
    // An answer without businesses is an answer. Paying another source for it changes nothing.
    if (rows.length || !problem) {
      return { businesses: mapped(rows, fromSerpApi, { provider: 'serpapi', runId: searchId, observedAt: new Date().toISOString() }), source: 'serpapi', costUsd: 0, complete: !problem, problems };
    }
  } else problems.push('SERPAPI_KEY is not set');

  try {
    onProgress?.(`Searching Google Maps for "${words}". This takes one to three minutes.`);
    const { rows, costUsd, complete, runId, datasetId, readAt } = await runGoogleMapsSearch(term, place, limit, { shouldCancel, onProgress });
    return { businesses: mapped(rows, fromApify, { provider: 'apify', runId, datasetId, observedAt: readAt }), source: 'apify', costUsd, complete, problems };
  } catch (error: any) {
    problems.push(error?.message || String(error));
    return { businesses: [], source: null, costUsd: 0, complete: false, problems };
  }
}
