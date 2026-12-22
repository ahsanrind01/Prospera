import type { SearchProviderName } from '../../../src/types';
import { logger } from '../../../lib/core/logger';
import { settleReservation, tryReserve } from '../../../lib/budget/providerBudgetTracker';
import { providerCircuitOpen, recordKeyOrPlanProblem, recordProviderResponse } from '../../../lib/budget/providerCircuitBreaker';

export interface WebsitePageEvidence {
  url: string;
  title?: string;
  pageType: 'home' | 'contact' | 'about' | 'services' | 'booking' | 'menu' | 'pricing' | 'portfolio' | 'faq' | 'blog' | 'testimonials' | 'other';
  provider: 'native' | 'playwright' | 'firecrawl';
  observedAt: string;
  contentLength?: number;
  wordCount?: number;
  conversionSignals?: { form: boolean; phone: boolean; email: boolean; booking: boolean };
}

export interface ExternalWebsiteEvidence {
  provider: SearchProviderName;
  title: string;
  url: string;
  snippet: string;
  match: 'name_and_city' | 'official_domain' | 'related_result' | 'unverified';
  observedAt: string;
}

export interface FirecrawlWebsiteResult {
  html: string;
  pages: WebsitePageEvidence[];
  sourceUrls: string[];
  finalUrl: string;
  internalLinkCount?: number;
}

function usableKey(value?: string): boolean {
  return Boolean(value && !/^YOUR_|^MY_|^your_|^my_/i.test(value.trim()));
}

function classifyPage(url: string, title = ''): WebsitePageEvidence['pageType'] {
  const value = `${url} ${title}`.toLowerCase();
  if (/contact|get-in-touch|reach-us/.test(value)) return 'contact';
  if (/about|team|our-story/.test(value)) return 'about';
  if (/service|treatment|solution|practice/.test(value)) return 'services';
  if (/book|appointment|reserve|schedule/.test(value)) return 'booking';
  if (/menu|order|catering/.test(value)) return 'menu';
  if (/price|pricing|cost|rate/.test(value)) return 'pricing';
  if (/portfolio|our-work|case-study|projects|gallery/.test(value)) return 'portfolio';
  if (/faq|frequently-asked|questions/.test(value)) return 'faq';
  if (/blog|news|articles|resources/.test(value)) return 'blog';
  if (/testimonial|reviews|success-stor/.test(value)) return 'testimonials';
  return 'other';
}

function sameOrigin(candidate: string, origin: URL): boolean {
  try {
    const url = new URL(candidate, origin.href);
    return ['http:', 'https:'].includes(url.protocol) && url.origin === origin.origin;
  } catch {
    return false;
  }
}

function cleanHtml(value: unknown): string {
  return typeof value === 'string' ? value.slice(0, 1_500_000) : '';
}

function pageSignals(html: string): Pick<WebsitePageEvidence, 'wordCount' | 'conversionSignals'> {
  const text = html.replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>/gi, ' ').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
  return {
    wordCount: text ? text.split(/\s+/).length : 0,
    conversionSignals: {
      form: /<form\b/i.test(html),
      phone: /tel:|call\s+(?:us|now)|phone/i.test(html),
      email: /mailto:|[\w.+-]+@[\w.-]+\.[a-z]{2,}/i.test(html),
      booking: /book\s+(?:now|online)|appointment|schedule|reserve/i.test(text),
    },
  };
}

async function firecrawlScrape(apiKey: string, url: string, signal: AbortSignal): Promise<any | null> {
  const response = await fetch('https://api.firecrawl.dev/v2/scrape', {
    method: 'POST',
    signal,
    headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      url,
      formats: ['html', 'markdown', 'links'],
      onlyMainContent: false,
      removeBase64Images: true,
      // Keep the free-tier cost predictable. Escalation to Firecrawl's
      // enhanced proxy can cost up to 5 credits per request.
      proxy: 'basic',
      timeout: 15000,
    }),
  });
  if (!recordKeyOrPlanProblem('firecrawl', response.status)) recordProviderResponse('firecrawl', response.status);
  if (!response.ok) {
    logger.warn({ url, status: response.status }, '[Firecrawl] Website scrape returned non-200');
    return null;
  }
  const payload = await response.json() as any;
  return payload?.data || null;
}

