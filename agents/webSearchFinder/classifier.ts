import { isOwnedBusinessWebsite } from '../enrichment/lib/websiteUrl';
import { PageTypeClassification, SearchResultItem } from './types';

export function canonicalSearchUrl(value: string): string {
  try {
    const url = new URL(value);
    url.hash = '';
    for (const key of Array.from(url.searchParams.keys())) {
      if (/^(utm_|gclid|fbclid|msclkid|ref|source|ved|ei)/i.test(key)) url.searchParams.delete(key);
    }
    url.hostname = url.hostname.replace(/^www\./i, '').toLowerCase();
    url.pathname = url.pathname.replace(/\/+$/, '') || '/';
    return url.toString();
  } catch {
    return value.trim().toLowerCase();
  }
}

export const DIRECTORY_DOMAINS = [
  'yelp.com',
  'yellowpages.com',
  'tripadvisor.com',
  'thumbtack.com',
  'angi.com',
  'angieslist.com',
  'houzz.com',
  'bbb.org',
  'mapquest.com',
  'chamberofcommerce.com',
  'expertise.com',
  'threebestrated.com',
  'clutch.co',
  'upcity.com',
  'superpages.com',
  'citysearch.com',
  'manta.com',
  'merchantcircle.com',
  'local.yahoo.com',
  'trustpilot.com',
  'cylex.us.com',
  'cylex-international.com',
  'bark.com',
  'forbes.com',
  'usnews.com',
];

export function classifySearchPageType(
  url: string,
  title: string,
  snippet: string,
  pageContent?: string
): PageTypeClassification {
  const cleanUrl = url.toLowerCase();
  const titleLower = title.toLowerCase();
  const text = `${title} ${snippet} ${pageContent || ''}`.toLowerCase();

  // 1. PDF Documents
  if (cleanUrl.endsWith('.pdf') || /\.pdf(?:\?|$)/i.test(cleanUrl) || titleLower.includes('[pdf]')) {
    return { pageType: 'pdf', isDisqualified: true, disqualificationReason: 'PDF document; not a business website' };
  }

  // 2. Directory or Aggregator Domains & Listings
  let hostname = '';
  try {
    hostname = new URL(url).hostname.replace(/^www\./i, '').toLowerCase();
  } catch {
    hostname = cleanUrl;
  }

  const isDirectoryDomain = DIRECTORY_DOMAINS.some((d) => hostname === d || hostname.endsWith(`.${d}`));
  const isDirectoryTitle = /\b(directory|yellow pages|business listings|reviews for|business portal|chamber of commerce)\b/i.test(titleLower);
  if (isDirectoryDomain || isDirectoryTitle) {
    return {
      pageType: 'directory_page',
      isDisqualified: true,
      disqualificationReason: `Directory, aggregator, or review portal (${hostname || 'directory pattern'})`,
    };
  }

  // 3. Listicles & Blog Roundups
  if (
    /\b(\d+\s+best|\d+\s+top|top\s+\d+|best\s+\d+|ranked|top-rated\s+\d+|roundup|the\s+ultimate\s+guide\s+to\s+the\s+best)\b/i.test(titleLower) ||
    /\/(?:top|best)-\d+/i.test(cleanUrl)
  ) {
    return {
      pageType: 'listicle',
      isDisqualified: true,
      disqualificationReason: 'Listicle or editorial comparison roundup',
    };
  }

  // 4. Articles & News
  if (
    /\/(?:blog|news|article|story|stories|post|posts)\//i.test(cleanUrl) ||
    /\b(breaking news|opinion|editorial|guest post|press release)\b/i.test(titleLower)
  ) {
    return {
      pageType: 'article',
      isDisqualified: true,
      disqualificationReason: 'Article, news item, or blog post',
    };
  }

  // 5. Parked / For Sale Domains
  if (
    /\b(domain for sale|buy this domain|this domain is parked|parked free|hugedomains|sedo domain parking|dan\.com|godaddy domain parking|renew this domain)\b/i.test(text)
  ) {
    return {
      pageType: 'unknown',
      isDisqualified: true,
      disqualificationReason: 'Parked, expired, or for-sale domain',
    };
  }

  // 6. Closed or Relocated Business
  if (
    /\b(permanently closed|this location has permanently closed|closed down permanently|out of business|no longer operating)\b/i.test(text)
  ) {
    return {
      pageType: 'closed_business',
      isDisqualified: true,
      disqualificationReason: 'Business indicates permanent closure in search content',
    };
  }

  // 7. Social Profiles & Pages
  if (/facebook\.com|instagram\.com|linkedin\.com|tiktok\.com|youtube\.com|twitter\.com|x\.com/i.test(hostname)) {
    return { pageType: 'social_page', isDisqualified: false, disqualificationReason: null };
  }

  // 8. Booking Pages
  if (/calendly\.com|fresha\.com|vagaro\.com|acuityscheduling\.com|square\.site\/book|booksy\.com/i.test(hostname)) {
    return { pageType: 'booking_page', isDisqualified: false, disqualificationReason: null };
  }

  // 9. Contact Pages
  if (/\/(?:contact|contact-us|contact_us|reach-us|about-us|about)\b/i.test(cleanUrl)) {
    return { pageType: 'contact_page', isDisqualified: false, disqualificationReason: null };
  }

  // 10. Official Homepage
  if (isOwnedBusinessWebsite(url)) {
    return { pageType: 'official_homepage', isDisqualified: false, disqualificationReason: null };
  }

  return { pageType: 'unknown', isDisqualified: false, disqualificationReason: null };
}
