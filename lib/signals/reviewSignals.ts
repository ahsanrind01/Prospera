import { CohortBenchmark, EnrichmentOutput, HarvestedSignal, PublicReviewSnippet } from '../../src/types';
import { PlaceVerification } from './types';

/**
 * Stage 0 — free. Powers `reviews` mode. Consumes the existing
 * `enrichment.reviewIntelligence`, verified Places figures (preferred over
 * directory estimates), the run cohort benchmark, and — where available — the
 * lead's public review snippets and temporal review-count history.
 */

/** Five-star reviews needed to reach target average. Returns null if already at/above target. */
export function reviewsNeededForTarget(count: number, avg: number, target: number): number | null {
  if (avg >= target) return null;
  if (count <= 0) return null;
  // Subtract a tiny epsilon so exact decimal cases such as 60 × (4.0 − 3.9)
  // do not become 6.000000000000005 under IEEE-754 and round up incorrectly.
  return Math.ceil((count * (target - avg)) / (5 - target) - 1e-9);
}

export interface ReviewSignalInput {
  enrichment: EnrichmentOutput;
  place: PlaceVerification | null;
  cohort: CohortBenchmark;
  reviewSnippets?: PublicReviewSnippet[];
  /** Chronological review-count history; the last two entries drive velocity. */
  temporalReviewCounts?: number[];
  /** Explicit override; otherwise derived from the newest review snippet. */
  daysSinceLastReview?: number | null;
  sourceUrl?: string | null;
}

function resolveRating(input: ReviewSignalInput): number | null {
  if (input.place?.rating !== null && input.place?.rating !== undefined) return input.place.rating;
  return input.enrichment.reviewIntelligence?.rating ?? null;
}

function resolveReviewCount(input: ReviewSignalInput): number {
  if (typeof input.place?.userRatingCount === 'number') return input.place.userRatingCount;
  return input.enrichment.reviewIntelligence?.reviewCount ?? 0;
}

function sortedSnippetsNewestFirst(snippets: PublicReviewSnippet[]): PublicReviewSnippet[] {
  return [...snippets]
    .filter((snippet) => snippet.publishedAt && !Number.isNaN(Date.parse(snippet.publishedAt)))
    .sort((a, b) => Date.parse(b.publishedAt as string) - Date.parse(a.publishedAt as string));
}

function deriveDaysSinceLastReview(input: ReviewSignalInput): number | null {
  if (input.daysSinceLastReview !== undefined && input.daysSinceLastReview !== null) return input.daysSinceLastReview;
  const sorted = sortedSnippetsNewestFirst(input.reviewSnippets || []);
  const newest = sorted[0]?.publishedAt;
  if (!newest) return null;
  return Math.floor((Date.now() - Date.parse(newest)) / 86400000);
}

