import { RawLeadData } from '../src/types';
import { logger } from '../lib/logger';
import { LLMClient } from '../lib/llmClient';
import { normalizeName } from '../lib/dedupe';
import { Type } from '@google/genai';
import { safePromptData } from '../lib/untrustedContent';

interface SearchResultItem {
  title: string;
  url: string;
  snippet: string;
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
 * Executes fallback search query via secondary providers (SerpAPI or Bing Search API).
 */
export async function fetchSecondarySearchFallback(query: string): Promise<SearchResultItem[]> {
  const serpApiKey = process.env.SERPAPI_KEY;
  const bingKey = process.env.BING_SEARCH_KEY;

  if (serpApiKey && serpApiKey !== 'YOUR_SERPAPI_KEY') {
    try {
      logger.info({ query }, '[WebSearchFinder] Attempting secondary search fallback via SerpAPI');
      const res = await fetch(`https://serpapi.com/search.json?q=${encodeURIComponent(query)}&api_key=${serpApiKey}&engine=google`);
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
        return results;
      }
    } catch (err: any) {
      logger.warn({ err: err.message, query }, '[WebSearchFinder] SerpAPI fallback search failed');
    }
  } else if (bingKey && bingKey !== 'YOUR_BING_SEARCH_KEY') {
    try {
      logger.info({ query }, '[WebSearchFinder] Attempting secondary search fallback via Bing API');
      const res = await fetch(`https://api.bing.microsoft.com/v7.0/search?q=${encodeURIComponent(query)}`, {
        headers: { 'Ocp-Apim-Subscription-Key': bingKey },
      });
      if (res.ok) {
        const data = await res.json() as any;
        const results: SearchResultItem[] = [];
        if (data.webPages && Array.isArray(data.webPages.value)) {
          for (const item of data.webPages.value) {
            results.push({
              title: item.name || '',
              url: item.url || '',
              snippet: item.snippet || '',
            });
          }
        }
        return results;
      }
    } catch (err: any) {
      logger.warn({ err: err.message, query }, '[WebSearchFinder] Bing fallback search failed');
    }
  } else {
    logger.info('[WebSearchFinder] Secondary search provider (SERPAPI_KEY/BING_SEARCH_KEY) not configured; fallback search unavailable');
  }

  return [];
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
        return await fetchSecondarySearchFallback(query);
      }
      logger.warn({ status: response.status, query }, '[WebSearchFinder] Search query returned non-200');
      return await fetchSecondarySearchFallback(query);
    }

    const html = await response.text();

    if (isSearchResponseBlocked(html, response.status)) {
      logger.error({ query, bodyLength: html.length }, '[WebSearchFinder] DuckDuckGo appears to be blocking requests (CAPTCHA/rate limit detected)');
      return await fetchSecondarySearchFallback(query);
    }

    const parsed = parseOrganicSearchResults(html);
    if (parsed.length === 0) {
      return await fetchSecondarySearchFallback(query);
    }

    return parsed;
  } catch (err: any) {
    logger.warn({ err: err.message, query }, '[WebSearchFinder] Search query fetch failed gracefully');
    return await fetchSecondarySearchFallback(query);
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
  limit: number = 4
): Promise<RawLeadData[]> {
  logger.info({ category, city, limit }, 'Executing Web Search Discovery pass for local businesses');

  const queries = [
    `"${category}" "${city}"`,
    `"${category}" near me "${city}"`,
    `best "${category}" "${city}"`,
  ];

  // 1. Run web searches in parallel
  const searchResultsPromises = queries.map((q) => fetchSearchResults(q));
  const resultsArrays = await Promise.all(searchResultsPromises);
  const rawResults = resultsArrays.flat();

  if (rawResults.length === 0) {
    logger.info({ category, city }, '[WebSearchFinder] 0 raw search results returned');
    return [];
  }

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

  // 2. Structured LLM Extraction with strict local business grounding
  const prompt = `
You are the WEB SEARCH DISCOVERY agent for Prospera.
Your task is to analyze organic web search results for "${category}" in "${city}" and extract individual, real local businesses.

==================================================
ORGANIC SEARCH RESULTS SNIPPETS:
==================================================
${uniqueResults.slice(0, 15).map((r, i) => `[Result ${i + 1}]
Title: ${safePromptData('search_title', r.title)}
URL: ${safePromptData('search_url', r.url)}
Snippet: ${safePromptData('search_snippet', r.snippet)}`).join('\n\n')}

==================================================
DISCIPLINE & EXTRACTION RULES
==================================================
1. ONLY extract specific, real, single local commercial businesses (e.g. "Joe's Plumbing & Drain", "Austin Smile Dental").
2. STRICTLY REJECT directory pages, aggregators, blog roundups, top-10 lists, government agencies, Yelp, YellowPages, Angi, Houzz, Thumbtack, Tripadvisor, Forbes, etc.
   Also reject public/government schools, universities, ministries, education departments, school boards, nonprofit institutions, and public-sector entities. A private school or academy may be extracted only when the result contains evidence of private/commercial operation.
3. For each real business:
   - Extract the clean business name.
   - Extract their direct website URL if mentioned or if the link is their primary homepage (NOT a directory listing link).
   - Extract their street address or local neighborhood if mentioned in snippet.
   - Extract their phone number if visible.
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
          verificationReasons: ['Extracted from organic search snippets; official business identity is not independently verified'],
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
