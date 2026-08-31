import { CohortBenchmark, EnrichmentOutput, HarvestedSignal, PublicReviewSnippet } from '../../src/types';
import { PlaceVerification } from './types';
import { hasActionableDirectionalReviewEvidence, hasSufficientReviewEvidence } from '../../server/services/reviews/reviewIntelligence';
import { ageDaysFromTimestamp, freshnessForAgeDays } from './recency';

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
  /** Review count from the free Maps/discovery payload. */
  rawReviewCount?: number | null;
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
  if (typeof input.rawReviewCount === 'number') return input.rawReviewCount;
  return input.enrichment.reviewIntelligence?.reviewCount ?? 0;
}

function sortedSnippetsNewestFirst(snippets: PublicReviewSnippet[]): PublicReviewSnippet[] {
  const timestamp = (value?: string | null): number | null => {
    if (!value) return null;
    const normalized = value.trim().replace(/^(edited|updated)\s+/i, '');
    const absolute = Date.parse(normalized);
    if (Number.isFinite(absolute)) return absolute;
    const relative = normalized.toLowerCase().match(/^(\d+|a|an)\s+(year|month|week|day|hour)s?\s+ago$/);
    if (!relative) return null;
    const amount = relative[1] === 'a' || relative[1] === 'an' ? 1 : Number(relative[1]);
    const days: Record<string, number> = { year: 365, month: 30, week: 7, day: 1, hour: 1 / 24 };
    return Date.now() - amount * days[relative[2]] * 86400000;
  };
  return [...snippets].sort((a, b) => (timestamp(b.publishedAt) ?? 0) - (timestamp(a.publishedAt) ?? 0));
}

function deriveDaysSinceLastReview(input: ReviewSignalInput): number | null {
  if (input.daysSinceLastReview !== undefined && input.daysSinceLastReview !== null) return input.daysSinceLastReview;
  const sorted = sortedSnippetsNewestFirst(input.reviewSnippets || []);
  const newest = sorted[0]?.publishedAt;
  if (!newest) return null;
  const normalized = newest.trim().replace(/^(edited|updated)\s+/i, '');
  const absolute = Date.parse(normalized);
  if (Number.isFinite(absolute)) return Math.floor((Date.now() - absolute) / 86400000);
  const relative = normalized.toLowerCase().match(/^(\d+|a|an)\s+(year|month|week|day|hour)s?\s+ago$/);
  if (!relative) return null;
  const amount = relative[1] === 'a' || relative[1] === 'an' ? 1 : Number(relative[1]);
  const days: Record<string, number> = { year: 365, month: 30, week: 7, day: 1, hour: 1 / 24 };
  return Math.floor(amount * days[relative[2]]);
}

