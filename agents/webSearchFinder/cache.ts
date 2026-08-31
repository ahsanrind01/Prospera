import { SearchProviderResponse, CacheEntry } from './types';

const SEARCH_CACHE = new Map<string, CacheEntry>();
let cacheTtlMs = 60 * 60 * 1000; // 1 hour default
export const PARSER_VERSION = 'v2026.08';

export function clearWebSearchCache(): void {
  SEARCH_CACHE.clear();
}

export function setWebSearchCacheTtl(ms: number): void {
  cacheTtlMs = Math.max(1000, ms);
}

export function getWebSearchCacheStats(): { size: number; ttlMs: number; parserVersion: string } {
  return { size: SEARCH_CACHE.size, ttlMs: cacheTtlMs, parserVersion: PARSER_VERSION };
}

export function getCacheKey(provider: string, query: string, limit: number = 10): string {
  return `${provider.toLowerCase()}:${query.trim().toLowerCase()}:${limit}`;
}

export function getFromCache(provider: string, query: string, limit: number = 10): SearchProviderResponse | null {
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

export function setToCache(provider: string, query: string, limit: number, response: SearchProviderResponse): void {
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
