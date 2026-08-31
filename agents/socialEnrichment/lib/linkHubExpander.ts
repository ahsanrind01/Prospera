import { logger } from '../../../lib/core/logger';
import { assertSafeRemoteUrl, safeRemoteFetch } from '../../enrichment/lib/remoteUrlSecurity';
import { isOwnedBusinessWebsite, canonicalizeWebsiteUrl } from '../../enrichment/lib/websiteUrl';
import { extractWhatsAppNumber } from '../../../server/services/outreach/whatsappNormalization';
import { normalizeE164Phone } from '../../../lib/leadEngine/dedupe';

export const LINK_HUB_DOMAINS = [
  'linktr.ee',
  'beacons.ai',
  'taplink.cc',
  'taplink.at',
  'bio.link',
  'solo.to',
  'campsite.bio',
  'lnk.bio',
  'direct.me',
  'hoo.be',
  'snipfeed.co',
  'linkin.bio',
  'carrd.co',
];

export interface LinkHubExpansionResult {
  originalUrl: string;
  isLinkHub: boolean;
  discoveredWebsite: string | null;
  whatsappNumber: string | null;
  whatsappUrl: string | null;
  bookingUrl: string | null;
  bookingProvider: string | null;
  email: string | null;
  phone: string | null;
  socialLinks: Array<{ platform: 'instagram' | 'facebook' | 'tiktok' | 'youtube' | 'linkedin' | 'x'; url: string }>;
  rawLinks: string[];
}

const expansionCache = new Map<string, { expiresAt: number; result: LinkHubExpansionResult }>();
const SUCCESS_TTL_MS = 24 * 60 * 60 * 1000;
const FAILURE_TTL_MS = 60 * 60 * 1000;

export function isLinkHubUrl(value: string | null | undefined): boolean {
  if (!value || typeof value !== 'string') return false;
  try {
    const host = new URL(value.startsWith('http') ? value : `https://${value}`).hostname.toLowerCase().replace(/^www\./, '');
    return LINK_HUB_DOMAINS.some((domain) => host === domain || host.endsWith(`.${domain}`));
  } catch {
    return false;
  }
}

const BOOKING_PROVIDERS: Array<{ domain: string; name: string }> = [
  { domain: 'calendly.com', name: 'calendly' },
  { domain: 'fresha.com', name: 'fresha' },
  { domain: 'acuityscheduling.com', name: 'acuity' },
  { domain: 'square.site', name: 'square' },
  { domain: 'squareup.com', name: 'square' },
  { domain: 'booksy.com', name: 'booksy' },
  { domain: 'mindbodyonline.com', name: 'mindbody' },
  { domain: 'vagaro.com', name: 'vagaro' },
  { domain: 'jane.app', name: 'jane' },
  { domain: 'setmore.com', name: 'setmore' },
  { domain: 'opentable.com', name: 'opentable' },
  { domain: 'resy.com', name: 'resy' },
  { domain: 'toasttab.com', name: 'toast' },
  { domain: 'chownow.com', name: 'chownow' },
  { domain: 'zocdoc.com', name: 'zocdoc' },
];

/**
 * Fetches and parses a link-hub page to extract destination websites, WhatsApp, booking links, and contacts.
 */
