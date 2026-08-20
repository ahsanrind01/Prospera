import { RawLeadData } from '../src/types';
import { logger } from '../lib/logger';
import { LLMClient } from '../lib/llmClient';
import { normalizeName } from '../lib/dedupe';
import { Type } from '@google/genai';
import { safePromptData } from '../lib/untrustedContent';
import { crawlWebsiteWithFirecrawl } from '../lib/websiteCrawl';
import { settleReservation, tryReserve } from '../lib/providerBudgetTracker';

interface SearchResultItem {
  title: string;
  url: string;
  snippet: string;
  pageContent?: string;
  contentProvider?: 'tavily' | 'firecrawl' | 'search_snippet';
}

const DIRECTORY_HOSTS = new Set([
  'yelp.com', 'yellowpages.com', 'angi.com', 'houzz.com', 'thumbtack.com',
  'tripadvisor.com', 'facebook.com', 'instagram.com', 'linkedin.com',
  'mapquest.com', 'foursquare.com', 'bbb.org', 'chamberofcommerce.com',
]);

function isLikelyDirectBusinessWebsite(url: string): boolean {
  try {
    const parsed = new URL(url);
    const host = parsed.hostname.toLowerCase().replace(/^www\./, '');
    return ['http:', 'https:'].includes(parsed.protocol) &&
      !Array.from(DIRECTORY_HOSTS).some((blocked) => host === blocked || host.endsWith(`.${blocked}`));
  } catch {
    return false;
  }
}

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

async function verifyTopSearchResults(
  results: SearchResultItem[],
  onProgress?: (message: string, data?: Record<string, unknown>) => void
): Promise<SearchResultItem[]> {
  const maxVerify = Math.max(0, Math.min(Number(process.env.WEB_DISCOVERY_FIRECRAWL_LIMIT || 3), 5));
  const candidates = results.filter((result) => isLikelyDirectBusinessWebsite(result.url)).slice(0, maxVerify);
  if (!candidates.length || process.env.FIRECRAWL_ENRICHMENT_ENABLED === 'false' || !process.env.FIRECRAWL_API_KEY) return results;

  onProgress?.(`Verifying ${candidates.length} promising web result(s) with Firecrawl before extraction.`, { provider: 'firecrawl', candidates: candidates.length });
  const verified = await Promise.all(candidates.map(async (result) => {
    try {
      const crawl = await crawlWebsiteWithFirecrawl(result.url);
      const pageContent = crawl?.html ? htmlToEvidenceText(crawl.html) : '';
      return pageContent ? { ...result, pageContent, contentProvider: 'firecrawl' as const } : result;
    } catch {
      return result;
    }
  }));
  const byUrl = new Map(verified.map((result) => [result.url, result]));
  const output = results.map((result) => byUrl.get(result.url) || result);
  onProgress?.(`Firecrawl verified ${verified.filter((result) => result.contentProvider === 'firecrawl').length} web result(s) with page content.`, { provider: 'firecrawl', verified: verified.filter((result) => result.contentProvider === 'firecrawl').length });
  return output;
}

/**
 * Parses organic search results from DuckDuckGo HTML.
 */
