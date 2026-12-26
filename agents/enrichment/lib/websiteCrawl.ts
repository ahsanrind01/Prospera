import { logger } from '../../../lib/core/logger';
import { settleReservation, tryReserve } from '../../../lib/budget/providerBudgetTracker';
import { providerCircuitOpen, recordKeyOrPlanProblem, recordProviderResponse } from '../../../lib/budget/providerCircuitBreaker';
import { chooseInnerPages, pageKindOf, visibleTextOf } from '../featureParser';

export interface FirecrawlWebsiteResult {
  /** All pages together. */
  html: string;
  finalUrl: string;
  pages: Array<{ url: string; kind: string; words: number }>;
}

/**
 * One page costs one credit. The stronger proxy would cost five. The format
 * "html" has no head and no scripts, so the phone layout, the tools and the ads
 * of a site would all look missing: "rawHtml" is the page as it is.
 */
async function scrape(url: string, signal: AbortSignal): Promise<{ url: string; html: string; links: string[] } | null> {
  const response = await fetch('https://api.firecrawl.dev/v2/scrape', {
    method: 'POST',
    signal,
    headers: { Authorization: `Bearer ${process.env.FIRECRAWL_API_KEY?.trim()}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ url, formats: ['rawHtml', 'links'], onlyMainContent: false, removeBase64Images: true, proxy: 'basic', timeout: 15_000 }),
  });
  if (!recordKeyOrPlanProblem('firecrawl', response.status)) recordProviderResponse('firecrawl', response.status);
  if (!response.ok) {
    logger.warn({ url, status: response.status }, '[Firecrawl] The page could not be read');
    return null;
  }
  const data = ((await response.json()) as any)?.data;
  if (typeof data?.rawHtml !== 'string' || !data.rawHtml) return null;
  return { url: String(data.metadata?.sourceURL || data.metadata?.url || url), html: data.rawHtml.slice(0, 1_500_000), links: (Array.isArray(data.links) ? data.links : []).map(String) };
}

/** Reads the home page and the contact, about and booking pages of a site that we could not read ourselves. */
export async function crawlWebsiteWithFirecrawl(websiteUrl: string): Promise<FirecrawlWebsiteResult | null> {
  const key = process.env.FIRECRAWL_API_KEY?.trim();
  if (!key || /^(YOUR|MY)_/i.test(key) || process.env.FIRECRAWL_ENRICHMENT_ENABLED === 'false' || providerCircuitOpen('firecrawl')) return null;
  const maxPages = Math.max(1, Math.min(Number(process.env.FIRECRAWL_ENRICHMENT_MAX_PAGES || 4), 4));
  const reservation = tryReserve('firecrawl', maxPages);
  if (!reservation) {
    logger.warn({ websiteUrl }, '[Firecrawl] The free credits of this month are used up');
    return null;
  }
  const signal = AbortSignal.timeout(Math.max(10_000, Math.min(Number(process.env.FIRECRAWL_ENRICHMENT_TIMEOUT_MS || 45_000), 90_000)));
  const pages: Array<{ url: string; html: string; links: string[] }> = [];
  try {
    const home = await scrape(new URL(websiteUrl).href, signal);
    if (home) {
      pages.push(home);
      const host = (url: string) => { try { return new URL(url).hostname.replace(/^www\./, ''); } catch { return ''; } };
      const links = home.links.filter((link) => host(link) === host(home.url));
      const inner = chooseInnerPages(links, home.url).filter((url) => links.includes(url)).slice(0, maxPages - 1);
      for (const page of await Promise.all(inner.map((url) => scrape(url, signal).catch(() => null)))) if (page) pages.push(page);
    }
  } catch (error: any) {
    logger.warn({ url: websiteUrl, err: error?.message || String(error) }, '[Firecrawl] The website could not be read');
  }
  settleReservation(reservation, pages.length);
  if (!pages.length) return null;
  return {
    html: pages.map((page) => page.html).join('\n'),
    finalUrl: pages[0].url,
    pages: pages.map((page, index) => ({ url: page.url, kind: index === 0 ? 'home' : pageKindOf(page.url), words: visibleTextOf(page.html).split(/\s+/).length })),
  };
}
