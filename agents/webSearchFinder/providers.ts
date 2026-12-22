import { SearchProviderName, SearchProviderOutcomeStatus } from '../../src/types';
import { isProviderConfigured, settleReservation, tryReserve } from '../../lib/budget/providerBudgetTracker';
import { pauseProvider, providerCircuitOpen, recordProviderFailure, recordProviderResponse } from '../../lib/budget/providerCircuitBreaker';
import { logger } from '../../lib/core/logger';
import { SearchResultItem, SearchProviderResponse } from './types';
import { getFromCache, setToCache } from './cache';
import { canonicalSearchUrl } from './classifier';

export function isSearchResponseBlocked(html: string, statusCode: number = 200): boolean {
  // DuckDuckGo answers bots with 202 and an "anomaly" puzzle page.
  if ([202, 403, 429, 503].includes(statusCode)) return true;
  const lower = html.toLowerCase();
  return (
    lower.includes('anomaly-modal') ||
    lower.includes('detected unusual traffic') ||
    lower.includes('verify you are human') ||
    lower.includes('challenge-running') ||
    lower.includes('cf-browser-verification') ||
    lower.includes('g-recaptcha') ||
    lower.includes('please complete the captcha') ||
    lower.includes('access denied') ||
    (html.trim().length < 500 && !lower.includes('result__body'))
  );
}

