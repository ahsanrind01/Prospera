import {
  RawLeadData,
  ClassifiedContactLink,
  SocialContactLinkType,
  SocialPlatform,
} from '../src/types';
import { logger } from '../lib/logger';
import { normalizeName, normalizeE164Phone } from '../lib/dedupe';
import { isOwnedBusinessWebsite, canonicalizeWebsiteUrl } from '../lib/websiteUrl';
import { isLinkHubUrl, expandLinkHub } from '../lib/linkHubExpander';
import { extractWhatsAppNumber } from '../lib/whatsappNormalization';
import { expandCategoryToQueries } from '../lib/categoryExpansion';
import { getCitySubAreas } from '../lib/geoCoverage';
import { scrapeInstagramProfileLocal } from '../lib/instaloaderClient';
import { tryReserve, settleReservation } from '../lib/providerBudgetTracker';

// ---------------------------------------------------------------------------
// 1. LINK CLASSIFICATION & CONTACT EXTRACTION
// ---------------------------------------------------------------------------

const BOOKING_ORDER_DOMAINS = [
  'calendly.com',
  'fresha.com',
  'acuityscheduling.com',
  'booksy.com',
  'square.site',
  'squareup.com',
  'vagaro.com',
  'toasttab.com',
  'chownow.com',
  'resy.com',
  'opentable.com',
  'mindbodyonline.com',
  'mindbody.io',
  'zocdoc.com',
  'jane.app',
  'setmore.com',
  'appointlet.com',
  'schedulicity.com',
];

const MAP_DOMAINS = ['maps.google.com', 'goo.gl', 'maps.apple.com', 'waze.com', 'maps.app.goo.gl'];

const SOCIAL_DOMAINS = [
  'facebook.com',
  'instagram.com',
  'tiktok.com',
  'youtube.com',
  'linkedin.com',
  'twitter.com',
  'x.com',
  'threads.net',
  'pinterest.com',
];

/**
 * Classifies an external link into a structured business route type.
 */
export function classifySocialLink(url: string, label?: string): SocialContactLinkType {
  if (!url || typeof url !== 'string') return 'unknown';
  const clean = url.trim().toLowerCase();
  const lowerLabel = (label || '').toLowerCase();

  // 1. WhatsApp
  if (
    clean.startsWith('whatsapp://') ||
    clean.includes('wa.me/') ||
    clean.includes('api.whatsapp.com/') ||
    clean.includes('web.whatsapp.com/send') ||
    lowerLabel.includes('whatsapp')
  ) {
    return 'whatsapp';
  }

  // 2. Email
  if (clean.startsWith('mailto:') || clean.startsWith('email:') || (clean.includes('@') && !clean.includes('/'))) {
    return 'email';
  }

  // 3. Phone
  if (clean.startsWith('tel:') || clean.startsWith('call:')) {
    return 'phone';
  }

  // 4. Link-Hub (Linktree, Beacons, Taplink, Bio.link, etc.)
  if (isLinkHubUrl(url)) {
    return 'link_hub';
  }

  let hostname = '';
  let pathname = '';
  try {
    const parsed = new URL(clean.startsWith('http') ? clean : `https://${clean}`);
    hostname = parsed.hostname.replace(/^www\./i, '');
    pathname = parsed.pathname;
  } catch {
    hostname = clean;
  }

  // 5. Booking / Ordering Pages
  const isBookingDomain = BOOKING_ORDER_DOMAINS.some((d) => hostname === d || hostname.endsWith(`.${d}`));
  const isBookingPath = /\/(?:book|booking|order|ordering|schedule|appointment|appointments|reserve|reservation)\b/i.test(pathname);
  const isBookingLabel = /\b(book|appointment|schedule|order online|reservations?|order here)\b/i.test(lowerLabel);
  if (isBookingDomain || isBookingPath || isBookingLabel) {
    return 'booking_or_order';
  }

  // 6. Menu / Catalog
  const isMenuPath = /\/(?:menu|catalog|catalogue|services|pricelist|pricing|rate-card)\b/i.test(pathname);
  const isMenuLabel = /\b(menu|catalog|price list|services list|our work)\b/i.test(lowerLabel);
  if (isMenuPath || isMenuLabel) {
    return 'menu_or_catalog';
  }

  // 7. Maps / Directions
  const isMapDomain = MAP_DOMAINS.some((d) => hostname === d || hostname.endsWith(`.${d}`));
  const isMapPath = /\/(?:directions|location|locations|find-us|map)\b/i.test(pathname);
  if (isMapDomain || isMapPath || lowerLabel.includes('directions') || lowerLabel.includes('location')) {
    return 'map_or_location';
  }

  // 8. Social Networks
  const isSocialDomain = SOCIAL_DOMAINS.some((d) => hostname === d || hostname.endsWith(`.${d}`));
  if (isSocialDomain) {
    return 'social_link';
  }

  // 9. Official Website
  if (isOwnedBusinessWebsite(url)) {
    return 'official_website';
  }

  return 'unknown';
}

