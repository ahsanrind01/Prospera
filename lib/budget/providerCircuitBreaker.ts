import { MeteredProvider } from './providerBudgetTracker';

/** DuckDuckGo has no key or budget, but it still needs a breaker. */
export type GuardedProvider = MeteredProvider | 'duckduckgo';

type CircuitPhase = 'closed' | 'open' | 'half_open';
type CircuitState = {
  failures: number;
  totalFailures: number;
  successes: number;
  openedUntil: number;
  lastFailureAt: number | null;
  phase: CircuitPhase;
  probeInFlight: boolean;
  reopenCount: number;
  reason: string | null;
  probeStartedAt: number;
};

const states = new Map<GuardedProvider, CircuitState>();
const FAILURE_THRESHOLD = Math.max(2, Number(process.env.PROVIDER_BREAKER_FAILURE_THRESHOLD || 3));
const OPEN_MS = Math.max(30_000, Number(process.env.PROVIDER_BREAKER_COOLDOWN_MS || 300_000));

function state(provider: GuardedProvider): CircuitState {
  const current = states.get(provider) || {
    failures: 0,
    totalFailures: 0,
    successes: 0,
    openedUntil: 0,
    lastFailureAt: null,
    phase: 'closed' as CircuitPhase,
    probeInFlight: false,
    reopenCount: 0,
    reason: null,
    probeStartedAt: 0,
  };
  states.set(provider, current);
  return current;
}

export function providerCircuitOpen(provider: GuardedProvider): boolean {
  const current = state(provider);
  const now = Date.now();
  // A probe that never reported back (for example its budget was used up) must
  // not lock the provider out for good, so another is allowed after a minute.
  const probeLost = current.phase === 'half_open' && now - current.probeStartedAt > 60_000;
  if ((current.phase === 'open' && current.openedUntil <= now) || probeLost) {
    // Admit exactly one probe after cooldown. Other callers remain blocked
    // until that probe records success or failure.
    current.probeStartedAt = now;
    current.phase = 'half_open';
    current.probeInFlight = true;
    current.openedUntil = 0;
    return false;
  }
  return current.phase === 'open' || current.phase === 'half_open';
}

export function recordProviderSuccess(provider: GuardedProvider): void {
  const current = state(provider);
  states.set(provider, {
    failures: 0,
    totalFailures: current.totalFailures,
    successes: current.successes + 1,
    openedUntil: 0,
    lastFailureAt: null,
    phase: 'closed',
    probeInFlight: false,
    reopenCount: 0,
    reason: null,
    probeStartedAt: 0,
  });
}

export function recordProviderFailure(provider: GuardedProvider): void {
  const current = state(provider);
  current.failures += 1;
  current.totalFailures += 1;
  current.lastFailureAt = Date.now();
  if (current.phase === 'half_open' || current.failures >= FAILURE_THRESHOLD) {
    current.phase = 'open';
    current.probeInFlight = false;
    current.reopenCount += 1;
    const cooldown = Math.min(15 * 60_000, OPEN_MS * (2 ** Math.min(current.reopenCount - 1, 4)));
    current.openedUntil = Date.now() + cooldown;
    current.reason = 'Repeated errors or rate limits';
  }
}

/** Stop using a provider for a known reason: plan used up, key rejected, blocked. */
export function pauseProvider(provider: GuardedProvider, ms: number, reason: string): void {
  const current = state(provider);
  current.totalFailures += 1;
  current.lastFailureAt = Date.now();
  current.phase = 'open';
  current.probeInFlight = false;
  current.reason = reason;
  current.openedUntil = Date.now() + ms;
}

/** For key/plan problems, which repeat on every call until someone acts. */
export function recordKeyOrPlanProblem(provider: GuardedProvider, status: number): boolean {
  if (status === 401 || status === 403) pauseProvider(provider, 60 * 60_000, 'API key was rejected');
  // Tavily uses 432 and 433 for a used-up plan.
  else if ([402, 432, 433].includes(status)) pauseProvider(provider, 6 * 60 * 60_000, 'Plan limit reached');
  else return false;
  return true;
}

export function resetProviderCircuits(): void {
  states.clear();
}

/** Only availability failures open the breaker; bad input stays visible to the caller. */
export function recordProviderResponse(provider: GuardedProvider, status: number): void {
  if (status === 429 || status >= 500) recordProviderFailure(provider);
  // Any other answer (even 404) proves the provider is reachable.
  else recordProviderSuccess(provider);
}

export function getProviderCircuitSnapshot() {
  return Array.from(states.entries()).map(([provider, current]) => ({
    provider,
    failures: current.failures,
    totalFailures: current.totalFailures,
    successes: current.successes,
    totalAttempts: current.totalFailures + current.successes,
    failureRate: current.totalFailures + current.successes > 0 ? current.totalFailures / (current.totalFailures + current.successes) : null,
    open: current.phase !== 'closed',
    phase: current.phase,
    probeInFlight: current.probeInFlight,
    reopenCount: current.reopenCount,
    openedUntil: current.openedUntil || null,
    reason: current.reason,
    lastFailureAt: current.lastFailureAt,
  }));
}
