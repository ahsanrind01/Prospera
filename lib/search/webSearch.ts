import type { SearchProviderName } from '../../src/types';
import { type LookupOutcome, meteredLookup, readAnswer } from '../budget/meteredLookup';
import { isProviderConfigured } from '../budget/providerBudgetTracker';
import { pauseProvider, providerCircuitOpen, recordProviderFailure, recordProviderSuccess } from '../budget/providerCircuitBreaker';

/**
 * One web search about one business: its website, or a page with its email
 * address. The first service that finds something is enough.
 *
 *   Tavily      1,000 free searches a month, and nothing else in the app uses them.
 *   Firecrawl   1,000 credits a month, 2 for a search. The same credits read websites.
 *   SerpAPI     250 a month. They find the businesses in the first place, so they come late here.
 *   DuckDuckGo  no key, but it often blocks programs.
 */
export interface WebResult {
  title: string;
  url: string;
  snippet: string;
}

export interface WebSearch {
  results: WebResult[];
  /** Who answered. Null when nobody did, and then "nothing found" proves nothing. */
  provider: SearchProviderName | null;
}

const RESULTS = 10;
const HOUR_MS = 60 * 60 * 1000;
const ANSWER_WITHIN_MS = 20_000;
const MOST_CACHED = 500;

const post = (url: string, key: string | undefined, body: unknown) => fetch(url, {
  method: 'POST', signal: AbortSignal.timeout(ANSWER_WITHIN_MS),
  headers: { Authorization: `Bearer ${key?.trim()}`, 'Content-Type': 'application/json' }, body: JSON.stringify(body),
});

const toResults = (items: unknown, read: (item: any) => { title: unknown; url: unknown; snippet: unknown }): WebResult[] => (Array.isArray(items) ? items : [])
  .map(read)
  .map((item) => ({ title: String(item.title || ''), url: String(item.url || ''), snippet: String(item.snippet || '') }))
  .filter((item) => item.title && item.url);

const askTavily = (query: string) => meteredLookup('tavily', async () => {
  const payload = await readAnswer('tavily', await post('https://api.tavily.com/search', process.env.TAVILY_API_KEY, {
    query: query.slice(0, 400), search_depth: 'basic', max_results: RESULTS, include_answer: false, include_usage: true,
  }));
  return { value: toResults(payload?.results, (item) => ({ ...item, snippet: item.content })), units: Number(payload?.usage?.credits) || 1 };
});

const askFirecrawl = (query: string) => meteredLookup('firecrawl', async () => {
  const payload = await readAnswer('firecrawl', await post('https://api.firecrawl.dev/v2/search', process.env.FIRECRAWL_API_KEY, { query, limit: RESULTS, sources: ['web'] }));
  return { value: toResults(payload?.data?.web, (item) => ({ ...item, snippet: item.description || item.snippet })), units: Number(payload?.creditsUsed) || 2 };
});

export const serpApiKey = () => (process.env.SERPAPI_KEY || process.env.SERPAPI_API_KEY)?.trim();

const askSerpApi = (query: string) => meteredLookup('serpapi', async () => {
  const parameters = new URLSearchParams({ engine: 'google', q: query, api_key: serpApiKey() || '' });
  const payload = await readAnswer('serpapi', await fetch(`https://serpapi.com/search.json?${parameters}`, { signal: AbortSignal.timeout(ANSWER_WITHIN_MS) }));
  return { value: toResults(payload?.organic_results, (item) => ({ ...item, url: item.link })), units: 1 };
});

const plainText = (html: string) => html
  .replace(/<[^>]+>/g, '')
  .replace(/&quot;/gi, '"').replace(/&#x27;|&#39;|&apos;/gi, "'").replace(/&nbsp;/gi, ' ')
  .replace(/&lt;/gi, '<').replace(/&gt;/gi, '>').replace(/&amp;/gi, '&')
  .replace(/\s+/g, ' ').trim();

/** Its links go through //duckduckgo.com/l/?uddg=<real address>. */
function behindRedirect(href: string): string {
  const address = plainText(href);
  if (!URL.canParse(address, 'https://duckduckgo.com')) return address;
  const url = new URL(address, 'https://duckduckgo.com');
  return url.searchParams.get('uddg') || url.toString();
}

export function readDuckDuckGo(html: string): WebResult[] {
  // Split rather than match up to </div>: the result blocks contain other divs.
  const blocks = html.split(/<div[^>]*class=["'][^"']*\bresult__body\b[^"']*["'][^>]*>/i).slice(1);
  return toResults(blocks, (block: string) => {
    const link = block.match(/<a\b[^>]*class=["'][^"']*\bresult__a\b[^"']*["'][^>]*>([\s\S]*?)<\/a>/i);
    const href = link?.[0].match(/\bhref=["']([^"']+)["']/i)?.[1];
    const snippet = block.match(/class=["'][^"']*\bresult__snippet\b[^"']*["'][^>]*>([\s\S]*?)<\/(?:a|div|td)>/i);
    const url = href ? behindRedirect(href) : '';
    return { title: link ? plainText(link[1]) : '', url: /(^|\.)duckduckgo\.com\/y\.js/i.test(url) ? '' : url, snippet: snippet ? plainText(snippet[1]) : '' };
  });
}

async function askDuckDuckGo(query: string): Promise<LookupOutcome<WebResult[]>> {
  if (providerCircuitOpen('duckduckgo')) return { status: 'skipped', value: null, reason: 'it is paused' };
  try {
    const response = await fetch(`https://html.duckduckgo.com/html/?q=${encodeURIComponent(query)}`, {
      signal: AbortSignal.timeout(6_000),
      headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36', Accept: 'text/html', 'Accept-Language': 'en-US,en;q=0.9' },
    });
    const html = await response.text();
    // Programs get status 202 and a puzzle page.
    if (response.status !== 200 || /anomaly-modal|unusual traffic|verify you are human/i.test(html) || (html.length < 500 && !html.includes('result__body'))) {
      pauseProvider('duckduckgo', HOUR_MS, 'Blocked automated searches');
      return { status: 'failed', value: null, reason: 'it blocks automated searches' };
    }
    recordProviderSuccess('duckduckgo');
    return { status: 'completed', value: readDuckDuckGo(html), reason: null };
  } catch {
    recordProviderFailure('duckduckgo');
    return { status: 'failed', value: null, reason: 'no usable answer' };
  }
}

/** Best first. */
export const SEARCH_SERVICES: Array<{ provider: SearchProviderName; ask: (query: string) => Promise<LookupOutcome<WebResult[]>> }> = [
  { provider: 'tavily', ask: askTavily }, { provider: 'firecrawl', ask: askFirecrawl }, { provider: 'serpapi', ask: askSerpApi }, { provider: 'duckduckgo', ask: askDuckDuckGo },
];

const answers = new Map<string, { at: number; answer: WebSearch }>();
export const clearWebSearchCache = () => answers.clear();

export async function searchWeb(query: string): Promise<WebSearch> {
  const known = answers.get(query);
  if (known && Date.now() - known.at < HOUR_MS) return structuredClone(known.answer);
  let answer: WebSearch = { results: [], provider: null };
  for (const { provider, ask } of SEARCH_SERVICES) {
    if (provider !== 'duckduckgo' && !isProviderConfigured(provider)) continue;
    const { value } = await ask(query);
    if (!value) continue;
    answer = { results: value, provider };
    if (value.length) break;
  }
  if (answer.provider) {
    if (answers.size >= MOST_CACHED) answers.delete(answers.keys().next().value!);
    answers.set(query, { at: Date.now(), answer: structuredClone(answer) });
  }
  return answer;
}
