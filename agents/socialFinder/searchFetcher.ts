import { logger } from '../../lib/core/logger';
import { tryReserve, settleReservation } from '../../lib/budget/providerBudgetTracker';
import { ExtractedProfileCandidate } from './types';
import { SOCIAL_SEARCH_CACHE, getCacheKey, socialCacheTtlMs } from './cache';
import {
  decodeHtmlEntities,
  resolveWrappedUrl,
  parseInstagramSearchResults,
  parseFacebookSearchResults,
} from './searchParsers';

export async function fetchSecondarySocialFallback(
  query: string,
  platform: 'instagram' | 'facebook'
): Promise<ExtractedProfileCandidate[]> {
  const serpApiKey = process.env.SERPAPI_KEY;
  const engine = process.env.SERPAPI_ENGINE === 'bing' ? 'bing' : 'google';

  if (serpApiKey && serpApiKey !== 'YOUR_SERPAPI_KEY') {
    const reservation = tryReserve('serpapi', 1);
    if (!reservation) return [];
    let settled = false;
    const settle = (units: number) => { if (!settled) { settled = true; settleReservation(reservation, units); } };
    let timeout: ReturnType<typeof setTimeout> | undefined;
    try {
      logger.info({ query, platform }, '[SocialFinder] Executing SerpAPI fallback social search');
      const controller = new AbortController();
      timeout = setTimeout(() => controller.abort(), 20000);
      const res = await fetch(`https://serpapi.com/search.json?q=${encodeURIComponent(query)}&api_key=${serpApiKey}&engine=${engine}`, { signal: controller.signal });
      if (res.ok) {
        const data = (await res.json()) as any;
        const results: ExtractedProfileCandidate[] = [];
        if (Array.isArray(data.organic_results)) {
          for (const item of data.organic_results) {
            const sourceUrl = resolveWrappedUrl(String(item.link || ''));
            const block = `<a class="result__title">${decodeHtmlEntities(String(item.title || ''))}</a><a class="result__url" href="${sourceUrl}">${sourceUrl}</a><a class="result__snippet">${decodeHtmlEntities(String(item.snippet || ''))}</a>`;
            const parsed = platform === 'instagram' ? parseInstagramSearchResults(block) : parseFacebookSearchResults(block);
            results.push(...parsed.map((candidate) => ({ ...candidate, sourceUrl })));
          }
        }
        settle(results.length > 0 ? 1 : 0);
        return results;
      }
      settle(0);
    } catch (err: any) {
      logger.warn({ err: err.message, query }, '[SocialFinder] SerpAPI fallback social search failed');
      settle(0);
    } finally {
      if (timeout) clearTimeout(timeout);
    }
  }
  return [];
}

export async function executeSocialSearch(
  query: string,
  platform: 'instagram' | 'facebook'
): Promise<ExtractedProfileCandidate[]> {
  const cacheKey = getCacheKey(platform, query);
  const cached = SOCIAL_SEARCH_CACHE.get(cacheKey);
  if (cached && Date.now() - cached.cachedAt < socialCacheTtlMs) {
    return cached.results.map((r) => ({ ...r }));
  }

  const url = `https://html.duckduckgo.com/html/?q=${encodeURIComponent(query)}`;
  let candidates: ExtractedProfileCandidate[] = [];
  let fallbackAttempted = false;
  const fallbackOnce = async () => {
    if (fallbackAttempted) return [];
    fallbackAttempted = true;
    return fetchSecondarySocialFallback(query, platform);
  };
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

    if (!response.ok) {
      candidates = await fallbackOnce();
    } else {
      const html = await response.text();
      const lower = html.toLowerCase();
      const isBlocked =
        lower.includes('detected unusual traffic') ||
        lower.includes('verify you are human') ||
        lower.includes('challenge-running') ||
        lower.includes('g-recaptcha') ||
        (html.trim().length < 500 && !lower.includes('result__body'));

      if (isBlocked) {
        logger.warn({ query, platform }, '[SocialFinder] DDG rate limit detected; switching to SerpAPI fallback');
        candidates = await fallbackOnce();
      } else {
        candidates = platform === 'instagram' ? parseInstagramSearchResults(html) : parseFacebookSearchResults(html);
        if (candidates.length === 0) {
          candidates = await fallbackOnce();
        }
      }
    }
  } catch (err: any) {
    logger.debug({ err: err.message, query }, '[SocialFinder] DDG fetch failed; attempting fallback');
    candidates = await fallbackOnce();
  }

  // Cache successful or empty results
  SOCIAL_SEARCH_CACHE.set(cacheKey, {
    results: candidates.map((r) => ({ ...r })),
    cachedAt: Date.now(),
  });

  if (timeout) clearTimeout(timeout);

  return candidates;
}
