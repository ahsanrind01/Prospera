import { isPaidGemini } from './core/modelQuota';

/**
 * Model choice, in one place.
 *
 * Each kind of work has an ordered list: best suited model first, then
 * fallbacks. Every model has its own daily allowance, so moving down the list
 * gives fresh quota instead of failing the lead.
 *
 * - CHEAP:  reading and sorting work done for every lead
 * - SMART:  scoring, buyer research and the second-opinion check
 * - WRITER: outreach copy (one call per qualified lead)
 * - CHAT:   live replies to customers, where waiting is not acceptable
 *
 * SMART deliberately starts on the high-allowance model with deep thinking,
 * not on the strongest one. The strongest free model allows about 20 requests
 * a day; using it first would score a run's first few leads with one model and
 * the rest with another, and those scores could not be compared.
 */
export type ModelTier = 'CHEAP' | 'SMART' | 'WRITER' | 'CHAT';
export type ModelProvider = 'gemini' | 'groq' | 'openai';

export interface ModelChoice {
  provider: ModelProvider;
  model: string;
  thinking?: 'LOW' | 'MEDIUM' | 'HIGH';
  dailyShare?: number;
}

const VOLUME_MODEL = 'gemini-3.5-flash-lite';
const VOLUME_BACKUP = 'gemini-3.1-flash-lite';
const BEST_MODEL = 'gemini-3.8-flash';
const BEST_BACKUP = 'gemini-3.6-flash';
const OPEN_MODEL = 'gemma-4-31b-it';
export const GROQ_MODEL = 'openai/gpt-oss-120b';

// Reading work stops using the shared top model here, so that scoring can stay
// on one model for the whole day.
const CHEAP_DAILY_SHARE = 0.4;

export function configuredKey(value?: string): string | null {
  const key = value?.trim();
  return key && !/^(YOUR|MY)_/i.test(key) ? key : null;
}

function defaults(tier: ModelTier): string[] {
  const paid = isPaidGemini();
  // Gemma can print its reasoning into plain text, so it never talks to customers.
  if (tier === 'CHAT') return [VOLUME_MODEL, VOLUME_BACKUP, BEST_BACKUP];
  if (tier === 'WRITER') return [BEST_MODEL, BEST_BACKUP, VOLUME_MODEL, VOLUME_BACKUP, OPEN_MODEL];
  if (tier === 'SMART' && paid) return [BEST_MODEL, VOLUME_MODEL, VOLUME_BACKUP];
  return [VOLUME_MODEL, VOLUME_BACKUP, OPEN_MODEL];
}

function operatorChoice(tier: ModelTier): string | undefined {
  const env = process.env;
  if (tier === 'SMART') return env.MODEL_SMART;
  if (tier === 'WRITER') return env.MODEL_WRITER;
  if (tier === 'CHEAP') return env.GEMINI_MODEL || env.MODEL_CHEAP;
  return env.GEMINI_MODEL;
}

export function getModelChain(
  tier: ModelTier = 'CHEAP',
  options: { model?: string; needs?: 'text' | 'vision' | 'tools' } = {},
): ModelChoice[] {
  const needs = options.needs || 'text';
  const preferred = [options.model, needs === 'vision' ? process.env.GEMINI_VISION_MODEL : undefined, operatorChoice(tier)]
    .map((model) => model?.trim()).filter((model): model is string => Boolean(model));
  const chain: ModelChoice[] = [...new Set([...preferred, ...defaults(tier)])].map((model) => ({
    provider: 'gemini' as const,
    model,
    // Flash-Lite answers with almost no reasoning unless asked.
    ...((tier === 'SMART' || tier === 'WRITER') && /flash-lite/.test(model) ? { thinking: 'HIGH' as const } : {}),
    ...(tier === 'CHEAP' && model === VOLUME_MODEL && !isPaidGemini() ? { dailyShare: CHEAP_DAILY_SHARE } : {}),
  }));

  // The other providers are wired for plain text/JSON only.
  if (needs === 'text') {
    if (configuredKey(process.env.GROQ_API_KEY)) chain.push({ provider: 'groq', model: process.env.GROQ_MODEL?.trim() || GROQ_MODEL });
    if (configuredKey(process.env.OPENAI_API_KEY)) {
      const chosenWriter = process.env.OPENAI_DRAFTING_MODEL?.trim();
      if (tier === 'WRITER' && chosenWriter) chain.unshift({ provider: 'openai', model: chosenWriter });
      else if (process.env.LLM_FALLBACK_ENABLED === 'true') chain.push({ provider: 'openai', model: process.env.OPENAI_FALLBACK_MODEL?.trim() || 'gpt-4o-mini' });
    }
  }
  // Benchmarks must not mix answers from different models.
  return process.env.LLM_SINGLE_MODEL === 'true' ? chain.slice(0, 1) : chain;
}

/** First choice per tier, for display and older callers. */
export const MODEL = {
  get CHEAP() { return getModelChain('CHEAP')[0].model; },
  get SMART() { return getModelChain('SMART')[0].model; },
  get WRITER() { return getModelChain('WRITER')[0].model; },
};

export function getModel(tier: ModelTier = 'CHEAP'): string {
  return getModelChain(tier)[0].model;
}
