import { HarvestedSignal, PainCause, PainClusterBreakdown, PainSignalType } from '../../src/types';

/**
 * R4/W5 — Cause-cluster scoring.
 *
 * Additive weight summation (with a cap) lets several signals that all describe
 * the SAME underlying capture problem stack into a false gate pass. Example:
 * `no_online_booking_appointment_trade`, `phone_only_no_digital_capture` and
 * `no_booking_capability` are three views of ONE fact — "there is no digital
 * capture path". Counting all three inflates painScore for a single real cause.
 *
 * The fix: group pain signals into cause clusters. Within a cluster we take the
 * MAX weight (the strongest evidence for that cause). Across clusters we SUM
 * (independent causes genuinely compound). Money/change signals are unaffected.
 */

/** Maps each pain signal type to the single underlying cause it evidences. */
export const PAIN_CAUSE_OF: Partial<Record<PainSignalType, PainCause>> = {
  // no_digital_capture — one cause, several structural views.
  no_website_or_dead: 'no_digital_capture',
  no_booking_capability: 'no_digital_capture',
  no_online_booking_appointment_trade: 'no_digital_capture',
  phone_only_no_digital_capture: 'no_digital_capture',
  wa_link_in_bio: 'no_digital_capture',
  dm_to_order_language: 'no_digital_capture',

  // unresponsive — an inquiry arrived and nobody handled it.
  customer_reported_unreachable: 'unresponsive',
  unanswered_phone: 'unresponsive',
  unanswered_price_comments: 'unresponsive',
  unanswered_negative_reviews: 'unresponsive',
  missing_response_badge: 'unresponsive',
  slow_response_badge: 'unresponsive',
  measured_capture_failure: 'unresponsive',
  unanswered_public_questions: 'unresponsive',
  closed_evenings_evening_demand: 'unresponsive',

  // directional (thin-coverage) review pain shares the reputation cause.
  directional_review_pain: 'reputation_decline',

  // reputation_decline.
  recent_negative_trend: 'reputation_decline',
  rating_below_threshold: 'reputation_decline',
  stalled_review_velocity: 'reputation_decline',

  // broken_path.
  booking_path_broken: 'broken_path',
  inquiry_form_broken: 'broken_path',
  inquiry_path_mobile_failure: 'broken_path',
  inquiry_path_missing: 'broken_path',
  form_action_broken: 'broken_path',
  form_delivery_unverified: 'broken_path',
  form_capture_at_risk: 'broken_path',
  embedded_widget_broken: 'broken_path',
  inquiry_form_mobile_broken: 'broken_path',

  // ad_leak.
  ads_to_weak_landing: 'ad_leak',

  // low_demand_footprint.
  low_review_volume_vs_cohort: 'low_demand_footprint',
};

export const PAIN_CAUSE_LABEL: Record<PainCause, string> = {
  no_digital_capture: 'No digital capture path',
  unresponsive: 'Inquiries go unanswered',
  reputation_decline: 'Reputation declining / unmanaged',
  broken_path: 'Broken inquiry path',
  ad_leak: 'Paid demand leaking',
  low_demand_footprint: 'Thin demand footprint',
};

/**
 * Resolve the effective weight of a pain signal, applying any override and its
 * freshness decay (R7/W9 — recency weighting). Non-recency signals default to
 * freshness 1 so their behavior is unchanged.
 */
export function effectivePainWeight(
  signal: HarvestedSignal,
  weightOverrides?: Record<string, number>
): number {
  const base = weightOverrides?.[signal.type] ?? signal.weight;
  const freshness = typeof signal.freshness === 'number' ? signal.freshness : 1;
  return base * freshness;
}

/**
 * Computes the clustered pain contribution and a per-cause breakdown.
 * Pain signals with no mapped cause each form their own singleton cluster so
 * nothing is silently dropped.
 */
export function clusterPainSignals(
  painSignals: HarvestedSignal[],
  weightOverrides?: Record<string, number>
): { total: number; breakdown: PainClusterBreakdown[] } {
  const byCause = new Map<string, { cause: PainCause | string; types: Map<string, number> }>();

  for (const signal of painSignals) {
    if (signal.kind !== 'pain') continue;
    const mapped = PAIN_CAUSE_OF[signal.type as PainSignalType];
    const cause: PainCause | string = mapped ?? `self:${signal.type}`;
    const weight = effectivePainWeight(signal, weightOverrides);
    let bucket = byCause.get(cause);
    if (!bucket) {
      bucket = { cause, types: new Map() };
      byCause.set(cause, bucket);
    }
    // Within a cluster, keep the strongest instance per type; the cluster value
    // is the MAX across its types.
    const prior = bucket.types.get(signal.type) ?? 0;
    if (weight > prior) bucket.types.set(signal.type, weight);
  }

  const breakdown: PainClusterBreakdown[] = [];
  let total = 0;
  for (const [causeKey, bucket] of byCause.entries()) {
    let dominantType = '';
    let contribution = 0;
    for (const [type, weight] of bucket.types.entries()) {
      if (weight > contribution) {
        contribution = weight;
        dominantType = type;
      }
    }
    total += contribution;
    const isSelf = causeKey.startsWith('self:');
    breakdown.push({
      cause: bucket.cause,
      label: isSelf
        ? causeKey.replace('self:', '').replace(/_/g, ' ')
        : PAIN_CAUSE_LABEL[bucket.cause as PainCause] ?? causeKey,
      contribution: Math.round(contribution),
      signalTypes: [...bucket.types.keys()],
      dominantType,
    });
  }

  breakdown.sort((a, b) => b.contribution - a.contribution);
  return { total: Math.min(100, Math.round(total)), breakdown };
}