function parseOrganicSearchResults(html: string): SearchResultItem[] {
  const items: SearchResultItem[] = [];
  const genericBlockRegex = /<div[^>]*class=["']result__body["'][^>]*>([\s\S]*?)<\/div>/gi;

  const blocks = html.match(genericBlockRegex) || [];

  for (const block of blocks) {
    const titleMatch =
      block.match(/<a[^>]*class=["']result__title[^"']*["'][^>]*>([\s\S]*?)<\/a>/i) ||
      block.match(/<h2[^>]*>([\s\S]*?)<\/h2>/i);
    const urlMatch = block.match(/<a[^>]*class=["']result__url["'][^>]*href=["']([^"']+)["'][^>]*>/i);
    const snippetMatch =
      block.match(/<a[^>]*class=["']result__snippet[^"']*["'][^>]*>([\s\S]*?)<\/a>/i) ||
      block.match(/class=["']result__snippet["']>([\s\S]*?)<\//i);

    const title = titleMatch ? titleMatch[1].replace(/<[^>]+>/g, '').trim() : '';
    const url = urlMatch ? urlMatch[1].trim() : '';
    const snippet = snippetMatch ? snippetMatch[1].replace(/<[^>]+>/g, '').trim() : '';

    if (title && (snippet || url)) {
      items.push({ title, url, snippet });
    }
  }

  return items;
}

/**
 * Detects whether search response HTML indicates blocking, rate limiting, or CAPTCHA.
 */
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

/**
 * Executes the existing secondary search through SerpAPI. DuckDuckGo remains
 * the free first attempt. Metered providers are invoked separately and only
 * once by discoverWebSearchLeads when the free/search tier is empty.
 */
export async function fetchSecondarySearchFallback(query: string): Promise<SearchResultItem[]> {
  const serpApiKey = process.env.SERPAPI_KEY;
  const engine = process.env.SERPAPI_ENGINE === 'bing' ? 'bing' : 'google';

  if (serpApiKey && serpApiKey !== 'YOUR_SERPAPI_KEY') {
    const reservation = tryReserve('serpapi', 1);
    if (!reservation) {
      logger.warn({ query }, '[WebSearchFinder] SerpAPI budget exhausted; skipping fallback');
      return [];
    }
    try {
      logger.info({ query }, '[WebSearchFinder] Attempting secondary search fallback via SerpAPI');
      const res = await fetch(`https://serpapi.com/search.json?q=${encodeURIComponent(query)}&api_key=${serpApiKey}&engine=${engine}`);
      if (res.ok) {
        const data = await res.json() as any;
        const results: SearchResultItem[] = [];
        if (Array.isArray(data.organic_results)) {
          for (const item of data.organic_results) {
            results.push({
              title: item.title || '',
              url: item.link || '',
              snippet: item.snippet || '',
            });
          }
        }
        settleReservation(reservation, 1);
        return results;
      }
    } catch (err: any) {
      logger.warn({ err: err.message, query }, '[WebSearchFinder] SerpAPI fallback search failed');
    } finally {
      settleReservation(reservation, 0);
    }
  } else {
    logger.info('[WebSearchFinder] SerpAPI fallback unavailable; SERPAPI_KEY is not configured');
  }

  return [];
}

/**
 * Budget-bounded Firecrawl search fallback. This is discovery-only: we do not
 * request page markdown here because website crawling belongs to enrichment
 * and scraping every result would burn the free allowance unnecessarily.
 */
export async function fetchFirecrawlSearchResults(query: string): Promise<SearchResultItem[]> {
  const apiKey = process.env.FIRECRAWL_API_KEY?.trim();
  const enabled = process.env.FIRECRAWL_ENABLED !== 'false';
  if (!enabled || !apiKey || /^YOUR_|^MY_|^your_|^my_/i.test(apiKey)) {
    logger.info('[WebSearchFinder] Firecrawl fallback unavailable; FIRECRAWL_API_KEY is not configured');
    return [];
  }

  let reservation: string | null = null;
  try {
    reservation = tryReserve('firecrawl', 1);
    if (!reservation) {
      logger.warn({ query }, '[WebSearchFinder] Firecrawl budget exhausted; skipping search fallback');
      return [];
    }
    const limit = Math.max(1, Math.min(Number(process.env.FIRECRAWL_SEARCH_LIMIT || 10), 10));
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 20000);
    logger.info({ query, limit }, '[WebSearchFinder] Attempting Firecrawl search fallback');
    const response = await fetch('https://api.firecrawl.dev/v2/search', {
      method: 'POST',
      signal: controller.signal,
      headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ query, limit, sources: ['web'] }),
    });
    clearTimeout(timeout);
    if (!response.ok) {
      settleReservation(reservation, 0);
      logger.warn({ query, status: response.status }, '[WebSearchFinder] Firecrawl search returned non-200');
      return [];
    }
    const payload = await response.json() as any;
    const results = Array.isArray(payload?.data?.web) ? payload.data.web : [];
    logger.info({ query, resultCount: results.length, creditsUsed: payload?.creditsUsed }, '[WebSearchFinder] Firecrawl search completed');
    settleReservation(reservation, Number(payload?.creditsUsed) || 1);
    return results.map((item: any) => ({
      title: String(item.title || ''),
      url: String(item.url || ''),
      snippet: String(item.description || item.snippet || ''),
    })).filter((item: SearchResultItem) => item.title && item.url);
  } catch (err: any) {
    logger.warn({ err: err.message, query }, '[WebSearchFinder] Firecrawl search failed gracefully');
    settleReservation(reservation, 0);
    return [];
  }
}

/** Budget-bounded Tavily search. Keep this discovery-only; do not request an answer or raw page content. */
export async function fetchTavilySearchResults(query: string): Promise<SearchResultItem[]> {
  const apiKey = process.env.TAVILY_API_KEY?.trim();
  const enabled = process.env.TAVILY_ENABLED !== 'false';
  if (!enabled || !apiKey || /^YOUR_|^MY_|^your_|^my_/i.test(apiKey)) {
    logger.info('[WebSearchFinder] Tavily fallback unavailable; TAVILY_API_KEY is not configured');
    return [];
  }

  let reservation: string | null = null;
  try {
    reservation = tryReserve('tavily', 1);
    if (!reservation) {
      logger.warn({ query }, '[WebSearchFinder] Tavily budget exhausted; skipping search');
      return [];
    }
    const limit = Math.max(1, Math.min(Number(process.env.TAVILY_SEARCH_LIMIT || 10), 10));
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 20000);
    logger.info({ query, limit }, '[WebSearchFinder] Attempting Tavily search fallback');
    const response = await fetch('https://api.tavily.com/search', {
      method: 'POST',
      signal: controller.signal,
      headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        query,
        search_depth: 'basic',
        max_results: limit,
        include_answer: false,
        include_raw_content: false,
        include_images: false,
      }),
    });
    clearTimeout(timeout);
    if (!response.ok) {
      settleReservation(reservation, 0);
      logger.warn({ query, status: response.status }, '[WebSearchFinder] Tavily search returned non-200');
      return [];
    }
    const payload = await response.json() as any;
    const results = Array.isArray(payload?.results) ? payload.results : [];
    logger.info({ query, resultCount: results.length }, '[WebSearchFinder] Tavily search completed');
    settleReservation(reservation, Number(payload?.creditsUsed) || 1);
    return results.map((item: any) => ({
      title: String(item.title || ''),
      url: String(item.url || ''),
      snippet: String(item.content || item.snippet || ''),
      contentProvider: 'tavily' as const,
    })).filter((item: SearchResultItem) => item.title && item.url);
  } catch (err: any) {
    logger.warn({ err: err.message, query }, '[WebSearchFinder] Tavily search failed gracefully');
    settleReservation(reservation, 0);
    return [];
  }
}

