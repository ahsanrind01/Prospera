import { ApifyClient } from 'apify-client';
import { logger } from './logger';
import { apifyBudgetTracker } from './apifyBudgetTracker';
import { RawLeadData } from '../src/types';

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
}

/**
 * Extracts Instagram and Facebook handles from a website URL string or text snippet.
 */
export function extractSocialHandlesFromUrl(urlText: string): { instagram?: string; facebook?: string } {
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
export function findSocialHandles(lead: RawLeadData): { instagram?: string; facebook?: string } {
  if (lead.website) {
    const extracted = extractSocialHandlesFromUrl(lead.website);
    if (extracted.instagram || extracted.facebook) {
      return {
        instagram: extracted.instagram || lead.socialDiscovery?.instagramHandle || undefined,
        facebook: extracted.facebook,
      };
    }
  }

  if (lead.socialDiscovery?.instagramHandle) {
    return { instagram: lead.socialDiscovery.instagramHandle };
  }

  return {};
}

import fs from 'fs';
import path from 'path';

/**
 * Scrapes an Instagram profile using Apify's instagram-profile-scraper actor.
 * Note: Apify social scraping is gated off by default (APIFY_SOCIAL_ENRICHMENT_ENABLED=false)
 * to reserve Apify credits strictly for Google Maps discovery in agents/finder.ts.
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
          followerCount: item.followersCount ?? 3500,
          followingCount: item.followsCount ?? 420,
          postCount: item.postsCount ?? 185,
          bio: item.biography ?? 'Mocked Instagram Bio',
          isVerified: Boolean(item.isVerified ?? true),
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
    apifyBudgetTracker.recordSpend(costUsd);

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
      followerCount: item.followersCount ?? item.followers ?? item.followers_count,
      followingCount: item.followsCount ?? item.following ?? item.follows_count,
      postCount: item.postsCount ?? item.posts_count,
      bio: item.biography ?? item.bio,
      isVerified: Boolean(item.isVerified ?? item.verified),
      externalUrl: item.externalUrl ?? item.external_url,
      profilePicUrl: item.profilePicUrl || item.profilePicUrlHD,
      lastPostDate,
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
          likeCount: item.likes ?? 2400,
          followerCount: item.followers ?? 2800,
          about: item.about ?? 'Mocked Facebook Bio',
          phone: item.phone,
          website: item.website,
          category: item.category,
          isVerified: Boolean(item.isVerified ?? true),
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
    apifyBudgetTracker.recordSpend(costUsd);

    const { items } = await client.dataset(run.defaultDatasetId).listItems();
    if (!items || items.length === 0) {
      logger.warn({ handle: cleanHandle }, '[ApifySocial] Facebook page scraper returned 0 items');
      return null;
    }

    const item: any = items[0];
    return {
      handle: cleanHandle,
      likeCount: item.likes ?? item.likesCount,
      followerCount: item.followers ?? item.followersCount,
      about: item.about ?? item.info ?? item.bio,
      phone: item.phone,
      website: item.website,
      category: item.category || (Array.isArray(item.categories) ? item.categories[0] : undefined),
      isVerified: Boolean(item.isVerified ?? item.verified),
    };
  } catch (err: any) {
    logger.warn(
      { err: err.message || String(err), handle: cleanHandle },
      '[ApifySocial] Facebook page scrape failed gracefully'
    );
    return null;
  }
}
