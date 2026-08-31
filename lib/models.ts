/**
 * Centralized Model Tiers (§6.1, §13)
 *
 * Eliminates unmanaged model drift by defining two canonical tiers:
 * - CHEAP: High-throughput, low-latency, low-cost tasks (discovery, basic classification, reply triage)
 * - SMART: Complex reasoning, deep evaluation, nuanced copywriting, and arbiter passes
 */

export const MODEL = {
  // Keep these defaults on currently supported Gemini generations. Override
  // them in the environment when the Google AI Studio project has different
  // model access or when a staged rollout is required.
  CHEAP: process.env.MODEL_CHEAP || 'gemini-3.5-flash-lite',
  SMART: process.env.MODEL_SMART || 'gemini-3.6-flash',
} as const;

export type ModelTier = keyof typeof MODEL;

/**
 * Returns the resolved model identifier for the requested tier.
 */
export function getModel(tier: ModelTier = 'CHEAP'): string {
  return MODEL[tier] || MODEL.CHEAP;
}