/** Runs at most one request per metered provider for a discovery pass. */
export async function fetchMeteredSearchFallback(query: string, onProgress?: (message: string, data?: Record<string, unknown>) => void): Promise<SearchResultItem[]> {
  onProgress?.('Running metered web-search fallbacks in parallel.', {
    providers: [
      ...(process.env.FIRECRAWL_API_KEY ? ['firecrawl'] : []),
      ...(process.env.TAVILY_API_KEY ? ['tavily'] : []),
    ],
  });
  const [firecrawl, tavily] = await Promise.all([
    fetchFirecrawlSearchResults(query),
    fetchTavilySearchResults(query),
  ]);
  onProgress?.(`Web-search fallbacks completed: Firecrawl ${firecrawl.length}, Tavily ${tavily.length}.`, {
    provider: 'web_search',
    firecrawlResults: firecrawl.length,
    tavilyResults: tavily.length,
  });
  return [...firecrawl, ...tavily];
}

/**
 * Fetches search results for a specific query string with blocking detection and fallback.
 */
export async function fetchSearchResults(query: string): Promise<SearchResultItem[]> {
  const url = `https://html.duckduckgo.com/html/?q=${encodeURIComponent(query)}`;

  try {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 6000);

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

    if (!response.ok) {
      if (isSearchResponseBlocked('', response.status)) {
        logger.error({ status: response.status, query }, '[WebSearchFinder] DuckDuckGo appears to be blocking requests (HTTP ' + response.status + ')');
        return [];
      }
      logger.warn({ status: response.status, query }, '[WebSearchFinder] Search query returned non-200');
      return [];
    }

    const html = await response.text();

    if (isSearchResponseBlocked(html, response.status)) {
      logger.error({ query, bodyLength: html.length }, '[WebSearchFinder] DuckDuckGo appears to be blocking requests (CAPTCHA/rate limit detected)');
      return [];
    }

    const parsed = parseOrganicSearchResults(html);
    if (parsed.length === 0) {
      return [];
    }

    return parsed;
  } catch (err: any) {
    logger.warn({ err: err.message, query }, '[WebSearchFinder] Search query fetch failed gracefully');
    return [];
  }
}

