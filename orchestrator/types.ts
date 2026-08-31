import { LeadStatus } from '../src/types';

/** Relative scheduling weights for the two additive mode agents. */
export const AGENT_WEIGHTS = { signal_harvest: 5, offer_strategy: 6 } as const;

// Configurable Tier and Qualification Constants
/** Explicit pilot mode for collecting real conversion outcomes. Hard factual
 * eligibility rejects remain active; only soft score floors are relaxed. */
export const VALIDATION_MODE = process.env.PILOT_VALIDATION_MODE === 'true';
export const REJECT_BELOW_SCORE = VALIDATION_MODE ? 0 : Number(process.env.REJECT_BELOW_SCORE ?? 45);
export const TIER_S_MIN = Number(process.env.TIER_S_MIN ?? 85);
export const TIER_A_MIN = Number(process.env.TIER_A_MIN ?? 70);
export const TIER_B_MIN = Number(process.env.TIER_B_MIN ?? 60);
export const TIER_S_MIN_EVIDENCE = Number(process.env.TIER_S_MIN_EVIDENCE ?? 60);
export const LOW_CONFIDENCE_GATE = VALIDATION_MODE ? 0 : Number(process.env.LOW_CONFIDENCE_GATE ?? 45);
export const MIN_SALES_VALUE_SCORE = VALIDATION_MODE ? 0 : Number(process.env.MIN_SALES_VALUE_SCORE ?? 45);

export const pipelineCheckpointRank: Partial<Record<LeadStatus, number>> = {
  found: 0,
  verification_required: 0,
  enriching: 1,
  enriched: 2,
  intelligence_gathered: 3,
  scoring: 4,
  scored: 5,
  arbitrating: 6,
  arbitrated: 7,
  drafting: 8,
  drafted: 8,
  awaiting_approval: 9,
};

export function checkpointRank(status?: LeadStatus): number {
  return status ? (pipelineCheckpointRank[status] ?? -1) : -1;
}
