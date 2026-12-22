import fs from 'node:fs';
import path from 'node:path';
import { logger } from './logger';

/**
 * Per-model request accounting.
 *
 * Gemini counts requests per minute (RPM), input tokens per minute (TPM) and
 * requests per day (RPD) separately for EVERY model, per Google Cloud project.
 * One shared "12 requests a minute" limiter cannot express that: it lets a
 * 20-a-day model run dry in two minutes while a 500-a-day model sits idle.
 */
export interface ModelLimits {
  rpm: number;
  tpm: number;
  rpd: number;
}

const UNLIMITED: ModelLimits = { rpm: Infinity, tpm: Infinity, rpd: Infinity };

// Google shows exact numbers only inside each project
// (https://aistudio.google.com/rate-limit). These are the free-tier values
// developers reported from that page in Sept-Oct 2026. If yours differ, set
// LLM_MODEL_LIMITS. A wrong number is not fatal: the 429 handling below still
// moves to the next model.
const FREE_LIMITS: Record<string, ModelLimits> = {
  'gemini-3.8-flash': { rpm: 5, tpm: 250_000, rpd: 20 },
  'gemini-3.6-flash': { rpm: 5, tpm: 250_000, rpd: 20 },
  'gemini-3.5-flash-lite': { rpm: 15, tpm: 250_000, rpd: 500 },
  'gemini-3.1-flash-lite': { rpm: 15, tpm: 250_000, rpd: 500 },
  'gemma-4-31b-it': { rpm: 30, tpm: 16_000, rpd: 14_400 },
  'gemma-4-26b-a4b-it': { rpm: 30, tpm: 16_000, rpd: 14_400 },
  'gemini-embedding-2': { rpm: 100, tpm: 30_000, rpd: 1_000 },
  'openai/gpt-oss-120b': { rpm: 30, tpm: 8_000, rpd: 1_000 },
};
const UNKNOWN_GEMINI: ModelLimits = { rpm: 5, tpm: 250_000, rpd: 20 };
// Paid Tier 1 is far higher; this only stops an accidental burst.
const PAID_GEMINI: ModelLimits = { rpm: 150, tpm: 1_000_000, rpd: Infinity };

export function isPaidGemini(): boolean {
  return (process.env.GEMINI_BILLING || '').trim().toLowerCase() === 'paid';
}

/** LLM_MODEL_LIMITS="model=rpm/tpm/rpd,model=rpm/tpm/rpd" */
function configuredLimits(): Record<string, ModelLimits> {
  const result: Record<string, ModelLimits> = {};
  for (const entry of (process.env.LLM_MODEL_LIMITS || '').split(',')) {
    const [model, values] = entry.split('=').map((part) => part?.trim());
    const [rpm, tpm, rpd] = (values || '').split('/').map(Number);
    if (model && rpm > 0 && tpm > 0 && rpd >= 0) result[model] = { rpm, tpm, rpd };
  }
  return result;
}

export function limitsForModel(model: string): ModelLimits {
  const override = configuredLimits()[model];
  if (override) return override;
  const isGoogle = /^(gemini|gemma)/.test(model);
  if (!isGoogle) return FREE_LIMITS[model] || UNLIMITED;
  const base = isPaidGemini() && model.startsWith('gemini') ? PAID_GEMINI : FREE_LIMITS[model] || UNKNOWN_GEMINI;
  // GEMINI_RPM_LIMIT stays as an extra ceiling so existing setups are never
  // sped up behind the operator's back.
  const ceiling = Number(process.env.GEMINI_RPM_LIMIT);
  return ceiling > 0 ? { ...base, rpm: Math.min(base.rpm, ceiling) } : base;
}

const pacificParts = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'America/Los_Angeles', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', hourCycle: 'h23',
});

export function pacificDay(atMs: number): string {
  const parts = Object.fromEntries(pacificParts.formatToParts(atMs).map((p) => [p.type, p.value]));
  return `${parts.year}-${parts.month}-${parts.day}`;
}

/** Daily quotas reset at midnight Pacific. Works across daylight-saving changes. */
export function nextPacificMidnight(nowMs: number): number {
  const today = pacificDay(nowMs);
  let hour = Math.ceil((nowMs + 1) / 3_600_000) * 3_600_000;
  while (pacificDay(hour) === today) hour += 3_600_000;
  return hour;
}

