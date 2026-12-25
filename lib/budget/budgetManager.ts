import { apifyBudgetTracker } from './apifyBudgetTracker';
import { getProviderBudgetSnapshot, type MeteredProvider } from './providerBudgetTracker';

export type BudgetProvider = MeteredProvider | `apify:${string}`;

/** What every metered service has used this month, in one list. */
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
