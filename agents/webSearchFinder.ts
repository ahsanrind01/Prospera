import {
  RawLeadData,
  SearchProviderName,
  SearchProviderOutcomeStatus,
  FieldProvenanceRef,
  JsonLdBusinessData,
  LeadSourceObservation,
  SocialPlatform,
} from '../src/types';
import { logger } from '../lib/logger';
import { LLMClient } from '../lib/llmClient';
import { normalizeName, normalizeE164Phone, getLeadBlockingKeys, isDuplicateLead } from '../lib/dedupe';
import { Type } from '@google/genai';
import { safePromptData } from '../lib/untrustedContent';
import { crawlWebsiteWithFirecrawl } from '../lib/websiteCrawl';
import { settleReservation, tryReserve } from '../lib/providerBudgetTracker';
import { isOwnedBusinessWebsite } from '../lib/websiteUrl';
import { expandCategoryToQueries } from '../lib/categoryExpansion';
import { getCitySubAreas } from '../lib/geoCoverage';
import { extractJsonLdData } from '../lib/jsonLdParser';
import { extractWhatsAppNumber } from '../lib/whatsappNormalization';
import {
  classifyAddressGeography,
  validateCategoryRelevance,
  assessCommercialEligibility,
} from './finder';
import { canPursueLead } from './eligibility';

export interface SearchResultItem {
  resultId: string;
  provider: SearchProviderName;
  query: string;
  rank: number;
  title: string;
  url: string;
  snippet: string;
  retrievedAt: string;
  pageContent?: string;
  contentProvider?: 'tavily' | 'firecrawl' | 'search_snippet' | 'direct_fetch';
  pageType?:
    | 'official_homepage'
    | 'contact_page'
    | 'directory_page'
    | 'social_page'
    | 'booking_page'
    | 'closed_business'
    | 'article'
    | 'listicle'
    | 'pdf'
    | 'unknown';
  verificationStatus?:
    | 'verified'
    | 'unverified'
    | 'parked_domain'
    | 'unrelated_redirect'
    | 'directory_listing'
    | 'closed_business'
    | 'no_content'
    | 'timeout'
    | 'error';
  verificationFailureReason?: string;
  extractedContacts?: {
    phone?: string | null;
    email?: string | null;
    whatsapp?: string | null;
    bookingUrl?: string | null;
    jsonLd?: JsonLdBusinessData | null;
    socialLinks?: Array<{ platform: SocialPlatform; url: string; source: 'website' | 'search' }>;
  };
}

export interface SearchProviderResponse {
  provider: SearchProviderName;
  status: SearchProviderOutcomeStatus;
  query: string;
  results: SearchResultItem[];
  error?: string;
  statusCode?: number;
  latencyMs: number;
  creditsUsed?: number;
  retrievedAt: string;
}

// ---------------------------------------------------------------------------
// 1. BOUNDED IN-MEMORY QUERY & RESULT CACHE
// ---------------------------------------------------------------------------

interface CacheEntry {
  response: SearchProviderResponse;
  cachedAt: number;
  parserVersion: string;
}

const SEARCH_CACHE = new Map<string, CacheEntry>();
let cacheTtlMs = 60 * 60 * 1000; // 1 hour default
const PARSER_VERSION = 'v2026.08';

export function clearWebSearchCache(): void {
  SEARCH_CACHE.clear();
}

export function setWebSearchCacheTtl(ms: number): void {
  cacheTtlMs = Math.max(1000, ms);
}

export function getWebSearchCacheStats(): { size: number; ttlMs: number; parserVersion: string } {
  return { size: SEARCH_CACHE.size, ttlMs: cacheTtlMs, parserVersion: PARSER_VERSION };
}

function getCacheKey(provider: string, query: string, limit: number = 10): string {
  return `${provider.toLowerCase()}:${query.trim().toLowerCase()}:${limit}`;
}

function getFromCache(provider: string, query: string, limit: number = 10): SearchProviderResponse | null {
  const key = getCacheKey(provider, query, limit);
  const entry = SEARCH_CACHE.get(key);
  if (!entry) return null;
  if (Date.now() - entry.cachedAt > cacheTtlMs || entry.parserVersion !== PARSER_VERSION) {
    SEARCH_CACHE.delete(key);
    return null;
  }
  return {
    ...entry.response,
    results: entry.response.results.map((r) => ({ ...r })),
  };
}

