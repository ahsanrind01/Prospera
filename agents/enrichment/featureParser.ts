import {
  ContactDiscoveryEvidence, EmbeddedFormWidget, EnrichmentFeatureDetections, FormEndpoint, WebsiteExistenceStatus,
} from '../../src/types';
import { emailBelongsToBusiness, isOnBusinessDomain, isPlausibleBusinessEmail } from '../../lib/leadEngine/emailSanity';
import { findPhones, normalizeE164Phone } from '../../lib/leadEngine/phone';
import { extractWhatsAppLinksFromHtml } from '../../server/services/outreach/whatsappNormalization';
import { isLinkHubUrl, expandLinkHub } from '../socialEnrichment/lib/linkHubExpander';
import { fetchPublicPage, fetchWithHeadlessBrowser, shouldRenderWithHeadlessBrowser } from './crawler';
import { extractJsonLdData } from './lib/jsonLdParser';
import {
  absolutePageUrl, detectSiteTools, embeddedToolFor, findBookingLinks, findOwnerName, hasBookingButton, hasKnownFormTool,
  isHiring, promisesEmergencyService, readAdTags, readTagManagerContainer,
} from './lib/siteFacts';
import { sanitizeUntrustedText } from './lib/untrustedContent';
import { ScrapedSignals } from './types';