export interface ExtractedBioContacts {
  contactLinks: ClassifiedContactLink[];
  directWebsite: string | null;
  directPhone: string | null;
  directWhatsApp: string | null;
  directEmail: string | null;
  bookingUrl: string | null;
  bookingProvider: string | null;
}

/**
 * Extracts and classifies contact routes from profile bio text and external links.
 * Recursively resolves Linktree-style link hubs using expandLinkHub.
 */
export async function extractContactsFromBioAndLinks(
  bioText: string = '',
  externalUrls: string[] = [],
  city?: string
): Promise<ExtractedBioContacts> {
  const contactLinks: ClassifiedContactLink[] = [];
  const seenUrls = new Set<string>();

  const addLink = (url: string, type: SocialContactLinkType, source: ClassifiedContactLink['source'], label?: string) => {
    const canonical = url.trim().toLowerCase();
    if (canonical && !seenUrls.has(canonical)) {
      seenUrls.add(canonical);
      contactLinks.push({ url: url.trim(), type, source, label });
    }
  };

  let directWhatsApp: string | null = null;
  let directEmail: string | null = null;
  let directPhone: string | null = null;
  let directWebsite: string | null = null;
  let bookingUrl: string | null = null;
  let bookingProvider: string | null = null;

  // 1. Parse Direct Contacts from Bio Text
  if (bioText) {
    // WhatsApp extraction from bio
    const waNumber = extractWhatsAppNumber(bioText, city);
    if (waNumber) {
      directWhatsApp = waNumber;
      addLink(`https://wa.me/${waNumber.replace(/\D/g, '')}`, 'whatsapp', 'bio_text', 'WhatsApp from bio');
    }

    // Email extraction from bio
    const emailMatch = bioText.match(/[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/);
    if (emailMatch) {
      directEmail = emailMatch[0].toLowerCase();
      addLink(`mailto:${directEmail}`, 'email', 'bio_text', 'Email from bio');
    }

    // Phone extraction from bio
    const phoneMatch = bioText.match(/(?:\+?1[\s.-]?)?\(?[0-9]{3}\)?[\s.-]?[0-9]{3}[\s.-]?[0-9]{4}/);
    if (phoneMatch) {
      const normalized = normalizeE164Phone(phoneMatch[0], city);
      if (normalized) {
        directPhone = normalized;
        addLink(`tel:${normalized}`, 'phone', 'bio_text', 'Phone from bio');
      }
    }

    // URLs found directly inside bio text
    const urlMatches = bioText.match(/https?:\/\/[^\s<>"]+|www\.[^\s<>"]+/gi) || [];
    for (const raw of urlMatches) {
      const fullUrl = raw.startsWith('http') ? raw : `https://${raw}`;
      const linkType = classifySocialLink(fullUrl);
      addLink(fullUrl, linkType, 'bio_text');
      if (linkType === 'official_website' && !directWebsite) {
        directWebsite = canonicalizeWebsiteUrl(fullUrl);
      } else if (linkType === 'whatsapp' && !directWhatsApp) {
        directWhatsApp = extractWhatsAppNumber(fullUrl, city);
      } else if (linkType === 'booking_or_order' && !bookingUrl) {
        bookingUrl = fullUrl;
      }
    }
  }

  // 2. Classify and Resolve External Profile Links
  for (const rawUrl of externalUrls) {
    if (!rawUrl || typeof rawUrl !== 'string') continue;
    const fullUrl = rawUrl.startsWith('http') ? rawUrl : `https://${rawUrl}`;
    const linkType = classifySocialLink(fullUrl);
    addLink(fullUrl, linkType, 'bio_link');

    // If link-hub (Linktree, Beacons, Taplink, etc.), resolve target destinations
    if (linkType === 'link_hub') {
      try {
        const expansion = await expandLinkHub(fullUrl, city);
        if (expansion.isLinkHub) {
          if (expansion.discoveredWebsite) {
            addLink(expansion.discoveredWebsite, 'official_website', 'link_hub_expansion', 'Website from link-hub');
            if (!directWebsite) directWebsite = canonicalizeWebsiteUrl(expansion.discoveredWebsite);
          }
          if (expansion.whatsappNumber) {
            const wa = normalizeE164Phone(expansion.whatsappNumber, city);
            if (wa) {
              addLink(`https://wa.me/${wa.replace(/\D/g, '')}`, 'whatsapp', 'link_hub_expansion', 'WhatsApp from link-hub');
              if (!directWhatsApp) directWhatsApp = wa;
            }
          }
          if (expansion.email) {
            addLink(`mailto:${expansion.email}`, 'email', 'link_hub_expansion', 'Email from link-hub');
            if (!directEmail) directEmail = expansion.email.toLowerCase();
          }
          if (expansion.phone) {
            const ph = normalizeE164Phone(expansion.phone, city);
            if (ph) {
              addLink(`tel:${ph}`, 'phone', 'link_hub_expansion', 'Phone from link-hub');
              if (!directPhone) directPhone = ph;
            }
          }
          if (expansion.bookingUrl) {
            addLink(expansion.bookingUrl, 'booking_or_order', 'link_hub_expansion', expansion.bookingProvider || 'Booking');
            if (!bookingUrl) bookingUrl = expansion.bookingUrl;
            if (!bookingProvider) bookingProvider = expansion.bookingProvider;
          }
          for (const s of expansion.socialLinks) {
            addLink(s.url, 'social_link', 'link_hub_expansion', s.platform);
          }
        }
      } catch (err: any) {
        logger.debug({ err: err.message, url: fullUrl }, '[SocialFinder] Link-hub expansion error');
      }
    } else if (linkType === 'official_website' && !directWebsite) {
      directWebsite = canonicalizeWebsiteUrl(fullUrl);
    } else if (linkType === 'booking_or_order') {
      if (!bookingUrl) bookingUrl = fullUrl;
      if (!directWebsite && isOwnedBusinessWebsite(fullUrl)) {
        try {
          const origin = new URL(fullUrl).origin;
          directWebsite = canonicalizeWebsiteUrl(origin);
        } catch {
          // ignore
        }
      }
    } else if (linkType === 'whatsapp' && !directWhatsApp) {
      directWhatsApp = extractWhatsAppNumber(fullUrl, city);
    }
  }

  return {
    contactLinks,
    directWebsite,
    directPhone,
    directWhatsApp,
    directEmail,
    bookingUrl,
    bookingProvider,
  };
}

// ---------------------------------------------------------------------------
// 2. QUERY EXPANSION & COVERAGE (NO "near me" OR "best")
// ---------------------------------------------------------------------------

/**
 * Builds 3-5 bounded query variants for Instagram or Facebook discovery.
 */
export async function buildSocialDiscoveryQueryPlan(
  platform: 'instagram' | 'facebook',
  category: string,
  city: string,
  country?: string
): Promise<string[]> {
  const cleanCategory = category.trim().replace(/\b(near me|best|top rated|cheapest|find)\b/gi, '').replace(/\s+/g, ' ').trim();
  const cleanCity = city.trim();
  const locationQualifier = country?.trim() ? ` "${country.trim()}"` : '';

  const [categoryTerms, areas] = await Promise.all([
    expandCategoryToQueries(cleanCategory),
    getCitySubAreas(cleanCity),
  ]);

  const prefix = platform === 'instagram'
    ? 'site:instagram.com'
    : 'site:facebook.com/';

  const negativeFilters = platform === 'instagram'
    ? '-inurl:p/ -inurl:reel/ -inurl:stories/ -inurl:explore/ -inurl:accounts/'
    : '-inurl:groups -inurl:events -inurl:posts -inurl:watch -inurl:share -inurl:help';

  const rawQueries: string[] = [];

  // 1. Exact category + city
  rawQueries.push(`${prefix} "${cleanCategory}" "${cleanCity}"${locationQualifier} ${negativeFilters}`);

  // 2. Synonym variant
  for (const syn of categoryTerms.slice(0, 2)) {
    if (syn.toLowerCase() !== cleanCategory.toLowerCase()) {
      rawQueries.push(`${prefix} "${syn}" "${cleanCity}"${locationQualifier} ${negativeFilters}`);
      break;
    }
  }

  // 3. Neighborhood variant
  for (const area of areas.slice(0, 2)) {
    if (area.toLowerCase() !== cleanCity.toLowerCase()) {
      rawQueries.push(`${prefix} "${cleanCategory}" "${area}" ${negativeFilters}`);
      break;
    }
  }

  // 4. Service-Intent variant (terms surfacing businesses soliciting contact)
  const serviceIntents = '("order" OR "WhatsApp" OR "DM" OR "book")';
  rawQueries.push(`${prefix} "${cleanCategory}" "${cleanCity}" ${serviceIntents} ${negativeFilters}`);

  // Deduplicate and filter
  const normalizedQueries = Array.from(
    new Set(
      rawQueries
        .map((q) => q.replace(/\b(near me|best)\b/gi, '').replace(/\s+/g, ' ').trim())
        .filter((q) => q.length >= 10)
    )
  ).slice(0, 5);

  return normalizedQueries;
}

// ---------------------------------------------------------------------------
// 3. IN-MEMORY CACHE (3-DAY TTL)
// ---------------------------------------------------------------------------

interface SocialCacheEntry {
  results: ExtractedProfileCandidate[];
  cachedAt: number;
}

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

function getCacheKey(platform: string, query: string): string {
  return `${platform.toLowerCase()}:${query.trim().toLowerCase()}`;
}

// ---------------------------------------------------------------------------
// 4. PARSERS FOR INSTAGRAM & FACEBOOK SEARCH RESULTS
// ---------------------------------------------------------------------------

export interface ExtractedProfileCandidate {
  platform: 'instagram' | 'facebook';
  handle: string;
  url: string;
  profileUrl: string;
  sourceUrl: string;
  name: string;
  snippet: string;
  followerEstimate: 'low' | 'medium' | 'high';
  followerCount?: number;
  hasLinktree: boolean;
  externalUrls: string[];
  bioText: string;
  lastPostDate?: string | null;
  activityStatus: 'active' | 'stale' | 'unknown';
}

function decodeHtmlEntities(value: string): string {
  return value
    .replace(/&amp;/gi, '&').replace(/&quot;/gi, '"').replace(/&#39;|&apos;/gi, "'")
    .replace(/&lt;/gi, '<').replace(/&gt;/gi, '>')
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)));
}

