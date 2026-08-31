import { isLinkHubUrl } from '../socialEnrichment/lib/linkHubExpander';
import { ExtractedProfileCandidate } from './types';

export function decodeHtmlEntities(value: string): string {
  return value
    .replace(/&amp;/gi, '&').replace(/&quot;/gi, '"').replace(/&#39;|&apos;/gi, "'")
    .replace(/&lt;/gi, '<').replace(/&gt;/gi, '>')
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)));
}

export function resolveWrappedUrl(value: string): string {
  const decoded = decodeHtmlEntities(value.trim());
  try {
    const url = new URL(decoded, 'https://www.google.com');
    const wrapped = url.searchParams.get('uddg') || url.searchParams.get('url');
    return wrapped ? decodeURIComponent(wrapped) : url.toString();
  } catch {
    return decoded;
  }
}

export function socialProfileUrls(block: string, platform: 'instagram' | 'facebook'): string[] {
  const host = platform === 'instagram' ? 'instagram\\.com' : 'facebook\\.com';
  const matches = block.match(new RegExp(`(?:https?:\\/\\/)?(?:www\\.)?${host}\\/[^\\s<>'"&]+`, 'gi')) || [];
  const forbidden = platform === 'instagram'
    ? new Set(['p', 'reel', 'reels', 'stories', 'story', 'explore', 'accounts', 'direct', 'about', 'legal', 'privacy', 'static', 'challenge', 'en', 'login', 'tv', 'tags'])
    : new Set(['groups', 'events', 'posts', 'watch', 'share', 'help', 'people', 'public', 'login', 'pages', 'marketplace', 'reels']);
  const output: string[] = [];
  for (const raw of matches) {
    const resolved = resolveWrappedUrl(raw).replace(/[),.;]+$/, '');
    try {
      const parsed = new URL(resolved.startsWith('http') ? resolved : `https://${resolved}`);
      const segments = parsed.pathname.split('/').filter(Boolean).map((segment) => segment.toLowerCase());
      if (segments.length !== 1 || forbidden.has(segments[0])) continue;
      if (platform === 'instagram' && !/^[a-z0-9._]{3,30}$/i.test(segments[0])) continue;
      if (platform === 'facebook' && !/^[a-z0-9._-]{3,80}$/i.test(segments[0])) continue;
      const canonical = `https://www.${platform}.com/${segments[0]}/`;
      if (!output.includes(canonical)) output.push(canonical);
    } catch {
      // Ignore malformed or wrapped URLs.
    }
  }
  return output;
}

/**
 * Parses DuckDuckGo HTML for Instagram profiles.
 */
