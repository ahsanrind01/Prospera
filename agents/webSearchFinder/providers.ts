import { SearchProviderName, SearchProviderOutcomeStatus } from '../../src/types';
import { settleReservation, tryReserve } from '../../lib/budget/providerBudgetTracker';
import { SearchResultItem, SearchProviderResponse } from './types';
import { getFromCache, setToCache } from './cache';
import { canonicalSearchUrl } from './classifier';

export function isSearchResponseBlocked(html: string, statusCode: number = 200): boolean {
  if (statusCode === 403 || statusCode === 429 || statusCode === 503) {
    return true;
  }
  const lower = html.toLowerCase();
  if (
    lower.includes('detected unusual traffic') ||
    lower.includes('verify you are human') ||
    lower.includes('challenge-running') ||
    lower.includes('cf-browser-verification') ||
    lower.includes('g-recaptcha') ||
    lower.includes('please complete the captcha') ||
    lower.includes('access denied') ||
    (statusCode === 200 && html.trim().length < 500 && !lower.includes('result__body'))
  ) {
    return true;
  }
  return false;
}

export function parseOrganicSearchResults(html: string, query: string): SearchResultItem[] {
  const items: SearchResultItem[] = [];
  const genericBlockRegex = /<div[^>]*class=["']result__body["'][^>]*>([\s\S]*?)<\/div>/gi;
  const blocks = html.match(genericBlockRegex) || [];
  const now = new Date().toISOString();

  let rank = 1;
  for (const block of blocks) {
    const titleMatch =
      block.match(/<a[^>]*class=["']result__title[^"']*["'][^>]*>([\s\S]*?)<\/a>/i) ||
      block.match(/<h2[^>]*>([\s\S]*?)<\/h2>/i);
    const urlMatch = block.match(/<a[^>]*class=["']result__url["'][^>]*href=["']([^"']+)["'][^>]*>/i);
    const snippetMatch =
      block.match(/<a[^>]*class=["']result__snippet[^"']*["'][^>]*>([\s\S]*?)<\/a>/i) ||
      block.match(/class=["']result__snippet["']>([\s\S]*?)<\//i);

    const title = titleMatch ? titleMatch[1].replace(/<[^>]+>/g, '').trim() : '';
    const rawUrl = urlMatch ? urlMatch[1].trim() : '';
    const snippet = snippetMatch ? snippetMatch[1].replace(/<[^>]+>/g, '').trim() : '';

    if (title && (snippet || rawUrl)) {
      items.push({
        resultId: `duckduckgo-${rank}`,
        provider: 'duckduckgo',
        query,
        rank,
        title,
        url: canonicalSearchUrl(rawUrl),
        snippet,
        retrievedAt: now,
      });
      rank++;
    }
  }

  return items;
}

export async function fetchDuckDuckGoSearch(query: string): Promise<SearchProviderResponse> {
  const cached = getFromCache('duckduckgo', query);
  if (cached) return cached;

  const startTime = Date.now();
  const url = `https://html.duckduckgo.com/html/?q=${encodeURIComponent(query)}`;
  let timeout: ReturnType<typeof setTimeout> | undefined;

  try {
    const controller = new AbortController();
    timeout = setTimeout(() => controller.abort(), 6000);

    const response = await fetch(url, {
      signal: controller.signal,
      headers: {
        'User-Agent':
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36',
        Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
        'Accept-Language': 'en-US,en;q=0.9',
      },
    });

    clearTimeout(timeout);
    const latencyMs = Date.now() - startTime;

    if (!response.ok) {
      const isBlocked = isSearchResponseBlocked('', response.status);
      const res: SearchProviderResponse = {
        provider: 'duckduckgo',
        status: isBlocked ? 'blocked' : 'provider_error',
        query,
        results: [],
        statusCode: response.status,
        latencyMs,
        error: `HTTP ${response.status} from DuckDuckGo`,
        retrievedAt: new Date().toISOString(),
      };
      return res;
    }

    const html = await response.text();
    if (isSearchResponseBlocked(html, response.status)) {
      return {
        provider: 'duckduckgo',
        status: 'blocked',
        query,
        results: [],
        statusCode: response.status,
        latencyMs,
        error: 'DuckDuckGo returned CAPTCHA or blocking challenge',
        retrievedAt: new Date().toISOString(),
      };
    }

    const results = parseOrganicSearchResults(html, query);
    const outcomeStatus: SearchProviderOutcomeStatus = results.length > 0 ? 'success' : 'empty';
    const res: SearchProviderResponse = {
      provider: 'duckduckgo',
      status: outcomeStatus,
      query,
      results,
      statusCode: response.status,
      latencyMs,
      retrievedAt: new Date().toISOString(),
    };
    setToCache('duckduckgo', query, 10, res);
    return res;
  } catch (err: any) {
    const latencyMs = Date.now() - startTime;
    const isTimeout = err.name === 'AbortError' || /timeout|aborted/i.test(err.message);
    return {
      provider: 'duckduckgo',
      status: isTimeout ? 'timeout' : 'provider_error',
      query,
      results: [],
      latencyMs,
      error: err.message || 'Unknown DuckDuckGo fetch error',
      retrievedAt: new Date().toISOString(),
    };
  } finally {
    if (timeout) clearTimeout(timeout);
  }
}

export async function fetchTavilySearch(
  query: string,
  limit: number = 10
): Promise<SearchProviderResponse> {
  const cached = getFromCache('tavily', query, limit);
  if (cached) return cached;

  const startTime = Date.now();
  const apiKey = process.env.TAVILY_API_KEY?.trim();
  const enabled = process.env.TAVILY_ENABLED !== 'false';

  if (!enabled || !apiKey || /^YOUR_|^MY_|^your_|^my_/i.test(apiKey)) {
    return {
      provider: 'tavily',
      status: 'provider_error',
      query,
      results: [],
      latencyMs: 0,
      error: 'TAVILY_API_KEY is not configured or disabled',
      retrievedAt: new Date().toISOString(),
    };
  }

  let reservation: string | null = null;
  let settled = false;
  const settleOnce = (units: number) => {
    if (reservation && !settled) {
      settled = true;
      settleReservation(reservation, units);
    }
  };

  let timeout: ReturnType<typeof setTimeout> | undefined;

  try {
    reservation = tryReserve('tavily', 1);
    if (!reservation) {
      return {
        provider: 'tavily',
        status: 'budget_exhausted',
        query,
        results: [],
        latencyMs: Date.now() - startTime,
        error: 'Tavily budget reservation exhausted',
        retrievedAt: new Date().toISOString(),
      };
    }

    const maxLimit = Math.max(1, Math.min(limit, 10));
    const controller = new AbortController();
    timeout = setTimeout(() => controller.abort(), 20000);

    const response = await fetch('https://api.tavily.com/search', {
      method: 'POST',
      signal: controller.signal,
      headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        query,
        search_depth: 'basic',
        max_results: maxLimit,
        include_answer: false,
        include_raw_content: false,
        include_images: false,
      }),
    });

    clearTimeout(timeout);
    const latencyMs = Date.now() - startTime;

    if (!response.ok) {
      settleOnce(0);
      return {
        provider: 'tavily',
        status: response.status === 429 || response.status === 403 ? 'blocked' : 'provider_error',
        query,
        results: [],
        statusCode: response.status,
        latencyMs,
        error: `Tavily returned HTTP ${response.status}`,
        retrievedAt: new Date().toISOString(),
      };
    }

    let payload: any;
    try {
      payload = await response.json();
    } catch {
      settleOnce(0);
      return {
        provider: 'tavily',
        status: 'parser_failed',
        query,
        results: [],
        statusCode: response.status,
        latencyMs,
        error: 'Failed to parse JSON response from Tavily',
        retrievedAt: new Date().toISOString(),
      };
    }

    const rawItems = Array.isArray(payload?.results) ? payload.results : [];
    settleOnce(Number(payload?.creditsUsed) || 1);

    const now = new Date().toISOString();
    const results: SearchResultItem[] = rawItems
      .map((item: any, idx: number) => ({
        resultId: `tavily-${idx + 1}`,
        provider: 'tavily' as const,
        query,
        rank: idx + 1,
        title: String(item.title || ''),
        url: canonicalSearchUrl(String(item.url || '')),
        snippet: String(item.content || item.snippet || ''),
        contentProvider: 'tavily' as const,
        retrievedAt: now,
      }))
      .filter((item: SearchResultItem) => item.title && item.url);

    const outcomeStatus: SearchProviderOutcomeStatus = results.length > 0 ? 'success' : 'empty';
    const res: SearchProviderResponse = {
      provider: 'tavily',
      status: outcomeStatus,
      query,
      results,
      statusCode: response.status,
      latencyMs,
      creditsUsed: Number(payload?.creditsUsed) || 1,
      retrievedAt: now,
    };
    setToCache('tavily', query, limit, res);
    return res;
  } catch (err: any) {
    settleOnce(0);
    const latencyMs = Date.now() - startTime;
    const isTimeout = err.name === 'AbortError' || /timeout|aborted/i.test(err.message);
    return {
      provider: 'tavily',
      status: isTimeout ? 'timeout' : 'provider_error',
      query,
      results: [],
      latencyMs,
      error: err.message || 'Tavily search exception',
      retrievedAt: new Date().toISOString(),
    };
  } finally {
    if (timeout) clearTimeout(timeout);
  }
}

export async function fetchTavilySearchResults(
  query: string,
  limit: number = 10
): Promise<SearchResultItem[]> {
  /** @deprecated Use fetchTavilySearch when provider status is needed. */
  const res = await fetchTavilySearch(query, limit);
  return res.results;
}

export async function fetchSerpApiSearch(
  query: string,
  engine: 'google' | 'bing' = 'google'
): Promise<SearchProviderResponse> {
  const cached = getFromCache('serpapi', query);
  if (cached) return cached;

  const startTime = Date.now();
  const serpApiKey = process.env.SERPAPI_KEY?.trim();
  const selectedEngine = process.env.SERPAPI_ENGINE === 'bing' ? 'bing' : engine;

  if (!serpApiKey || serpApiKey === 'YOUR_SERPAPI_KEY' || /^YOUR_/i.test(serpApiKey)) {
    return {
      provider: 'serpapi',
      status: 'provider_error',
      query,
      results: [],
      latencyMs: 0,
      error: 'SERPAPI_KEY is not configured',
      retrievedAt: new Date().toISOString(),
    };
  }

  let reservation: string | null = null;
  let settled = false;
  const settleOnce = (units: number) => {
    if (reservation && !settled) {
      settled = true;
      settleReservation(reservation, units);
    }
  };

  let timeout: ReturnType<typeof setTimeout> | undefined;

  try {
    reservation = tryReserve('serpapi', 1);
    if (!reservation) {
      return {
        provider: 'serpapi',
        status: 'budget_exhausted',
        query,
        results: [],
        latencyMs: Date.now() - startTime,
        error: 'SerpAPI budget reservation exhausted',
        retrievedAt: new Date().toISOString(),
      };
    }

    const controller = new AbortController();
    timeout = setTimeout(() => controller.abort(), 20000);

    const response = await fetch(
      `https://serpapi.com/search.json?q=${encodeURIComponent(query)}&api_key=${serpApiKey}&engine=${selectedEngine}`,
      { signal: controller.signal }
    );

    clearTimeout(timeout);
    const latencyMs = Date.now() - startTime;

    if (!response.ok) {
      settleOnce(0);
      return {
        provider: 'serpapi',
        status: response.status === 429 || response.status === 403 ? 'blocked' : 'provider_error',
        query,
        results: [],
        statusCode: response.status,
        latencyMs,
        error: `SerpAPI returned HTTP ${response.status}`,
        retrievedAt: new Date().toISOString(),
      };
    }

    let data: any;
    try {
      data = await response.json();
    } catch {
      settleOnce(0);
      return {
        provider: 'serpapi',
        status: 'parser_failed',
        query,
        results: [],
        statusCode: response.status,
        latencyMs,
        error: 'Failed to parse JSON response from SerpAPI',
        retrievedAt: new Date().toISOString(),
      };
    }

    settleOnce(1);
    const now = new Date().toISOString();
    const results: SearchResultItem[] = [];

    if (Array.isArray(data.organic_results)) {
      data.organic_results.forEach((item: any, idx: number) => {
        if (item.title && item.link) {
          results.push({
            resultId: `serpapi-${idx + 1}`,
            provider: 'serpapi',
            query,
            rank: idx + 1,
            title: String(item.title || ''),
            url: canonicalSearchUrl(String(item.link || '')),
            snippet: String(item.snippet || ''),
            retrievedAt: now,
          });
        }
      });
    }

    const outcomeStatus: SearchProviderOutcomeStatus = results.length > 0 ? 'success' : 'empty';
    const res: SearchProviderResponse = {
      provider: 'serpapi',
      status: outcomeStatus,
      query,
      results,
      statusCode: response.status,
      latencyMs,
      creditsUsed: 1,
      retrievedAt: now,
    };
    setToCache('serpapi', query, 10, res);
    return res;
  } catch (err: any) {
    settleOnce(0);
    const latencyMs = Date.now() - startTime;
    const isTimeout = err.name === 'AbortError' || /timeout|aborted/i.test(err.message);
    return {
      provider: 'serpapi',
      status: isTimeout ? 'timeout' : 'provider_error',
      query,
      results: [],
      latencyMs,
      error: err.message || 'SerpAPI search exception',
      retrievedAt: new Date().toISOString(),
    };
  } finally {
    if (timeout) clearTimeout(timeout);
  }
}

export async function fetchSecondarySearchFallback(query: string): Promise<SearchResultItem[]> {
  /** @deprecated Use fetchSerpApiSearch when provider status is needed. */
  const res = await fetchSerpApiSearch(query);
  return res.results;
}

export async function fetchFirecrawlSearch(
  query: string,
  limit: number = 10
): Promise<SearchProviderResponse> {
  const cached = getFromCache('firecrawl', query, limit);
  if (cached) return cached;

  const startTime = Date.now();
  const apiKey = process.env.FIRECRAWL_API_KEY?.trim();
  const enabled = process.env.FIRECRAWL_ENABLED !== 'false';

  if (!enabled || !apiKey || /^YOUR_|^MY_|^your_|^my_/i.test(apiKey)) {
    return {
      provider: 'firecrawl',
      status: 'provider_error',
      query,
      results: [],
      latencyMs: 0,
      error: 'FIRECRAWL_API_KEY is not configured or disabled',
      retrievedAt: new Date().toISOString(),
    };
  }

  let reservation: string | null = null;
  let settled = false;
  const settleOnce = (units: number) => {
    if (reservation && !settled) {
      settled = true;
      settleReservation(reservation, units);
    }
  };

  let timeout: ReturnType<typeof setTimeout> | undefined;

  try {
    reservation = tryReserve('firecrawl', 1);
    if (!reservation) {
      return {
        provider: 'firecrawl',
        status: 'budget_exhausted',
        query,
        results: [],
        latencyMs: Date.now() - startTime,
        error: 'Firecrawl budget reservation exhausted',
        retrievedAt: new Date().toISOString(),
      };
    }

    const maxLimit = Math.max(1, Math.min(limit, 10));
    const controller = new AbortController();
    timeout = setTimeout(() => controller.abort(), 20000);

    const response = await fetch('https://api.firecrawl.dev/v2/search', {
      method: 'POST',
      signal: controller.signal,
      headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ query, limit: maxLimit, sources: ['web'] }),
    });

    clearTimeout(timeout);
    const latencyMs = Date.now() - startTime;

    if (!response.ok) {
      settleOnce(0);
      return {
        provider: 'firecrawl',
        status: response.status === 429 || response.status === 403 ? 'blocked' : 'provider_error',
        query,
        results: [],
        statusCode: response.status,
        latencyMs,
        error: `Firecrawl returned HTTP ${response.status}`,
        retrievedAt: new Date().toISOString(),
      };
    }

    let payload: any;
    try {
      payload = await response.json();
    } catch {
      settleOnce(0);
      return {
        provider: 'firecrawl',
        status: 'parser_failed',
        query,
        results: [],
        statusCode: response.status,
        latencyMs,
        error: 'Failed to parse JSON response from Firecrawl',
        retrievedAt: new Date().toISOString(),
      };
    }

    const rawItems = Array.isArray(payload?.data?.web) ? payload.data.web : [];
    settleOnce(Number(payload?.creditsUsed) || 1);

    const now = new Date().toISOString();
    const results: SearchResultItem[] = rawItems
      .map((item: any, idx: number) => ({
        resultId: `firecrawl-${idx + 1}`,
        provider: 'firecrawl' as const,
        query,
        rank: idx + 1,
        title: String(item.title || ''),
        url: canonicalSearchUrl(String(item.url || '')),
        snippet: String(item.description || item.snippet || ''),
        retrievedAt: now,
      }))
      .filter((item: SearchResultItem) => item.title && item.url);

    const outcomeStatus: SearchProviderOutcomeStatus = results.length > 0 ? 'success' : 'empty';
    const res: SearchProviderResponse = {
      provider: 'firecrawl',
      status: outcomeStatus,
      query,
      results,
      statusCode: response.status,
      latencyMs,
      creditsUsed: Number(payload?.creditsUsed) || 1,
      retrievedAt: now,
    };
    setToCache('firecrawl', query, limit, res);
    return res;
  } catch (err: any) {
    settleOnce(0);
    const latencyMs = Date.now() - startTime;
    const isTimeout = err.name === 'AbortError' || /timeout|aborted/i.test(err.message);
    return {
      provider: 'firecrawl',
      status: isTimeout ? 'timeout' : 'provider_error',
      query,
      results: [],
      latencyMs,
      error: err.message || 'Firecrawl search exception',
      retrievedAt: new Date().toISOString(),
    };
  } finally {
    if (timeout) clearTimeout(timeout);
  }
}

export async function fetchFirecrawlSearchResults(query: string): Promise<SearchResultItem[]> {
  /** @deprecated Use fetchFirecrawlSearch when provider status is needed. */
  const res = await fetchFirecrawlSearch(query);
  return res.results;
}

export async function fetchSearchResults(query: string): Promise<SearchResultItem[]> {
  /** @deprecated Use fetchDuckDuckGoSearch when provider status is needed. */
  const res = await fetchDuckDuckGoSearch(query);
  return res.results;
}
