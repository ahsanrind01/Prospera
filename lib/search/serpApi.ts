import { meteredLookup, readAnswer, type LookupOutcome } from '../budget/meteredLookup';
import { canSpend, isProviderConfigured } from '../budget/providerBudgetTracker';

/**
 * SerpAPI: 250 free searches every month, and one search costs one of them,
 * whatever it asks for. It finds businesses, shows who pays Google, and reads
 * reviews. Most of the month goes to finding; the rest stays for single leads.
 */
const KEPT_FOR_LEADS = 100;

export const serpApiKey = () => (isProviderConfigured('serpapi') ? (process.env.SERPAPI_KEY || process.env.SERPAPI_API_KEY)!.trim() : null);

export const canSearchForNewBusinesses = () => canSpend('serpapi', KEPT_FOR_LEADS + 1);
export const KEPT_FOR_LEADS_REASON = `the last ${KEPT_FOR_LEADS} free searches of this month are kept for checks of single leads`;

export type Row = Record<string, unknown>;
export const rowsOf = (value: unknown): Row[] => (Array.isArray(value) ? value.filter((row): row is Row => Boolean(row) && typeof row === 'object' && !Array.isArray(row)) : []);
export const textOf = (value: unknown) => (typeof value === 'string' ? value.trim() : '');

/** One search. The answer is whatever the provider sent, so every field has to be checked. */
export async function askSerpApi(engine: string, parameters: Record<string, string>, withinMs = 45_000): Promise<LookupOutcome<any>> {
  if (!serpApiKey()) return { status: 'skipped', value: null, reason: 'SERPAPI_KEY is not set' };
  return meteredLookup('serpapi', async () => {
    const query = new URLSearchParams({ engine, ...parameters, api_key: serpApiKey()! });
    const response = await fetch(`https://serpapi.com/search.json?${query}`, { signal: AbortSignal.timeout(withinMs) });
    return { value: await readAnswer('serpapi', response), units: 1 };
  });
}
