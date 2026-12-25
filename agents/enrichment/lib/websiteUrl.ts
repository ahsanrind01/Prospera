import type { SocialPlatform } from '../../../src/types';
import { toolBehind } from './siteFacts';

/**
 * What a business gives as its "website". Only a page of its own is read as a
 * website. A social page, a booking page or a directory entry is something
 * else, and calling it a website would lead to wrong claims in an email.
 */
const SOCIAL_SITES = ['facebook.com', 'fb.com', 'fb.me', 'instagram.com', 'linkedin.com', 'tiktok.com', 'youtube.com', 'youtu.be', 'twitter.com', 'x.com', 'threads.net', 'pinterest.com'];

/** One page that only lists the links of a business. */
const LINK_PAGES = ['linktr.ee', 'beacons.ai', 'taplink.cc', 'taplink.at', 'bio.link', 'solo.to', 'campsite.bio', 'lnk.bio', 'direct.me', 'hoo.be', 'snipfeed.co', 'linkin.bio', 'carrd.co'];

/** Pages that list many businesses. The marketplaces that sell leads are in the tool table of siteFacts.ts. */
const DIRECTORIES = [
  'yelp.com', 'yelp.co.uk', 'yellowpages.com', 'yell.com', 'superpages.com', 'citysearch.com', 'manta.com', 'merchantcircle.com', 'local.yahoo.com', 'mapquest.com', 'foursquare.com',
  'bbb.org', 'chamberofcommerce.com', 'expertise.com', 'threebestrated.com', 'threebestrated.co.uk', 'clutch.co', 'upcity.com', 'trustpilot.com', 'birdeye.com', 'porch.com', 'networx.com', 'buildzoom.com',
  'nextdoor.com', 'nextdoor.co.uk', 'freeindex.co.uk', 'thomsonlocal.com', 'scoot.co.uk', '192.com', 'cylex.us.com', 'cylex-uk.co.uk', 'cylex-international.com',
  'tripadvisor.com', 'tripadvisor.co.uk', 'weddingwire.com', 'theknot.com', 'hitched.co.uk', 'healthgrades.com', 'avvo.com', 'findlaw.com', 'justia.com', 'zillow.com', 'realtor.com', 'rightmove.co.uk', 'zoopla.co.uk',
  'forbes.com', 'usnews.com',
];

/** The page is the business's own, but the domain belongs to the builder and carries many businesses. */
const FREE_BUILDERS = [
  'wixsite.com', 'wixstudio.com', 'sites.google.com', 'godaddysites.com', 'weebly.com', 'square.site', 'wordpress.com', 'blogspot.com', 'webflow.io', 'squarespace.com', 'jimdosite.com', 'jimdofree.com',
  'yolasite.com', 'webnode.page', 'webnode.com', 'webnode.co.uk', 'mystrikingly.com', 'site123.me', 'ueniweb.com', 'myshopify.com',
];

/** Google's own pages. Its free "business.site" pages were switched off in 2024. */
const NO_WEBSITE = ['google.com', 'google.co.uk', 'g.page', 'goo.gl', 'business.site'];

const TRACKING = /^(?:utm_.*|fbclid|gclid|gclsrc|dclid|msclkid|twclid|igshid|srsltid|ref|source|_ga|_gl|y_source)$/i;

const isOn = (host: string, sites: readonly string[]) => sites.some((site) => host === site || host.endsWith(`.${site}`));

function parse(value: string | null | undefined): URL | null {
  const text = typeof value === 'string' ? value.trim() : '';
  if (!text) return null;
  try {
    const url = new URL(/^https?:\/\//i.test(text) ? text : `https://${text}`);
    return /^https?:$/.test(url.protocol) && url.hostname.includes('.') ? url : null;
  } catch {
    return null;
  }
}

/** "smithplumbing.com", without "www.". For comparing only: some sites answer at "www." and nowhere else. */
export function websiteHost(value: string | null | undefined): string {
  return parse(value)?.hostname.toLowerCase().replace(/^www\./, '') || '';
}

export type PageOwner = 'own' | 'free_builder' | 'social' | 'link_page' | 'booking' | 'directory' | 'none';

export function pageOwner(value: string | null | undefined): PageOwner {
  const url = parse(value);
  if (!url) return 'none';
  const host = websiteHost(value);
  if (isOn(host, FREE_BUILDERS)) return 'free_builder';
  if (isOn(host, NO_WEBSITE)) return 'none';
  if (isOn(host, SOCIAL_SITES)) return 'social';
  if (isOn(host, LINK_PAGES)) return 'link_page';
  if (isOn(host, DIRECTORIES)) return 'directory';
  // Without the query: "?via=booksy.com" on the business's own page is no booking page.
  const tool = toolBehind(`${url.origin}${url.pathname}`, ['booking', 'lead_marketplace']);
  return tool ? (tool.kind === 'booking' ? 'booking' : 'directory') : 'own';
}

/** The network behind the address of a social page. */
export function socialPlatformOf(value: string | null | undefined): SocialPlatform | null {
  const name = /(?:^|\.)(facebook|instagram|tiktok|youtube|linkedin|twitter|x)\.com$/.exec(websiteHost(value))?.[1];
  return name === 'twitter' ? 'x' : (name as SocialPlatform | undefined) || null;
}

export const isLinkHubUrl = (value: string | null | undefined) => pageOwner(value) === 'link_page';

/** A site on a domain of its own, so the domain also says something about email addresses and about who owns it. */
export const isOwnedBusinessWebsite = (value: string | null | undefined) => pageOwner(value) === 'own';

/** The address to store and to read, without tracking parts. Null when it is not a website of the business. */
export function canonicalizeWebsiteUrl(value: string | null | undefined): string | null {
  const url = parse(value);
  if (!url || !['own', 'free_builder'].includes(pageOwner(value))) return null;
  for (const key of [...url.searchParams.keys()]) if (TRACKING.test(key)) url.searchParams.delete(key);
  const query = url.searchParams.toString();
  return `${url.protocol}//${url.host.toLowerCase()}${url.pathname.replace(/\/+$/, '')}${query ? `?${query}` : ''}`;
}
