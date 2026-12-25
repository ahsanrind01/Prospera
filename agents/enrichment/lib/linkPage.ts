import { logger } from '../../../lib/core/logger';
import { normalizeE164Phone } from '../../../lib/leadEngine/phone';
import { extractWhatsAppNumber } from '../../../server/services/outreach/whatsappNormalization';
import type { SocialPlatform } from '../../../src/types';
import { fetchPublicPage } from '../crawler';
import { toolBehind } from './siteFacts';
import { canonicalizeWebsiteUrl, isOwnedBusinessWebsite, socialPlatformOf } from './websiteUrl';

/** What a page of links (Linktree and the like) says about its owner. */
export interface LinkPage {
  website: string | null;
  bookingUrl: string | null;
  whatsappUrl: string | null;
  email: string | null;
  phone: string | null;
  socialLinks: Array<{ platform: SocialPlatform; url: string }>;
}

const DAY_MS = 24 * 60 * 60 * 1000;
const cache = new Map<string, { expiresAt: number; page: LinkPage | null }>();

function readLinks(html: string, place?: string): LinkPage {
  const page: LinkPage = { website: null, bookingUrl: null, whatsappUrl: null, email: null, phone: null, socialLinks: [] };
  // Only links that a visitor can press. Style sheets and fonts have addresses too.
  for (const [, raw] of html.matchAll(/<a\b[^>]*?\bhref=["']([^"']+)["']/gi)) {
    const href = raw.trim().replace(/&amp;/g, '&');
    const platform = socialPlatformOf(href);
    if (/^mailto:/i.test(href)) {
      const email = href.slice(7).split('?')[0].trim().toLowerCase();
      if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) page.email ||= email;
    } else if (/^tel:/i.test(href)) page.phone ||= normalizeE164Phone(href.slice(4).split('?')[0], place) || null;
    else if (extractWhatsAppNumber(href, place)) {
      page.whatsappUrl ||= href;
      page.phone ||= extractWhatsAppNumber(href, place);
    } else if (toolBehind(href, ['booking'])) page.bookingUrl ||= href;
    else if (platform) {
      if (!page.socialLinks.some((link) => link.platform === platform)) page.socialLinks.push({ platform, url: href });
    } else if (/^https?:/i.test(href) && isOwnedBusinessWebsite(href)) page.website ||= canonicalizeWebsiteUrl(href);
  }
  return page;
}

/** Null when the page cannot be read. */
export async function readLinkPage(url: string, place?: string): Promise<LinkPage | null> {
  const known = cache.get(url);
  if (known && known.expiresAt > Date.now()) return known.page;
  const answer = await fetchPublicPage(url, 5000).catch((error: any) => {
    logger.info({ url, err: error?.message }, '[LinkPage] The page of links could not be read');
    return null;
  });
  const page = answer && answer.status < 400 ? readLinks(answer.html, place) : null;
  cache.set(url, { expiresAt: Date.now() + (page ? DAY_MS : DAY_MS / 24), page });
  return page;
}
