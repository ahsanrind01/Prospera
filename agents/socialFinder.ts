import { RawLeadData } from '../src/types';
import { logger } from '../lib/logger';
import { normalizeName } from '../lib/dedupe';

interface ExtractedSocialProfile {
  name: string;
  instagramHandle: string;
  instagramFollowerEstimate: 'low' | 'medium' | 'high';
  hasLinktree: boolean;
  snippet: string;
}

/**
 * Parses DuckDuckGo HTML output to extract Instagram profiles and business information.
 */
function parseDuckDuckGoResults(html: string): ExtractedSocialProfile[] {
  const profiles: ExtractedSocialProfile[] = [];
  const linkRegex = /<a[^>]*class=["']result__url["'][^>]*href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>[\s\S]*?<a[^>]*class=["']result__snippet["'][^>]*>([\s\S]*?)<\/a>/gi;
  const genericBlockRegex = /<div[^>]*class=["']result__body["'][^>]*>([\s\S]*?)<\/div>/gi;

  const seenHandles = new Set<string>();

  // Extract from HTML blocks
  const blocks = html.match(genericBlockRegex) || [html];

  for (const block of blocks) {
    // 1. Look for instagram.com/handle
    const instaMatch = block.match(/instagram\.com\/(?!p\/|reel\/|stories\/|explore\/|accounts\/)([a-zA-Z0-9._]{3,30})/i);
    if (!instaMatch) continue;

    const handle = instaMatch[1].toLowerCase().replace(/^(?:p|reel|explore|stories|tv|accounts|about|developer)$/, '');
    if (!handle || handle.length < 3 || seenHandles.has(handle)) continue;
    seenHandles.add(handle);

    // 2. Extract title / business name
    const titleMatch = block.match(/<a[^>]*class=["']result__title[^"']*["'][^>]*>([\s\S]*?)<\/a>/i) ||
      block.match(/<h2[^>]*>([\s\S]*?)<\/h2>/i);

    let rawTitle = titleMatch ? titleMatch[1].replace(/<[^>]+>/g, '').trim() : handle;
    // Clean title suffixes like "• Instagram photos and videos" or "(@handle) on Instagram"
    let cleanName = rawTitle
      .replace(/\(@[a-zA-Z0-9._]+\)/gi, '')
      .replace(/•\s*Instagram.*$/gi, '')
      .replace(/\(@.*$/gi, '')
      .replace(/\|\s*Instagram.*$/gi, '')
      .replace(/-\s*Instagram.*$/gi, '')
      .replace(/on Instagram:?.*$/gi, '')
      .trim();

    if (!cleanName || cleanName.length < 2) {
      cleanName = handle.replace(/[._]/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
    }

    // 3. Extract snippet for follower / linktree indicators
    const snippetMatch = block.match(/<a[^>]*class=["']result__snippet[^"']*["'][^>]*>([\s\S]*?)<\/a>/i) ||
      block.match(/class=["']result__snippet["']>([\s\S]*?)<\//i);
    const snippet = snippetMatch ? snippetMatch[1].replace(/<[^>]+>/g, '').trim() : '';

    const lowerSnippet = (snippet + ' ' + block).toLowerCase();

    // Check Linktree / bio links
    const hasLinktree =
      lowerSnippet.includes('linktr.ee') ||
      lowerSnippet.includes('bio.link') ||
      lowerSnippet.includes('beacons.ai') ||
      lowerSnippet.includes('linkinbio') ||
      lowerSnippet.includes('campsite.bio');

    // Estimate follower proxy
    let followerEstimate: 'low' | 'medium' | 'high' = 'low';
    const followerMatch = lowerSnippet.match(/(\d+(?:\.\d+)?)\s*(?:k|m|thousand|million)?\s*followers/i);
    if (followerMatch) {
      const numStr = followerMatch[1];
      const isK = lowerSnippet.includes('k followers') || lowerSnippet.includes('thousand followers');
      const isM = lowerSnippet.includes('m followers') || lowerSnippet.includes('million followers');
      const num = parseFloat(numStr);
      if (isM || (isK && num >= 10)) {
        followerEstimate = 'high';
      } else if (isK && num >= 2) {
        followerEstimate = 'medium';
      }
    } else if (lowerSnippet.includes('dm for orders') || lowerSnippet.includes('order via whatsapp') || lowerSnippet.includes('whatsapp only')) {
      followerEstimate = 'medium';
    }

    profiles.push({
      name: cleanName,
      instagramHandle: handle,
      instagramFollowerEstimate: followerEstimate,
      hasLinktree,
      snippet,
    });
  }

  return profiles;
}

/**
 * Executes fallback search query via secondary providers for social profile discovery.
 */
async function fetchSecondarySocialFallback(query: string): Promise<ExtractedSocialProfile[]> {
  const serpApiKey = process.env.SERPAPI_KEY;
  const bingKey = process.env.BING_SEARCH_KEY;

  if (serpApiKey && serpApiKey !== 'YOUR_SERPAPI_KEY') {
    try {
      logger.info({ query }, '[SocialFinder] Attempting secondary social search fallback via SerpAPI');
      const res = await fetch(`https://serpapi.com/search.json?q=${encodeURIComponent(query)}&api_key=${serpApiKey}&engine=google`);
      if (res.ok) {
        const data = await res.json() as any;
        const profiles: ExtractedSocialProfile[] = [];
        if (Array.isArray(data.organic_results)) {
          for (const item of data.organic_results) {
            const rawHtml = `${item.title || ''} ${item.link || ''} ${item.snippet || ''}`;
            const parsed = parseDuckDuckGoResults(rawHtml);
            profiles.push(...parsed);
          }
        }
        return profiles;
      }
    } catch (err: any) {
      logger.warn({ err: err.message, query }, '[SocialFinder] SerpAPI fallback social search failed');
    }
  } else if (bingKey && bingKey !== 'YOUR_BING_SEARCH_KEY') {
    try {
      logger.info({ query }, '[SocialFinder] Attempting secondary social search fallback via Bing API');
      const res = await fetch(`https://api.bing.microsoft.com/v7.0/search?q=${encodeURIComponent(query)}`, {
        headers: { 'Ocp-Apim-Subscription-Key': bingKey },
      });
      if (res.ok) {
        const data = await res.json() as any;
        const profiles: ExtractedSocialProfile[] = [];
        if (data.webPages && Array.isArray(data.webPages.value)) {
          for (const item of data.webPages.value) {
            const rawHtml = `${item.name || ''} ${item.url || ''} ${item.snippet || ''}`;
            const parsed = parseDuckDuckGoResults(rawHtml);
            profiles.push(...parsed);
          }
        }
        return profiles;
      }
    } catch (err: any) {
      logger.warn({ err: err.message, query }, '[SocialFinder] Bing fallback social search failed');
    }
  } else {
    logger.info('[SocialFinder] Secondary search provider (SERPAPI_KEY/BING_SEARCH_KEY) not configured; fallback search unavailable');
  }

  return [];
}

/**
 * Searches for social-first businesses in a category and city using web intelligence.
 */
export async function discoverSocialFirstLeads(
  category: string,
  city: string,
  limit: number = 4
): Promise<Partial<RawLeadData>[]> {
  const query = `site:instagram.com "${category}" "${city}" -government -public -ministry -inurl:p/ -inurl:reel/`;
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

    let profiles: ExtractedSocialProfile[] = [];

    if (!response.ok) {
      if (response.status === 403 || response.status === 429 || response.status === 503) {
        logger.error({ status: response.status, query }, '[SocialFinder] DuckDuckGo appears to be blocking requests (HTTP ' + response.status + ')');
      } else {
        logger.warn({ status: response.status }, '[SocialFinder] DuckDuckGo returned non-200');
      }
      profiles = await fetchSecondarySocialFallback(query);
    } else {
      const html = await response.text();
      const lower = html.toLowerCase();
      const isBlocked =
        lower.includes('detected unusual traffic') ||
        lower.includes('verify you are human') ||
        lower.includes('challenge-running') ||
        lower.includes('cf-browser-verification') ||
        lower.includes('g-recaptcha') ||
        (html.trim().length < 500 && !lower.includes('result__body'));

      if (isBlocked) {
        logger.error({ query, bodyLength: html.length }, '[SocialFinder] DuckDuckGo appears to be blocking requests (CAPTCHA/rate limit detected)');
        profiles = await fetchSecondarySocialFallback(query);
      } else {
        profiles = parseDuckDuckGoResults(html);
        if (profiles.length === 0) {
          profiles = await fetchSecondarySocialFallback(query);
        }
      }
    }

    const results: Partial<RawLeadData>[] = profiles.slice(0, limit).map((p, idx) => ({
      placeId: `social_disc_${city.toLowerCase().replace(/\s+/g, '_')}_${p.instagramHandle}`,
      name: p.name,
      address: `${city}`,
      phone: '',
      website: null,
      city,
      category,
      categoryUnverified: true,
      verificationStatus: 'social_unverified',
      verificationReasons: ['Discovered through social search; address and operating status are not independently verified'],
      isSynthetic: false,
      isEstimatedFromHeuristic: true,
      estimatedPopularity: p.instagramFollowerEstimate === 'high' ? 85 : p.instagramFollowerEstimate === 'medium' ? 65 : 45,
      socialDiscovery: {
        instagramHandle: p.instagramHandle,
        instagramFollowerEstimate: p.instagramFollowerEstimate,
        hasLinktree: p.hasLinktree,
        discoverySource: 'social_first',
      },
      geographyStatus: 'unverified',
      categoryMatchStatus: 'unverified',
      discoverySources: ['social_first'],
      discoveryEvidence: [p.snippet, `Instagram profile: @${p.instagramHandle}`].filter(Boolean),
      discoveryQuery: query,
    }));

    return results;
  } catch (err: any) {
    logger.warn({ err: err.message, category, city }, '[SocialFinder] Social discovery query failed gracefully');
    const fallbackProfiles = await fetchSecondarySocialFallback(query);
    return fallbackProfiles.slice(0, limit).map((p, idx) => ({
      placeId: `social_disc_${city.toLowerCase().replace(/\s+/g, '_')}_${p.instagramHandle}`,
      name: p.name,
      address: `${city}`,
      phone: '',
      website: null,
      city,
      category,
      categoryUnverified: true,
      verificationStatus: 'social_unverified',
      verificationReasons: ['Discovered through social search fallback; address and operating status are not independently verified'],
      isSynthetic: false,
      isEstimatedFromHeuristic: true,
      estimatedPopularity: p.instagramFollowerEstimate === 'high' ? 85 : p.instagramFollowerEstimate === 'medium' ? 65 : 45,
      socialDiscovery: {
        instagramHandle: p.instagramHandle,
        instagramFollowerEstimate: p.instagramFollowerEstimate,
        hasLinktree: p.hasLinktree,
        discoverySource: 'social_first',
      },
      geographyStatus: 'unverified',
      categoryMatchStatus: 'unverified',
      discoverySources: ['social_first'],
      discoveryEvidence: [p.snippet, `Instagram profile: @${p.instagramHandle}`].filter(Boolean),
      discoveryQuery: query,
    }));
  }
}

/**
 * Supplemental social enrichment for existing leads without a website.
 * Discovers if an active Instagram presence exists for the business name & city.
 */
export async function enrichLeadWithSocialPresence(lead: RawLeadData): Promise<RawLeadData> {
  // If lead already has a website or existing social discovery, skip
  if (lead.website && lead.website.trim() !== '') return lead;
  if (lead.socialDiscovery?.instagramHandle) return lead;

  const cityName = lead.city || lead.address.split(',')[0] || '';
  const query = `"${lead.name}" Instagram "${cityName}"`;
  const url = `https://html.duckduckgo.com/html/?q=${encodeURIComponent(query)}`;

  try {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 4000);

    const response = await fetch(url, {
      signal: controller.signal,
      headers: {
        'User-Agent':
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36',
        Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
      },
    });

    clearTimeout(timeout);

    if (!response.ok) return lead;

    const html = await response.text();
    const profiles = parseDuckDuckGoResults(html);

    if (profiles.length > 0) {
      const leadName = normalizeName(lead.name);
      const ranked = profiles
        .map((profile) => {
          const profileName = normalizeName(profile.name);
          const nameMatch = Boolean(profileName && (profileName === leadName || profileName.includes(leadName) || leadName.includes(profileName)));
          const tokenOverlap = (leadName.match(/[a-z0-9]{4,}/g) || []).filter((token) => profileName.includes(token)).length;
          return { profile, nameMatch, tokenOverlap };
        })
        .sort((a, b) => Number(b.nameMatch) - Number(a.nameMatch) || b.tokenOverlap - a.tokenOverlap);
      const selected = ranked[0];
      // Search position is not identity evidence. Do not attach a profile that
      // has no meaningful business-name relationship to the lead.
      if (!selected || (!selected.nameMatch && selected.tokenOverlap === 0)) return lead;
      const identityConfidence = selected.nameMatch ? 65 : 35;
      const identityStatus = selected.nameMatch ? 'uncertain' : 'mismatched';
      const topProfile = selected.profile;
      return {
        ...lead,
        socialDiscovery: {
          instagramHandle: topProfile.instagramHandle,
          instagramFollowerEstimate: topProfile.instagramFollowerEstimate,
          hasLinktree: topProfile.hasLinktree,
          discoverySource: 'geoapify',
          identityStatus,
          identityConfidence,
          identityEvidence: [
            'Profile was found through a business-name and city search',
            selected.nameMatch ? 'Search result name is consistent with the lead name' : 'Only weak name-token overlap found; ownership is unverified',
          ],
        },
      };
    }

    return lead;
  } catch (err: any) {
    return lead;
  }
}
