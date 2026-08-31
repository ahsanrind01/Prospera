import { SocialCacheEntry } from './types';

const SOCIAL_SEARCH_CACHE = new Map<string, SocialCacheEntry>();
let socialCacheTtlMs = 3 * 24 * 60 * 60 * 1000; // 3 days default

export function clearSocialSearchCache(): void {
  SOCIAL_SEARCH_CACHE.clear();
}

export function setSocialSearchCacheTtl(ms: number): void {
  socialCacheTtlMs = Math.max(1000, ms);
}

export function getSocialSearchCacheStats(): { size: number; ttlMs: number } {
  return { size: SOCIAL_SEARCH_CACHE.size, ttlMs: socialCacheTtlMs };
}

export function getCacheKey(platform: string, query: string): string {
  return `${platform.toLowerCase()}:${query.trim().toLowerCase()}`;
}

export { SOCIAL_SEARCH_CACHE, socialCacheTtlMs };