function plainText(html: string): string {
  return html
    .replace(/<[^>]+>/g, '')
    .replace(/&quot;/gi, '"').replace(/&#x27;|&#39;|&apos;/gi, "'").replace(/&nbsp;/gi, ' ')
    .replace(/&lt;/gi, '<').replace(/&gt;/gi, '>').replace(/&amp;/gi, '&')
    .replace(/\s+/g, ' ').trim();
}

/** DuckDuckGo links go through //duckduckgo.com/l/?uddg=<real address>. */
function unwrapDuckDuckGoUrl(href: string): string {
  const decoded = plainText(href);
  try {
    const url = new URL(decoded, 'https://duckduckgo.com');
    return url.searchParams.get('uddg') || url.toString();
  } catch {
    return decoded;
  }
}

export function parseOrganicSearchResults(html: string, query: string): SearchResultItem[] {
  const items: SearchResultItem[] = [];
  const now = new Date().toISOString();
  // Split rather than match to </div>: result blocks contain nested divs.
  const blocks = html.split(/<div[^>]*class=["'][^"']*\bresult__body\b[^"']*["'][^>]*>/i).slice(1);
  for (const block of blocks) {
    const link = block.match(/<a\b[^>]*class=["'][^"']*\bresult__a\b[^"']*["'][^>]*>([\s\S]*?)<\/a>/i);
    const href = link?.[0].match(/\bhref=["']([^"']+)["']/i)?.[1];
    const snippet = block.match(/class=["'][^"']*\bresult__snippet\b[^"']*["'][^>]*>([\s\S]*?)<\/(?:a|div|td)>/i);
    const title = link ? plainText(link[1]) : '';
    const url = href ? unwrapDuckDuckGoUrl(href) : '';
    if (!title || !url || /(^|\.)duckduckgo\.com\/y\.js/i.test(url)) continue; // y.js = adverts
    items.push({
      resultId: `duckduckgo-${items.length + 1}`,
      provider: 'duckduckgo',
      query,
      rank: items.length + 1,
      title,
      url: canonicalSearchUrl(url),
      snippet: snippet ? plainText(snippet[1]) : '',
      retrievedAt: now,
    });
  }
  return items;
}

type RawResult = { title: unknown; url: unknown; snippet: unknown };

interface ProviderCall {
  limit?: number;
  cacheKey?: string;
  /** Credits set aside before the request; corrected from the response. */
  reserveUnits?: number;
  timeoutMs?: number;
  request: (signal: AbortSignal) => Promise<Response>;
  read: (response: Response) => Promise<{ results: RawResult[]; credits?: number } | 'blocked'>;
}

const HOUR_MS = 60 * 60 * 1000;

/** One request to one provider: cache, budget, breaker, timeout and status handling. */
async function callProvider(provider: SearchProviderName, query: string, call: ProviderCall): Promise<SearchProviderResponse> {
  const limit = call.limit ?? 10;
  const cacheKey = call.cacheKey ?? query;
  const cached = getFromCache(provider, cacheKey, limit);
  if (cached) return cached;

  const startedAt = Date.now();
  const answer = (status: SearchProviderOutcomeStatus, extra: Partial<SearchProviderResponse> = {}): SearchProviderResponse => ({
    provider, status, query, results: [], latencyMs: Date.now() - startedAt, retrievedAt: new Date().toISOString(), ...extra,
  });

  let reservation: string | null = null;
  if (provider !== 'duckduckgo') {
    if (!isProviderConfigured(provider)) return answer('provider_error', { error: `${provider} is not configured or is switched off` });
    reservation = tryReserve(provider, call.reserveUnits ?? 1);
    if (!reservation) return answer('budget_exhausted', { error: `${provider} monthly budget is used up` });
  }
  const settle = (units: number) => { settleReservation(reservation, units); reservation = null; };

  try {
    const response = await call.request(AbortSignal.timeout(call.timeoutMs ?? 20_000));
    const statusCode = response.status;
    if (!response.ok || (provider === 'duckduckgo' && statusCode !== 200)) {
      settle(0);
      const error = `${provider} returned HTTP ${statusCode}`;
      if ([402, 432, 433].includes(statusCode)) {
        pauseProvider(provider, 6 * HOUR_MS, 'Plan limit reached');
        return answer('budget_exhausted', { statusCode, error });
      }
      if (statusCode === 401) {
        pauseProvider(provider, HOUR_MS, 'API key was rejected');
        return answer('provider_error', { statusCode, error });
      }
      if (provider === 'duckduckgo') pauseProvider(provider, HOUR_MS, 'Blocked automated searches');
      else recordProviderResponse(provider, statusCode);
      return answer([202, 403, 429].includes(statusCode) ? 'blocked' : 'provider_error', { statusCode, error });
    }

    let payload: { results: RawResult[]; credits?: number } | 'blocked';
    try {
      payload = await call.read(response);
    } catch {
      settle(call.reserveUnits ?? 1);
      recordProviderFailure(provider);
      return answer('parser_failed', { statusCode, error: `Could not read the response from ${provider}` });
    }
    if (payload === 'blocked') {
      pauseProvider(provider, HOUR_MS, 'Blocked automated searches');
      return answer('blocked', { statusCode, error: `${provider} returned a robot check` });
    }

    const creditsUsed = payload.credits ?? call.reserveUnits ?? 1;
    settle(creditsUsed);
    recordProviderResponse(provider, statusCode);
    const now = new Date().toISOString();
    const results: SearchResultItem[] = payload.results
      .map((item, index) => ({
        resultId: `${provider}-${index + 1}`,
        provider,
        query,
        rank: index + 1,
        title: String(item.title || ''),
        url: item.url ? canonicalSearchUrl(String(item.url)) : '',
        snippet: String(item.snippet || ''),
        retrievedAt: now,
      }))
      .filter((item) => item.title && item.url);
    const result = answer(results.length > 0 ? 'success' : 'empty', { results, statusCode, creditsUsed });
    setToCache(provider, cacheKey, limit, result);
    return result;
  } catch (error: any) {
    settle(0);
    recordProviderFailure(provider);
    const timedOut = error?.name === 'TimeoutError' || error?.name === 'AbortError' || /timeout|aborted/i.test(String(error?.message));
    // Never log the raw error object: SerpAPI carries its key in the address.
    return answer(timedOut ? 'timeout' : 'provider_error', { error: timedOut ? `${provider} did not answer in time` : `${provider} request failed` });
  }
}

export function fetchDuckDuckGoSearch(query: string): Promise<SearchProviderResponse> {
  return callProvider('duckduckgo', query, {
    timeoutMs: 6_000,
    request: (signal) => fetch(`https://html.duckduckgo.com/html/?q=${encodeURIComponent(query)}`, {
      signal,
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36',
        Accept: 'text/html,application/xhtml+xml',
        'Accept-Language': 'en-US,en;q=0.9',
      },
    }),
    read: async (response) => {
      const html = await response.text();
      return isSearchResponseBlocked(html, response.status) ? 'blocked' : { results: parseOrganicSearchResults(html, query), credits: 0 };
    },
  });
}

/** Tavily reads plain language and takes domains as a field, not Google operators. */
function toTavilyQuery(query: string): { query: string; domains: string[] } {
  const domains = [...query.matchAll(/(?:^|\s)site:([^\s/]+)\/?/gi)].map((match) => match[1].toLowerCase());
  const text = query.replace(/(?:^|\s)-?(?:site|inurl|intitle):\S+/gi, ' ').replace(/[()]/g, ' ').replace(/\bOR\b/g, ' ').replace(/\s+/g, ' ').trim();
  return { query: text.slice(0, 400), domains };
}

export function fetchTavilySearch(query: string, limit: number = 10): Promise<SearchProviderResponse> {
  const plain = toTavilyQuery(query);
  return callProvider('tavily', query, {
    limit,
    request: (signal) => fetch('https://api.tavily.com/search', {
      method: 'POST',
      signal,
      headers: { Authorization: `Bearer ${process.env.TAVILY_API_KEY?.trim()}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        query: plain.query,
        search_depth: 'basic',
        max_results: Math.max(1, Math.min(limit, 20)),
        include_answer: false,
        include_usage: true,
        ...(plain.domains.length ? { include_domains: plain.domains } : {}),
      }),
    }),
    read: async (response) => {
      const payload: any = await response.json();
      return {
        results: (payload?.results || []).map((item: any) => ({ title: item.title, url: item.url, snippet: item.content })),
        credits: Number(payload?.usage?.credits) || 1,
      };
    },
  });
}

export function serpApiKey(): string | undefined {
  return (process.env.SERPAPI_KEY || process.env.SERPAPI_API_KEY)?.trim();
}

export function fetchSerpApiSearch(query: string, engine: 'google' | 'bing' = 'google'): Promise<SearchProviderResponse> {
  const selectedEngine = process.env.SERPAPI_ENGINE === 'bing' ? 'bing' : engine;
  return callProvider('serpapi', query, {
    cacheKey: `${selectedEngine}:${query}`,
    request: (signal) => fetch(`https://serpapi.com/search.json?${new URLSearchParams({ q: query, engine: selectedEngine, api_key: serpApiKey() || '' })}`, { signal }),
    read: async (response) => {
      const payload: any = await response.json();
      return { results: (payload?.organic_results || []).map((item: any) => ({ title: item.title, url: item.link, snippet: item.snippet })), credits: 1 };
    },
  });
}

export function fetchFirecrawlSearch(query: string, limit: number = 10): Promise<SearchProviderResponse> {
  return callProvider('firecrawl', query, {
    limit,
    reserveUnits: 2, // 2 credits per 10 results
    request: (signal) => fetch('https://api.firecrawl.dev/v2/search', {
      method: 'POST',
      signal,
      headers: { Authorization: `Bearer ${process.env.FIRECRAWL_API_KEY?.trim()}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ query, limit: Math.max(1, Math.min(limit, 10)), sources: ['web'] }),
    }),
    read: async (response) => {
      const payload: any = await response.json();
      return {
        results: (payload?.data?.web || []).map((item: any) => ({ title: item.title, url: item.url, snippet: item.description || item.snippet })),
        credits: Number(payload?.creditsUsed) || 2,
      };
    },
  });
}

/**
 * discover: many businesses for a category. Tavily has the largest free
 *           allowance and returns page text, which the extraction step needs.
 * lookup:   one exact page (a profile, an official website). Real Google
 *           results are the most accurate, but only 250 a month are free, so
 *           they are kept for this.
 * DuckDuckGo has no API and blocks servers, so it is only ever the last try.
 */
export type SearchPurpose = 'discover' | 'lookup';

export const SEARCH_ORDER: Record<SearchPurpose, SearchProviderName[]> = {
  discover: ['tavily', 'firecrawl', 'serpapi', 'duckduckgo'],
  lookup: ['serpapi', 'firecrawl', 'tavily', 'duckduckgo'],
};

const FETCHERS: Record<SearchProviderName, (query: string, limit: number) => Promise<SearchProviderResponse>> = {
  tavily: fetchTavilySearch,
  firecrawl: fetchFirecrawlSearch,
  serpapi: (query) => fetchSerpApiSearch(query),
  duckduckgo: (query) => fetchDuckDuckGoSearch(query),
};

export interface WebSearchOutcome {
  results: SearchResultItem[];
  /** The provider whose results met the need, or the last one that returned any. */
  provider: SearchProviderName | null;
  attempted: SearchProviderName[];
  /** False when no provider gave a real answer, so "nothing found" is unproven. */
  answered: boolean;
}

/** Tries providers best-first and stops once enough useful results are in hand. */
export async function searchWeb(
  query: string,
  options: { purpose: SearchPurpose; limit?: number; minUseful?: number; isUseful?: (result: SearchResultItem) => boolean },
): Promise<WebSearchOutcome> {
  const outcome: WebSearchOutcome = { results: [], provider: null, attempted: [], answered: false };
  const seen = new Set<string>();
  for (const provider of SEARCH_ORDER[options.purpose]) {
    if (provider !== 'duckduckgo' && !isProviderConfigured(provider)) continue;
    if (providerCircuitOpen(provider)) continue;
    outcome.attempted.push(provider);
    const response = await FETCHERS[provider](query, options.limit ?? 10);
    if (response.status !== 'success' && response.status !== 'empty') {
      logger.info({ provider, status: response.status, error: response.error }, '[WebSearch] Provider could not answer; trying the next one');
      continue;
    }
    outcome.answered = true;
    for (const result of response.results) {
      if (seen.has(result.url)) continue;
      seen.add(result.url);
      outcome.results.push(result);
    }
    if (response.results.length) outcome.provider = provider;
    const useful = options.isUseful ? outcome.results.filter(options.isUseful).length : outcome.results.length;
    if (useful >= (options.minUseful ?? 1)) break;
  }
  return outcome;
}