function resolveWrappedUrl(value: string): string {
  const decoded = decodeHtmlEntities(value.trim());
  try {
    const url = new URL(decoded, 'https://www.google.com');
    const wrapped = url.searchParams.get('uddg') || url.searchParams.get('url');
    return wrapped ? decodeURIComponent(wrapped) : url.toString();
  } catch {
    return decoded;
  }
}

function socialProfileUrls(block: string, platform: 'instagram' | 'facebook'): string[] {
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

// ---------------------------------------------------------------------------
// 5. SEARCH FETCHERS WITH CACHING & FALLBACK
// ---------------------------------------------------------------------------

async function fetchSecondarySocialFallback(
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

async function executeSocialSearch(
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

// ---------------------------------------------------------------------------
// 6. IDENTITY SCORING & CANDIDATE RANKING
// ---------------------------------------------------------------------------

interface EvaluatedSocialCandidate {
  candidate: ExtractedProfileCandidate;
  contacts: ExtractedBioContacts;
  signals: {
    nameMatch: boolean;
    geoMatch: boolean;
    contactSignal: boolean;
    commercialSignal: boolean;
  };
  signalCount: number;
  isAccepted: boolean;
  nearMissReason?: string;
  rankScore: number;
}

/**
 * Evaluates candidate identity signals against search context.
 * Requires at least 2 independent signals for acceptance.
 * Preserves 1-signal candidates in the near-miss lane.
 */
function evaluateCandidateIdentity(
  c: ExtractedProfileCandidate,
  contacts: ExtractedBioContacts,
  category: string,
  city: string
): EvaluatedSocialCandidate {
  const normName = normalizeName(c.name);
  const normCategory = normalizeName(category);
  const normCity = normalizeName(city);

  const fullText = `${c.name} ${c.snippet} ${c.bioText} ${contacts.contactLinks.map((l) => l.label || l.url).join(' ')}`.toLowerCase();

  // 1. Name match / token overlap
  const nameTokens = normName.split(/\s+/).filter((t) => t.length >= 3);
  const categoryTokens = normCategory.split(/\s+/).filter((t) => t.length >= 3);
  const hasTokenOverlap = nameTokens.some((t) => normCategory.includes(t)) || categoryTokens.some((t) => normName.includes(t));
  const nameMatch = normName.length >= 3 && (normName === normCategory || normName.includes(normCategory) || hasTokenOverlap || normName.length >= 4);

  // 2. City / Geo confirmation
  const geoMatch = Boolean(
    normCity &&
      (fullText.includes(normCity) ||
        city
          .toLowerCase()
          .split(/[\s,]+/)
          .filter((t) => t.length >= 3)
          .some((t) => fullText.includes(t)))
  );

  // 3. Contact signal
  const contactSignal = Boolean(
    contacts.directWhatsApp ||
      contacts.directPhone ||
      contacts.directEmail ||
      contacts.directWebsite ||
      contacts.bookingUrl
  );

  // 4. Commercial / Business intent signal
  const commercialSignal =
    c.hasLinktree ||
    Boolean(contacts.bookingUrl) ||
    /\b(dm for orders|order online|booking|shop now|business|salon|plumb|roof|dentist|bakery|cafe|gym|studio|boutique|services|contractor|repairs|emergency)\b/i.test(
      fullText
    );

  const signals = { nameMatch, geoMatch, contactSignal, commercialSignal };
  let signalCount = 0;
  if (nameMatch) signalCount++;
  if (geoMatch) signalCount++;
  if (contactSignal) signalCount++;
  if (commercialSignal) signalCount++;

  // Acceptance rule: at least 2 independent signals
  const isAccepted = signalCount >= 2;

  let nearMissReason: string | undefined;
  if (!isAccepted && signalCount === 1) {
    if (nameMatch && !geoMatch) {
      nearMissReason = `Name matched target category (${c.name}) but city location (${city}) was unconfirmed in bio/snippet`;
    } else if (geoMatch && !nameMatch) {
      nearMissReason = `City location matched (${city}) but business name had weak category correlation`;
    } else if (commercialSignal && !geoMatch) {
      nearMissReason = `Commercial business indicators present but city context (${city}) was unconfirmed`;
    } else {
      nearMissReason = 'Only 1 weak identity signal observed; requires 2 independent signals';
    }
  }

  // Calculate Rank Score: active > unknown > stale; follower proxies; contact richness
  let rankScore = 0;
  if (c.activityStatus === 'active') rankScore += 25;
  else if (c.activityStatus === 'unknown') rankScore += 10;
  else if (c.activityStatus === 'stale') rankScore -= 20;

  if (c.followerEstimate === 'high') rankScore += 30;
  else if (c.followerEstimate === 'medium') rankScore += 20;
  else rankScore += 10;

  if (contacts.directWhatsApp) rankScore += 20;
  if (contacts.directPhone) rankScore += 15;
  if (contacts.directWebsite) rankScore += 15;
  if (contacts.directEmail) rankScore += 10;
  if (contacts.bookingUrl) rankScore += 10;
  if (c.hasLinktree) rankScore += 10;

  return {
    candidate: c,
    contacts,
    signals,
    signalCount,
    isAccepted,
    nearMissReason,
    rankScore,
  };
}

// ---------------------------------------------------------------------------
// 7. PRIMARY SOCIAL DISCOVERY PASS (INSTAGRAM + FACEBOOK)
// ---------------------------------------------------------------------------

export type SocialDiscoveryList = RawLeadData[] & {
  nearMisses: Array<{ candidate: RawLeadData; reason: string }>;
  failures: Array<{ query: string; provider: string; error: string }>;
};

/**
 * Searches for social-first businesses across Instagram and Facebook Pages.
 * Extracts classified contact routes, verifies activity, and preserves near-misses.
 */
export async function discoverSocialFirstLeads(
  category: string,
  city: string,
  limit: number = 4,
  country?: string
): Promise<SocialDiscoveryList> {
  logger.info({ category, city, country, limit }, '[SocialFinder] Executing Social-First Discovery pass (Instagram + Facebook)');

  const [instaQueries, fbQueries] = await Promise.all([
    buildSocialDiscoveryQueryPlan('instagram', category, city, country),
    buildSocialDiscoveryQueryPlan('facebook', category, city, country),
  ]);

  const rawCandidates: ExtractedProfileCandidate[] = [];
  const failures: Array<{ query: string; provider: string; error: string }> = [];

  // Execute query plans concurrently
  const queryExecutions = [
    ...instaQueries.map(async (q) => {
      try {
        const results = await executeSocialSearch(q, 'instagram');
        rawCandidates.push(...results);
      } catch (err: any) {
        failures.push({ query: q, provider: 'duckduckgo', error: err.message });
      }
    }),
    ...fbQueries.map(async (q) => {
      try {
        const results = await executeSocialSearch(q, 'facebook');
        rawCandidates.push(...results);
      } catch (err: any) {
        failures.push({ query: q, provider: 'duckduckgo', error: err.message });
      }
    }),
  ];

  await Promise.all(queryExecutions);

  // Deduplicate by platform + handle
  const seenIdentities = new Set<string>();
  const uniqueCandidates: ExtractedProfileCandidate[] = [];

  for (const c of rawCandidates) {
    const key = `${c.platform}:${c.handle.toLowerCase()}`;
    if (!seenIdentities.has(key)) {
      seenIdentities.add(key);
      uniqueCandidates.push(c);
    }
  }

  // Evaluate candidate contacts, activity, and identity signals
  const evaluatedList: EvaluatedSocialCandidate[] = await Promise.all(
    uniqueCandidates.map(async (c) => {
      const contacts = await extractContactsFromBioAndLinks(c.bioText, c.externalUrls, city);
      return evaluateCandidateIdentity(c, contacts, category, city);
    })
  );

  // Sort by rank score (active > stale, contact-rich > sparse)
  evaluatedList.sort((a, b) => b.rankScore - a.rankScore);

  const acceptedLeads: RawLeadData[] = [];
  const nearMisses: Array<{ candidate: RawLeadData; reason: string }> = [];

  for (const evaluated of evaluatedList) {
    const c = evaluated.candidate;
    const contacts = evaluated.contacts;

    const lead: RawLeadData = {
      placeId: `social_disc_${city.toLowerCase().replace(/\s+/g, '_')}_${c.platform}_${c.handle}`,
      name: c.name,
      address: '', // Strictly empty when unobserved; never city!
      phone: contacts.directPhone || contacts.directWhatsApp || '',
      email: contacts.directEmail || undefined,
      website: contacts.directWebsite || null,
      city,
      searchCityContext: city,
      requestedCategory: category,
      category: undefined,
      categoryUnverified: true,
      candidateState: 'identity_pending',
      verificationStatus: 'social_unverified',
      verificationReasons: [
        `Discovered through ${c.platform === 'instagram' ? 'Instagram' : 'Facebook'} social search; operating status requires verification`,
      ],
      isSynthetic: false,
      isEstimatedFromHeuristic: false,
      // A low/medium/high search bucket is not an observed count.
      estimatedPopularity: null,
      socialDiscovery: {
        platform: c.platform,
        instagramHandle: c.platform === 'instagram' ? c.handle : null,
        facebookHandle: c.platform === 'facebook' ? c.handle : null,
        facebookPageUrl: c.platform === 'facebook' ? c.url : null,
        instagramFollowerEstimate: c.followerEstimate,
        hasLinktree: c.hasLinktree,
        discoverySource: 'social_first',
        identityStatus: evaluated.isAccepted ? 'matched' : 'uncertain',
        identityConfidence: evaluated.isAccepted ? 75 : 40,
        identityEvidence: [
          `Discovered via ${c.platform} query`,
          evaluated.signals.geoMatch ? `City confirmed: ${city}` : `City unconfirmed in snippet`,
          evaluated.signals.contactSignal ? `Direct contact routes discovered (${contacts.contactLinks.length})` : 'No direct contacts found',
        ],
        activityStatus: c.activityStatus,
        lastActivityDate: c.lastPostDate,
        extractedBio: c.bioText,
        extractedContactLinks: contacts.contactLinks,
      },
      socialProfileCandidates: [{
        platform: c.platform,
        handle: c.handle,
        profileUrl: c.profileUrl || c.url,
        canonicalUrl: c.profileUrl || c.url,
        bio: c.bioText,
        followerCount: c.followerCount,
        activityStatus: c.activityStatus === 'stale' ? 'dormant' : c.activityStatus,
        identityStatus: evaluated.isAccepted ? 'probable' : 'uncertain',
        identityConfidence: evaluated.isAccepted ? 75 : 40,
        identityScoreSemantics: 'uncalibrated_evidence_score',
        lookupState: 'candidate_found',
        dataSource: 'web_search_estimate',
        sourceTrust: 'search',
      }],
      geographyStatus: evaluated.signals.geoMatch ? 'verified' : 'unverified',
      categoryMatchStatus: evaluated.signals.nameMatch ? 'matched' : 'unverified',
      discoverySources: ['social_first'],
      discoveryEvidence: [c.snippet, `${c.platform} profile: ${c.url}`, ...contacts.contactLinks.map((l) => `${l.type}: ${l.url}`)].filter(
        Boolean
      ),
      discoveryQuery: `${c.platform} discovery for ${category} in ${city}`,
    };

    if (evaluated.isAccepted) {
      acceptedLeads.push(lead);
    } else if (evaluated.nearMissReason) {
      nearMisses.push({ candidate: lead, reason: evaluated.nearMissReason });
    }
  }

  const selected = acceptedLeads.slice(0, limit) as SocialDiscoveryList;
  selected.nearMisses = nearMisses.slice(0, 10);
  selected.failures = failures;

  logger.info(
    { acceptedCount: selected.length, nearMissCount: selected.nearMisses.length },
    '[SocialFinder] Social discovery pass complete'
  );

  return selected;
}

// ---------------------------------------------------------------------------
// 8. SUPPLEMENTAL SOCIAL ENRICHMENT FOR EXISTING LEADS
// ---------------------------------------------------------------------------

/**
 * Supplemental social enrichment for existing leads without a website.
 * Discovers if an active Instagram presence exists for the business name & city.
 */
export async function enrichLeadWithSocialPresence(lead: RawLeadData): Promise<RawLeadData> {
  const freshCompleteAudit = (lead.socialProfiles || []).some((profile) => {
    const observedAt = profile.scrapedAt ? Date.parse(profile.scrapedAt) : NaN;
    return (profile.identityStatus === 'matched' || profile.identityStatus === 'operator_verified') &&
      Number.isFinite(observedAt) && Date.now() - observedAt <= 90 * 86400000 &&
      Boolean(profile.profileUrl || profile.canonicalUrl) && profile.lookupState === 'scraped';
  });
  if (freshCompleteAudit) return lead;

  const cityName = lead.city || lead.searchCityContext || '';
  const query = `site:instagram.com "${lead.name}" "${cityName}" -inurl:p/ -inurl:reel/`;

  try {
    const profiles = await executeSocialSearch(query, 'instagram');

    if (profiles.length > 0) {
      const leadName = normalizeName(lead.name);
      const ranked = profiles
        .map((profile) => {
          const profileName = normalizeName(profile.name);
          const stopwords = new Set(['the', 'and', 'of', 'for', 'official', 'clinic', 'studio', 'house', 'business', 'company']);
          const leadTokens = (leadName.match(/[a-z0-9]{3,}/g) || []).filter((token) => !stopwords.has(token));
          const profileTokens = (profileName.match(/[a-z0-9]{3,}/g) || []).filter((token) => !stopwords.has(token));
          const tokenOverlap = leadTokens.filter((token) => profileTokens.includes(token)).length;
          const bio = `${profile.bioText} ${profile.externalUrls.join(' ')}`;
          const phoneMatch = lead.phone && profile.snippet.replace(/\D/g, '').slice(-7) === lead.phone.replace(/\D/g, '').slice(-7);
          const domainMatch = Boolean(lead.website && profile.externalUrls.some((url) => {
            try { return new URL(url).hostname.replace(/^www\./i, '') === new URL(lead.website!).hostname.replace(/^www\./i, ''); } catch { return false; }
          }));
          const geoMatch = cityName.length >= 3 && bio.toLowerCase().includes(cityName.toLowerCase());
          const nameMatch = tokenOverlap >= 2 || (leadTokens.length === 1 && tokenOverlap === 1);
          const independentSignals = Number(nameMatch) + Number(geoMatch) + Number(phoneMatch) + Number(domainMatch);
          return { profile, nameMatch, tokenOverlap, phoneMatch, domainMatch, geoMatch, independentSignals };
        })
        .sort((a, b) => Number(Boolean(b.domainMatch)) - Number(Boolean(a.domainMatch)) || Number(Boolean(b.phoneMatch)) - Number(Boolean(a.phoneMatch)) || b.independentSignals - a.independentSignals || b.tokenOverlap - a.tokenOverlap);

      const selected = ranked[0];
      if (!selected || selected.independentSignals < 2 || (!selected.domainMatch && !selected.phoneMatch && selected.independentSignals < 2)) return lead;

      const topProfile = selected.profile;
      const contacts = await extractContactsFromBioAndLinks(topProfile.bioText, topProfile.externalUrls, cityName);

      const identityConfidence = selected.domainMatch || selected.phoneMatch ? 80 : 55;
      const identityStatus = (selected.domainMatch || selected.phoneMatch) || (selected.nameMatch && selected.geoMatch) ? 'matched' : 'probable';

      return {
        ...lead,
        phone: lead.phone || contacts.directPhone || contacts.directWhatsApp || '',
        website: lead.website || contacts.directWebsite || null,
        socialDiscovery: {
          platform: 'instagram',
          instagramHandle: topProfile.handle,
          profileUrl: topProfile.profileUrl || topProfile.url,
          sourceUrl: topProfile.sourceUrl || topProfile.url,
          instagramFollowerEstimate: topProfile.followerEstimate,
          hasLinktree: topProfile.hasLinktree,
          discoverySource: 'social_first',
          identityStatus,
          identityConfidence,
          identityEvidence: [
            'Profile was found through a business-name and city search',
            selected.nameMatch ? 'Search result name is consistent with the lead name' : 'Only weak name-token overlap found; ownership is unverified',
          ],
          activityStatus: topProfile.activityStatus === 'stale' ? 'stale' : topProfile.activityStatus,
          lastActivityDate: topProfile.lastPostDate,
          extractedBio: topProfile.bioText,
          extractedContactLinks: contacts.contactLinks,
        },
      };
    }

    return lead;
  } catch {
    return lead;
  }
}
