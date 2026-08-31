import { EnrichmentOutput, GateResult, HarvestedSignal, LeadGenMode, RawLeadData, SignalHarvestOutput } from '../../src/types';
import { getModeDefinition } from '../leadEngine/leadGenModes';
import { getSaturationLevel } from '../leadEngine/industryProfiles';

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
): { moneyScore: number; painScore: number; changeScore: number } {
  let moneyScore = 0;
  let painScore = 0;
  let changeScore = 0;
  for (const signal of dedupeByType(signals)) {
    const weight = weightOverrides?.[signal.type] ?? signal.weight;
    if (signal.kind === 'money') moneyScore += weight;
    else if (signal.kind === 'pain') painScore += weight;
    else if (signal.kind === 'change') changeScore += weight * (signal.freshness ?? 1);
  }
  return { moneyScore: Math.min(100, moneyScore), painScore: Math.min(100, painScore), changeScore: Math.min(100, Math.round(changeScore)) };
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

  // A qualifying strong inquiry-loss door is sufficient evidence of commercial
  // opportunity. Do not let an unrelated high-weight pain signal bypass the
  // money gate for modes where that signal is not a valid door.
  const strongPainOverride = deduped.some((signal) =>
    signal.kind === 'pain' &&
    signal.weight >= 40 &&
    modeDefinition.painGate.anyOf.includes(signal.type as never)
  );

  const moneyPassed = (moneyThresholdMet && moneyHasSignal) || strongPainOverride;
  const moneyUncorroborated = moneyPassed && !strongPainOverride && moneyMatches.length > 0 && moneyMatches.every((signal) => !signal.corroborated);
  gateResults.push({
    gate: 'money',
    passed: moneyPassed,
    reason: strongPainOverride
      ? 'strong pain signal override (no money evidence required)'
      : !moneyThresholdMet
        ? `moneyScore ${moneyScore} < required ${modeDefinition.moneyGate.minMoneyScore}`
        : !moneyHasSignal
          ? `no qualifying money signal (need one of: ${modeDefinition.moneyGate.anyOf.join(', ')})`
          : moneyUncorroborated
            ? UNCORROBORATED_REASON
            : `moneyScore ${moneyScore} ≥ ${modeDefinition.moneyGate.minMoneyScore} with a corroborated money signal`,
    evidence: strongPainOverride ? ['pain_override=true'] : moneyMatches.map((signal) => `${signal.type}: ${signal.detail}`),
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
