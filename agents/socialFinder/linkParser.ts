import {
  ClassifiedContactLink,
  SocialContactLinkType,
} from '../../src/types';
import { logger } from '../../lib/core/logger';
import { normalizeE164Phone } from '../../lib/leadEngine/dedupe';
import { isOwnedBusinessWebsite, canonicalizeWebsiteUrl } from '../enrichment/lib/websiteUrl';
import { isLinkHubUrl, expandLinkHub } from '../socialEnrichment/lib/linkHubExpander';
import { extractWhatsAppNumber } from '../../server/services/outreach/whatsappNormalization';
import { ExtractedBioContacts } from './types';

export const BOOKING_ORDER_DOMAINS = [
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

export const MAP_DOMAINS = ['maps.google.com', 'goo.gl', 'maps.apple.com', 'waze.com', 'maps.app.goo.gl'];

export const SOCIAL_DOMAINS = [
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