interface ExtractedBusinessLead {
  businessName: string;
  isRealLocalBusiness: boolean;
  statedAddress: string;
  statedPhone: string | null;
  directWebsite: string | null;
  estimatedPopularityScore: number;
  evidence: string;
  confidence: 'low' | 'medium' | 'high';
}

interface LLMExtractionResponse {
  businesses: ExtractedBusinessLead[];
}

/**
 * Discovers real owner-operated and local businesses via organic web search passes.
 * Uses structured LLM extraction with strict grounding discipline to reject directories and aggregators.
 */
export async function discoverWebSearchLeads(
  category: string,
  city: string,
  limit: number = 4,
  onProgress?: (message: string, data?: Record<string, unknown>) => void
): Promise<RawLeadData[]> {
  logger.info({ category, city, limit }, 'Executing Web Search Discovery pass for local businesses');
  onProgress?.('Running free/organic web-search queries.', { provider: 'web_search', queries: 3 });

  const queries = [
    `"${category}" "${city}"`,
    `"${category}" near me "${city}"`,
    `best "${category}" "${city}"`,
  ];

  // 1. Prefer one structured Tavily search. It gives better source URLs and
  // snippets than scraping search-result HTML. Keep the free search waterfall
  // as a fallback when Tavily is unavailable or returns too little.
  let rawResults: SearchResultItem[] = [];
  const tavilyConfigured = process.env.TAVILY_ENABLED !== 'false' && Boolean(process.env.TAVILY_API_KEY);
  if (tavilyConfigured) {
    onProgress?.('Tavily is the primary web-discovery source for this search.', { provider: 'tavily', query: queries[0] });
    rawResults = await fetchTavilySearchResults(queries[0]);
    onProgress?.(`Tavily returned ${rawResults.length} web result(s).`, { provider: 'tavily', results: rawResults.length });
  }

  if (rawResults.length < Math.max(3, Math.min(limit, 5))) {
    onProgress?.('Tavily returned too few results; running free/secondary web-search fallbacks.', { provider: 'web_search', tavilyResults: rawResults.length });
    const searchResultsPromises = queries.map((q) => fetchSearchResults(q));
    const resultsArrays = await Promise.all(searchResultsPromises);
    rawResults = [...rawResults, ...resultsArrays.flat()];
  }

  // SerpAPI is a single deliberate fallback for the whole pass. It must not
  // be called once for each free-search query variant.
  if (rawResults.length < Math.max(3, Math.min(limit, 5))) {
    const serpResults = await fetchSecondarySearchFallback(queries[0]);
    rawResults = [...rawResults, ...serpResults];
  }

  // Tavily has already been attempted above. Firecrawl search is reserved for
  // the true zero-result case, preventing duplicate metered requests.
  if (rawResults.length === 0 && process.env.FIRECRAWL_API_KEY) {
    rawResults = await fetchFirecrawlSearchResults(queries[0]);
  }

  if (rawResults.length === 0) {
    logger.info({ category, city }, '[WebSearchFinder] 0 raw search results returned');
    return [];
  }
  onProgress?.(`Web search collected ${rawResults.length} raw result(s) before business extraction.`, { provider: 'web_search', results: rawResults.length });

  // Deduplicate raw result snippets by URL/title
  const seenUrls = new Set<string>();
  const uniqueResults: SearchResultItem[] = [];
  for (const r of rawResults) {
    const key = r.url || r.title;
    if (!seenUrls.has(key)) {
      seenUrls.add(key);
      uniqueResults.push(r);
    }
  }

  const verifiedResults = await verifyTopSearchResults(uniqueResults, onProgress);

  // 2. Structured LLM Extraction with strict local business grounding
  const prompt = `
You are the WEB SEARCH DISCOVERY agent for Prospera.
Your task is to analyze organic web search results for "${category}" in "${city}" and extract individual, real local businesses.

==================================================
ORGANIC SEARCH RESULTS SNIPPETS:
==================================================
${verifiedResults.slice(0, 15).map((r, i) => `[Result ${i + 1}]
Title: ${safePromptData('search_title', r.title)}
URL: ${safePromptData('search_url', r.url)}
Snippet: ${safePromptData('search_snippet', r.snippet)}
${r.pageContent ? `Verified page content (${r.contentProvider}): ${safePromptData('verified_page_content', r.pageContent)}` : 'Verified page content: not available; use the snippet only as discovery evidence.'}`).join('\n\n')}

==================================================
DISCIPLINE & EXTRACTION RULES
==================================================
1. ONLY extract specific, real, single local commercial businesses (e.g. "Joe's Plumbing & Drain", "Austin Smile Dental").
2. STRICTLY REJECT directory pages, aggregators, blog roundups, top-10 lists, government agencies, Yelp, YellowPages, Angi, Houzz, Thumbtack, Tripadvisor, Forbes, etc.
   Also reject public/government schools, universities, ministries, education departments, school boards, nonprofit institutions, and public-sector entities. A private school or academy may be extracted only when the result contains evidence of private/commercial operation.
3. For each real business:
   - Extract the clean business name.
   - Extract their direct website URL if mentioned or if the link is their primary homepage (NOT a directory listing link).
   - Extract their street address or local neighborhood only when present in the supplied evidence.
   - Extract their phone number only when visible in the supplied page content or snippet. Never infer one.
   - Assign an estimatedPopularityScore (0-100) based on social proof / reviews mentioned in the snippet.
4. Set "isRealLocalBusiness" = true ONLY for bona fide single operating business entities.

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
            statedAddress: { type: Type.STRING, description: 'Physical address or neighborhood' },
            statedPhone: { type: Type.STRING, description: 'Direct phone number if visible' },
            directWebsite: { type: Type.STRING, description: 'Direct official domain URL if visible' },
            estimatedPopularityScore: {
              type: Type.INTEGER,
              description: 'Popularity estimate 0-100 based on organic proof',
            },
            evidence: { type: Type.STRING, description: 'Snippet proof supporting extraction' },
            confidence: {
              type: Type.STRING,
              enum: ['low', 'medium', 'high'],
              description: 'Confidence in genuine local business identity',
            },
          },
          required: ['businessName', 'isRealLocalBusiness', 'confidence'],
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
    const seenNames = new Set<string>();

    if (rawExtract && Array.isArray(rawExtract.businesses)) {
      for (const b of rawExtract.businesses) {
        if (!b.isRealLocalBusiness || !b.businessName || b.confidence === 'low') {
          continue;
        }

        const norm = normalizeName(b.businessName);
        if (norm.length < 2 || seenNames.has(norm)) {
          continue;
        }
        seenNames.add(norm);
        const matchedEvidence = b.directWebsite
          ? verifiedResults.find((result) => {
            try { return new URL(result.url).hostname.replace(/^www\./, '') === new URL(b.directWebsite!).hostname.replace(/^www\./, ''); } catch { return result.url === b.directWebsite; }
          })
          : verifiedResults.find((result) => normalizeName(result.title).includes(norm) || norm.includes(normalizeName(result.title)));

        leads.push({
          placeId: `web_search_${city.toLowerCase().replace(/\s+/g, '_')}_${norm}`,
          name: b.businessName,
          address: b.statedAddress || city,
          phone: b.statedPhone || '',
          website: b.directWebsite || null,
          city,
          category,
          categoryUnverified: true,
          verificationStatus: 'web_unverified',
          verificationReasons: [b.evidence ? 'Extracted from web-search evidence; identity requires verification.' : 'Web candidate lacks supporting page evidence.'],
          isSynthetic: false,
          isEstimatedFromHeuristic: true,
          estimatedPopularity: b.estimatedPopularityScore || 55,
          types: [category.toLowerCase()],
          socialDiscovery: {
            discoverySource: 'web_search',
          },
          geographyStatus: 'unverified',
          categoryMatchStatus: 'unverified',
          discoverySources: ['web_search'],
          discoveryEvidence: [b.evidence, b.statedAddress, b.directWebsite].filter(Boolean),
          discoveryQuery: `"${category}" "${city}" organic web search`,
          ...(matchedEvidence?.pageContent && matchedEvidence.contentProvider === 'firecrawl' ? {
            discoveryWebsiteEvidence: {
              provider: 'firecrawl' as const,
              sourceUrl: matchedEvidence.url,
              content: matchedEvidence.pageContent.slice(0, 12000),
              observedAt: new Date().toISOString(),
            },
          } : {}),
        });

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
