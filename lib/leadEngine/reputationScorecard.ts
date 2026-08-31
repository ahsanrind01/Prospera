import { CohortBenchmark, EnrichmentOutput, PublicReviewSnippet, ReputationScorecard } from '../../src/types';
import { PlaceVerification } from '../signals/types';
import { reviewsNeededForTarget } from '../signals/reviewSignals';

/**
 * Reviews-mode reputation scorecard. Pure, deterministic, no LLM and no network.
 *
 * It reuses verified Places figures when present (authoritative over the Apify
 * directory estimate), otherwise the existing `reviewIntelligence`, plus the run
 * cohort benchmark and — where available — the lead's public review snippets.
 * Every field whose inputs are unavailable is `null` (or 0 for the two counts
 * that are typed non-nullable); nothing is ever estimated or invented.
 *
 * COMPLIANCE — non-negotiable, and it protects our clients from penalties:
 *
 *   1. Never build or propose review gating. Selectively routing only satisfied
 *      customers to Google violates Google's review policies. The product asks
 *      ALL customers; it may route the private feedback channel, never suppress
 *      public reviews.
 *   2. Never generate, draft, or solicit fake or incentivised reviews.
 *      Incentivised reviews violate Google's policy and, in the US, FTC rules.
 *   3. The system never writes a review. It only drafts owner responses to
 *      existing reviews, and those go through human approval.
 *
 * The scorecard therefore only ever measures reputation and quantifies how many
 * genuine 5-star reviews would be needed to reach a target — it never models
 * gating, incentives, or fabricated reviews.
 */

/** The three review-compliance rules, injected verbatim into the Decider's system instruction in `reviews` mode. */
export const REVIEWS_OFFER_COMPLIANCE = [
  'REVIEWS MODE COMPLIANCE — these rules are absolute and override any persuasive angle:',
  '1. Never build or propose review gating. Selectively routing only satisfied customers to Google violates Google\'s review policies. The offer asks ALL customers for feedback; it may route the private feedback channel, but must never suppress or discourage public reviews.',
  '2. Never generate, draft, or solicit fake or incentivised reviews. Incentivised reviews violate Google\'s policy and, in the US, FTC rules. Do not propose discounts, gifts, or any consideration in exchange for reviews.',
  '3. The system never writes a review. It only drafts owner responses to existing reviews, and those always go through human approval. Pitch response drafting and volume of genuine review requests — never review creation.',
].join('\n');

export interface ReputationScorecardInput {
  enrichment: EnrichmentOutput;
  place: PlaceVerification | null;
  cohort: CohortBenchmark;
  reviewSnippets?: PublicReviewSnippet[];
  /** Explicit override; otherwise derived from the newest review snippet. */
  daysSinceLastReview?: number | null;
}

/** Verified Places rating preferred; else the reviewIntelligence estimate; else null. */
function resolveRating(input: ReputationScorecardInput): number | null {
  if (input.place?.rating !== null && input.place?.rating !== undefined) return input.place.rating;
  return input.enrichment.reviewIntelligence?.rating ?? null;
}

/** Verified Places count preferred; else the reviewIntelligence estimate; else 0. */
function resolveReviewCount(input: ReputationScorecardInput): number {
  if (typeof input.place?.userRatingCount === 'number') return input.place.userRatingCount;
  return input.enrichment.reviewIntelligence?.reviewCount ?? 0;
}

function ratedSnippetsNewestFirst(snippets: PublicReviewSnippet[]): PublicReviewSnippet[] {
  return [...snippets]
    .filter((snippet) => snippet.publishedAt && !Number.isNaN(Date.parse(snippet.publishedAt)))
    .sort((a, b) => Date.parse(b.publishedAt as string) - Date.parse(a.publishedAt as string));
}

function deriveDaysSinceLastReview(input: ReputationScorecardInput): number | null {
  if (input.daysSinceLastReview !== undefined && input.daysSinceLastReview !== null) return input.daysSinceLastReview;
  const newest = ratedSnippetsNewestFirst(input.reviewSnippets || [])[0]?.publishedAt;
  if (!newest) return null;
  return Math.floor((Date.now() - Date.parse(newest)) / 86400000);
}

export function buildReputationScorecard(input: ReputationScorecardInput): ReputationScorecard {
  const rating = resolveRating(input);
  const reviewCount = resolveReviewCount(input);
  const cohort = input.cohort;
  const reviewIntel = input.enrichment.reviewIntelligence;
  const snippets = input.reviewSnippets || [];

  // Gaps to the cohort — null when either side is unknown.
  const ratingGapToCohort = rating !== null && cohort.medianRating !== null
    ? Math.round((rating - cohort.medianRating) * 100) / 100
    : null;
  const reviewCountGapToCohort = cohort.medianReviewCount !== null
    ? reviewCount - cohort.medianReviewCount
    : null;

  // Genuine 5-star reviews needed to hit each target (null once already at/above).
  const reviewsNeededFor40 = rating !== null ? reviewsNeededForTarget(reviewCount, rating, 4.0) : null;
  const reviewsNeededFor45 = rating !== null ? reviewsNeededForTarget(reviewCount, rating, 4.5) : null;
  const reviewsNeededToMatchCohort = rating !== null && cohort.topThreeMedianRating !== null
    ? reviewsNeededForTarget(reviewCount, rating, cohort.topThreeMedianRating)
    : null;

  // Unanswered negatives and owner-response coverage: prefer counting from the
  // actual snippets, fall back to the reviewIntelligence roll-up.
  let unansweredNegativeCount: number;
  let ownerResponseCoverage: number | null;
  if (snippets.length > 0) {
    unansweredNegativeCount = snippets.filter((snippet) => typeof snippet.rating === 'number' && snippet.rating <= 3 && !(snippet.ownerResponse && snippet.ownerResponse.trim())).length;
    const answered = snippets.filter((snippet) => Boolean(snippet.ownerResponse && snippet.ownerResponse.trim())).length;
    ownerResponseCoverage = Math.round((answered / snippets.length) * 100) / 100;
  } else {
    unansweredNegativeCount = reviewIntel?.unansweredNegativeReviewCount ?? 0;
    ownerResponseCoverage = reviewIntel?.ownerResponseCoverage ?? null;
  }

  const daysSinceLastReview = deriveDaysSinceLastReview(input);

  // recentTrendDelta = avg(last 5 ratings) − overall avg. Needs ≥5 rated
  // snippets and a known overall rating; otherwise unavailable → null.
  const recentRatings = ratedSnippetsNewestFirst(snippets)
    .map((snippet) => snippet.rating)
    .filter((value): value is number => typeof value === 'number' && Number.isFinite(value))
    .slice(0, 5);
  let recentTrendDelta: number | null = null;
  if (rating !== null && recentRatings.length >= 5) {
    const last5Avg = recentRatings.reduce((sum, value) => sum + value, 0) / recentRatings.length;
    recentTrendDelta = Math.round((last5Avg - rating) * 100) / 100;
  }
  const crisisFlag = recentTrendDelta !== null && recentTrendDelta <= -0.5;

  return {
    rating,
    reviewCount,
    benchmark: cohort,
    ratingGapToCohort,
    reviewCountGapToCohort,
    reviewsNeededFor40,
    reviewsNeededFor45,
    reviewsNeededToMatchCohort,
    unansweredNegativeCount,
    ownerResponseCoverage,
    daysSinceLastReview,
    recentTrendDelta,
    crisisFlag,
    generatedAt: new Date().toISOString(),
  };
}