function setToCache(provider: string, query: string, limit: number, response: SearchProviderResponse): void {
  if (response.status !== 'success' && response.status !== 'empty') return;
  const key = getCacheKey(provider, query, limit);
  if (SEARCH_CACHE.size >= 500) {
    const oldestKey = SEARCH_CACHE.keys().next().value;
    if (oldestKey) SEARCH_CACHE.delete(oldestKey);
  }
  SEARCH_CACHE.set(key, {
    response: {
      ...response,
      results: response.results.map((r) => ({ ...r })),
    },
    cachedAt: Date.now(),
    parserVersion: PARSER_VERSION,
  });
}

// ---------------------------------------------------------------------------
// 2. CANONICALIZATION & PAGE-TYPE DISQUALIFICATION CLASSIFIER
// ---------------------------------------------------------------------------

export function canonicalSearchUrl(value: string): string {
  try {
    const url = new URL(value);
    url.hash = '';
    for (const key of Array.from(url.searchParams.keys())) {
      if (/^(utm_|gclid|fbclid|msclkid|ref|source|ved|ei)/i.test(key)) url.searchParams.delete(key);
    }
    url.hostname = url.hostname.replace(/^www\./i, '').toLowerCase();
    url.pathname = url.pathname.replace(/\/+$/, '') || '/';
    return url.toString();
  } catch {
    return value.trim().toLowerCase();
  }
}

const DIRECTORY_DOMAINS = [
  'yelp.com',
  'yellowpages.com',
  'tripadvisor.com',
  'thumbtack.com',
  'angi.com',
  'angieslist.com',
  'houzz.com',
  'bbb.org',
  'mapquest.com',
  'chamberofcommerce.com',
  'expertise.com',
  'threebestrated.com',
  'clutch.co',
  'upcity.com',
  'superpages.com',
  'citysearch.com',
  'manta.com',
  'merchantcircle.com',
  'local.yahoo.com',
  'trustpilot.com',
  'cylex.us.com',
  'cylex-international.com',
  'bark.com',
  'forbes.com',
  'usnews.com',
];

export interface PageTypeClassification {
  pageType: SearchResultItem['pageType'];
  disqualificationReason?: string | null;
  isDisqualified: boolean;
}

export function classifySearchPageType(
  url: string,
  title: string,
  snippet: string,
  pageContent?: string
): PageTypeClassification {
  const cleanUrl = url.toLowerCase();
  const titleLower = title.toLowerCase();
  const text = `${title} ${snippet} ${pageContent || ''}`.toLowerCase();

  // 1. PDF Documents
  if (cleanUrl.endsWith('.pdf') || /\.pdf(?:\?|$)/i.test(cleanUrl) || titleLower.includes('[pdf]')) {
    return { pageType: 'pdf', isDisqualified: true, disqualificationReason: 'PDF document; not a business website' };
  }

  // 2. Directory or Aggregator Domains & Listings
  let hostname = '';
  try {
    hostname = new URL(url).hostname.replace(/^www\./i, '').toLowerCase();
  } catch {
    hostname = cleanUrl;
  }

  const isDirectoryDomain = DIRECTORY_DOMAINS.some((d) => hostname === d || hostname.endsWith(`.${d}`));
  const isDirectoryTitle = /\b(directory|yellow pages|business listings|reviews for|business portal|chamber of commerce)\b/i.test(titleLower);
  if (isDirectoryDomain || isDirectoryTitle) {
    return {
      pageType: 'directory_page',
      isDisqualified: true,
      disqualificationReason: `Directory, aggregator, or review portal (${hostname || 'directory pattern'})`,
    };
  }

  // 3. Listicles & Blog Roundups
  if (
    /\b(\d+\s+best|\d+\s+top|top\s+\d+|best\s+\d+|ranked|top-rated\s+\d+|roundup|the\s+ultimate\s+guide\s+to\s+the\s+best)\b/i.test(titleLower) ||
    /\/(?:top|best)-\d+/i.test(cleanUrl)
  ) {
    return {
      pageType: 'listicle',
      isDisqualified: true,
      disqualificationReason: 'Listicle or editorial comparison roundup',
    };
  }

  // 4. Articles & News
  if (
    /\/(?:blog|news|article|story|stories|post|posts)\//i.test(cleanUrl) ||
    /\b(breaking news|opinion|editorial|guest post|press release)\b/i.test(titleLower)
  ) {
    return {
      pageType: 'article',
      isDisqualified: true,
      disqualificationReason: 'Article, news item, or blog post',
    };
  }

  // 5. Parked / For Sale Domains
  if (
    /\b(domain for sale|buy this domain|this domain is parked|parked free|hugedomains|sedo domain parking|dan\.com|godaddy domain parking|renew this domain)\b/i.test(text)
  ) {
    return {
      pageType: 'unknown',
      isDisqualified: true,
      disqualificationReason: 'Parked, expired, or for-sale domain',
    };
  }

  // 6. Closed or Relocated Business
  if (
    /\b(permanently closed|this location has permanently closed|closed down permanently|out of business|no longer operating)\b/i.test(text)
  ) {
    return {
      pageType: 'closed_business',
      isDisqualified: true,
      disqualificationReason: 'Business indicates permanent closure in search content',
    };
  }

  // 7. Social Profiles & Pages
  if (/facebook\.com|instagram\.com|linkedin\.com|tiktok\.com|youtube\.com|twitter\.com|x\.com/i.test(hostname)) {
    return { pageType: 'social_page', isDisqualified: false, disqualificationReason: null };
  }

  // 8. Booking Pages
  if (/calendly\.com|fresha\.com|vagaro\.com|acuityscheduling\.com|square\.site\/book|booksy\.com/i.test(hostname)) {
    return { pageType: 'booking_page', isDisqualified: false, disqualificationReason: null };
  }

  // 9. Contact Pages
  if (/\/(?:contact|contact-us|contact_us|reach-us|about-us|about)\b/i.test(cleanUrl)) {
    return { pageType: 'contact_page', isDisqualified: false, disqualificationReason: null };
  }

  // 10. Official Homepage
  if (isOwnedBusinessWebsite(url)) {
    return { pageType: 'official_homepage', isDisqualified: false, disqualificationReason: null };
  }

  return { pageType: 'unknown', isDisqualified: false, disqualificationReason: null };
}

