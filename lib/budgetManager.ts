import { apifyBudgetTracker } from './apifyBudgetTracker';
import { getProviderBudgetSnapshot, MeteredProvider, tryReserve as tryProviderReserve, settleReservation as settleProviderReservation } from './providerBudgetTracker';

export type BudgetProvider = MeteredProvider | `apify:${string}`;

/** Unified facade for provider and Apify budgets. It keeps existing provider
 * APIs compatible while giving orchestration/observability one vocabulary. */
export function getUnifiedBudgetSnapshot() {
  return [
    ...getProviderBudgetSnapshot().map((row) => ({ ...row, provider: row.provider as BudgetProvider, unit: 'credits' as const })),
    ...apifyBudgetTracker.getAccountBudgetSnapshot().accounts.map((row: any) => ({
      provider: `apify:${row.account}` as BudgetProvider,
      used: row.used,
      cap: row.cap,
      remaining: row.remaining,
      reserved: row.reserved,
      unit: 'usd' as const,
    })),
  ];
}

export function tryReserveBudget(provider: BudgetProvider, units: number): string | null {
  if (provider.startsWith('apify:')) {
    return apifyBudgetTracker.tryReserve(provider.slice('apify:'.length), units);
  }
  return tryProviderReserve(provider as MeteredProvider, units);
}

export function settleBudgetReservation(reservation: string | null, actualUnits?: number): void {
  if (!reservation) return;
  if (reservation.startsWith('apify_')) apifyBudgetTracker.settleReservation(reservation, actualUnits || 0);
  else settleProviderReservation(reservation, actualUnits);
}
