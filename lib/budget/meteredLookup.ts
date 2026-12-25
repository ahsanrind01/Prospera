import { logger } from '../core/logger';
import { MeteredProvider, settleReservation, tryReserve } from './providerBudgetTracker';
import { providerCircuitOpen, recordKeyOrPlanProblem, recordProviderFailure, recordProviderResponse } from './providerCircuitBreaker';

/** The provider answered, but not with data: bad key, used-up plan, refused request. */
export class LookupFailed extends Error {}

/** Reads the answer; a refusal pauses the provider when asking again cannot help. */
export async function readAnswer(provider: MeteredProvider, response: Response): Promise<any> {
  const payload = await response.json().catch(() => ({}));
  if (response.ok) {
    recordProviderResponse(provider, response.status);
    return payload;
  }
  if (!recordKeyOrPlanProblem(provider, response.status)) recordProviderResponse(provider, response.status);
  const detail = payload?.errors?.[0]?.details || payload?.message || payload?.error;
  throw new LookupFailed(`HTTP ${response.status}${typeof detail === 'string' ? `: ${detail.slice(0, 160)}` : ''}`);
}

export type LookupOutcome<T> =
  | { status: 'completed'; value: T; reason: null }
  | { status: 'skipped' | 'failed'; value: null; reason: string };

/** One call to a service with a free monthly allowance: breaker, budget and error handling. */
export async function meteredLookup<T>(provider: MeteredProvider, run: () => Promise<{ value: T; units: number }>): Promise<LookupOutcome<T>> {
  if (providerCircuitOpen(provider)) return { status: 'skipped', value: null, reason: 'it is paused after repeated errors, a used-up plan or a rejected key' };
  const reservation = tryReserve(provider, 1);
  if (!reservation) return { status: 'skipped', value: null, reason: 'its free credits for this month are used up' };
  try {
    const { value, units } = await run();
    settleReservation(reservation, units);
    return { status: 'completed', value, reason: null };
  } catch (error) {
    settleReservation(reservation, 0);
    if (!(error instanceof LookupFailed)) recordProviderFailure(provider);
    const reason = error instanceof LookupFailed ? error.message : 'no usable answer';
    logger.warn({ provider, reason }, '[MeteredLookup] Lookup failed');
    return { status: 'failed', value: null, reason };
  }
}
