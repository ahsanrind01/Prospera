import type { EnrichmentOutput } from '../../src/types';
import { logger } from '../core/logger';
import * as providerBudget from '../budget/providerBudgetTracker';
import { providerCircuitOpen, recordKeyOrPlanProblem, recordProviderFailure, recordProviderResponse } from '../budget/providerCircuitBreaker';

type PageSpeed = NonNullable<EnrichmentOutput['pageSpeed']>;

function pageSpeedKey(): string | null {
  // PAGESPEED_INSIGHTS_API_KEY is the older name and had its own on/off switch.
  const key = process.env.PAGESPEED_API_KEY?.trim() ||
    (process.env.PAGESPEED_INSIGHTS_ENABLED === 'true' ? process.env.PAGESPEED_INSIGHTS_API_KEY?.trim() : '');
  return key && !/^(YOUR|MY)_/i.test(key) ? key : null;
}

/** Google's mobile speed test. Returns undefined when it was not measured. */
export async function fetchPageSpeed(website: string | null | undefined): Promise<PageSpeed | undefined> {
  const key = pageSpeedKey();
  if (!website || !key || providerCircuitOpen('pagespeed')) return undefined;
  const reservation = providerBudget.tryReserve('pagespeed', 1);
  if (!reservation) return undefined;
  try {
    const endpoint = new URL('https://www.googleapis.com/pagespeedonline/v5/runPagespeed');
    endpoint.searchParams.set('url', website.startsWith('http') ? website : `https://${website}`);
    endpoint.searchParams.set('strategy', 'mobile');
    for (const category of ['performance', 'accessibility', 'seo', 'best-practices']) endpoint.searchParams.append('category', category);
    endpoint.searchParams.set('key', key);
    const response = await fetch(endpoint, { signal: AbortSignal.timeout(45_000) });
    // A 500 here usually means Google could not load this one website.
    if (!recordKeyOrPlanProblem('pagespeed', response.status) && response.status !== 500) recordProviderResponse('pagespeed', response.status);
    if (!response.ok) {
      logger.warn({ website, status: response.status }, '[PageSpeed] No result');
      return undefined;
    }
    const categories = ((await response.json()) as any)?.lighthouseResult?.categories || {};
    const score = (name: string) => typeof categories[name]?.score === 'number' ? Math.round(categories[name].score * 100) : undefined;
    return {
      performanceScore: score('performance'),
      accessibilityScore: score('accessibility'),
      seoScore: score('seo'),
      bestPracticesScore: score('best-practices'),
      fetchedAt: new Date().toISOString(),
    };
  } catch (error: any) {
    recordProviderFailure('pagespeed');
    logger.warn({ website, err: error?.message || String(error) }, '[PageSpeed] Test failed');
    return undefined;
  } finally {
    providerBudget.settleReservation(reservation, 1);
  }
}
