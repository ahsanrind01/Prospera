import { createHash } from 'node:crypto';
import { findComplaints } from '../../server/services/reviews/complaintPatterns';
import { canSolveTheme } from '../signals/reviewSignals';
import type { PublicReviewSnippet, RawLeadData } from '../../src/types';
import { runGoogleReviews, type ApifyControl } from '../budget/apifyClient';
import { askSerpApi, rowsOf, serpApiKey, textOf, type Row } from '../search/serpApi';

/**
 * Gets Google reviews for a few businesses at once.
 *
 * A new business gets its lowest rated reviews: if a customer wrote that nobody
 * answers, it is there, and ten reviews cost less than one cent. A business
 * that is checked again gets the ones that came since then. Each row also
 * carries the current rating, review count and "closed" mark, so the lead gets
 * those as well.
 *
 * Apify goes first. SerpAPI needs one of its 250 free searches for each
 * business, so it reads new businesses only when Apify cannot.
 */
export type ReviewSample = 'lowest' | 'newest';

const REVIEWS_EACH: Record<ReviewSample, number> = { lowest: 10, newest: 10 };
const KEEP = 100;
/** The only place ids that the provider accepts. */
const PLACE_ID = /^(?:ChIJ|GhIJ)[\w-]{23}$/;

/** The start of the text without signs. The two providers cut and mark a text in different ways. */
const textKey = (review: PublicReviewSnippet) => createHash('sha256').update(review.text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '').slice(0, 80)).digest('hex');
const isSame = (a: PublicReviewSnippet, b: PublicReviewSnippet) => Boolean(a.reviewId && a.reviewId === b.reviewId) || textKey(a) === textKey(b);
const starsOf = (value: unknown) => (Number(value) >= 1 && Number(value) <= 5 ? Number(value) : undefined);

/** One row of Apify, or null when the customer left stars without words. */
export function readReview(row: Row, collectedAt = new Date().toISOString()): PublicReviewSnippet | null {
  const text = textOf(row.text) || textOf(row.textTranslated);
  if (!text) return null;
  return {
    text: text.slice(0, 2000),
    reviewId: textOf(row.reviewId) || null,
    rating: starsOf(row.stars),
    // The other date field is a phrase like "a year ago", which is wrong a month later.
    publishedAt: textOf(row.publishedAtDate) || null,
    ownerResponse: textOf(row.responseFromOwnerText) || null,
    collectedAt,
    sourceUrl: textOf(row.reviewUrl) || textOf(row.url) || null,
    source: 'apify_google_maps',
  };
}

/** One row of SerpAPI. Google also shows reviews of other sites there, and we only speak about Google reviews. */
export function readSerpApiReview(row: Row, collectedAt = new Date().toISOString()): PublicReviewSnippet | null {
  const inner = (value: unknown) => (value && typeof value === 'object' ? value as Row : {});
  const text = textOf(inner(row.extracted_snippet).original) || textOf(row.snippet);
  if (!text || !/^(?:google)?$/i.test(textOf(row.source))) return null;
  return {
    text: text.slice(0, 2000),
    reviewId: textOf(row.review_id) || null,
    rating: starsOf(row.rating),
    publishedAt: textOf(row.iso_date) || null,
    ownerResponse: textOf(inner(row.response).snippet) || null,
    collectedAt,
    sourceUrl: textOf(row.link) || null,
    source: 'serpapi_google_maps',
  };
}

/** Adds the reviews that the lead does not have yet. Returns how many. */
function keepNew(lead: RawLeadData, reviews: Array<PublicReviewSnippet | null>): number {
  let added = 0;
  for (const review of reviews) {
    const known = lead.publicReviewSnippets || [];
    if (!review || known.some((other) => isSame(other, review))) continue;
    lead.publicReviewSnippets = [review, ...known].slice(0, KEEP);
    added++;
  }
  if (lead.reviewMonitoring) lead.reviewMonitoring.newReviews += added;
  return added;
}

function applyPlace(lead: RawLeadData, row: Row): void {
  if (Number(row.totalScore) > 0) lead.rating = Number(row.totalScore);
  if (Number(row.reviewsCount) > 0) lead.userRatingsTotal = Number(row.reviewsCount);
  if (row.permanentlyClosed === true) lead.businessStatus = 'CLOSED_PERMANENTLY';
  else if (row.temporarilyClosed === true) lead.businessStatus = 'CLOSED_TEMPORARILY';
  else if (row.permanentlyClosed === false && row.temporarilyClosed === false) lead.businessStatus = 'OPERATIONAL';
}

/** With a rating of 5.0 there is no bad review among the first 60: one alone would pull the average under 4.95. */
const hasOnlyTopReviews = (lead: RawLeadData) => (lead.rating || 0) >= 4.95 && (lead.userRatingsTotal || 0) < 60;