export function detectReviewSignals(input: ReviewSignalInput): HarvestedSignal[] {
  const observedAt = new Date().toISOString();
  const signals: HarvestedSignal[] = [];
  const sourceUrl = input.sourceUrl ?? null;
  const rating = resolveRating(input);
  const reviewCount = resolveReviewCount(input);
  const reviewIntel = input.enrichment.reviewIntelligence;

  // recent_negative_trend — most urgent. avg(last 5) − overallAvg ≤ −0.5.
  const recentRatings = sortedSnippetsNewestFirst(input.reviewSnippets || [])
    .map((snippet) => snippet.rating)
    .filter((value): value is number => typeof value === 'number' && Number.isFinite(value))
    .slice(0, 5);
  if (rating !== null && recentRatings.length >= 5) {
    const last5Avg = recentRatings.reduce((sum, value) => sum + value, 0) / recentRatings.length;
    const delta = last5Avg - rating;
    if (delta <= -0.5) {
      signals.push({ kind: 'pain', type: 'recent_negative_trend', strength: 'strong', weight: 40, detail: `Recent reviews are trending sharply down: last-5 average ${last5Avg.toFixed(2)} vs overall ${rating.toFixed(2)}.`, value: { last5Avg: Math.round(last5Avg * 100) / 100, overallAvg: rating, delta: Math.round(delta * 100) / 100, crisis: true }, source: 'apify_maps', sourceUrl, observedAt, corroborated: false });
    }
  }

  // unanswered_negative_reviews
  const unansweredNegative = reviewIntel?.unansweredNegativeReviewCount ?? 0;
  if (unansweredNegative >= 3) {
    signals.push({ kind: 'pain', type: 'unanswered_negative_reviews', strength: 'strong', weight: 30, detail: `${unansweredNegative} negative reviews have no owner response.`, value: { unansweredNegativeReviewCount: unansweredNegative }, source: 'apify_maps', sourceUrl, observedAt, corroborated: false });
  }

  // unanswered_phone is a customer-reported missed-call problem, not an
  // owner-response problem. Keep it as a distinct gate-driving signal.
  const unansweredPhone = reviewIntel?.themes?.find((theme) => theme.theme === 'unanswered_phone')?.count ?? 0;
  if (unansweredPhone > 0) {
    signals.push({ kind: 'pain', type: 'unanswered_phone', strength: unansweredPhone >= 3 ? 'strong' : 'medium', weight: unansweredPhone >= 3 ? 35 : 25, detail: `${unansweredPhone} public review${unansweredPhone === 1 ? '' : 's'} mention unanswered calls, voicemail, or difficulty reaching the business.`, value: { unansweredPhoneReviewCount: unansweredPhone }, source: 'apify_maps', sourceUrl, observedAt, corroborated: false });
  }

  // rating_below_threshold
  if (rating !== null && rating < 4.0 && reviewCount >= 10) {
    signals.push({ kind: 'pain', type: 'rating_below_threshold', strength: 'strong', weight: 30, detail: `Public rating ${rating.toFixed(2)} across ${reviewCount} reviews is below 4.0.`, value: { rating, reviewCount }, source: input.place ? 'places_api' : 'apify_maps', sourceUrl, observedAt, corroborated: false });
  }

  // low_review_volume_vs_cohort
  if (input.cohort.available && typeof input.cohort.medianReviewCount === 'number' && input.cohort.medianReviewCount > 0 && reviewCount < 0.4 * input.cohort.medianReviewCount) {
    signals.push({ kind: 'pain', type: 'low_review_volume_vs_cohort', strength: 'medium', weight: 25, detail: `Only ${reviewCount} reviews vs cohort median ${input.cohort.medianReviewCount}.`, value: { reviewCount, medianReviewCount: input.cohort.medianReviewCount }, source: 'cohort', sourceUrl, observedAt, corroborated: false });
  }

  // stalled_review_velocity
  const daysSinceLastReview = deriveDaysSinceLastReview(input);
  if (daysSinceLastReview !== null && daysSinceLastReview >= 90 && reviewCount >= 20) {
    signals.push({ kind: 'pain', type: 'stalled_review_velocity', strength: 'medium', weight: 20, detail: `No new review in ${daysSinceLastReview} days despite ${reviewCount} total reviews.`, value: { daysSinceLastReview, reviewCount }, source: 'apify_maps', sourceUrl, observedAt, corroborated: false });
  }

  // review_velocity_positive (money) — count rose over the last two snapshots.
  const counts = (input.temporalReviewCounts || []).filter((n) => typeof n === 'number' && Number.isFinite(n));
  if (counts.length >= 2 && counts[counts.length - 1] > counts[counts.length - 2]) {
    signals.push({ kind: 'money', type: 'review_velocity_positive', strength: 'weak', weight: 15, detail: `Review count rose from ${counts[counts.length - 2]} to ${counts[counts.length - 1]} between snapshots.`, value: { previous: counts[counts.length - 2], current: counts[counts.length - 1] }, source: 'apify_maps', sourceUrl, observedAt, corroborated: false });
  }

  return signals;
}
