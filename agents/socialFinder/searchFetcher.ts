import { SearchPurpose, searchWeb } from '../webSearchFinder/providers';
import { SearchResultItem } from '../webSearchFinder/types';
import { ExtractedProfileCandidate } from './types';
import { SOCIAL_SEARCH_CACHE, getCacheKey, socialCacheTtlMs } from './cache';
import { parseInstagramSearchResults, parseFacebookSearchResults } from './searchParsers';

const escapeHtml = (value: string) => value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

function toProfiles(result: SearchResultItem, platform: 'instagram' | 'facebook'): ExtractedProfileCandidate[] {
  // The profile parsers read the search-page markup, so every provider's
  // result is put in that one shape. Only the result's own link may name the
  // profile; a handle mentioned in someone else's snippet is not a match.
  if (!new RegExp(`^https?://(?:[a-z-]+\\.)?${platform}\\.com/`, 'i').test(result.url)) return [];
  const url = escapeHtml(result.url);
  const block = `<a class="result__url" href="${url}">${url}</a><a class="result__title">${escapeHtml(result.title)}</a><a class="result__snippet">${escapeHtml(result.snippet)}</a>`;
  const parsed = platform === 'instagram' ? parseInstagramSearchResults(block) : parseFacebookSearchResults(block);
  return parsed.map((candidate) => ({ ...candidate, sourceUrl: result.url }));
}

export async function executeSocialSearch(
  query: string,
  platform: 'instagram' | 'facebook',
  purpose: SearchPurpose = 'discover'
): Promise<ExtractedProfileCandidate[]> {
  const cacheKey = getCacheKey(platform, query);
  const cached = SOCIAL_SEARCH_CACHE.get(cacheKey);
  if (cached && Date.now() - cached.cachedAt < socialCacheTtlMs) {
    return cached.results.map((r) => ({ ...r }));
  }

  const found = await searchWeb(query, { purpose, isUseful: (result) => toProfiles(result, platform).length > 0 });
  const byHandle = new Map<string, ExtractedProfileCandidate>();
  for (const candidate of found.results.flatMap((result) => toProfiles(result, platform))) {
    if (!byHandle.has(candidate.handle)) byHandle.set(candidate.handle, candidate);
  }
  const candidates = [...byHandle.values()];

  // An outage is not proof that a business has no profile, so do not keep it.
  if (found.answered) {
    SOCIAL_SEARCH_CACHE.set(cacheKey, { results: candidates.map((r) => ({ ...r })), cachedAt: Date.now() });
  }
  return candidates;
}