export async function expandLinkHub(
  url: string,
  locationOrCountry?: string
): Promise<LinkHubExpansionResult> {
  const result: LinkHubExpansionResult = {
    originalUrl: url,
    isLinkHub: isLinkHubUrl(url),
    discoveredWebsite: null,
    whatsappNumber: null,
    whatsappUrl: null,
    bookingUrl: null,
    bookingProvider: null,
    email: null,
    phone: null,
    socialLinks: [],
    rawLinks: [],
  };

  if (!url || typeof url !== 'string' || !result.isLinkHub) {
    return result;
  }

  const normalizedUrl = url.startsWith('http') ? url : `https://${url}`;
  const cacheKey = normalizedUrl.toLowerCase().replace(/[?#].*$/, '');
  const cached = expansionCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) return structuredClone(cached.result);
  if (cached) expansionCache.delete(cacheKey);

  try {
    await assertSafeRemoteUrl(normalizedUrl);
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 4000);

    const response = await safeRemoteFetch(normalizedUrl, {
      signal: controller.signal,
      headers: {
        'User-Agent':
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36 ProsperaBot/2.0',
        Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
      },
    });
    clearTimeout(timeout);

    if (!response.ok) {
      logger.warn({ url, status: response.status }, '[LinkHubExpander] Link hub fetch returned non-200');
      expansionCache.set(cacheKey, { expiresAt: Date.now() + FAILURE_TTL_MS, result: structuredClone(result) });
      return result;
    }

    const html = await response.text();
    const hrefMatches = Array.from(html.matchAll(/href=["']([^"']+)["']/gi)).map((m) => m[1]?.trim()).filter(Boolean);

    for (const href of hrefMatches) {
      result.rawLinks.push(href);

      // Mailto
      if (href.startsWith('mailto:')) {
        const mail = href.replace(/^mailto:/i, '').split('?')[0].trim().toLowerCase();
        if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(mail) && !result.email) {
          result.email = mail;
        }
        continue;
      }

      // Tel
      if (href.startsWith('tel:')) {
        const rawPhone = href.replace(/^tel:/i, '').split('?')[0].trim();
        const norm = normalizeE164Phone(rawPhone, locationOrCountry);
        if (norm && !result.phone) {
          result.phone = norm;
        }
        continue;
      }

      // WhatsApp
      const waNumber = extractWhatsAppNumber(href, locationOrCountry);
      if (waNumber) {
        result.whatsappNumber = waNumber;
        result.whatsappUrl = href;
        if (!result.phone) result.phone = waNumber;
      }

      // Booking Providers
      const lowerHref = href.toLowerCase();
      for (const provider of BOOKING_PROVIDERS) {
        if (lowerHref.includes(provider.domain) && !result.bookingUrl) {
          result.bookingUrl = href;
          result.bookingProvider = provider.name;
          break;
        }
      }

      // Social Links
      if (lowerHref.includes('instagram.com/')) {
        result.socialLinks.push({ platform: 'instagram', url: href });
      } else if (lowerHref.includes('facebook.com/')) {
        result.socialLinks.push({ platform: 'facebook', url: href });
      } else if (lowerHref.includes('tiktok.com/')) {
        result.socialLinks.push({ platform: 'tiktok', url: href });
      } else if (lowerHref.includes('youtube.com/')) {
        result.socialLinks.push({ platform: 'youtube', url: href });
      } else if (lowerHref.includes('linkedin.com/')) {
        result.socialLinks.push({ platform: 'linkedin', url: href });
      } else if (lowerHref.includes('x.com/') || lowerHref.includes('twitter.com/')) {
        result.socialLinks.push({ platform: 'x', url: href });
      }

      // Owned Business Website
      if (isOwnedBusinessWebsite(href) && !result.discoveredWebsite) {
        const canonical = canonicalizeWebsiteUrl(href);
        if (canonical && !isLinkHubUrl(canonical)) {
          result.discoveredWebsite = canonical;
        }
      }
    }

    // Deduplicate social links
    result.socialLinks = Array.from(
      new Map(result.socialLinks.map((link) => [`${link.platform}:${link.url}`, link])).values()
    );

    logger.info(
      {
        url,
        discoveredWebsite: result.discoveredWebsite,
        whatsapp: result.whatsappNumber,
        booking: result.bookingUrl,
        email: result.email,
      },
      '[LinkHubExpander] Successfully expanded link hub'
    );
    expansionCache.set(cacheKey, { expiresAt: Date.now() + SUCCESS_TTL_MS, result: structuredClone(result) });
  } catch (err: any) {
    logger.warn({ err: err.message, url }, '[LinkHubExpander] Failed to expand link hub URL');
    expansionCache.set(cacheKey, { expiresAt: Date.now() + FAILURE_TTL_MS, result: structuredClone(result) });
  }

  return result;
}
