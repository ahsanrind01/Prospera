import { BuyerIntelligenceOutput } from '../../src/types';

export const MATURITY_MULTIPLIER: Record<BuyerIntelligenceOutput['businessMaturity'], number> = {
  established: 1.4,
  growing: 1.15,
  new: 0.8,
  unknown: 1.0,
};

export function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

export interface AngleOutput {
  pitchAngle: string;
  proofHeadlineFact: string;
  supportingFacts: string[];
  reasoning: string;
}
