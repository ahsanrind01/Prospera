import { MeteredProvider } from './providerBudgetTracker';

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
};

const states = new Map<MeteredProvider, CircuitState>();
const FAILURE_THRESHOLD = Math.max(2, Number(process.env.PROVIDER_BREAKER_FAILURE_THRESHOLD || 3));
const OPEN_MS = Math.max(30_000, Number(process.env.PROVIDER_BREAKER_COOLDOWN_MS || 300_000));

function state(provider: MeteredProvider): CircuitState {
  const current = states.get(provider) || {
    failures: 0,
    totalFailures: 0,
    successes: 0,
    openedUntil: 0,
    lastFailureAt: null,
    phase: 'closed' as CircuitPhase,
    probeInFlight: false,
    reopenCount: 0,
  };
  states.set(provider, current);
  return current;
}

export function providerCircuitOpen(provider: MeteredProvider): boolean {
  const current = state(provider);
  const now = Date.now();
  if (current.phase === 'open' && current.openedUntil <= now) {
    // Admit exactly one probe after cooldown. Other callers remain blocked
    // until that probe records success or failure.
    current.phase = 'half_open';
    current.probeInFlight = true;
    current.openedUntil = 0;
    return false;
  }
  return current.phase === 'open' || current.phase === 'half_open';
}

export function recordProviderSuccess(provider: MeteredProvider): void {
  const current = state(provider);
  states.set(provider, {
    failures: 0,
    totalFailures: current.totalFailures,
    successes: current.successes + 1,
    openedUntil: 0,
    lastFailureAt: null,
    phase: 'closed',
    probeInFlight: false,
    reopenCount: current.reopenCount,
  });
}

export function recordProviderFailure(provider: MeteredProvider): void {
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
  }
}

/** Only availability failures open the breaker; bad input/auth must remain visible. */
export function recordProviderResponse(provider: MeteredProvider, status: number): void {
  if (status === 429 || status >= 500) recordProviderFailure(provider);
  else if (status >= 200 && status < 400) recordProviderSuccess(provider);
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
    lastFailureAt: current.lastFailureAt,
  }));
}
