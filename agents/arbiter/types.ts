export function clamp(val: any, min: number, max: number, fallback: number = min): number {
  const num = typeof val === 'number' && !isNaN(val) ? val : Number(val);
  if (isNaN(num)) return fallback;
  return Math.max(min, Math.min(max, Math.round(num)));
}

export interface BlindScores {
  websiteOpportunityScore: number;
  commercialValueScore: number;
  abilityToPayScore: number;
  buyingIntentTimingScore: number;
  directReachabilityScore: number;
  decisionMakerAccessScore: number;
  serviceFitScore: number;
}

export interface EvidenceCeilingResult {
  scores: {
    websiteOpportunity: number;
    commercialValue: number;
    abilityToPay: number;
    buyingIntentTiming: number;
    reachability: number;
    decisionMakerAccess: number;
    serviceFit: number;
  };
  ceilingsApplied: string[];
  dimensionsCapped: string[];
}
