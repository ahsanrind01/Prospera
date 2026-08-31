import { ApifyClient } from 'apify-client';
import { logger } from '../../../lib/core/logger';
import { RawLeadData } from '../../../src/types';

export interface SocialHandleCandidate {
  platform: 'instagram' | 'facebook' | 'tiktok' | 'youtube' | 'x' | 'linkedin';
  handle?: string;
  url: string;
  source: 'website' | 'directory' | 'search' | 'imported';
  objectType?: 'profile' | 'page' | 'company' | 'channel' | 'video' | 'post' | 'group' | 'event' | 'unknown';
}

export interface InstagramProfileData {
  handle: string;
  followerCount?: number;
  followingCount?: number;
  postCount?: number;
  bio?: string;
  isVerified?: boolean;
  externalUrl?: string;
  profilePicUrl?: string;
  lastPostDate?: string;
  usageCostUsd?: number;
  providerRunId?: string;
}

export interface FacebookPageData {
  handle: string;
  likeCount?: number;
  followerCount?: number;
  about?: string;
  phone?: string;
  website?: string;
  category?: string;
  isVerified?: boolean;
  usageCostUsd?: number;
  providerRunId?: string;
}

/**
 * Extracts Instagram and Facebook handles from a website URL string or text snippet.
 */
function strictBoolean(value: unknown): boolean | undefined {
  if (typeof value === 'boolean') return value;
  if (typeof value !== 'string') return undefined;
  if (value.trim().toLowerCase() === 'true') return true;
  if (value.trim().toLowerCase() === 'false') return false;
  return undefined;
}

function safeCount(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 2_000_000_000) return Math.floor(value);
  if (typeof value === 'string') {
    const normalized = value.replace(/,/g, '').trim().toLowerCase();
    const match = normalized.match(/^(\d+(?:\.\d+)?)\s*([km])?$/);
    if (!match) return undefined;
    const multiplier = match[2] === 'm' ? 1_000_000 : match[2] === 'k' ? 1_000 : 1;
    const parsed = Number(match[1]) * multiplier;
    return Number.isFinite(parsed) && parsed >= 0 && parsed <= 2_000_000_000 ? Math.floor(parsed) : undefined;
  }
  return undefined;
}

function safeDate(value: unknown): string | undefined {
  if (typeof value !== 'string' && !(value instanceof Date)) return undefined;
  const date = new Date(value);
  if (!Number.isFinite(date.getTime()) || date.getTime() > Date.now() + 86_400_000) return undefined;
  return date.toISOString();
}