function decodeHtmlEntities(value: string): string {
  return value
    .replace(/&commat;|&#64;|&#x40;/gi, '@')
    .replace(/&period;|&#46;|&#x2e;/gi, '.')
    .replace(/&colon;|&#58;|&#x3a;/gi, ':')
    .replace(/&sol;|&#47;|&#x2f;/gi, '/');
}

/** The words a visitor can read. */
export function visibleTextOf(html: string): string {
  return html
    .replace(/<(script|style|noscript|template)\b[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Every form on the page and where it sends its data. Nothing is ever submitted. */
export function extractFormEndpoints(html: string, origin: string, sourceUrl: string): FormEndpoint[] {
  const endpoints: FormEndpoint[] = [];
  const formRegex = /<form\b([^>]*)>([\s\S]*?)<\/form>/gi;
  let match: RegExpExecArray | null;
  let guard = 0;
  while ((match = formRegex.exec(html)) !== null && guard < 25) {
    guard++;
    const attrs = match[1] || '';
    const inner = match[2] || '';
    const actionRaw = (attrs.match(/\baction=["']([^"']*)["']/i)?.[1] || '').trim();
    const methodRaw = (attrs.match(/\bmethod=["']([^"']*)["']/i)?.[1] || '').trim().toLowerCase();
    const method: FormEndpoint['method'] = methodRaw === 'post' ? 'post' : methodRaw === 'get' ? 'get' : 'unknown';

    const isExcludedForm =
      /\b(search|login|signin|register|subscribe|newsletter|comment|mailchimp)\b/i.test(attrs) ||
      /\b(subscribe\.wordpress\.com|wp-comments-post\.php)\b/i.test(actionRaw) ||
      /type=["']password["']/i.test(inner) ||
      /name=["'](?:s|q|search)["']/i.test(inner);

    // One email box alone is a newsletter form, not a way to ask for work.
    const fields = (inner.match(/<(?:input|select|textarea)\b[^>]*>/gi) || []).filter((tag) => !/type=["'](?:hidden|submit|button|reset|checkbox|radio)["']/i.test(tag)).length;
    const looksLikeInquiryForm = !isExcludedForm && (
      /<textarea|type=["']tel["']/i.test(inner) ||
      (fields >= 2 && /type=["']email["']|name=["'](?:email|e-mail|message|contact|name|fullname|full_name|phone|tel|subject|enquiry|inquiry)["']/i.test(inner)));

    let actionKind: FormEndpoint['actionKind'];
    let action: string | null = actionRaw || null;
    if (!actionRaw) {
      actionKind = 'none';
    } else if (/^mailto:/i.test(actionRaw)) {
      actionKind = 'mailto';
    } else if (/^javascript:/i.test(actionRaw) || actionRaw === '#') {
      actionKind = 'javascript';
    } else if (/^https?:\/\//i.test(actionRaw)) {
      try {
        const abs = new URL(actionRaw);
        const originHost = new URL(origin).hostname;
        actionKind = abs.hostname === originHost ? 'http_same_origin' : 'http_cross_origin';
        action = abs.toString();
      } catch {
        actionKind = 'http_cross_origin';
      }
    } else {
      // relative action — resolve against the page/origin.
      actionKind = 'relative';
      try {
        action = new URL(actionRaw, sourceUrl || origin).toString();
        actionKind = 'http_same_origin';
      } catch {
        action = actionRaw;
      }
    }

    endpoints.push({ action, method, actionKind, looksLikeInquiryForm, sourceUrl });
  }
  return endpoints;
}

/** Booking and form tools embedded in the page as a frame. */
export function extractEmbeddedWidgets(html: string, sourceUrl: string): EmbeddedFormWidget[] {
  const widgets = new Map<string, EmbeddedFormWidget>();
  for (const [, raw] of html.matchAll(/(?:<iframe\b[^>]*?\bsrc|\bdata-url)=["']([^"']+)["']/gi)) {
    const url = absolutePageUrl(raw, sourceUrl);
    const tool = url ? embeddedToolFor(url) : null;
    if (url && tool) widgets.set(url, { provider: tool.name, kind: tool.kind, url, sourceUrl });
  }
  return [...widgets.values()];
}

// ---- Emails -------------------------------------------------------------------

/** Cloudflare hides addresses as hex text; the first byte is the key. */
function decodeCloudflareEmail(encoded: string): string {
  const bytes = encoded.match(/../g)?.map((pair) => Number.parseInt(pair, 16)) || [];
  const [key, ...rest] = bytes;
  return rest.map((byte) => String.fromCharCode(byte ^ key)).join('');
}

/** Every usable email address written in the page, in order. */
export function extractEmailsFromHtml(html: string): string[] {
  // "\u003e" is how scripts write ">"; without this it would stick to the address.
  const text = decodeHtmlEntities(html).replace(/\\u00[0-9a-f]{2}|\\[nrt]/gi, ' ');
  const spelledOut = text
    .replace(/\s*[[(]\s*at\s*[\])]\s*/gi, '@')
    .replace(/\s*[[(]\s*dot\s*[\])]\s*/gi, '.')
    .replace(/\b([\w.+-]+) at ([a-z0-9-]{3,}) dot (com|net|org|co\.uk|us|biz)\b/gi, '$1@$2.$3');
  const found = [
    ...[...text.matchAll(/mailto:(?:%20)*([^"'\s>?]+@[^"'\s>?]+)/gi)].map((match) => match[1]),
    ...(spelledOut.match(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,24}\b/g) || []),
    ...[...text.matchAll(/data-cfemail=["']([a-f0-9]{6,})["']|\/cdn-cgi\/l\/email-protection#([a-f0-9]{6,})/gi)].map((match) => decodeCloudflareEmail(match[1] || match[2])),
  ];
  return [...new Set(found.map((email) => email.toLowerCase().trim()))].filter(isPlausibleBusinessEmail);
}

/** Inboxes that a person reads, but not the person who buys. */
const SIDE_INBOX = /^(?:careers?|jobs?|hr|recruit\w*|billing|accounts?|accounting|invoices?|payables?|privacy|legal|dmca|abuse|webmaster|press|media)$/;

/** The business's own addresses, best one first. Addresses of other companies are left out. */
export function rankBusinessEmails(emails: string[], business: { website?: string | null; name?: string | null }): string[] {
  const rank = (email: string) => (SIDE_INBOX.test(email.split('@')[0]) ? 2 : isOnBusinessDomain(email, business.website) ? 0 : 1);
  return [...new Set(emails.map((email) => email.toLowerCase().trim()))]
    .filter((email) => isPlausibleBusinessEmail(email) && emailBelongsToBusiness(email, business))
    .map((email, order) => ({ email, order, rank: rank(email) }))
    .sort((a, b) => a.rank - b.rank || a.order - b.order)
    .map((entry) => entry.email);
}

// ---- Social profiles -------------------------------------------------------------

/** Share buttons, pixels and single posts are not the profile of the business. */
const NOT_A_PROFILE = /\/(?:sharer?(?:\.php)?|tr|plugins|intent|hashtag|dialog|embed|watch|p|reel|reels|share|home|login|search|policies|privacy|legal|\d{4}\/fbml)(?:[/?#]|$)/i;

export function extractSocialLinksFromHtml(html: string): Array<{ platform: 'instagram' | 'facebook' | 'linkedin' | 'tiktok' | 'youtube' | 'x'; label: string; url: string }> {
  const decoded = decodeHtmlEntities(html).replace(/\\\//g, '/');
  const found: Array<{ platform: 'instagram' | 'facebook' | 'linkedin' | 'tiktok' | 'youtube' | 'x'; label: string; url: string }> = [];
  const pattern = /(?:https?:\/\/)?(?:www\.)?(instagram|facebook|linkedin|tiktok|youtube|twitter|x)\.com\/[^"'<>\s)]+/gi;
  for (const match of decoded.matchAll(pattern)) {
    const platform = match[1].toLowerCase();
    const label = platform === 'x' || platform === 'twitter' ? 'X' : platform.charAt(0).toUpperCase() + platform.slice(1);
    const raw = match[0].replace(/[.,;]+$/, '');
    if (NOT_A_PROFILE.test(raw)) continue;
    found.push({ platform: platform === 'twitter' ? 'x' : platform as 'instagram' | 'facebook' | 'linkedin' | 'tiktok' | 'youtube' | 'x', label, url: raw.startsWith('http') ? raw : `https://${raw}` });
  }
  return found.filter((item, index, all) => all.findIndex((other) => other.label === item.label && other.url === item.url) === index);
}

/** Phone links first, then numbers written in the text. */
export function extractPhones(html: string): string[] {
  const links = [...html.matchAll(/href=["']\s*tel:([^"']+)["']/gi)].map((match) => normalizeE164Phone(decodeURIComponentSafe(match[1])));
  return [...new Set([...links.filter(Boolean), ...findPhones(visibleTextOf(html))])];
}

function decodeURIComponentSafe(value: string): string {
  try { return decodeURIComponent(value); } catch { return value; }
}

// ---- Inner pages ------------------------------------------------------------------

interface SitePage {
  url: string;
  html: string;
}

const pathWords = (url: string) => new URL(url).pathname.toLowerCase().split(/[^a-z]+/).filter(Boolean);
const PAGE_KINDS = {
  contact: /^(?:contact|contacts|contactus|enquir\w*|inquir\w*|reach|touch)$/,
  about: /^(?:about|aboutus|team|staff|meet|story|owner|founder|who)$/,
  booking: /^(?:book|booking|bookings|booknow|bookonline|appointments?|reservations?|schedule|scheduling|quote|quotes|estimate|estimates)$/,
};
const isPageKind = (url: string, kind: keyof typeof PAGE_KINDS) => pathWords(url).some((word) => PAGE_KINDS[kind].test(word));

function internalLinks(html: string, baseUrl: string): string[] {
  const home = new URL(baseUrl);
  const host = (value: string) => value.replace(/^www\./, '');
  const links = [...html.matchAll(/<a\b[^>]*?\bhref=["']([^"']+)["']/gi)]
    .map((match) => absolutePageUrl(match[1], baseUrl))
    .filter((url): url is string => Boolean(url))
    .map((url) => url.replace(/#.*$/, ''))
    .filter((url) => host(new URL(url).hostname) === host(home.hostname) && new URL(url).pathname !== home.pathname);
  return [...new Set(links)];
}

/** One contact, one about and one booking page: where the owner's name, address and forms are. */
function chooseInnerPages(links: string[], baseUrl: string): string[] {
  const shortest = (kind: keyof typeof PAGE_KINDS) =>
    links.filter((url) => isPageKind(url, kind)).sort((a, b) => a.length - b.length)[0];
  const guess = (path: string) => new URL(path, baseUrl).toString();
  const contact = shortest('contact');
  const chosen = [contact || guess('/contact'), shortest('about') || (contact ? undefined : guess('/contact-us')), shortest('booking')];
  return [...new Set(chosen.filter((url): url is string => Boolean(url)))];
}

async function readInnerPage(url: string): Promise<SitePage | null> {
  try {
    const page = await fetchPublicPage(url, 5000);
    if (page.status === 200 && !shouldRenderWithHeadlessBrowser(page.html, 200)) return { url: page.url, html: page.html };
    if (page.status === 404 || page.status === 410 || !isPageKind(url, 'contact')) return page.status === 200 ? { url: page.url, html: page.html } : null;
  } catch {
    return null;
  }
  // Only the contact page is worth a second, slower attempt in the browser.
  const rendered = await fetchWithHeadlessBrowser(url);
  return rendered.html && (rendered.status ?? 200) < 400 ? { url: rendered.finalUrl, html: rendered.html } : null;
}

// ---- Page basics --------------------------------------------------------------------

function readAccessibility(html: string): { score: number; deficiencies: string[] } {
  const images = html.match(/<img\b[^>]*>/gi) || [];
  const missingAlt = images.filter((tag) => !/\balt\s*=\s*["'][^"']*["']/i.test(tag)).length;
  const inputs = (html.match(/<(?:input|textarea|select)\b[^>]*>/gi) || []).filter((tag) => !/type\s*=\s*["'](?:hidden|submit|button|reset)["']/i.test(tag));
  const missingLabels = Math.max(0, inputs.length - (html.match(/<label\b/gi) || []).length);
  const headings = [...html.matchAll(/<h([1-6])\b/gi)].map((match) => Number(match[1]));
  const headingIssue = headings.length > 0 && (headings[0] !== 1 || headings.some((level, index) => index > 0 && level - headings[index - 1] > 1));
  const hasLandmark = /<(?:main|nav|header|footer)\b/i.test(html);
  return {
    score: Math.max(0, Math.min(8,
      (images.length === 0 ? 2 : Math.max(0, 3 - Math.min(3, missingAlt))) +
      (inputs.length === 0 ? 2 : Math.max(0, 2 - Math.min(2, missingLabels))) +
      (headingIssue ? 0 : 1) + (hasLandmark ? 1 : 0))),
    deficiencies: [
      missingAlt > 0 ? `${missingAlt} image(s) lack explicit alt text` : '',
      missingLabels > 0 ? `${missingLabels} form control(s) may lack associated labels` : '',
      headingIssue ? 'Heading hierarchy skips levels or does not begin with H1' : '',
      !hasLandmark ? 'No semantic layout landmark was detected' : '',
    ].filter(Boolean),
  };
}

function detectLanguage(text: string): NonNullable<ScrapedSignals['contentLanguage']> {
  const englishWords = (text.match(/\b(?:the|and|is|are|book|booking|appointment|contact|call|price|menu|order|schedule|about|services)\b/gi) || []).length;
  const foreignLetters = (text.match(/[^\x00-\x7f\d\s\p{P}\p{S}]/gu) || []).length;
  if (englishWords >= 3) return foreignLetters > text.length * 0.2 ? 'mixed' : 'english';
  return foreignLetters > Math.max(8, text.length * 0.04) ? 'non_english_or_unknown' : 'mixed';
}

/** The newest year next to the copyright sign, when the footer is at least two years behind. */
function readStaleYear(text: string): number | null {
  const years = [...text.matchAll(/(?:©|&copy;|\(c\)|copyright)[^.|]{0,40}/gi)]
    .flatMap((match) => match[0].match(/\b(?:19|20)\d{2}\b/g) || [])
    .map(Number)
    .filter((year) => year <= new Date().getFullYear() + 1);
  const newest = Math.max(0, ...years);
  return newest && newest < new Date().getFullYear() - 1 ? newest : null;
}

const GENERIC_HEADING = /^(?:home|about(?:\s+us)?|contact(?:\s+us)?|services|our\s+services|menu|reviews|testimonials|faq|privacy(?:\s+policy)?|terms(?:\s+of\s+service)?|follow\s+us|get\s+in\s+touch|quick\s+links|navigation|location|welcome|gallery|blog|news|hours|open\s+hours|why\s+choose\s+us)$/i;

function readServices(html: string, fromBusinessData: string[] = []): string[] {
  const headings = [...html.matchAll(/<h[23]\b[^>]*>([\s\S]*?)<\/h[23]>/gi)]
    .map((match) => visibleTextOf(match[1]))
    .filter((text) => text.length >= 3 && text.length <= 45 && !GENERIC_HEADING.test(text));
  return [...new Set([...fromBusinessData, ...headings])].slice(0, 8);
}

// ---- The whole site --------------------------------------------------------------------

export interface ParseExtras {
  performanceTiming?: ScrapedSignals['performanceTiming'];
  /** Every address the browser requested, which shows tools that scripts add later. */
  requestedUrls?: string[];
  /** The given text already holds the inner pages, so do not read them again. */
  isWholeSite?: boolean;
}

/** Reads what a website shows. `isUncertain` means the page was not read fully, so nothing may be called "missing". */
export async function parseFeaturesAndSignals(
  html: string,
  pageUrl: string,
  isHttps: boolean,
  isFreeSubdomain: boolean,
  isLegacyHosting: boolean,
  statusCode: number = 200,
  isUncertain: boolean = false,
  extras: ParseExtras = {}
): Promise<ScrapedSignals> {
  const effectiveIsHttps = isHttps || pageUrl.toLowerCase().startsWith('https://');
  const requestedUrls = extras.requestedUrls || [];
  const homeText = visibleTextOf(html);
  const jsonLdData = extractJsonLdData(html);

  const links = internalLinks(html, pageUrl);
  const innerPages = extras.isWholeSite ? [] : (await Promise.all(chooseInnerPages(links, pageUrl).map(readInnerPage))).filter((page): page is SitePage => Boolean(page));
  const pages: SitePage[] = [{ url: pageUrl, html }, ...innerPages];
  const siteHtml = pages.map((page) => page.html).join('\n');
  const siteText = pages.map((page) => visibleTextOf(page.html)).join('\n');
  const lowerText = siteText.toLowerCase();

  // Search and layout basics come from the home page.
  const title = html.match(/<title[^>]*>([^<]+)<\/title>/i)?.[1]?.trim() || jsonLdData?.name || null;
  const metaDescription = (
    html.match(/<meta[^>]*name=["']description["'][^>]*content=["']([^"']*)["']/i) ||
    html.match(/<meta[^>]*content=["']([^"']*)["'][^>]*name=["']description["']/i)
  )?.[1]?.trim() || null;
  const h1 = visibleTextOf(html.match(/<h1[^>]*>([\s\S]*?)<\/h1>/i)?.[1] || '') || null;
  const hasSchemaOrg = Boolean(jsonLdData) || /application\/ld\+json|schema\.org\/(?:LocalBusiness|Store|Restaurant|Dentist|MedicalBusiness|Organization)/i.test(html);
  const hasViewport = /<meta[^>]+name=["']viewport["']/i.test(html);
  const hasFixedLayout = /<frameset|<table[^>]*width=["'](?:9\d{2}|1\d{3})["']/i.test(html);
  const isMobileResponsive = !hasFixedLayout && (hasViewport || /@media\b|bootstrap|tailwind/i.test(html));
  const contentLanguage = detectLanguage(homeText);
  const accessibility = readAccessibility(html);
  const staleYear = readStaleYear(homeText);

  // Can a customer book or write without phoning?
  const siteTools = detectSiteTools(siteHtml, requestedUrls);
  const bookingLinks = [...new Set(pages.flatMap((page) => findBookingLinks(page.html, page.url)))];
  const bookingProvider = siteTools.find((tool) => tool.kind === 'booking')?.name || null;
  const hasBookingOrSchedule = Boolean(bookingProvider) || bookingLinks.length > 0 || hasBookingButton(siteHtml);
  const hasOnlineOrderingOrShop = siteTools.some((tool) => tool.name === 'Shopify' || tool.name === 'WooCommerce') || /toasttab\.com|chownow\.com/i.test(siteHtml) || /\b(?:order online|add to cart)\b/.test(lowerText);
  const bookingUncertain = isUncertain || (contentLanguage !== 'english' && !hasBookingOrSchedule);

  const formEndpoints = pages.flatMap((page) => extractFormEndpoints(page.html, new URL(page.url).origin, page.url));
  const embeddedFormWidgets = pages.flatMap((page) => extractEmbeddedWidgets(page.html, page.url));
  const hasContactForm = formEndpoints.some((form) => form.looksLikeInquiryForm) || hasKnownFormTool(siteHtml, requestedUrls);

  // Advertising. A cookie banner can hide the tags, but the Tag Manager file still lists them.
  const adTags = { ...readAdTags(siteHtml, requestedUrls) };
  if (!adTags.googleAds && !adTags.metaPixel && !adTags.tiktokPixel) {
    for (const id of adTags.tagManagerIds.slice(0, 2)) {
      const container = await fetchPublicPage(`https://www.googletagmanager.com/gtm.js?id=${id}`, 4000).catch(() => null);
      if (container?.status !== 200) continue;
      const listed = readTagManagerContainer(container.html);
      adTags.googleAds ||= listed.googleAds;
      adTags.metaPixel ||= listed.metaPixel;
      adTags.tiktokPixel ||= listed.tiktokPixel;
    }
  }
  const detectedAdSpend = adTags.googleAds || adTags.metaPixel || adTags.tiktokPixel;
  const detectedEcommercePlatform = siteTools.find((tool) => tool.name === 'Shopify' || tool.name === 'WooCommerce')?.name || null;
  const hiringSignal = isHiring(siteText);

  // Social profiles and link pages.
  const socialLinks = extractSocialLinksFromHtml(siteHtml);
  for (const profile of extractSocialLinksFromHtml((jsonLdData?.sameAs || []).join(' '))) {
    if (!socialLinks.some((known) => known.platform === profile.platform)) socialLinks.push(profile);
  }
  const whatsapp = extractWhatsAppLinksFromHtml(siteHtml);
  const linkHubUrl = [...siteHtml.matchAll(/href=["']([^"']+)["']/gi)].map((match) => match[1]).find(isLinkHubUrl);
  const linkHub = linkHubUrl ? await expandLinkHub(linkHubUrl, pageUrl) : null;
  for (const social of linkHub?.socialLinks || []) {
    const label = social.platform === 'x' ? 'X' : social.platform.charAt(0).toUpperCase() + social.platform.slice(1);
    if (!socialLinks.some((known) => known.platform === social.platform)) socialLinks.push({ platform: social.platform, url: social.url, label });
  }
  const hasWhatsAppCta = whatsapp.length > 0 || Boolean(linkHub?.whatsappUrl);
  const socials = [...new Set([...socialLinks.map((item) => item.label), ...(hasWhatsAppCta ? ['WhatsApp'] : [])])];

  // Addresses and numbers, each with the page it was seen on.
  const observedAt = new Date().toISOString();
  const business = { website: pageUrl, name: jsonLdData?.name || title };
  const emails = new Map<string, ContactDiscoveryEvidence>();
  const phones = new Map<string, ContactDiscoveryEvidence>();
  const addEmail = (value: string | null | undefined, sourceUrl: string, source: ContactDiscoveryEvidence['source']) => {
    const email = value?.toLowerCase().trim();
    if (!email || emails.has(email) || !isPlausibleBusinessEmail(email)) return;
    const match = isOnBusinessDomain(email, pageUrl) ? 'official_domain' : emailBelongsToBusiness(email, business) ? 'business_page' : 'unverified';
    emails.set(email, { value: email, kind: 'email', sourceUrl, source, observedAt, match });
  };
  const addPhone = (value: string | null | undefined, sourceUrl: string, source: ContactDiscoveryEvidence['source'], viaWhatsApp = false) => {
    if (value && !phones.has(value)) phones.set(value, { value, kind: 'phone', sourceUrl, source, observedAt, match: 'unverified', viaWhatsApp });
  };
  whatsapp.forEach((link) => addPhone(link.number, pageUrl, 'official_site', true));
  for (const page of pages) {
    extractEmailsFromHtml(page.html).forEach((email) => addEmail(email, page.url, 'official_site'));
    extractPhones(page.html).forEach((phone) => addPhone(phone, page.url, 'official_site'));
  }
  addEmail(jsonLdData?.email, pageUrl, 'json_ld');
  addPhone(jsonLdData?.telephone, pageUrl, 'json_ld');
  if (linkHubUrl) {
    addEmail(linkHub?.email, linkHubUrl, 'link_hub');
    addPhone(linkHub?.phone, linkHubUrl, 'link_hub');
  }
  const detectedEmail = rankBusinessEmails([...emails.keys()], business)[0] || null;

  const features: EnrichmentFeatureDetections = {
    hasPhoneCta: /href=["']\s*tel:/i.test(siteHtml) || /call (?:us|now|today)/.test(lowerText),
    hasWhatsAppCta,
    hasContactForm,
    hasQuoteRequest: /request a quote|(?:get|free) (?:a )?(?:free )?(?:quote|estimate)|instant quote|get pricing/.test(lowerText),
    hasBookingOrSchedule,
    hasOnlineOrderingOrShop,
    hasPricingOrMenu: /\b(?:menu|pricing|price list|our rates|treatment fees|service packages)\b/.test(lowerText),
    hasTestimonialsOrReviews: /testimonial|what (?:our )?(?:clients|customers) say|patient reviews|google reviews|5-star rating|customer feedback/.test(lowerText),
    hasTeamInfo: /meet (?:our |the )?team|our doctors|about (?:the )?founder|our staff|leadership team/.test(lowerText),
    hasCertificationsOrBadges: /certified|accredited|licensed (?:&|and) insured|award-winning|gas safe|niceic/.test(lowerText),
    hasOpeningHours: Boolean(jsonLdData?.openingHours?.length) || /opening hours|business hours|mon(?:day)?\s*(?:-|–|to)\s*(?:fri|sat|sun)|open daily|hours of operation/.test(lowerText),
    hasLocationAddress: Boolean(jsonLdData?.address) || /google\.com\/maps/i.test(siteHtml) || /directions|find us|our address|service area/.test(lowerText),
    hasMetaDescription: Boolean(metaDescription),
    hasH1: Boolean(h1),
    hasSchemaOrg,
    isFreeBuilder: isFreeSubdomain,
    isHttpOnly: !effectiveIsHttps && !isUncertain,
    isMobileResponsive,
  };

  const flags: string[] = [];
  if (isUncertain) {
    flags.push('The website could not be read fully, so a feature that is not listed here may still exist.');
  } else {
    if (!effectiveIsHttps) flags.push('The site has no HTTPS, so browsers mark it "Not secure"');
    if (!isMobileResponsive) flags.push('The page is not set up for phone screens');
    if (staleYear) flags.push(`The footer still says ${staleYear}`);
    if (!hasBookingOrSchedule && !bookingUncertain) flags.push('Customers cannot book online');
    if (!hasContactForm) flags.push('No contact or quote form was found');
    if (!metaDescription) flags.push('The search description is missing');
    if (isFreeSubdomain) flags.push('The site uses a free website-builder address');
    if (detectedEmail) flags.push(`Email on the site: ${detectedEmail}`);
    if (detectedAdSpend) flags.push(`Advertising tags found: ${[adTags.googleAds && 'Google Ads', adTags.metaPixel && 'Meta', adTags.tiktokPixel && 'TikTok'].filter(Boolean).join(', ')}. Current spend was not measured`);
    if (hiringSignal) flags.push('The site says the business is hiring');
    if (siteTools.length) flags.push(`Tools found on the site: ${siteTools.map((tool) => tool.name).join(', ')}`);
  }

  const existenceStatus: WebsiteExistenceStatus = isUncertain ? 'js_rendered_uncertain'
    : /domain is for sale|buy this domain|this domain is parked|hugedomains\.com|sedo\.com|godaddy domain parking/i.test(homeText) ? 'suspicious_domain'
      : isFreeSubdomain ? 'free_subdomain'
        : isLegacyHosting ? 'legacy_hosting' : 'exists';
  const textSample = homeText.slice(0, 6000);

  return {
    hasWebsite: true,
    websiteExistenceStatus: existenceStatus,
    sslStatus: effectiveIsHttps ? 'https' : isUncertain ? 'unknown' : 'http_only',
    sslVerified: effectiveIsHttps,
    fetchSucceeded: true,
    statusCode,
    mobileOptimizedHint: isMobileResponsive,
    mobileDetectionStatus: isUncertain ? 'uncertain' : isMobileResponsive ? 'responsive' : 'not_detected',
    staleYearDetected: staleYear,
    hasBookingOrPayment: hasBookingOrSchedule || hasOnlineOrderingOrShop,
    bookingDetectionStatus: hasBookingOrSchedule ? 'present' : bookingUncertain ? 'uncertain' : 'not_detected',
    bookingProvider,
    detectedSocials: socials,
    detectedSocialUrls: socialLinks.map((item) => item.url),
    socialPlatformCount: socials.length,
    detectedEmail,
    emailEvidence: [...emails.values()].map((email) => `${email.value} was found on ${email.sourceUrl}`),
    contactDiscovery: {
      emails: [...emails.values()],
      phones: [...phones.values()],
      contactPages: [...new Set([...links, ...innerPages.map((page) => page.url)])].filter((url) => isPageKind(url, 'contact') || isPageKind(url, 'about') || isPageKind(url, 'booking')),
      contactForms: [...new Set([...links, ...innerPages.map((page) => page.url)])].filter((url) => isPageKind(url, 'contact') || /quote|estimate/.test(new URL(url).pathname)),
      bookingLinks: [...new Set([...bookingLinks, ...(linkHub?.bookingUrl ? [linkHub.bookingUrl] : [])])],
      formEndpoints,
      embeddedFormWidgets,
      whatsappLinks: [...new Set([...whatsapp.map((link) => link.url), ...(linkHub?.whatsappUrl ? [linkHub.whatsappUrl] : [])])],
      researchedAt: observedAt,
    },
    linkHubWebsite: linkHub?.discoveredWebsite || null,
    siteTools,
    adTags: { googleAds: adTags.googleAds, metaPixel: adTags.metaPixel, tiktokPixel: adTags.tiktokPixel },
    ownerName: jsonLdData?.ownerName || findOwnerName(siteText, business.name),
    promisesEmergencyService: promisesEmergencyService(siteText),
    detectedAdSpend,
    detectedEcommercePlatform,
    hiringSignal,
    serviceOfferings: readServices(html, jsonLdData?.serviceOfferings || []),
    jsonLdData,
    rawTextSample: textSample || 'The page has no readable text',
    heuristicFlags: flags,
    features,
    seoData: { title, metaDescription, h1, hasCanonical: /<link[^>]*rel=["']canonical["']/i.test(html), hasSchemaOrg },
    promptInjectionDetected: sanitizeUntrustedText(`${title || ''} ${metaDescription || ''} ${h1 || ''} ${textSample}`).injectionDetected,
    contentLanguage,
    featureDetectionConfidence: contentLanguage === 'english' ? 0.9 : contentLanguage === 'mixed' ? 0.55 : 0.2,
    featureDetectionWarning: contentLanguage === 'english' ? undefined : 'The page is not mainly in English, so a missing booking or contact feature is not certain.',
    performanceTiming: extras.performanceTiming,
    accessibilityScore: accessibility.score,
    accessibilityDeficiencies: accessibility.deficiencies,
  };
}