// ---------------------------------------------------------------------------
// 3. BOUNDED QUERY EXPANSION (NO 'near me' OR 'best')
// ---------------------------------------------------------------------------

export async function buildDiscoveryQueryPlan(
  category: string,
  city: string,
  country?: string
): Promise<string[]> {
  const cleanCategory = category.trim().replace(/\b(near me|best|top rated|cheapest|find)\b/gi, '').replace(/\s+/g, ' ').trim();
  const cleanCity = city.trim();
  const locationQualifier = country?.trim() ? ` "${country.trim()}"` : '';

  const [categoryTerms, areas] = await Promise.all([
    expandCategoryToQueries(cleanCategory),
    getCitySubAreas(cleanCity),
  ]);

  const rawQueries: string[] = [];

  // 1. Exact Category in Target City
  rawQueries.push(`"${cleanCategory}" "${cleanCity}"${locationQualifier}`);

  // 2. Expanded Category Synonyms
  for (const term of categoryTerms.slice(0, 3)) {
    if (term.toLowerCase() !== cleanCategory.toLowerCase()) {
      rawQueries.push(`"${term}" "${cleanCity}"${locationQualifier}`);
    }
  }

  // 3. Neighborhood / Sub-Area Variants
  for (const area of areas.slice(0, 2)) {
    if (area.toLowerCase() !== cleanCity.toLowerCase()) {
      rawQueries.push(`"${cleanCategory}" "${area}"${locationQualifier}`);
    }
  }

  // 4. Service-Intent Phrases
  const serviceIntents = ['repairs', 'services', 'emergency', 'contractor', 'installation'];
  for (const intent of serviceIntents.slice(0, 2)) {
    rawQueries.push(`"${cleanCategory}" "${cleanCity}"${locationQualifier} ${intent}`);
  }

  // 5. Contact & Official Website Terms
  rawQueries.push(`"${cleanCategory}" "${cleanCity}"${locationQualifier} contact phone`);
  rawQueries.push(`"${cleanCategory}" "${cleanCity}"${locationQualifier} "official website"`);

  // Deduplicate and filter out 'near me' or 'best'
  const normalizedQueries = Array.from(
    new Set(
      rawQueries
        .map((q) => q.replace(/\b(near me|best)\b/gi, '').replace(/\s+/g, ' ').trim())
        .filter((q) => q.length >= 5)
    )
  ).slice(0, 8);

  return normalizedQueries;
}

// ---------------------------------------------------------------------------
// 4. SEARCH PROVIDER HANDLERS (TYPED OUTCOMES, EXACT RESERVATIONS)
// ---------------------------------------------------------------------------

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