export async function crawlWebsiteWithFirecrawl(websiteUrl: string): Promise<FirecrawlWebsiteResult | null> {
  const apiKey = process.env.FIRECRAWL_API_KEY?.trim();
  const enabled = process.env.FIRECRAWL_ENRICHMENT_ENABLED !== 'false';
  if (!enabled || !usableKey(apiKey) || providerCircuitOpen('firecrawl')) return null;

  const maxPages = Math.max(1, Math.min(Number(process.env.FIRECRAWL_ENRICHMENT_MAX_PAGES || 4), 6));
  const reservation = tryReserve('firecrawl', maxPages);
  if (!reservation) {
    logger.warn({ websiteUrl, maxPages }, '[Firecrawl] Monthly page budget exhausted; skipping crawl');
    return null;
  }
  const timeoutMs = Math.max(10_000, Math.min(Number(process.env.FIRECRAWL_ENRICHMENT_TIMEOUT_MS || 45_000), 90_000));
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const origin = new URL(websiteUrl);
    const home = await firecrawlScrape(apiKey!, origin.href, controller.signal);
    if (!home) {
      settleReservation(reservation, 0);
      return null;
    }

    const homeUrl = String(home.metadata?.sourceURL || home.metadata?.url || origin.href);
    const homeHtml = cleanHtml(home.html) || cleanHtml(home.markdown);
    const pages: WebsitePageEvidence[] = [{
      url: homeUrl,
      title: typeof home.metadata?.title === 'string' ? home.metadata.title : undefined,
      pageType: 'home',
      provider: 'firecrawl',
      observedAt: new Date().toISOString(),
      contentLength: homeHtml.length,
      ...pageSignals(homeHtml),
    }];
    const htmlParts = [homeHtml];
    const links = Array.isArray(home.links) ? home.links : [];
    const selectedUrls: string[] = Array.from(new Set(links.map((link: unknown) => String(link)).filter((link: string) => sameOrigin(link, origin))))
      .map((link) => String(link));
    const selected = selectedUrls
      .map((url) => ({ url, pageType: classifyPage(url) }))
      .sort((a, b) => Number(a.pageType === 'other') - Number(b.pageType === 'other'))
      .slice(0, Math.max(0, maxPages - 1));

    for (const selectedPage of selected) {
      if (controller.signal.aborted) break;
      try {
        const data = await firecrawlScrape(apiKey!, selectedPage.url, controller.signal);
        if (!data) continue;
        const pageUrl = String(data.metadata?.sourceURL || data.metadata?.url || selectedPage.url);
        const pageHtml = cleanHtml(data.html) || cleanHtml(data.markdown);
        if (!pageHtml) continue;
        htmlParts.push(pageHtml);
        pages.push({
          url: pageUrl,
          title: typeof data.metadata?.title === 'string' ? data.metadata.title : undefined,
          pageType: selectedPage.pageType,
          provider: 'firecrawl',
          observedAt: new Date().toISOString(),
          contentLength: pageHtml.length,
          ...pageSignals(pageHtml),
        });
      } catch (err: any) {
        logger.warn({ url: selectedPage.url, err: err?.message || String(err) }, '[Firecrawl] Secondary page scrape failed');
      }
    }

    settleReservation(reservation, pages.length);
    return { html: htmlParts.join('\n'), pages, sourceUrls: pages.map((page) => page.url), finalUrl: homeUrl, internalLinkCount: selectedUrls.length };
  } catch (err: any) {
    logger.warn({ url: websiteUrl, err: err?.message || String(err) }, '[Firecrawl] Targeted website crawl failed gracefully');
    settleReservation(reservation, 0);
    return null;
  } finally {
    clearTimeout(timeout);
  }
}