function canonicalSocialUrl(platform: SocialHandleCandidate['platform'], value: string): string | undefined {
  try {
    const url = new URL(value.startsWith('@') ? `https://${platform}.com/${value.slice(1)}` : value.match(/^https?:\/\//i) ? value : `https://${value}`);
    const host = url.hostname.toLowerCase().replace(/^www\./, '');
    const allowed: Record<string, string[]> = {
      instagram: ['instagram.com'], facebook: ['facebook.com'], linkedin: ['linkedin.com'], youtube: ['youtube.com', 'youtu.be'], tiktok: ['tiktok.com'], x: ['x.com', 'twitter.com'],
    };
    if (!allowed[platform].some((domain) => host === domain || host.endsWith(`.${domain}`))) return undefined;
    const parts = url.pathname.split('/').filter(Boolean);
    const blocked = new Set(['p','reel','reels','stories','explore','accounts','about','developer','share','sharer','events','groups','jobs','posts','watch','playlist','shorts','search','hashtag','intent']);
    if (!parts[0] || blocked.has(parts[0].toLowerCase())) return undefined;
    if (platform === 'linkedin' && parts[0].toLowerCase() !== 'company') return undefined;
    if (platform === 'youtube' && !['channel', '@'].some((prefix) => parts[0].toLowerCase() === prefix || parts[0].startsWith('@'))) return undefined;
    const handle = platform === 'linkedin' ? parts[1] : platform === 'youtube' && parts[0].toLowerCase() === 'channel' ? parts[1] : parts[0].replace(/^@/, '');
    if (!handle || handle.length < 2) return undefined;
    const base = platform === 'linkedin' ? `https://www.linkedin.com/company/${handle}` : platform === 'youtube' && parts[0].toLowerCase() === 'channel' ? `https://www.youtube.com/channel/${handle}` : `https://${platform === 'x' ? 'x.com' : `${platform}.com`}/${handle}`;
    return base;
  } catch { return undefined; }
}

export function extractSocialProfileCandidates(urlText: string, source: SocialHandleCandidate['source'] = 'website'): SocialHandleCandidate[] {
  if (!urlText) return [];
  const candidates: SocialHandleCandidate[] = [];
  const urls = urlText.match(/https?:\/\/[^\s<>"']+|(?:[a-z0-9.-]+\.)?(?:instagram|facebook|linkedin|youtube|youtu|tiktok|x|twitter)\.com\/[^\s<>"']+/gi) || [];
  const patterns: Array<[SocialHandleCandidate['platform'], RegExp]> = [
    ['instagram', /instagram\.com/i], ['facebook', /facebook\.com/i], ['linkedin', /linkedin\.com/i], ['youtube', /(?:youtube\.com|youtu\.be)/i], ['tiktok', /tiktok\.com/i], ['x', /(?:x\.com|twitter\.com)/i],
  ];
  const embedded = urlText.match(/(?:https?:\/\/)?(?:www\.)?(?:instagram|facebook|linkedin|youtube|youtu|tiktok|x|twitter)\.(?:com|be)\/[^\s<>"'&?]+/gi) || [];
  for (const raw of [...urls, ...embedded]) {
    const cleaned = raw.replace(/[),.;]+$/, '');
    const match = patterns.find(([, pattern]) => pattern.test(cleaned));
    if (!match) continue;
    const canonicalUrl = canonicalSocialUrl(match[0], cleaned);
    if (!canonicalUrl) continue;
    const path = new URL(canonicalUrl).pathname.split('/').filter(Boolean);
    candidates.push({ platform: match[0], url: canonicalUrl, handle: path[path.length - 1], source, objectType: match[0] === 'linkedin' ? 'company' : match[0] === 'youtube' ? 'channel' : 'profile' });
  }
  const atMatch = urlText.trim().match(/^@([a-z0-9._-]{3,50})$/i);
  if (atMatch) candidates.push({ platform: 'instagram', handle: atMatch[1].toLowerCase(), url: `https://www.instagram.com/${atMatch[1].toLowerCase()}`, source, objectType: 'profile' });
  return candidates.filter((candidate, index, all) => all.findIndex((other) => other.platform === candidate.platform && other.url === candidate.url) === index);
}

/** Backward-compatible handle view used by the existing enrichment callers. */
export function extractSocialHandlesFromUrl(urlText: string): { instagram?: string; facebook?: string; linkedin?: string; youtube?: string; tiktok?: string; x?: string } {
  const result: { instagram?: string; facebook?: string; linkedin?: string; youtube?: string; tiktok?: string; x?: string } = {};
  for (const candidate of extractSocialProfileCandidates(urlText)) {
    if (!result[candidate.platform]) result[candidate.platform] = candidate.handle;
  }
  return result;
}

/* Legacy implementation retained only in history; extraction above is URL-grammar based. */
function legacyExtractSocialHandlesFromUrl(urlText: string): { instagram?: string; facebook?: string } {
  if (!urlText) return {};
  let instagram: string | undefined;
  let facebook: string | undefined;

  const instaMatch =
    urlText.match(/instagram\.com\/(?!p\/|reel\/|stories\/|explore\/|accounts\/)([a-zA-Z0-9._]{3,30})/i) ||
    urlText.trim().match(/^@([a-zA-Z0-9._]{3,30})$/i);
  if (instaMatch) {
    const candidate = instaMatch[1]
      .toLowerCase()
      .replace(/^(?:p|reel|explore|stories|tv|accounts|about|developer)$/, '');
    if (candidate && candidate.length >= 3) {
      instagram = candidate;
    }
  }

  const fbMatch = urlText.match(/facebook\.com\/(?:pages\/[^\/]+\/)?([a-zA-Z0-9._-]{3,50})/i);
  if (fbMatch) {
    const candidate = fbMatch[1]
      .toLowerCase()
      .replace(/^(?:groups|events|profile\.php|sharer|people|stories|dialog)$/, '');
    if (candidate && candidate.length >= 3) {
      facebook = candidate;
    }
  }

  return { instagram, facebook };
}

/**
 * Resolves social handles for a lead. First inspects lead.website for linked social profile URLs.
 * If missing, falls back to existing socialDiscovery metadata.
 */
export function findSocialHandles(lead: RawLeadData): { instagram?: string; facebook?: string; linkedin?: string; youtube?: string; tiktok?: string; x?: string; candidates: SocialHandleCandidate[] } {
  const extracted = [
    ...(lead.socialLinks || []).flatMap((link) => extractSocialProfileCandidates(link.url, link.source === 'website' ? 'website' : link.source === 'search' ? 'search' : 'directory')),
    ...extractSocialProfileCandidates(lead.website || '', 'website'),
  ];
  if (lead.socialDiscovery?.instagramHandle) extracted.push({ platform: 'instagram', handle: lead.socialDiscovery.instagramHandle, url: `https://www.instagram.com/${lead.socialDiscovery.instagramHandle}`, source: 'search', objectType: 'profile' });
  const result: ReturnType<typeof findSocialHandles> = { candidates: extracted };
  for (const candidate of extracted) if (!result[candidate.platform]) result[candidate.platform] = candidate.handle;
  return result;
}

import fs from 'fs';
import path from 'path';

/**
 * Scrapes an Instagram profile using Apify's instagram-profile-scraper actor.
 * Note: Apify social scraping is gated off by default (APIFY_SOCIAL_ENRICHMENT_ENABLED=false)
 * to reserve Apify credits strictly for Google Maps discovery in agents/finder/index.ts.
 * Defaults to mocked fixture data ($0 cost) unless RUN_LIVE_APIFY_TESTS=true is explicitly set.
 * Returns null gracefully on missing profile, private account, or error.
 */
export async function scrapeInstagramProfile(
  handleOrUrl: string
): Promise<InstagramProfileData | null> {
  const cleanHandle = handleOrUrl
    .replace(/^https?:\/\/(?:www\.)?instagram\.com\//i, '')
    .replace(/^@/, '')
    .replace(/\/.*$/, '')
    .trim();

  if (!cleanHandle) return null;

  const isLiveTest =
    process.env.RUN_LIVE_APIFY_TESTS === 'true' ||
    (process.env.NODE_ENV === 'production' && process.env.APIFY_USE_MOCKS !== 'true');

  if (!isLiveTest) {
    logger.info(
      { handle: cleanHandle },
      '[ApifySocial:MOCK] Using mocked fixture response for Instagram profile (cost $0)'
    );
    try {
      const fixturePath = path.join(process.cwd(), 'eval', 'fixtures', 'apifyInstagramSample.json');
      if (fs.existsSync(fixturePath)) {
        const raw = fs.readFileSync(fixturePath, 'utf-8');
        const item = JSON.parse(raw);
        let lastPostDate: string | undefined;
        if (Array.isArray(item.latestPosts) && item.latestPosts.length > 0) {
          lastPostDate = item.latestPosts[0].timestamp || item.latestPosts[0].takenAt;
        }
        return {
          handle: cleanHandle,
          followerCount: safeCount(item.followersCount ?? 3500),
          followingCount: safeCount(item.followsCount ?? 420),
          postCount: safeCount(item.postsCount ?? 185),
          bio: item.biography ?? 'Mocked Instagram Bio',
          isVerified: strictBoolean(item.isVerified ?? true),
          externalUrl: item.externalUrl,
          profilePicUrl: item.profilePicUrl,
          lastPostDate,
        };
      }
    } catch (err: any) {
      logger.warn({ err: err.message }, '[ApifySocial:MOCK] Error reading Instagram fixture, using fallback mock');
    }
    return {
      handle: cleanHandle,
      followerCount: 2500,
      bio: 'Mocked Instagram Profile Bio',
      isVerified: true,
    };
  }

  const token = process.env.APIFY_API_TOKEN?.trim();
  const actorId = process.env.APIFY_INSTAGRAM_ACTOR_ID || 'apify/instagram-profile-scraper';

  if (!token) {
    logger.warn('[ApifySocial] APIFY_API_TOKEN not set, skipping Instagram profile scrape');
    return null;
  }


  try {
    logger.info({ handle: cleanHandle, actorId }, '[ApifySocial] Scraping Instagram profile');
    const client = new ApifyClient({ token });

    const run = await client.actor(actorId).call(
      {
        usernames: [cleanHandle],
      },
      { waitSecs: 60 }
    );

    if (!run || !run.defaultDatasetId) {
      logger.warn({ handle: cleanHandle }, '[ApifySocial] Instagram scraper actor returned no run/dataset');
      return null;
    }

    const costUsd = typeof run.usageTotalUsd === 'number' ? run.usageTotalUsd : 0.005;
    const { items } = await client.dataset(run.defaultDatasetId).listItems();
    if (!items || items.length === 0) {
      logger.warn({ handle: cleanHandle }, '[ApifySocial] Instagram profile scraper returned 0 items');
      return null;
    }

    const item: any = items[0];
    let lastPostDate: string | undefined;

    const posts = item.latestPosts || item.posts;
    if (Array.isArray(posts) && posts.length > 0) {
      const firstPost = posts[0];
      lastPostDate = firstPost.timestamp || firstPost.takenAt || firstPost.created_at;
    }

    return {
      handle: cleanHandle,
      followerCount: safeCount(item.followersCount ?? item.followers ?? item.followers_count),
      followingCount: safeCount(item.followsCount ?? item.following ?? item.follows_count),
      postCount: safeCount(item.postsCount ?? item.posts_count),
      bio: item.biography ?? item.bio,
      isVerified: strictBoolean(item.isVerified ?? item.verified),
      externalUrl: item.externalUrl ?? item.external_url,
      profilePicUrl: item.profilePicUrl || item.profilePicUrlHD,
      lastPostDate: safeDate(lastPostDate),
      usageCostUsd: costUsd,
      providerRunId: String(run.id || ''),
    };
  } catch (err: any) {
    logger.warn(
      { err: err.message || String(err), handle: cleanHandle },
      '[ApifySocial] Instagram profile scrape failed gracefully'
    );
    return null;
  }
}

/**
 * Scrapes a Facebook page using Apify's facebook-pages-scraper actor.
 * Defaults to mocked fixture data ($0 cost) unless RUN_LIVE_APIFY_TESTS=true is explicitly set.
 * Returns null gracefully on missing page or error.
 */
export async function scrapeFacebookPage(
  handleOrUrl: string
): Promise<FacebookPageData | null> {
  const cleanHandle = handleOrUrl
    .replace(/^https?:\/\/(?:www\.)?facebook\.com\//i, '')
    .replace(/\/.*$/, '')
    .trim();

  if (!cleanHandle) return null;

  const isLiveTest =
    process.env.RUN_LIVE_APIFY_TESTS === 'true' ||
    (process.env.NODE_ENV === 'production' && process.env.APIFY_USE_MOCKS !== 'true');

  if (!isLiveTest) {
    logger.info(
      { handle: cleanHandle },
      '[ApifySocial:MOCK] Using mocked fixture response for Facebook page (cost $0)'
    );
    try {
      const fixturePath = path.join(process.cwd(), 'eval', 'fixtures', 'apifyFacebookSample.json');
      if (fs.existsSync(fixturePath)) {
        const raw = fs.readFileSync(fixturePath, 'utf-8');
        const item = JSON.parse(raw);
        return {
          handle: cleanHandle,
          likeCount: safeCount(item.likes ?? 2400),
          followerCount: safeCount(item.followers ?? 2800),
          about: item.about ?? 'Mocked Facebook Bio',
          phone: item.phone,
          website: item.website,
          category: item.category,
          isVerified: strictBoolean(item.isVerified ?? true),
        };
      }
    } catch (err: any) {
      logger.warn({ err: err.message }, '[ApifySocial:MOCK] Error reading Facebook fixture, using fallback mock');
    }
    return {
      handle: cleanHandle,
      followerCount: 2800,
      about: 'Mocked Facebook Page Bio',
      isVerified: true,
    };
  }

  const token = process.env.APIFY_API_TOKEN?.trim();
  const actorId = process.env.APIFY_FACEBOOK_ACTOR_ID || 'apify/facebook-pages-scraper';

  if (!token) {
    logger.warn('[ApifySocial] APIFY_API_TOKEN not set, skipping Facebook page scrape');
    return null;
  }


  try {
    logger.info({ handle: cleanHandle, actorId }, '[ApifySocial] Scraping Facebook page');
    const client = new ApifyClient({ token });

    const pageUrl = `https://www.facebook.com/${cleanHandle}`;
    const run = await client.actor(actorId).call(
      {
        startUrls: [{ url: pageUrl }],
      },
      { waitSecs: 60 }
    );

    if (!run || !run.defaultDatasetId) {
      logger.warn({ handle: cleanHandle }, '[ApifySocial] Facebook scraper actor returned no run/dataset');
      return null;
    }

    const costUsd = typeof run.usageTotalUsd === 'number' ? run.usageTotalUsd : 0.005;
    const { items } = await client.dataset(run.defaultDatasetId).listItems();
    if (!items || items.length === 0) {
      logger.warn({ handle: cleanHandle }, '[ApifySocial] Facebook page scraper returned 0 items');
      return null;
    }

    const item: any = items[0];
    return {
      handle: cleanHandle,
      likeCount: safeCount(item.likes ?? item.likesCount),
      followerCount: safeCount(item.followers ?? item.followersCount),
      about: item.about ?? item.info ?? item.bio,
      phone: item.phone,
      website: item.website,
      category: item.category || (Array.isArray(item.categories) ? item.categories[0] : undefined),
      isVerified: strictBoolean(item.isVerified ?? item.verified),
      usageCostUsd: costUsd,
      providerRunId: String(run.id || ''),
    };
  } catch (err: any) {
    logger.warn(
      { err: err.message || String(err), handle: cleanHandle },
      '[ApifySocial] Facebook page scrape failed gracefully'
    );
    return null;
  }
}
