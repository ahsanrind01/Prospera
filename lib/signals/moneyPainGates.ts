import { EnrichmentOutput, GateResult, HarvestedSignal, LeadGenMode, PainClusterBreakdown, RawLeadData, SignalHarvestOutput } from '../../src/types';
import { getModeDefinition } from '../leadEngine/leadGenModes';
import { getSaturationLevel } from '../leadEngine/industryProfiles';
import { clusterPainSignals, effectivePainWeight } from './signalClusters';

/**
 * Money signal types that are themselves proof that demand/budget is moving.
 * A pain-only qualification (strongPainOverride) is only allowed to bypass the
 * money threshold when at least one of these is present, so a broken path on a
 * business with zero demand can no longer qualify. (R5/W6.)
 */
const DEMAND_PROOF_MONEY_TYPES = new Set([
  'meta_sustained_ads', 'meta_active_ads', 'google_ads_pixel', 'meta_pixel',
  'tiktok_pixel', 'booking_saas', 'ecommerce_platform', 'aggregator_listing',
  'multi_branch', 'boosted_social_posts', 'follower_scale',
  'review_velocity_positive', 'high_review_volume', 'hiring_signal',
]);

/**
 * Pure, deterministic, no I/O. The two-part hunting test — money moving AND a
 * capture problem — expressed as gates. Only the intersection converts, so both
 * the money and pain gates must pass before any metered spend or LLM call.
 */

const CLOSED_STATUSES = new Set(['CLOSED', 'CLOSED_PERMANENTLY', 'CLOSED_TEMPORARILY']);

/** Reason string the Decider looks for to downgrade a clean pass to verdict `review`. */
export const UNCORROBORATED_REASON = 'single_uncorroborated_source';

/** Deduplicate signals by `type`, keeping the highest-weight instance. */
function dedupeByType(signals: HarvestedSignal[]): HarvestedSignal[] {
  const byType = new Map<string, HarvestedSignal>();
  for (const signal of signals) {
    const existing = byType.get(signal.type);
    if (!existing || signal.weight > existing.weight) byType.set(signal.type, signal);
  }
  return [...byType.values()];
}

export function scoreSignals(
  signals: HarvestedSignal[],
  weightOverrides?: Record<string, number>
): { moneyScore: number; painScore: number; changeScore: number; painClusters: PainClusterBreakdown[] } {
  let moneyScore = 0;
  let changeScore = 0;
  const deduped = dedupeByType(signals);
  for (const signal of deduped) {
    const weight = weightOverrides?.[signal.type] ?? signal.weight;
    if (signal.kind === 'money') moneyScore += weight;
    else if (signal.kind === 'change') changeScore += weight * (signal.freshness ?? 1);
  }
  // R4/W5 — pain is scored by cause cluster (max within cause, sum across),
  // and each pain signal's contribution is already recency-decayed (R7/W9).
  const { total: painScore, breakdown: painClusters } = clusterPainSignals(deduped, weightOverrides);
  return {
    moneyScore: Math.min(100, moneyScore),
    painScore,
    changeScore: Math.min(100, Math.round(changeScore)),
    painClusters,
  };
}

interface EvaluateGatesInput {
  mode: LeadGenMode;
  signals: HarvestedSignal[];
  harvest: SignalHarvestOutput;
  enrichment: EnrichmentOutput;
  raw: RawLeadData;
  estimatedDealValue: number;
  placeBusinessStatus?: string | null;
  weightOverrides?: Record<string, number>;
}