function parseOrganicSearchResults(html: string, query: string): SearchResultItem[] {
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

export async function fetchTavilySearchResults(
  query: string,
  limit: number = 10
): Promise<SearchResultItem[]> {
  /** @deprecated Use fetchTavilySearch when provider status is needed. */
  const res = await fetchTavilySearch(query, limit);
  return res.results;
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

export async function fetchSecondarySearchFallback(query: string): Promise<SearchResultItem[]> {
  /** @deprecated Use fetchSerpApiSearch when provider status is needed. */
  const res = await fetchSerpApiSearch(query);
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

export async function fetchFirecrawlSearchResults(query: string): Promise<SearchResultItem[]> {
  /** @deprecated Use fetchFirecrawlSearch when provider status is needed. */
  const res = await fetchFirecrawlSearch(query);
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

export async function fetchSearchResults(query: string): Promise<SearchResultItem[]> {
  /** @deprecated Use fetchDuckDuckGoSearch when provider status is needed. */
  const res = await fetchDuckDuckGoSearch(query);
  return res.results;
}

// ---------------------------------------------------------------------------
// 5. HIGH-INFORMATION DOMAIN VERIFICATION & DETERMINISTIC EXTRACTION
// ---------------------------------------------------------------------------

function htmlToEvidenceText(html: string): string {
  return html
    .replace(/<script\b[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style\b[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;|&#160;/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 12000);
}

export async function verifyTopSearchResults(
  results: SearchResultItem[],
  onProgress?: (message: string, data?: Record<string, unknown>) => void
): Promise<SearchResultItem[]> {
  const maxVerify = Math.max(0, Math.min(Number(process.env.WEB_DISCOVERY_FIRECRAWL_LIMIT || 3), 5));
  if (maxVerify === 0 || process.env.FIRECRAWL_ENRICHMENT_ENABLED === 'false' || !process.env.FIRECRAWL_API_KEY) {
    return results.map((r) => {
      const { pageType, disqualificationReason, isDisqualified } = classifySearchPageType(r.url, r.title, r.snippet);
      return {
        ...r,
        pageType,
        verificationStatus: isDisqualified ? 'directory_listing' : 'unverified',
        verificationFailureReason: disqualificationReason || undefined,
      };
    });
  }

  const candidates = results
    .filter((r) => {
      const { isDisqualified } = classifySearchPageType(r.url, r.title, r.snippet);
      return !isDisqualified && isOwnedBusinessWebsite(r.url);
    })
    .slice(0, maxVerify);

  if (!candidates.length) return results;

  onProgress?.(`Verifying ${candidates.length} promising business domain(s) with Firecrawl.`, {
    provider: 'firecrawl',
    candidates: candidates.length,
  });

  const verified = await Promise.all(
    candidates.map(async (result) => {
      try {
        const crawl = await crawlWebsiteWithFirecrawl(result.url);
        const html = crawl?.html || '';
        const pageContent = html ? htmlToEvidenceText(html) : '';

        const classification = classifySearchPageType(result.url, result.title, result.snippet, pageContent);

        const jsonLd = html ? extractJsonLdData(html) : null;
        const phoneMatch = pageContent.match(/(?:\+?1[\s.-]?)?\(?[0-9]{3}\)?[\s.-]?[0-9]{3}[\s.-]?[0-9]{4}/);
        const emailMatch = pageContent.match(/[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/);
        const waNumber = extractWhatsAppNumber(html || pageContent);

        const extractedContacts = {
          phone: jsonLd?.telephone || (phoneMatch ? normalizeE164Phone(phoneMatch[0]) : null),
          email: jsonLd?.email || (emailMatch ? emailMatch[0].toLowerCase() : null),
          whatsapp: waNumber,
          bookingUrl: /calendly|fresha|vagaro|acuity/i.test(html) ? result.url : null,
          jsonLd,
        };

        return {
          ...result,
          pageContent,
          contentProvider: 'firecrawl' as const,
          pageType: classification.pageType,
          verificationStatus: classification.isDisqualified ? ('directory_listing' as const) : ('verified' as const),
          verificationFailureReason: classification.disqualificationReason || undefined,
          extractedContacts,
        };
      } catch {
        return {
          ...result,
          verificationStatus: 'unverified' as const,
        };
      }
    })
  );

  const byUrl = new Map(verified.map((v) => [v.url, v]));
  return results.map((r) => byUrl.get(r.url) || {
    ...r,
    pageType: classifySearchPageType(r.url, r.title, r.snippet).pageType,
  });
}

// ---------------------------------------------------------------------------
// 6. STRUCTURED LLM EXTRACTION WITH STRICT FIELD GROUNDING
// ---------------------------------------------------------------------------

interface ExtractedBusinessLead {
  businessName: string;
  isRealLocalBusiness: boolean;
  statedAddress?: string | null;
  statedPhone: string | null;
  directWebsite: string | null;
  estimatedPopularityScore?: number | null;
  evidence: string;
  sourceResultIds?: string[];
  confidence: 'low' | 'medium' | 'high';
}

interface LLMExtractionResponse {
  businesses: ExtractedBusinessLead[];
}

function groundedValue(value: unknown, evidence: string): string | null {
  const candidate = String(value || '').trim();
  if (!candidate || candidate.length < 2) return null;
  const normalize = (text: string) => text.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  return normalize(evidence).includes(normalize(candidate)) ? candidate : null;
}

function groundedUrl(value: unknown, results: SearchResultItem[]): string | null {
  const candidate = String(value || '').trim();
  if (!/^https?:\/\//i.test(candidate) || !isOwnedBusinessWebsite(candidate)) return null;
  let host = '';
  try {
    host = new URL(candidate).hostname.replace(/^www\./i, '').toLowerCase();
  } catch {
    return null;
  }
  return results.some((result) => {
    try {
      return new URL(result.url).hostname.replace(/^www\./i, '').toLowerCase() === host;
    } catch {
      return false;
    }
  })
    ? canonicalSearchUrl(candidate)
    : null;
}

export function canMergeCrossResultItems(
  itemA: { name: string; phone?: string | null; address?: string | null; website?: string | null },
  itemB: { name: string; phone?: string | null; address?: string | null; website?: string | null }
): boolean {
  let matchingSignals = 0;

  const normA = normalizeName(itemA.name);
  const normB = normalizeName(itemB.name);
  if (normA && normB && (normA === normB || normA.includes(normB) || normB.includes(normA))) {
    matchingSignals += 1;
  }

  const phoneA = itemA.phone?.replace(/\D/g, '');
  const phoneB = itemB.phone?.replace(/\D/g, '');
  if (phoneA && phoneB && phoneA.length >= 7 && phoneB.length >= 7 && phoneA === phoneB) {
    matchingSignals += 1;
  }

  const webA = itemA.website ? canonicalSearchUrl(itemA.website) : '';
  const webB = itemB.website ? canonicalSearchUrl(itemB.website) : '';
  if (webA && webB && webA === webB) {
    matchingSignals += 1;
  }

  const addrA = (itemA.address || '').toLowerCase().replace(/[^a-z0-9]/g, '');
  const addrB = (itemB.address || '').toLowerCase().replace(/[^a-z0-9]/g, '');
  if (addrA && addrB && addrA.length >= 8 && addrB.length >= 8 && (addrA.includes(addrB) || addrB.includes(addrA))) {
    matchingSignals += 1;
  }

  return matchingSignals >= 2;
}

// ---------------------------------------------------------------------------
// 7. PRIMARY DISCOVERY PASS (MULTI-SOURCE YIELD WATERFALL)
// ---------------------------------------------------------------------------

export async function discoverWebSearchLeads(
  category: string,
  city: string,
  limit: number = 4,
  onProgress?: (message: string, data?: Record<string, unknown>) => void,
  country?: string
): Promise<RawLeadData[]> {
  logger.info({ category, city, country, limit }, 'Executing Web Search Discovery pass for local businesses');
  onProgress?.('Preparing bounded web-search query plan.', { provider: 'web_search' });

  const queryPlan = await buildDiscoveryQueryPlan(category, city, country);
  const rawResults: SearchResultItem[] = [];
  const providersAttempted: SearchProviderName[] = [];
  const targetYield = Math.max(3, Math.min(limit, 5));

  // Step 1: Tavily Search (Primary Structured Web Discovery)
  const tavilyConfigured = process.env.TAVILY_ENABLED !== 'false' && Boolean(process.env.TAVILY_API_KEY);
  if (tavilyConfigured && queryPlan[0]) {
    providersAttempted.push('tavily');
    onProgress?.('Running primary web discovery via Tavily.', { provider: 'tavily', query: queryPlan[0] });
    const tavilyRes = await fetchTavilySearch(queryPlan[0], 10);
    if (tavilyRes.status === 'success' && tavilyRes.results.length > 0) {
      rawResults.push(...tavilyRes.results);
      onProgress?.(`Tavily yielded ${tavilyRes.results.length} web search result(s).`, {
        provider: 'tavily',
        results: tavilyRes.results.length,
      });
    }
  }

  // Step 2: DuckDuckGo Organic Queries (Free Search Tier)
  const candidateYield = rawResults.filter((r) => !classifySearchPageType(r.url, r.title, r.snippet).isDisqualified).length;
  if (candidateYield < targetYield) {
    providersAttempted.push('duckduckgo');
    onProgress?.('Running free/organic web-search queries to expand recall.', {
      provider: 'duckduckgo',
      queries: queryPlan.slice(0, 3),
    });
    const ddgResponses = await Promise.all(queryPlan.slice(0, 3).map((q) => fetchDuckDuckGoSearch(q)));
    for (const ddgRes of ddgResponses) {
      if (ddgRes.status === 'success' && ddgRes.results.length > 0) {
        rawResults.push(...ddgRes.results);
      }
    }
  }

  // Step 3: SerpAPI Fallback (Single pass if yield remains insufficient)
  const currentVerifiedYield = rawResults.filter((r) => !classifySearchPageType(r.url, r.title, r.snippet).isDisqualified).length;
  if (currentVerifiedYield < targetYield && process.env.SERPAPI_KEY) {
    providersAttempted.push('serpapi');
    onProgress?.('Attempting SerpAPI fallback to supplement candidate yield.', { provider: 'serpapi' });
    const serpRes = await fetchSerpApiSearch(queryPlan[0]);
    if (serpRes.status === 'success' && serpRes.results.length > 0) {
      rawResults.push(...serpRes.results);
    }
  }

  // Step 4: Firecrawl fallback is based on useful candidate yield, not merely
  // whether an earlier provider returned any raw links.
  const postSecondaryYield = rawResults.filter((r) => !classifySearchPageType(r.url, r.title, r.snippet).isDisqualified).length;
  if (postSecondaryYield < targetYield && process.env.FIRECRAWL_API_KEY) {
    providersAttempted.push('firecrawl');
    onProgress?.('Attempting Firecrawl search fallback for zero-result recovery.', { provider: 'firecrawl' });
    const firecrawlRes = await fetchFirecrawlSearch(queryPlan[0], 10);
    if (firecrawlRes.status === 'success' && firecrawlRes.results.length > 0) {
      rawResults.push(...firecrawlRes.results);
    }
  }

  if (rawResults.length === 0) {
    logger.info({ category, city, providersAttempted }, '[WebSearchFinder] 0 raw search results returned across all providers');
    return [];
  }

  onProgress?.(`Web search collected ${rawResults.length} raw result(s); deduplicating and classifying page types.`, {
    provider: 'web_search',
    rawCount: rawResults.length,
  });

  const seenUrls = new Set<string>();
  const uniqueResults: SearchResultItem[] = [];

  for (const r of rawResults) {
    const canonical = r.url ? canonicalSearchUrl(r.url) : normalizeName(r.title);
    if (!seenUrls.has(canonical)) {
      seenUrls.add(canonical);
      const classification = classifySearchPageType(r.url, r.title, r.snippet);
      if (!classification.isDisqualified) {
        uniqueResults.push({
          ...r,
          url: r.url ? canonicalSearchUrl(r.url) : r.url,
          pageType: classification.pageType,
        });
      }
    }
  }

  if (uniqueResults.length === 0) {
    logger.info({ category, city }, '[WebSearchFinder] All search results were classified as directories, articles, or listicles; 0 commercial candidates');
    return [];
  }

  const verifiedResults = await verifyTopSearchResults(uniqueResults, onProgress);

  const prompt = `
You are the WEB SEARCH DISCOVERY agent for Prospera.
Your task is to analyze organic web search results for the requested category and city context and extract individual, real local businesses.

==================================================
ORGANIC SEARCH RESULTS SNIPPETS:
==================================================
Requested category: ${safePromptData('requested_category', category)}
Search city context: ${safePromptData('search_city_context', city)}

${verifiedResults.slice(0, 15).map((r, i) => `[Result ${i + 1} | ID ${r.resultId || `web-result-${i + 1}`}]
Title: ${safePromptData('search_title', r.title)}
URL: ${safePromptData('search_url', r.url)}
Snippet: ${safePromptData('search_snippet', r.snippet)}
${r.pageContent ? `Verified page content (${r.contentProvider}): ${safePromptData('verified_page_content', r.pageContent)}` : 'Verified page content: not available; use the snippet only as discovery evidence.'}`).join('\n\n')}

==================================================
DISCIPLINE & EXTRACTION RULES
==================================================
1. ONLY extract specific, real, single local commercial businesses (e.g. "Joe's Plumbing & Drain", "Austin Smile Dental").
2. STRICTLY REJECT directory pages, aggregators, blog roundups, top-10 lists, government agencies, Yelp, YellowPages, Angi, Houzz, Thumbtack, Tripadvisor, Forbes, etc.
   Also reject public/government schools, universities, ministries, education departments, school boards, nonprofit institutions, and public-sector entities.
3. For each real business:
   - Extract the clean business name.
   - Extract their direct website URL if mentioned or if the link is their primary homepage (NOT a directory listing link).
   - Extract their street address or local neighborhood ONLY when present in the supplied evidence; otherwise return null. NEVER use the city name as the street address.
   - Extract their phone number ONLY when visible in the supplied page content or snippet. Never infer one.
   - Do NOT invent a popularity score. Return null unless an observed count or explicit popularity fact is present in a cited result.
   - Return sourceResultIds for every result that supports the business.
4. Set "isRealLocalBusiness" = true ONLY for bona fide single operating business entities.
5. If two results have the same business name but different phone numbers or different addresses, they are SEPARATE BRANCHES or SEPARATE BUSINESSES — do not merge them.

Return valid JSON matching schema.`;

  const schema = {
    type: Type.OBJECT,
    properties: {
      businesses: {
        type: Type.ARRAY,
        items: {
          type: Type.OBJECT,
          properties: {
            businessName: { type: Type.STRING, description: 'Clean business name' },
            isRealLocalBusiness: {
              type: Type.BOOLEAN,
              description: 'True if a single commercial business, false if directory/list/article',
            },
            statedAddress: { type: Type.STRING, description: 'Physical street address or neighborhood, or null when not observed' },
            statedPhone: { type: Type.STRING, description: 'Direct phone number if visible' },
            directWebsite: { type: Type.STRING, description: 'Direct official domain URL if visible' },
            estimatedPopularityScore: {
              type: Type.INTEGER,
              description: 'Observed popularity only; null when no explicit count or source fact exists',
            },
            evidence: { type: Type.STRING, description: 'Snippet proof supporting extraction' },
            sourceResultIds: { type: Type.ARRAY, items: { type: Type.STRING }, description: 'Stable result IDs supporting this candidate' },
            confidence: {
              type: Type.STRING,
              enum: ['low', 'medium', 'high'],
              description: 'Confidence in genuine local business identity',
            },
          },
          required: ['businessName', 'isRealLocalBusiness', 'confidence', 'evidence', 'sourceResultIds'],
        },
      },
    },
    required: ['businesses'],
  };

  try {
    const rawExtract = await LLMClient.generate<LLMExtractionResponse>('finder', prompt, schema, {
      temperature: 0.1,
      systemInstruction:
        'You extract genuine local business leads from organic search results with strict evidence grounding. Never invent fake phone numbers or addresses.',
    });

    const leads: RawLeadData[] = [];
    const seenIdentities = new Set<string>();

    if (rawExtract && Array.isArray(rawExtract.businesses)) {
      for (const b of rawExtract.businesses) {
        if (!b.isRealLocalBusiness || !b.businessName || b.confidence === 'low') {
          continue;
        }

        const norm = normalizeName(b.businessName);
        if (norm.length < 2) continue;

        const citedResults = Array.isArray(b.sourceResultIds)
          ? verifiedResults.filter((result) => b.sourceResultIds!.includes(result.resultId || ''))
          : [];
        // Never use unrelated results as fallback evidence when the model's
        // result IDs are missing or invalid.
        if (citedResults.length === 0) continue;
        const groundingResults = citedResults;
        const evidenceText = [b.evidence, ...groundingResults.map((result) => `${result.title} ${result.snippet} ${result.pageContent || ''}`)].join(' ');
        const matchedEvidence = b.directWebsite
          ? verifiedResults.find((result) => {
              try {
                return new URL(result.url).hostname.replace(/^www\./, '') === new URL(b.directWebsite!).hostname.replace(/^www\./, '');
              } catch {
                return result.url === b.directWebsite;
              }
            })
          : verifiedResults.find((result) => normalizeName(result.title).includes(norm) || norm.includes(normalizeName(result.title)));

        const groundedName = groundedValue(b.businessName, evidenceText);
        const groundedAddress = groundedValue(b.statedAddress, evidenceText);
        const rawGroundedPhone = groundedValue(b.statedPhone, evidenceText);
        const groundedPhone = rawGroundedPhone ? normalizeE164Phone(rawGroundedPhone, city) : '';
        const groundedWebsite = groundedUrl(b.directWebsite, groundingResults);

        if (!groundedName || !b.evidence) continue;

        const identityKey = `${norm}:${groundedPhone || 'no_phone'}:${groundedWebsite || groundedAddress || 'no_domain'}`;
        if (seenIdentities.has(identityKey)) continue;
        seenIdentities.add(identityKey);

        const now = new Date().toISOString();
        const geography = groundedAddress
          ? classifyAddressGeography(groundedAddress, city)
          : { status: 'uncertain' as const, reason: 'No observed street address in web evidence' };
        const eligibility = assessCommercialEligibility(
          groundedName,
          groundedAddress || '',
          '',
          [],
          groundedWebsite,
          { phone: groundedPhone }
        );
        const policy = canPursueLead({
          placeId: `web_candidate_${norm}`,
          name: groundedName,
          address: groundedAddress || '',
          phone: groundedPhone,
          website: groundedWebsite,
          commercialEligibility: eligibility.commercialEligibility,
          entityType: eligibility.entityType,
          eligibilityConfidence: eligibility.confidence,
          eligibilityEvidence: eligibility.evidence,
        });
        const primaryResult = citedResults[0] || matchedEvidence || verifiedResults[0];
        const supports = (value: string, fallback = primaryResult): SearchResultItem | undefined => {
          const needle = value.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
          return groundingResults.find((result) =>
            `${result.title} ${result.snippet} ${result.pageContent || ''}`
              .toLowerCase()
              .replace(/[^a-z0-9]+/g, ' ')
              .includes(needle)
          ) || fallback;
        };
        const nameResult = supports(groundedName);
        const phoneResult = groundedPhone ? supports(groundedPhone) : undefined;
        const addressResult = groundedAddress ? supports(groundedAddress) : undefined;
        const websiteResult = groundedWebsite ? groundingResults.find((result) => {
          try {
            return new URL(result.url).hostname.replace(/^www\./i, '') === new URL(groundedWebsite).hostname.replace(/^www\./i, '');
          } catch {
            return false;
          }
        }) || primaryResult : undefined;

        const fieldProvenance: RawLeadData['fieldProvenance'] = {
          name: {
            value: groundedName,
            resultId: nameResult?.resultId,
            sourceUrl: nameResult?.url,
            sourceField: 'title',
            observedAt: now,
            provider: nameResult?.provider,
            confidence: 'high',
          },
          ...(groundedPhone
            ? {
                phone: {
                  value: groundedPhone,
                  resultId: phoneResult?.resultId,
                  sourceUrl: phoneResult?.url,
                  sourceField: 'snippet',
                  observedAt: now,
                  provider: phoneResult?.provider,
                  confidence: 'high',
                },
              }
            : {}),
          ...(groundedAddress
            ? {
                address: {
                  value: groundedAddress,
                  resultId: addressResult?.resultId,
                  sourceUrl: addressResult?.url,
                  sourceField: 'snippet',
                  observedAt: now,
                  provider: addressResult?.provider,
                  confidence: 'medium',
                },
              }
            : {}),
          ...(groundedWebsite
            ? {
                website: {
                  value: groundedWebsite,
                  resultId: websiteResult?.resultId,
                  sourceUrl: websiteResult?.url,
                  sourceField: 'link',
                  observedAt: now,
                  provider: websiteResult?.provider,
                  confidence: 'high',
                },
              }
            : {}),
        };

        const sourceObservations: LeadSourceObservation[] = groundingResults.map((r) => ({
          sourceKind: 'search',
          provider: r.provider === 'tavily' ? 'search_provider' : r.provider === 'firecrawl' ? 'browser' : 'search_provider',
          sourceUrl: r.url,
          observedAt: r.retrievedAt || now,
        }));

        const lead: RawLeadData = {
          placeId: `web_search_${city.toLowerCase().replace(/\s+/g, '_')}_${norm}_${Math.random().toString(36).slice(2, 6)}`,
          name: groundedName,
          address: groundedAddress || '',
          phone: groundedPhone || '',
          website: groundedWebsite,
          city,
          requestedCategory: category,
          searchCityContext: city,
          category: undefined,
          categoryUnverified: true,
          candidateState: 'identity_pending',
          verificationStatus: 'web_unverified',
          verificationReasons: ['Extracted from cited web-search evidence; identity and category require verification.'],
          isSynthetic: false,
          isEstimatedFromHeuristic: false,
          estimatedPopularity: null,
          types: [],
          geographyStatus: geography.status,
          categoryMatchStatus: 'unverified',
          entityType: eligibility.entityType,
          commercialEligibility: eligibility.commercialEligibility,
          eligibilityConfidence: eligibility.confidence,
          eligibilityReasons: eligibility.reasons,
          eligibilityEvidence: eligibility.evidence,
          eligibilityDecision: policy.decision,
          discoverySources: ['web_search'],
          discoveryEvidence: [b.evidence, groundedAddress, groundedPhone, groundedWebsite, ...groundingResults.map((result) => result.url)].filter((x): x is string => Boolean(x)),
          discoveryQuery: queryPlan.join(' | '),
          fieldProvenance,
          sourceObservations,
          ...(matchedEvidence?.pageContent && matchedEvidence.contentProvider === 'firecrawl'
            ? {
                discoveryWebsiteEvidence: {
                  provider: 'firecrawl' as const,
                  sourceUrl: matchedEvidence.url,
                  content: matchedEvidence.pageContent.slice(0, 12000),
                  observedAt: now,
                },
              }
            : {}),
        };

        leads.push(lead);
        if (leads.length >= limit) break;
      }
    }

    logger.info({ extractedLeadsCount: leads.length }, '[WebSearchFinder] Extracted verified organic search leads');
    return leads;
  } catch (err: any) {
    logger.warn({ err: err.message }, '[WebSearchFinder] LLM extraction pass failed gracefully');
    return [];
  }
}
