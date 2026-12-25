/**
 * Model choice, in one place.
 *
 * Each kind of work has an ordered list: best suited model first, then
 * fallbacks. Every model has its own daily allowance, so moving down the list
 * gives fresh quota instead of failing the work.
 *
 * - CHEAP:  reading and sorting answers
 * - WRITER: outreach copy (one call per lead that is worth an email)
 * - CHAT:   live replies to customers, where waiting is not acceptable
 *
 * No model scores a lead. Scores come from counted facts (lib/leadEngine/leadDecision.ts).
 */
export type ModelTier = 'CHEAP' | 'WRITER' | 'CHAT';
export type ModelProvider = 'gemini' | 'groq';

export interface ModelChoice {
  provider: ModelProvider;
  model: string;
  thinking?: 'LOW' | 'MEDIUM' | 'HIGH';
}

const VOLUME_MODEL = 'gemini-3.5-flash-lite';
const VOLUME_BACKUP = 'gemini-3.1-flash-lite';
const BEST_MODEL = 'gemini-3.8-flash';
const BEST_BACKUP = 'gemini-3.6-flash';
const OPEN_MODEL = 'gemma-4-31b-it';
export const GROQ_MODEL = 'openai/gpt-oss-120b';

const DEFAULTS: Record<ModelTier, string[]> = {
  CHEAP: [VOLUME_MODEL, VOLUME_BACKUP, OPEN_MODEL],
  WRITER: [BEST_MODEL, BEST_BACKUP, VOLUME_MODEL, VOLUME_BACKUP, OPEN_MODEL],
  // Gemma can print its reasoning into plain text, so it never talks to customers.
  CHAT: [VOLUME_MODEL, VOLUME_BACKUP, BEST_BACKUP],
};

export function configuredKey(value?: string): string | null {
  const key = value?.trim();
  return key && !/^(YOUR|MY)_/i.test(key) ? key : null;
}

function operatorChoice(tier: ModelTier): string | undefined {
  const env = process.env;
  if (tier === 'WRITER') return env.MODEL_WRITER;
  if (tier === 'CHEAP') return env.GEMINI_MODEL || env.MODEL_CHEAP;
  return env.GEMINI_MODEL;
}

export function getModelChain(
  tier: ModelTier = 'CHEAP',
  options: { model?: string; needs?: 'text' | 'tools' } = {},
): ModelChoice[] {
  const preferred = [options.model, operatorChoice(tier)]
    .map((model) => model?.trim()).filter((model): model is string => Boolean(model));
  const chain: ModelChoice[] = [...new Set([...preferred, ...DEFAULTS[tier]])].map((model) => ({
    provider: 'gemini' as const,
    model,
    // Flash-Lite answers with almost no reasoning unless asked.
    ...(tier === 'WRITER' && /flash-lite/.test(model) ? { thinking: 'HIGH' as const } : {}),
  }));
  // Groq is wired for plain text and JSON only.
  if (options.needs !== 'tools' && configuredKey(process.env.GROQ_API_KEY)) {
    chain.push({ provider: 'groq', model: process.env.GROQ_MODEL?.trim() || GROQ_MODEL });
  }
  return chain;
}