export type ModelErrorKind = 'daily_quota' | 'minute_quota' | 'unavailable' | 'model_missing' | 'auth' | 'other';

export function classifyModelError(error: any): { kind: ModelErrorKind; retryAfterMs?: number } {
  const message = String(error?.message || error || '');
  const status = Number(error?.status || error?.statusCode || 0);
  if (status === 401 || status === 403 || /API key not valid|API_KEY_INVALID|PERMISSION_DENIED|invalid_api_key/i.test(message)) return { kind: 'auth' };
  if (status === 429 || /RESOURCE_EXHAUSTED|rate.?limit|exceeded your current quota/i.test(message)) {
    const delay = message.match(/"?retryDelay"?\s*:\s*"?([\d.]+)s/i) || message.match(/(?:retry|try again) in ([\d.]+)\s*s/i);
    const retryAfterMs = delay ? Math.ceil(Number(delay[1]) * 1000) : undefined;
    if (/per.?day|\(RPD\)|\(TPD\)|"quotaValue"\s*:\s*"0"/i.test(message)) return { kind: 'daily_quota', retryAfterMs };
    return { kind: 'minute_quota', retryAfterMs };
  }
  if (status === 404 || /is not found for API version|model_not_found|decommissioned/i.test(message)) return { kind: 'model_missing' };
  if (status >= 500 || /UNAVAILABLE|overloaded|timed out|fetch failed|ECONNRESET|ETIMEDOUT/i.test(message)) return { kind: 'unavailable' };
  return { kind: 'other' };
}

export class LlmQuotaExhaustedError extends Error {
  constructor(public readonly triedModels: string[], public readonly resetAtMs: number) {
    super(`AI quota used up: every configured model (${triedModels.join(', ')}) has reached its limit. Free again at ${new Date(resetAtMs).toISOString()}.`);
    this.name = 'LlmQuotaExhaustedError';
  }
}

export type RefusalReason = 'daily' | 'minute' | 'blocked' | 'too_large';
export type Reservation = { ok: true; reason?: undefined; retryAtMs?: undefined } | { ok: false; reason: RefusalReason; retryAtMs: number };

interface ReserveOptions {
  /** Longest acceptable wait for a per-minute slot before giving up on this model. */
  maxWaitMs?: number;
  /** Portion of the daily allowance this caller may use (keeps some for scoring). */
  dailyShare?: number;
  onWait?: (waitMs: number) => void;
}

interface ManagerOptions {
  now?: () => number;
  persist?: boolean;
  limits?: Record<string, ModelLimits>;
}

type Block = { untilMs: number; reason: string; daily: boolean };
type PersistedState = { day: string; counts: Record<string, number>; blocks: Record<string, Block> };

const WINDOW_MS = 60_000;

export class ModelQuotaManager {
  private readonly now: () => number;
  private readonly persist: boolean;
  private readonly limits?: Record<string, ModelLimits>;
  private readonly file = path.join(process.cwd(), 'data', 'llm_quota.json');
  private windows = new Map<string, Array<{ at: number; tokens: number }>>();
  private state: PersistedState;

  constructor(options: ManagerOptions = {}) {
    this.now = options.now || Date.now;
    this.persist = options.persist ?? process.env.NODE_ENV !== 'test';
    this.limits = options.limits;
    this.state = this.load();
  }

  private load(): PersistedState {
    const empty = { day: pacificDay(this.now()), counts: {}, blocks: {} };
    if (!this.persist) return empty;
    try {
      const saved = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      return saved?.day === empty.day ? { ...empty, ...saved } : empty;
    } catch {
      return empty;
    }
  }

  private save(): void {
    if (!this.persist) return;
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      const temporary = `${this.file}.${process.pid}.tmp`;
      fs.writeFileSync(temporary, JSON.stringify(this.state), 'utf8');
      fs.renameSync(temporary, this.file);
    } catch (error) {
      logger.warn({ err: error instanceof Error ? error.message : String(error) }, '[ModelQuota] Could not save daily counts');
    }
  }

  private rollDay(): void {
    const day = pacificDay(this.now());
    if (day === this.state.day) return;
    // A block that is not about the daily quota (e.g. a retired model) can outlive midnight.
    const blocks = Object.fromEntries(Object.entries(this.state.blocks).filter(([, b]) => !b.daily && b.untilMs > this.now()));
    this.state = { day, counts: {}, blocks };
  }

  private limitsFor(model: string): ModelLimits {
    return this.limits?.[model] || limitsForModel(model);
  }

  async reserve(model: string, tokens: number, options: ReserveOptions = {}): Promise<Reservation> {
    const limits = this.limitsFor(model);
    const maxWaitMs = options.maxWaitMs ?? 65_000;
    const deadline = this.now() + maxWaitMs;
    if (tokens > limits.tpm) return { ok: false, reason: 'too_large', retryAtMs: Infinity };
    while (true) {
      this.rollDay();
      const now = this.now();
      const allowance = Number.isFinite(limits.rpd) ? Math.floor(limits.rpd * (options.dailyShare ?? 1)) : Infinity;
      if ((this.state.counts[model] || 0) >= allowance) return { ok: false, reason: 'daily', retryAtMs: nextPacificMidnight(now) };

      const block = this.state.blocks[model];
      let readyAt = now;
      if (block && block.untilMs > now) {
        if (block.daily) return { ok: false, reason: 'daily', retryAtMs: block.untilMs };
        readyAt = block.untilMs;
      } else {
        const used = (this.windows.get(model) || []).filter((entry) => now - entry.at < WINDOW_MS);
        this.windows.set(model, used);
        // One slot of headroom on the larger limits absorbs clock drift.
        const rpm = limits.rpm > 10 ? limits.rpm - 1 : limits.rpm;
        if (used.length >= rpm) readyAt = used[used.length - rpm].at + WINDOW_MS + 50;
        let windowTokens = used.reduce((sum, entry) => sum + entry.tokens, 0);
        for (const entry of used) {
          if (windowTokens + tokens <= limits.tpm) break;
          windowTokens -= entry.tokens;
          readyAt = Math.max(readyAt, entry.at + WINDOW_MS + 50);
        }
        if (readyAt <= now) {
          used.push({ at: now, tokens });
          this.state.counts[model] = (this.state.counts[model] || 0) + 1;
          this.save();
          return { ok: true };
        }
      }
      if (readyAt > deadline) return { ok: false, reason: block && block.untilMs > now ? 'blocked' : 'minute', retryAtMs: readyAt };
      options.onWait?.(readyAt - now);
      await new Promise((resolve) => setTimeout(resolve, Math.max(50, readyAt - now)));
    }
  }

  /** The provider said this model has nothing left today. */
  markDailyExhausted(model: string): void {
    this.state.blocks[model] = { untilMs: nextPacificMidnight(this.now()), reason: 'Daily limit reached', daily: true };
    this.save();
  }

  block(model: string, ms: number, reason: string): void {
    this.state.blocks[model] = { untilMs: this.now() + ms, reason, daily: false };
    this.save();
  }

  status(models: string[]): Array<{ model: string; usedToday: number; dailyLimit: number | null; perMinute: number | null; state: 'ready' | 'used_up' | 'paused'; reason: string | null; readyAt: string | null }> {
    this.rollDay();
    const now = this.now();
    return models.map((model) => {
      const limits = this.limitsFor(model);
      const used = this.state.counts[model] || 0;
      const block = this.state.blocks[model];
      const blocked = Boolean(block && block.untilMs > now);
      const usedUp = used >= limits.rpd || (blocked && block.daily);
      return {
        model,
        usedToday: used,
        dailyLimit: Number.isFinite(limits.rpd) ? limits.rpd : null,
        perMinute: Number.isFinite(limits.rpm) ? limits.rpm : null,
        state: usedUp ? 'used_up' as const : blocked ? 'paused' as const : 'ready' as const,
        reason: usedUp ? 'Daily limit reached' : blocked ? block.reason : null,
        readyAt: usedUp ? new Date(nextPacificMidnight(now)).toISOString() : blocked ? new Date(block.untilMs).toISOString() : null,
      };
    });
  }

  reset(): void {
    this.windows.clear();
    this.state = { day: pacificDay(this.now()), counts: {}, blocks: {} };
  }
}

export const modelQuota = new ModelQuotaManager();
