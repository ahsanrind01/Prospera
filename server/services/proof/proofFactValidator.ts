import { ProofFact, SignalHarvestOutput, ReputationScorecard, MoneySignalType, PainSignalType } from '../../../src/types';

export const ALLOWED_DERIVED_FROM_METRICS = new Set<string>([
  // Money signals
  'meta_sustained_ads', 'meta_active_ads', 'google_ads_pixel', 'meta_pixel',
  'tiktok_pixel', 'booking_saas', 'ecommerce_platform', 'aggregator_listing',
  'multi_branch', 'hiring_signal', 'review_velocity_positive',
  'boosted_social_posts', 'follower_scale', 'analytics_only',
  // Pain signals
  'unanswered_price_comments', 'ads_to_weak_landing', 'recent_negative_trend',
  'unanswered_negative_reviews', 'dm_to_order_language', 'no_booking_capability',
  'rating_below_threshold', 'low_review_volume_vs_cohort', 'stalled_review_velocity',
  'wa_link_in_bio', 'no_website_or_dead', 'missing_response_badge',
  'demo_viewed', 'demo_engaged', 'demo_booking_intent',
  // Deterministic computations & audits
  'googleRating',
  'googleReviewCount',
  'reviewsNeededForTarget',
  'cohortBenchmark',
  'websiteAuditScore',
  'pageSpeed',
  'adLibraryActiveCount',
  'responseRate',
  'daysSinceLastReview',
  'unansweredReviewCount',
  'sentimentDistribution',
  'estimatedLostRevenue',
  'estimatedLostInquiries',
  'leadScore',
  'monthlyBookingPotential',
]);

export interface ProofFactValidationResult {
  ok: boolean;
  violations: string[];
}

/**
 * Validates that every fact in a proof asset is strictly grounded in harvested signals,
 * verified Places/Scorecard figures, or an approved deterministic calculation.
 * If an estimate is claimed, a clear and plausible assumption is mandatory.
 */
export function validateProofFacts(
  facts: ProofFact[],
  harvest?: SignalHarvestOutput | null,
  scorecard?: ReputationScorecard | null
): ProofFactValidationResult {
  const violations: string[] = [];

  if (!Array.isArray(facts) || facts.length === 0) {
    violations.push('Proof asset must contain at least one verifiable fact.');
    return { ok: false, violations };
  }

  const harvestedTypes = new Set<string>();
  if (harvest?.signals) {
    for (const sig of harvest.signals) {
      harvestedTypes.add(sig.type);
    }
  }

  for (let i = 0; i < facts.length; i++) {
    const fact = facts[i];
    const prefix = `Fact #${i + 1} ("${fact.label || 'unlabeled'}")`;

    if (!fact.label || typeof fact.label !== 'string' || fact.label.trim().length === 0) {
      violations.push(`${prefix}: Label is required.`);
    }

    if (fact.value === undefined || fact.value === null || String(fact.value).trim().length === 0) {
      violations.push(`${prefix}: Value is required.`);
    }

    if (!fact.derivedFrom || !ALLOWED_DERIVED_FROM_METRICS.has(fact.derivedFrom)) {
      violations.push(
        `${prefix}: derivedFrom "${fact.derivedFrom}" is not in the allow-list of verifiable signals and computations.`
      );
    }

    // Signal-derived facts must point to a signal actually present in this
    // harvest. Only the named deterministic computations are valid without a
    // corresponding signal row.
    const isDeterministic = new Set([
      'googleRating', 'googleReviewCount', 'reviewsNeededForTarget', 'cohortBenchmark', 'websiteAuditScore',
      'pageSpeed', 'adLibraryActiveCount', 'responseRate', 'daysSinceLastReview',
      'unansweredReviewCount', 'sentimentDistribution', 'estimatedLostRevenue',
      'estimatedLostInquiries', 'leadScore', 'monthlyBookingPotential',
    ]).has(fact.derivedFrom);
    if (!isDeterministic && !harvestedTypes.has(fact.derivedFrom)) {
      violations.push(`${prefix}: signal "${fact.derivedFrom}" is absent from the supplied harvest.`);
    }

    if (fact.isEstimate) {
      if (!fact.assumption || typeof fact.assumption !== 'string' || fact.assumption.trim().length < 5) {
        violations.push(
          `${prefix}: Is marked as an estimate but lacks a clear, explicit assumption string explaining how it was computed.`
        );
      }
    } else {
      if (scorecard && /rating|review|cohort/i.test(fact.label) && !isDeterministic && !harvestedTypes.has(fact.derivedFrom)) {
        violations.push(`${prefix}: scorecard fact is not backed by a supplied signal.`);
      }
    }

    if (!fact.observedAt) {
      violations.push(`${prefix}: observedAt timestamp is required.`);
    }
  }

  return {
    ok: violations.length === 0,
    violations,
  };
}
