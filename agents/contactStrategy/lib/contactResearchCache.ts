import type { ContactResearchResult } from './contactResearch';
import { getPersistentCache, setPersistentCache } from '../../../lib/core/persistentCache';

type Entry = { expiresAt: number; result: ContactResearchResult };
const cache = new Map<string, Entry>();
const TTL_MS = Math.max(60_000, Number(process.env.CONTACT_RESEARCH_CACHE_TTL_MS || 48 * 60 * 60 * 1000));

export function contactResearchCacheKey(domain: string | null, phone: string | null, email: string | null): string | null {
  if (!domain && !phone && !email) return null;
  return [domain || '-', phone || '-', email || '-'].map((part) => part.trim().toLowerCase()).join('|');
}

export function getCachedContactResearch(key: string | null): ContactResearchResult | null {
  if (!key) return null;
  const entry = cache.get(key) || (() => {
    const persistent = getPersistentCache<Entry>(`contact:${key}`);
    if (persistent) cache.set(key, persistent);
    return persistent || null;
  })();
  if (!entry) return null;
  if (entry.expiresAt <= Date.now()) {
    cache.delete(key);
    return null;
  }
  return structuredClone(entry.result);
}

export function setCachedContactResearch(key: string | null, result: ContactResearchResult): void {
  if (!key) return;
  const entry = { expiresAt: Date.now() + TTL_MS, result: structuredClone(result) };
  cache.set(key, entry);
  setPersistentCache(`contact:${key}`, entry, TTL_MS);
}
