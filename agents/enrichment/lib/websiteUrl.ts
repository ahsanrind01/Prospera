const NON_OWNED_HOSTS = [
  'facebook.com', 'instagram.com', 'linkedin.com', 'tiktok.com', 'youtube.com', 'twitter.com', 'x.com',
  'linktr.ee', 'beacons.ai', 'solo.to', 'taplink.cc', 'bio.link', 'linkin.bio',
  'yelp.com', 'yellowpages.com', 'tripadvisor.com', 'angi.com', 'houzz.com', 'thumbtack.com',
  'google.com', 'g.page', 'business.site', 'wixsite.com', 'sites.google.com', 'godaddysites.com',
  'weebly.com', 'mapquest.com', 'foursquare.com', 'bbb.org', 'chamberofcommerce.com',
];

const TRACKING_QUERY_PARAMS = new Set([
  'utm_source',
  'utm_medium',
  'utm_campaign',
  'utm_term',
  'utm_content',
  'fbclid',
  'gclid',
  'gclsrc',
  'dclid',
  'msclkid',
  'twclid',
  'igshid',
  'srsltid',
  'ref',
  'source',
  '_ga',
  '_gl',
]);

export function isOwnedBusinessWebsite(value: string | null | undefined): boolean {
  if (!value || !/^https?:\/\//i.test(value)) return false;
  try {
    const host = new URL(value).hostname.toLowerCase().replace(/^www\./, '');
    return !NON_OWNED_HOSTS.some((blocked) => host === blocked || host.endsWith(`.${blocked}`));
  } catch {
    return false;
  }
}

/**
 * Canonicalizes a website URL:
 * - Ensures valid https/http protocol
 * - Lowercases hostname and strips leading 'www.'
 * - Removes marketing tracking parameters (utm, fbclid, gclid, etc.)
 * - Strips trailing slashes from root path
 * Returns null if URL is invalid or not an owned business domain.
 */
export function canonicalizeWebsiteUrl(value: string | null | undefined): string | null {
  if (!value || typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed) return null;

  try {
    const rawUrl = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
    const parsed = new URL(rawUrl);

    // Only allow http and https protocols
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return null;
    }

    const host = parsed.hostname.toLowerCase().replace(/^www\./, '');
    if (!host || host.includes(' ') || !host.includes('.')) {
      return null;
    }

    // Check if owned business host
    if (NON_OWNED_HOSTS.some((blocked) => host === blocked || host.endsWith(`.${blocked}`))) {
      return null;
    }

    // Strip tracking query parameters
    const searchParams = new URLSearchParams(parsed.search);
    const keysToDelete: string[] = [];
    searchParams.forEach((_, key) => {
      const lowerKey = key.toLowerCase();
      if (TRACKING_QUERY_PARAMS.has(lowerKey) || lowerKey.startsWith('utm_')) {
        keysToDelete.push(key);
      }
    });
    for (const key of keysToDelete) {
      searchParams.delete(key);
    }

    let pathname = parsed.pathname;
    if (pathname === '/' || pathname === '') {
      pathname = '';
    } else {
      pathname = pathname.replace(/\/+$/, '');
    }

    const search = searchParams.toString();
    const cleanUrl = `${parsed.protocol}//${host}${pathname}${search ? `?${search}` : ''}`;
    return cleanUrl;
  } catch {
    return null;
  }
}