type Control = Pick<ApifyControl, 'shouldCancel' | 'onProgress'>;

/** One business after the other, the lowest rated reviews of each. */
async function readOneByOne(leads: RawLeadData[], { shouldCancel }: Control): Promise<{ added: number; read: number; problem: string | null }> {
  let [added, read] = [0, 0];
  let problem: string | null = null;
  for (const lead of leads) {
    if (await shouldCancel?.()) break;
    const answer = await askSerpApi('google_maps_reviews', { place_id: lead.placeId, sort_by: 'ratingLow', hl: 'en' });
    if (answer.status !== 'completed') {
      problem = answer.reason;
      if (answer.status === 'skipped') break;
      continue;
    }
    const lastCheckedAt = new Date().toISOString();
    const place = answer.value?.place_info;
    applyPlace(lead, { totalScore: place?.rating, reviewsCount: place?.reviews });
    lead.reviewMonitoring = { sample: 'lowest', lastCheckedAt, newReviews: 0 };
    added += keepNew(lead, rowsOf(answer.value?.reviews).map((row) => readSerpApiReview(row, lastCheckedAt)));
    read++;
  }
  return { added, read, problem };
}

/** Adds the reviews to the leads themselves. Returns how many reviews are new, and what they cost. */
export async function addGoogleReviews(
  leads: RawLeadData[],
  sample: ReviewSample,
  options: Control & { since?: string } = {},
): Promise<{ added: number; costUsd: number }> {
  const byPlace = new Map(leads
    .filter((lead) => PLACE_ID.test(lead.placeId || '') && lead.userRatingsTotal !== 0 && !(sample === 'lowest' && hasOnlyTopReviews(lead)))
    .map((lead) => [lead.placeId, lead]));
  if (!byPlace.size) return { added: 0, costUsd: 0 };

  let answer: Awaited<ReturnType<typeof runGoogleReviews>>;
  try {
    answer = await runGoogleReviews([...byPlace.keys()], { ...options, maxReviews: REVIEWS_EACH[sample], sort: sample === 'lowest' ? 'lowestRanking' : 'newest' });
  } catch (error: any) {
    if (sample === 'newest' || !serpApiKey() || await options.shouldCancel?.()) throw error;
    options.onProgress?.(`${error?.message || error}. SerpAPI reads the reviews now, one business at a time.`);
    const { added, read, problem } = await readOneByOne([...byPlace.values()], options);
    if (problem) throw new Error(`${error?.message || error}. SerpAPI read ${read} of ${byPlace.size} businesses: ${problem}`);
    return { added, costUsd: 0 };
  }
  const lastCheckedAt = new Date().toISOString();
  for (const lead of byPlace.values()) lead.reviewMonitoring = { sample, lastCheckedAt, newReviews: 0 };
  let added = 0;
  for (const row of answer.rows) {
    const lead = byPlace.get(textOf(row.inputPlaceId)) || byPlace.get(textOf(row.placeId));
    if (!lead) continue;
    applyPlace(lead, row);
    added += keepNew(lead, [readReview(row, lastCheckedAt)]);
  }
  return { added, costUsd: answer.costUsd };
}

const showsOurProblem = (review: PublicReviewSnippet) => findComplaints(review.text, review.rating).some((complaint) => canSolveTheme(complaint.theme));

/**
 * A busy business can have fifty bad reviews, and we read the ten worst. If all
 * ten are bad and none shows a problem that we solve, one more search goes
 * through all its reviews for the word "call", the lowest rated first: Google
 * takes one word, and calls are what people complain about most. Returns the
 * businesses where that brought something. It is an extra, so the first failure
 * ends it.
 */
export async function lookDeeper(leads: RawLeadData[], { shouldCancel }: Control = {}): Promise<{ asked: number; found: RawLeadData[]; problem: string | null }> {
  const found: RawLeadData[] = [];
  let asked = 0;
  for (const lead of leads) {
    const read = lead.publicReviewSnippets || [];
    const moreAreBad = read.length > 0 && (lead.userRatingsTotal || 0) > read.length && read.every((review) => (review.rating ?? 5) <= 3);
    if (!moreAreBad || !PLACE_ID.test(lead.placeId || '') || read.some(showsOurProblem)) continue;
    if (await shouldCancel?.()) break;
    const answer = await askSerpApi('google_maps_reviews', { place_id: lead.placeId, query: 'call', sort_by: 'ratingLow', num: '20', hl: 'en' });
    if (answer.status !== 'completed') return { asked, found, problem: answer.reason };
    asked++;
    const reviews = rowsOf(answer.value?.reviews).map((row) => readSerpApiReview(row))
      .filter((review) => review && ((review.rating ?? 5) <= 3 || showsOurProblem(review)));
    if (keepNew(lead, reviews) && lead.publicReviewSnippets!.some(showsOurProblem)) found.push(lead);
  }
  return { asked, found, problem: null };
}