export function detectReviewSignals(input: ReviewSignalInput): HarvestedSignal[] {
  const observedAt = new Date().toISOString();
  const signals: HarvestedSignal[] = [];
  const sourceUrl = input.sourceUrl ?? null;
  const rating = resolveRating(input);
  const reviewCount = resolveReviewCount(input);
  const reviewIntel = input.enrichment.reviewIntelligence;

  // R7/W9 — recency. Review-derived pain decays with the age of the newest
  // supporting review so a fresh complaint outranks a two-year-old one. Uses a
  // longer grace window because reputation problems persist.
  const daysSinceNewest = deriveDaysSinceLastReview(input);
  const reviewFreshness = freshnessForAgeDays(daysSinceNewest, { graceDays: 120, decayDays: 540 });
  // Freshness for a theme keyed off its newest quote when available.
  const themeFreshness = (quotes?: Array<{ observedAt?: string; rating?: number }>, snippets?: PublicReviewSnippet[]): number => {
    const ages = (snippets || [])
      .map((snippet) => ageDaysFromTimestamp(snippet.publishedAt))
      .filter((value): value is number => value !== null);
    if (ages.length === 0) return reviewFreshness;
    return freshnessForAgeDays(Math.min(...ages), { graceDays: 120, decayDays: 540 });
  };

  // recent_negative_trend — most urgent. avg(last 5) − overallAvg ≤ −0.5.
  const recentRatings = sortedSnippetsNewestFirst(input.reviewSnippets || [])
    .map((snippet) => snippet.rating)
    .filter((value): value is number => typeof value === 'number' && Number.isFinite(value))
    .slice(0, 5);
  if (rating !== null && recentRatings.length >= 5) {
    const last5Avg = recentRatings.reduce((sum, value) => sum + value, 0) / recentRatings.length;
    const delta = last5Avg - rating;
    if (delta <= -0.5) {
      signals.push({ kind: 'pain', type: 'recent_negative_trend', strength: 'strong', weight: 40, detail: `Recent reviews are trending sharply down: last-5 average ${last5Avg.toFixed(2)} vs overall ${rating.toFixed(2)}.`, value: { last5Avg: Math.round(last5Avg * 100) / 100, overallAvg: rating, delta: Math.round(delta * 100) / 100, crisis: true }, source: 'apify_maps', sourceUrl, observedAt, corroborated: false, freshness: reviewFreshness });
    }
  }

  // unanswered_negative_reviews
  const unansweredNegative = reviewIntel?.unansweredNegativeReviewCount ?? 0;
  if (hasSufficientReviewEvidence(reviewIntel) && unansweredNegative >= 3) {
    signals.push({ kind: 'pain', type: 'unanswered_negative_reviews', strength: 'strong', weight: 30, detail: `${unansweredNegative} negative reviews have no owner response.`, value: { unansweredNegativeReviewCount: unansweredNegative }, source: 'apify_maps', sourceUrl, observedAt, corroborated: false, freshness: reviewFreshness });
  }

  // customer_reported_unreachable (first-class signal with quote-level evidence)
  // unanswered_phone preserved as backward-compatible alias.
  const unreachableTheme = reviewIntel?.themes?.find(
    (theme) => theme.theme === 'customer_reported_unreachable' || theme.theme === 'unanswered_phone'
  );
  const unreachableCount = unreachableTheme?.count ?? 0;
  if (hasSufficientReviewEvidence(reviewIntel) && unreachableCount >= 2) {
    const quotes = unreachableTheme?.quotes || [];
    const topQuote = quotes[0]?.quotedText || unreachableTheme?.examples[0] || '';
    signals.push({
      kind: 'pain',
      type: 'customer_reported_unreachable',
      strength: unreachableCount >= 3 ? 'strong' : 'medium',
      weight: unreachableCount >= 3 ? 45 : 30,
      detail: `${unreachableCount} public review${unreachableCount === 1 ? '' : 's'} report unanswered calls, unreturned voicemails, or difficulty reaching the business: "${topQuote.slice(0, 100)}${topQuote.length > 100 ? '...' : ''}"`,
      value: {
        unreachableReviewCount: unreachableCount,
        quotes,
        topQuote,
        reviewId: quotes[0]?.reviewId || null,
        reviewUrl: quotes[0]?.reviewUrl || null,
      },
      source: 'apify_maps',
      sourceUrl: quotes[0]?.reviewUrl || sourceUrl,
      observedAt,
      corroborated: false,
      freshness: themeFreshness(quotes, input.reviewSnippets),
    });
    signals.push({
      kind: 'pain',
      type: 'unanswered_phone',
      strength: unreachableCount >= 3 ? 'strong' : 'medium',
      weight: unreachableCount >= 3 ? 35 : 20,
      detail: `${unreachableCount} public review${unreachableCount === 1 ? '' : 's'} mention unanswered calls, voicemail, or difficulty reaching the business.`,
      value: { unansweredPhoneReviewCount: unreachableCount, quotes },
      source: 'apify_maps',
      sourceUrl,
      observedAt,
      corroborated: false,
      freshness: themeFreshness(quotes, input.reviewSnippets),
    });
  }

  // R6/W3/W7 — Directional capped pain. When review coverage is only
  // directional (not sufficient for a broad conclusion) but there is actionable
  // digital-friction evidence, emit a low-weight, clearly-flagged directional
  // signal instead of nothing. This lets thin-data leads enter nurture rather
  // than vanish, while its small capped weight keeps precision on the gate.
  const sufficient = hasSufficientReviewEvidence(reviewIntel);
  if (!sufficient && hasActionableDirectionalReviewEvidence(reviewIntel)) {
    const directionalThemes = (reviewIntel?.themes || []).filter((theme) =>
      ['booking_friction', 'customer_reported_unreachable', 'unanswered_phone', 'outdated_website', 'customer_service', 'availability'].includes(theme.theme)
    );
    const topTheme = directionalThemes.sort((a, b) => b.count - a.count)[0];
    if (topTheme) {
      const topQuote = topTheme.quotes?.[0]?.quotedText || topTheme.examples?.[0] || '';
      signals.push({
        kind: 'pain',
        type: 'directional_review_pain',
        strength: 'weak',
        // Capped low weight; directional evidence should inform nurture priority,
        // not clear a full pain gate on its own.
        weight: 15,
        detail: `Directional (thin-coverage) review evidence of a "${topTheme.theme.replace(/_/g, ' ')}" problem${topQuote ? `: "${topQuote.slice(0, 90)}${topQuote.length > 90 ? '...' : ''}"` : ''}. Broader review coverage is still recommended before a firm conclusion.`,
        value: { theme: topTheme.theme, count: topTheme.count, coverageStatus: reviewIntel?.coverageStatus, directional: true, capped: true },
        source: 'apify_maps',
        sourceUrl: topTheme.evidenceUrls?.[0] || sourceUrl,
        observedAt,
        corroborated: false,
        freshness: reviewFreshness,
      });
    }
  }

  // rating_below_threshold
  if (rating !== null && rating < 4.0 && reviewCount >= 10) {
    signals.push({ kind: 'pain', type: 'rating_below_threshold', strength: 'strong', weight: 30, detail: `Public rating ${rating.toFixed(2)} across ${reviewCount} reviews is below 4.0.`, value: { rating, reviewCount }, source: input.place ? 'places_api' : 'apify_maps', sourceUrl, observedAt, corroborated: false, freshness: reviewFreshness });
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

  // high_review_volume (money) — high review volume as a proxy for demand/money.
  const cohortMedian = (input.cohort.available && typeof input.cohort.medianReviewCount === 'number' && input.cohort.medianReviewCount > 0) ? input.cohort.medianReviewCount : 20;
  if (reviewCount >= 100 || reviewCount > cohortMedian * 5) {
    signals.push({
      kind: 'money',
      type: 'high_review_volume',
      strength: reviewCount >= 300 ? 'strong' : 'medium',
      weight: reviewCount >= 300 ? 40 : 30,
      detail: `High review volume (${reviewCount}) indicates strong historical customer demand and likely revenue flow.`,
      value: { reviewCount, cohortMedian },
      source: input.place ? 'places_api' : 'apify_maps',
      sourceUrl,
      observedAt,
      corroborated: false
    });
  }

  return signals;
}
