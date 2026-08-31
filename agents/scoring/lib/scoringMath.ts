import { IndustryProfile } from '../../../lib/leadEngine/industryProfiles';

export interface ScoringDimensions {
  websiteOpportunity: number;
  commercialValue: number;
  abilityToPay: number;
  buyingIntentTiming: number;
  reachability: number;
  decisionMakerAccess: number;
  serviceFit: number;
}

/**
 * Computes the 100-point total score across 7 sales opportunity dimensions,
 * applying dynamic industry-specific rubric weights when an IndustryProfile is present.
 *
 * When profile is undefined, returns the exact unweighted sum of dimensions.
 */
export function computeWeightedTotal(
  dimensions: ScoringDimensions,
  profile?: IndustryProfile
): number {
  const baseNeed = dimensions.websiteOpportunity; // max 25
  const baseViability = dimensions.commercialValue + dimensions.abilityToPay; // max 35
  const baseReachability = dimensions.reachability + dimensions.decisionMakerAccess; // max 20
  const baseFit = dimensions.serviceFit; // max 5
  const baseTiming = dimensions.buyingIntentTiming; // max 15

  if (profile) {
    const weightedNeed = baseNeed * profile.weights.need;
    const weightedViability = baseViability * profile.weights.viability;
    const weightedReachability = baseReachability * profile.weights.reachability;
    const weightedFit = baseFit * profile.weights.fit;
    const weightedTiming = baseTiming * profile.weights.timing;

    const weightedSum =
      weightedNeed + weightedViability + weightedReachability + weightedFit + weightedTiming;
    const maxWeighted =
      25 * profile.weights.need +
      35 * profile.weights.viability +
      20 * profile.weights.reachability +
      5 * profile.weights.fit +
      15 * profile.weights.timing;

    return Math.round((weightedSum / maxWeighted) * 100);
  }

  return baseNeed + baseViability + baseReachability + baseFit + baseTiming;
}