export function parseInstagramSearchResults(html: string): ExtractedProfileCandidate[] {
  const candidates: ExtractedProfileCandidate[] = [];
  const genericBlockRegex = /<div[^>]*class=["']result__body["'][^>]*>([\s\S]*?)<\/div>/gi;
  const blocks = html.match(genericBlockRegex) || [html];
  const seenHandles = new Set<string>();

  for (const block of blocks) {
    const profileUrls = socialProfileUrls(block, 'instagram');
    if (profileUrls.length === 0) continue;
    const profileUrl = profileUrls[0];
    const handle = new URL(profileUrl).pathname.split('/').filter(Boolean)[0].toLowerCase();
    if (!handle || handle.length < 3 || seenHandles.has(handle)) continue;
    seenHandles.add(handle);

    const titleMatch = block.match(/<a[^>]*class=["']result__title[^"']*["'][^>]*>([\s\S]*?)<\/a>/i) ||
      block.match(/<h2[^>]*>([\s\S]*?)<\/h2>/i);

    let rawTitle = titleMatch ? decodeHtmlEntities(titleMatch[1].replace(/<[^>]+>/g, '').trim()) : handle;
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

    const snippetMatch = block.match(/<a[^>]*class=["']result__snippet[^"']*["'][^>]*>([\s\S]*?)<\/a>/i) ||
      block.match(/class=["']result__snippet["']>([\s\S]*?)<\//i);
    const snippet = snippetMatch ? decodeHtmlEntities(snippetMatch[1].replace(/<[^>]+>/g, '').trim()) : '';
    const lower = (snippet + ' ' + block).toLowerCase();

    const hasLinktree = isLinkHubUrl(lower) ||
      lower.includes('linktr.ee') ||
      lower.includes('bio.link') ||
      lower.includes('beacons.ai') ||
      lower.includes('linkinbio') ||
      lower.includes('taplink');

    let followerEstimate: 'low' | 'medium' | 'high' = 'low';
    let followerCount: number | undefined;
    const followerMatch = lower.match(/(\d+(?:\.\d+)?)\s*(?:k|m|thousand|million)?\s*followers/i);
    if (followerMatch) {
      const num = parseFloat(followerMatch[1]);
      const isK = lower.includes('k followers') || lower.includes('thousand followers');
      const isM = lower.includes('m followers') || lower.includes('million followers');
      followerCount = isM ? num * 1_000_000 : isK ? num * 1_000 : num;
      if (isM || (isK && num >= 10)) followerEstimate = 'high';
      else if (isK && num >= 2) followerEstimate = 'medium';
    }

    // External URLs from snippet
    const urlMatches = snippet.match(/https?:\/\/[^\s<>"]+|www\.[^\s<>"]+/gi) || [];

    // Activity check from date indicators
    const dateMatch = snippet.match(/\b(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)\s+\d{1,2},?\s+\d{4}\b/i) ||
      snippet.match(/\b\d{1,2}\s+(?:days?|hours?|weeks?|months?)\s+ago\b/i);

    let activityStatus: 'active' | 'stale' | 'unknown' = 'unknown';
    let lastPostDate: string | null = null;
    if (dateMatch) {
      lastPostDate = dateMatch[0];
      const parsedDate = new Date(dateMatch[0]);
      if (!isNaN(parsedDate.getTime())) {
        const daysDiff = (Date.now() - parsedDate.getTime()) / (1000 * 60 * 60 * 24);
        activityStatus = daysDiff <= 180 ? 'active' : 'stale';
      } else if (/days?|hours?|weeks?/i.test(dateMatch[0])) {
        activityStatus = 'active';
      }
    }

    candidates.push({
      platform: 'instagram',
      handle,
      url: profileUrl,
      profileUrl,
      sourceUrl: profileUrl,
      name: cleanName,
      snippet,
      followerEstimate,
      followerCount,
      hasLinktree,
      externalUrls: urlMatches,
      bioText: snippet,
      lastPostDate,
      activityStatus,
    });
  }

  return candidates;
}

/**
 * Parses DuckDuckGo or SerpAPI HTML for Facebook Business Pages.
 */
export function parseFacebookSearchResults(html: string): ExtractedProfileCandidate[] {
  const candidates: ExtractedProfileCandidate[] = [];
  const genericBlockRegex = /<div[^>]*class=["']result__body["'][^>]*>([\s\S]*?)<\/div>/gi;
  const blocks = html.match(genericBlockRegex) || [html];
  const seenHandles = new Set<string>();

  for (const block of blocks) {
    const profileUrls = socialProfileUrls(block, 'facebook');
    if (profileUrls.length === 0) continue;
    const profileUrl = profileUrls[0];
    const handle = new URL(profileUrl).pathname.split('/').filter(Boolean)[0].toLowerCase();
    if (!handle || handle.length < 3 || seenHandles.has(handle)) continue;
    seenHandles.add(handle);

    const titleMatch = block.match(/<a[^>]*class=["']result__title[^"']*["'][^>]*>([\s\S]*?)<\/a>/i) ||
      block.match(/<h2[^>]*>([\s\S]*?)<\/h2>/i);

    let rawTitle = titleMatch ? decodeHtmlEntities(titleMatch[1].replace(/<[^>]+>/g, '').trim()) : handle;
    let cleanName = rawTitle
      .replace(/\s*-\s*Home\s*\|\s*Facebook/gi, '')
      .replace(/\s*\|\s*Facebook/gi, '')
      .replace(/\s*-\s*Facebook/gi, '')
      .replace(/\(@[a-zA-Z0-9._]+\)/gi, '')
      .trim();

    if (!cleanName || cleanName.length < 2) {
      cleanName = handle.replace(/[._-]/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
    }

    const snippetMatch = block.match(/<a[^>]*class=["']result__snippet[^"']*["'][^>]*>([\s\S]*?)<\/a>/i) ||
      block.match(/class=["']result__snippet["']>([\s\S]*?)<\//i);
    const snippet = snippetMatch ? decodeHtmlEntities(snippetMatch[1].replace(/<[^>]+>/g, '').trim()) : '';
    const lower = (snippet + ' ' + block).toLowerCase();

    let followerEstimate: 'low' | 'medium' | 'high' = 'low';
    let followerCount: number | undefined;
    const likeMatch = lower.match(/(\d+(?:\.\d+)?)\s*(?:k|m|thousand|million)?\s*(?:likes|followers)/i);
    if (likeMatch) {
      const num = parseFloat(likeMatch[1]);
      const isK = lower.includes('k likes') || lower.includes('k followers') || lower.includes('thousand');
      const isM = lower.includes('m likes') || lower.includes('m followers') || lower.includes('million');
      followerCount = isM ? num * 1_000_000 : isK ? num * 1_000 : num;
      if (isM || (isK && num >= 10)) followerEstimate = 'high';
      else if (isK && num >= 2) followerEstimate = 'medium';
    }

    const urlMatches = snippet.match(/https?:\/\/[^\s<>"]+|www\.[^\s<>"]+/gi) || [];

    let activityStatus: 'active' | 'stale' | 'unknown' = 'unknown';
    let lastPostDate: string | null = null;
    const dateMatch = snippet.match(/\b(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)\s+\d{1,2},?\s+\d{4}\b/i);
    if (dateMatch) {
      lastPostDate = dateMatch[0];
      const parsedDate = new Date(dateMatch[0]);
      if (!isNaN(parsedDate.getTime())) {
        const daysDiff = (Date.now() - parsedDate.getTime()) / (1000 * 60 * 60 * 24);
        activityStatus = daysDiff <= 180 ? 'active' : 'stale';
      }
    }

    candidates.push({
      platform: 'facebook',
      handle,
      url: profileUrl,
      profileUrl,
      sourceUrl: profileUrl,
      name: cleanName,
      snippet,
      followerEstimate,
      followerCount,
      hasLinktree: isLinkHubUrl(lower),
      externalUrls: urlMatches,
      bioText: snippet,
      lastPostDate,
      activityStatus,
    });
  }

  return candidates;
}
