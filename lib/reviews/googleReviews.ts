import { createHash } from 'node:crypto';
import type { PublicReviewSnippet, RawLeadData } from '../../src/types';
import { runGoogleReviews } from '../budget/apifyClient';

/**
 * Buys Google reviews for a few businesses at once.
 *
 * A new business gets its lowest rated reviews: if a customer wrote that nobody
 * answers, it is there, and ten reviews cost less than one cent. A business
 * that is checked again gets the ones that came since then. Each row also
 * carries the current rating, review count and "closed" mark, so the lead gets
 * those as well.
 */
export type ReviewSample = 'lowest' | 'newest';

const REVIEWS_EACH: Record<ReviewSample, number> = { lowest: 10, newest: 10 };
const KEEP = 100;
/** The only place ids that the provider accepts. */
const PLACE_ID = /^(?:ChIJ|GhIJ)[\w-]{23}$/;

const words = (value: unknown) => (typeof value === 'string' ? value.trim() : '');
const reviewKey = (review: PublicReviewSnippet) => review.reviewId
  || createHash('sha256').update(`${review.rating || ''}|${review.text.trim().toLowerCase()}`).digest('hex').slice(0, 32);

/** One row of the provider, or null when the customer left stars without words. */
export function readReview(row: Record<string, unknown>, collectedAt = new Date().toISOString()): PublicReviewSnippet | null {
  const text = words(row.text) || words(row.textTranslated);
  if (!text) return null;
  const stars = Number(row.stars);
  return {
    text: text.slice(0, 2000),
    reviewId: words(row.reviewId) || null,
    rating: stars >= 1 && stars <= 5 ? stars : undefined,
    // The other date field is a phrase like "a year ago", which is wrong a month later.
    publishedAt: words(row.publishedAtDate) || null,
    ownerResponse: words(row.responseFromOwnerText) || null,
    collectedAt,
    sourceUrl: words(row.reviewUrl) || words(row.url) || null,
    source: 'apify_google_maps',
  };
}

function applyPlace(lead: RawLeadData, row: Record<string, unknown>): void {
  if (Number(row.totalScore) > 0) lead.rating = Number(row.totalScore);
  if (Number(row.reviewsCount) > 0) lead.userRatingsTotal = Number(row.reviewsCount);
  if (row.permanentlyClosed === true) lead.businessStatus = 'CLOSED_PERMANENTLY';
  else if (row.temporarilyClosed === true) lead.businessStatus = 'CLOSED_TEMPORARILY';
  else if (row.permanentlyClosed === false && row.temporarilyClosed === false) lead.businessStatus = 'OPERATIONAL';
}

/** With a rating of 5.0 there is no bad review among the first 60: one alone would pull the average under 4.95. */
const hasOnlyTopReviews = (lead: RawLeadData) => (lead.rating || 0) >= 4.95 && (lead.userRatingsTotal || 0) < 60;

/** Adds the reviews to the leads themselves. Returns how many reviews are new, and what they cost. */
export async function addGoogleReviews(
  leads: RawLeadData[],
  sample: ReviewSample,
  options: { since?: string; shouldCancel?: () => Promise<boolean>; onProgress?: (message: string, data?: Record<string, unknown>) => void } = {},
): Promise<{ added: number; costUsd: number }> {
  const byPlace = new Map(leads
    .filter((lead) => PLACE_ID.test(lead.placeId || '') && lead.userRatingsTotal !== 0 && !(sample === 'lowest' && hasOnlyTopReviews(lead)))
    .map((lead) => [lead.placeId, lead]));
  if (!byPlace.size) return { added: 0, costUsd: 0 };

  const { rows, costUsd } = await runGoogleReviews([...byPlace.keys()], {
    ...options, maxReviews: REVIEWS_EACH[sample], sort: sample === 'lowest' ? 'lowestRanking' : 'newest',
  });
  const lastCheckedAt = new Date().toISOString();
  for (const lead of byPlace.values()) lead.reviewMonitoring = { sample, lastCheckedAt, newReviews: 0 };
  let added = 0;
  for (const row of rows) {
    const lead = byPlace.get(words(row.inputPlaceId)) || byPlace.get(words(row.placeId));
    if (!lead) continue;
    applyPlace(lead, row);
    const review = readReview(row, lastCheckedAt);
    const known = lead.publicReviewSnippets || [];
    if (!review || known.some((other) => reviewKey(other) === reviewKey(review))) continue;
    lead.publicReviewSnippets = [review, ...known].slice(0, KEEP);
    lead.reviewMonitoring!.newReviews++;
    added++;
  }
  return { added, costUsd };
}
