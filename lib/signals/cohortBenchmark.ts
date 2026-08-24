import { CohortBenchmark, RawLeadData } from '../../src/types';

/**
 * Stage 0 — free. Builds a competitive benchmark from the run's own scraped
 * candidate pool at zero marginal cost. Ratings/review counts come from the
 * directory (Apify) estimates already present on every candidate; the benchmark
 * is a relative comparison within one run, so using consistent directory
 * estimates across the cohort is internally valid. Per-lead figures are later
 * overridden by verified Places data, but the cohort is never re-estimated.
 *
 * Requires cohortSize ≥ 5 or returns `{ available: false }`. Never fabricates.
 */

function normalize(value: string | undefined | null): string {
  return (value || '').trim().toLowerCase();
}

function median(values: number[]): number | null {
  const nums = values.filter((n) => typeof n === 'number' && Number.isFinite(n)).sort((a, b) => a - b);
  if (nums.length === 0) return null;
  const mid = Math.floor(nums.length / 2);
  return nums.length % 2 !== 0 ? nums[mid] : (nums[mid - 1] + nums[mid]) / 2;
}

function roundRating(value: number | null): number | null {
  return value === null ? null : Math.round(value * 100) / 100;
}

function roundCount(value: number | null): number | null {
  return value === null ? null : Math.round(value);
}

const MIN_COHORT_SIZE = 5;

export function buildCohortBenchmark(candidates: RawLeadData[], category: string, city: string): CohortBenchmark {
  const categoryLabel = category || 'unknown';
  const cityLabel = city || 'unknown';
  const pool = Array.isArray(candidates) ? candidates : [];

  // The run pool is already category+city scoped; the cohort is every candidate
  // that carries a usable directory review count (needed for the count medians
  // and the top-three-by-volume ranking).
  const cohort = pool.filter((candidate) => typeof candidate.userRatingsTotal === 'number' && Number.isFinite(candidate.userRatingsTotal));

  if (cohort.length < MIN_COHORT_SIZE) {
    return {
      available: false,
      category: categoryLabel,
      city: cityLabel,
      cohortSize: cohort.length,
      medianRating: null,
      medianReviewCount: null,
      topThreeMedianRating: null,
      topThreeMedianReviewCount: null,
    };
  }

  const ratings = cohort.map((candidate) => candidate.rating).filter((rating): rating is number => typeof rating === 'number' && Number.isFinite(rating));
  const reviewCounts = cohort.map((candidate) => candidate.userRatingsTotal as number);

  const topThree = [...cohort]
    .sort((a, b) => (b.userRatingsTotal as number) - (a.userRatingsTotal as number))
    .slice(0, 3);
  const topThreeRatings = topThree.map((candidate) => candidate.rating).filter((rating): rating is number => typeof rating === 'number' && Number.isFinite(rating));
  const topThreeReviewCounts = topThree.map((candidate) => candidate.userRatingsTotal as number);

  return {
    available: true,
    category: categoryLabel,
    city: cityLabel,
    cohortSize: cohort.length,
    medianRating: roundRating(median(ratings)),
    medianReviewCount: roundCount(median(reviewCounts)),
    topThreeMedianRating: roundRating(median(topThreeRatings)),
    topThreeMedianReviewCount: roundCount(median(topThreeReviewCounts)),
  };
}