export function evaluateGates(input: EvaluateGatesInput): { gateResults: GateResult[]; allPassed: boolean } {
  const modeDefinition = getModeDefinition(input.mode);
  const { moneyScore, painScore } = scoreSignals(input.signals, input.weightOverrides);
  const deduped = dedupeByType(input.signals);
  const gateResults: GateResult[] = [];

  const qualifying = (anyOf: readonly string[]): HarvestedSignal[] => deduped.filter((signal) => anyOf.includes(signal.type));

  // Gate 1 — operating_status (hard fail before any metered spend).
  const status = (input.placeBusinessStatus || '').toUpperCase();
  const operatingClosed = CLOSED_STATUSES.has(status);
  gateResults.push({
    gate: 'operating_status',
    passed: !operatingClosed,
    reason: operatingClosed ? `Business status is ${status}` : status ? `Business status is ${status}` : 'Operating status not contradicted',
    evidence: status ? [`places:businessStatus=${status}`] : [],
  });
  if (operatingClosed) return { gateResults, allPassed: false };

  // Gate 2 — money.
  const moneyMatches = qualifying(modeDefinition.moneyGate.anyOf);
  const moneyThresholdMet = moneyScore >= modeDefinition.moneyGate.minMoneyScore;
  const moneyHasSignal = moneyMatches.length > 0;

  // R5/W6 — A qualifying strong inquiry-loss door can substitute for the money
  // THRESHOLD, but only when there is at least some demand-proof money evidence
  // (or the strong pain signal is itself demand-proof, e.g. ads_to_weak_landing
  // which implies ad spend). This closes the "broken path on a business with no
  // demand still qualifies" hole while preserving the two-part hunting test.
  const hasDemandProof = deduped.some(
    (signal) => signal.kind === 'money' && DEMAND_PROOF_MONEY_TYPES.has(signal.type)
  );
  const strongPainSignal = deduped.find((signal) =>
    signal.kind === 'pain' &&
    effectivePainWeight(signal, input.weightOverrides) >= 40 &&
    modeDefinition.painGate.anyOf.includes(signal.type as never)
  );
  const painSignalIsDemandProof = strongPainSignal?.type === 'ads_to_weak_landing';
  const strongPainOverride = Boolean(strongPainSignal) && (hasDemandProof || painSignalIsDemandProof);

  const moneyPassed = (moneyThresholdMet && moneyHasSignal) || strongPainOverride;
  const moneyUncorroborated = moneyPassed && !strongPainOverride && moneyMatches.length > 0 && moneyMatches.every((signal) => !signal.corroborated);
  gateResults.push({
    gate: 'money',
    passed: moneyPassed,
    reason: strongPainOverride
      ? `strong pain door "${strongPainSignal?.type}" substitutes for the money threshold (${painSignalIsDemandProof ? 'pain signal is itself demand-proof' : 'demand-proof money evidence present'})`
      : !moneyThresholdMet
        ? `moneyScore ${moneyScore} < required ${modeDefinition.moneyGate.minMoneyScore}`
        : !moneyHasSignal
          ? `no qualifying money signal (need one of: ${modeDefinition.moneyGate.anyOf.join(', ')})`
          : moneyUncorroborated
            ? UNCORROBORATED_REASON
            : `moneyScore ${moneyScore} ≥ ${modeDefinition.moneyGate.minMoneyScore} with a corroborated money signal`,
    evidence: strongPainOverride
      ? [`pain_override=true`, `door=${strongPainSignal?.type}`, painSignalIsDemandProof ? 'pain_is_demand_proof=true' : 'demand_proof_money_present=true']
      : moneyMatches.map((signal) => `${signal.type}: ${signal.detail}`),
  });
  // Gate 3 — pain.
  const painMatches = qualifying(modeDefinition.painGate.anyOf);
  const painThresholdMet = painScore >= modeDefinition.painGate.minPainScore;
  const painHasSignal = painMatches.length > 0;
  const painPassed = painThresholdMet && painHasSignal;
  const painUncorroborated = painPassed && painMatches.every((signal) => !signal.corroborated);
  gateResults.push({
    gate: 'pain',
    passed: painPassed,
    reason: !painThresholdMet
      ? `painScore ${painScore} < required ${modeDefinition.painGate.minPainScore}`
      : !painHasSignal
        ? `no qualifying pain signal (need one of: ${modeDefinition.painGate.anyOf.join(', ')})`
        : painUncorroborated
          ? UNCORROBORATED_REASON
          : `painScore ${painScore} ≥ ${modeDefinition.painGate.minPainScore} with a corroborated pain signal`,
    evidence: painMatches.map((signal) => `${signal.type}: ${signal.detail}`),
  });
  if (!moneyPassed || !painPassed) return { gateResults, allPassed: false };

  // Gate 4 — deal_value floor.
  const floor = modeDefinition.dealValueFloorMultiple * modeDefinition.monthlyFeeTarget;
  const dealValuePassed = input.estimatedDealValue >= floor;
  gateResults.push({
    gate: 'deal_value',
    passed: dealValuePassed,
    reason: dealValuePassed
      ? `estimatedDealValue ${input.estimatedDealValue} ≥ floor ${floor}`
      : `estimatedDealValue ${input.estimatedDealValue} < floor ${floor} (${modeDefinition.dealValueFloorMultiple}× monthly fee ${modeDefinition.monthlyFeeTarget})`,
    evidence: [`floor=${floor}`, `estimated=${input.estimatedDealValue}`],
  });
  if (!dealValuePassed) return { gateResults, allPassed: false };

  // Gate 5 — saturation. Never fails; records a penalty the Decider applies to confidence.
  const saturationLevel = getSaturationLevel(input.raw.category || '');
  gateResults.push({
    gate: 'saturation',
    passed: true,
    reason: saturationLevel === 'high'
      ? 'high-saturation category (Decider applies confidence penalty)'
      : `${saturationLevel}-saturation category`,
    evidence: [`saturationLevel=${saturationLevel}`],
  });

  return { gateResults, allPassed: true };
}
