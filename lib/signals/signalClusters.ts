import { HarvestedSignal, PainCause, PainClusterBreakdown } from '../../src/types';
import { canSolve, painCauseOf, signalLabel } from './signalList';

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

export const PAIN_CAUSE_LABEL: Record<PainCause, string> = {
  no_digital_capture: 'No way to book or write online',
  unresponsive: 'Customers do not get an answer',
  reputation_decline: 'Reviews are poor or getting worse',
  broken_path: 'A link or form does not work',
  ad_leak: 'Paid visitors are lost',
  weak_website: 'The website drives visitors away',
  neglected: 'Nobody looks after the website or the app',
  manual_work: 'The office works by hand',
  wants_app: 'Regular customers have no app',
  app_trouble: 'The app does not work well',
};

/** The points of a signal after the changes that the user accepted. No signal drops out, and none outweighs everything else. */
export function adjustedWeight(weight: number, points = 0): number {
  return points ? Math.max(5, Math.min(60, weight + points)) : weight;
}

/** What a signal is worth now: old facts count less. */
export function effectivePainWeight(signal: HarvestedSignal, adjustments?: Record<string, number>): number {
  return adjustedWeight(signal.weight, adjustments?.[signal.type]) * (signal.freshness ?? 1);
}

/**
 * Computes the clustered pain contribution and a per-cause breakdown.
 * Pain signals with no mapped cause each form their own singleton cluster so
 * nothing is silently dropped.
 */
export function clusterPainSignals(
  painSignals: HarvestedSignal[],
  adjustments?: Record<string, number>
): { total: number; breakdown: PainClusterBreakdown[] } {
  const byCause = new Map<string, { cause: PainCause | string; types: Map<string, number> }>();

  for (const signal of painSignals) {
    if (signal.kind !== 'pain') continue;
    const mapped = painCauseOf(signal.type);
    const cause: PainCause | string = mapped ?? `self:${signal.type}`;
    const weight = effectivePainWeight(signal, adjustments);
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
        ? signalLabel(dominantType) || causeKey.replace('self:', '').replace(/_/g, ' ')
        : PAIN_CAUSE_LABEL[bucket.cause as PainCause] ?? causeKey,
      contribution: Math.round(contribution),
      signalTypes: [...bucket.types.keys()],
      dominantType,
    });
  }

  breakdown.sort((a, b) => b.contribution - a.contribution);
  return { total: Math.min(100, Math.round(total)), breakdown };
}

/** The money, pain and change totals (0-100 each). A signal that was found twice counts once. Pain counts only what we could solve. */
export function scoreSignals(
  signals: HarvestedSignal[],
  adjustments?: Record<string, number>
): { moneyScore: number; painScore: number; changeScore: number; painClusters: PainClusterBreakdown[] } {
  const strongest = new Map<string, HarvestedSignal>();
  for (const signal of signals) {
    const known = strongest.get(signal.type);
    if (!known || signal.weight > known.weight) strongest.set(signal.type, signal);
  }
  const unique = [...strongest.values()];
  const total = (kind: HarvestedSignal['kind'], decays: boolean) => Math.min(100, Math.round(unique
    .filter((signal) => signal.kind === kind)
    .reduce((sum, signal) => sum + adjustedWeight(signal.weight, adjustments?.[signal.type]) * (decays ? signal.freshness ?? 1 : 1), 0)));
  const pain = clusterPainSignals(unique.filter((signal) => canSolve(signal.type)), adjustments);
  return { moneyScore: total('money', false), painScore: pain.total, changeScore: total('change', true), painClusters: pain.breakdown };
}
