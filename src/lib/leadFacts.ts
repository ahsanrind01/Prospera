import type { EnrichmentOutput, HarvestedSignal, InquiryPathStatus, LeadRecord, RawLeadData, ReviewIntelligence, SiteToolKind, UnreadReason } from '../types';
import { channelLabel, formatValue, humanize, starRating, websiteLabel, type Tone } from './labels';

/**
 * Turns the stored facts of a lead into the words that the screens show. Only
 * wording and sorting happens here, so a test can check that a screen never
 * says more than what the app found out.
 */

/** What changed about the business since an earlier check, while that still counts, or null. */
export function newsOf(lead: LeadRecord, now = Date.now()): string | null {
  const changes = (lead.signalHarvest?.signals || [])
    .filter((signal) => signal.kind === 'change' && !(signal.expiresAt && Date.parse(signal.expiresAt) < now))
    .sort((a, b) => b.weight - a.weight);
  return changes[0]?.detail || null;
}

export interface WayIn {
  name: string;
  words: string;
  tone: Tone | 'none';
  url: string | null;
}

/**
 * How a customer can reach the business through its website. A phone number that
 * stands on a page is "listed": nobody called it, so it is not "working".
 */
export function waysIn(site?: EnrichmentOutput | null): WayIn[] {
  const audit = site?.inquiryPathAudit;
  if (!site || !audit) return [];
  const online: Record<InquiryPathStatus, string> = { working: 'Yes', broken: 'Link does not work', uncertain: 'Not known', missing: 'Not found', not_applicable: 'Not needed' };
  const phone: Record<InquiryPathStatus, string> = { ...online, working: 'Listed, not called', broken: 'Number cannot exist' };
  const tones: Record<InquiryPathStatus, WayIn['tone']> = { working: 'good', broken: 'bad', uncertain: 'none', missing: 'warn', not_applicable: 'none' };
  const way = (name: string, status: InquiryPathStatus, words: string, kind: string): WayIn =>
    ({ name, words, tone: tones[status], url: audit.checks?.find((check) => check.kind === kind && check.url)?.url || null });
  return [
    ...(site.hasWebsite || audit.bookingStatus === 'working' ? [way('Book online', audit.bookingStatus, online[audit.bookingStatus], 'booking')] : []),
    ...(site.hasWebsite ? [way('Send a form', audit.formStatus, online[audit.formStatus], 'inquiry_form')] : []),
    ...(audit.quoteStatus === 'working' ? [way('Ask for a price', 'working', online.working, 'quote')] : []),
    way('Phone', audit.phoneStatus, phone[audit.phoneStatus], 'phone'),
    ...(audit.whatsappStatus === 'working' ? [way('WhatsApp', 'working', online.working, 'whatsapp')] : []),
  ];
}

const DAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];

/** Google's opening hours. Days that follow each other with the same hours stand in one row. */
export function openingTimes(hours: RawLeadData['openingHours']): Array<{ days: string; hours: string }> {
  const place = (day: string) => {
    const index = DAYS.findIndex((name) => name.slice(0, 3).toLowerCase() === String(day).trim().slice(0, 3).toLowerCase());
    return index === -1 ? DAYS.length : index;
  };
  const groups: Array<{ first: number; last: number; names: string[]; hours: string }> = [];
  for (const { day, hours: text } of [...(hours || [])].filter((item) => item?.day && item.hours).sort((a, b) => place(a.day) - place(b.day))) {
    const index = place(day);
    const last = groups.at(-1);
    if (last && last.hours === text && index === last.last + 1) { last.last = index; last.names.push(DAYS[index] || day); }
    else groups.push({ first: index, last: index, names: [DAYS[index] || day], hours: text });
  }
  return groups.map(({ names, hours: text }) => ({
    days: names.length === 7 ? 'Every day' : names.length > 2 ? `${names[0]} to ${names.at(-1)}` : names.join(', '),
    hours: text,
  }));
}

const NOT_READ: Record<UnreadReason, string> = {
  gone: 'The address leads nowhere: the page or the whole site does not exist.',
  server_error: 'Their server answered with an error, so customers may see one too.',
  robots: 'The site asks robots not to read it, so only you can look at it.',
  blocked: 'The site keeps programs out, so only you can look at it.',
  certificate: 'The security certificate is not valid, so a browser warns visitors before the site opens.',
  no_answer: 'The site did not answer. It may work again later.',
};
/** Why no page of the website could be read, or null when it was read. */
export const whyNotRead = (reason?: UnreadReason | null): string | null => (reason ? NOT_READ[reason] || null : null);

const TOOLS: Record<SiteToolKind, string> = {
  text_back: 'texts back missed calls', call_tracking: 'call tracking', field_service: 'job software', lead_marketplace: 'lead marketplace',
  chat: 'website chat', booking: 'online booking', form: 'form service', payments: 'payments',
};
/** The software that their website loads, each with what it does. */
export const siteToolNames = (site?: EnrichmentOutput | null): string[] =>
  (site?.siteTools || []).map((tool) => `${tool.name} (${TOOLS[tool.kind] || humanize(tool.kind).toLowerCase()})`);

/** These sentences repeat what the lead window already shows in its own rows. */
const SHOWN_ELSEWHERE = /^(?:Email on the site|The search description is missing|There is no website|Companies House lists|Tools found on the site|Customers cannot book online|No contact or quote form|The site has no HTTPS|The page is not set up for phone|The footer still says|The site says the business is hiring|Advertising tags found|The business profile lists no website|A website with this name exists)/;

/** The parts of the website score, as shown in its details. */
export const WEBSITE_PARTS: Record<string, string> = {
  performance: 'Speed', mobileUx: 'Phone screens', accessibility: 'Easy to use for everyone', seo: 'Found on Google', contentQuality: 'Text',
  conversionUx: 'Ways to get in touch', trust: 'Trust', modernity: 'Up to date', security: 'Secure', bookingCapability: 'Online booking',
  ecommerceCapability: 'Sells online', technicalHealth: 'Opens without errors',
};

/** Leads that were checked before December 2026 store these findings in technical words. */
const OLD_FINDINGS: Array<[RegExp, string | ((match: RegExpMatchArray) => string)]> = [
  [/^DOM content loaded after (\d+)ms/, (match) => `The page took ${(Number(match[1]) / 1000).toFixed(1)} seconds to load`],
  [/^Missing reliable responsive/, 'The page is not set up for phone screens'],
  [/^Missing meta description/, 'No description for the results on Google'],
  [/^Missing canonical link/, 'No main address is named for Google (canonical link)'],
  [/^Missing LocalBusiness/, 'No business details in a form that Google can read (structured data)'],
  [/^Thin visible content \((\d+) words/, (match) => `Very little text (${match[1]} words)`],
  [/^Missing clear H1/, 'No main heading'],
  [/^Only one page was inspected/, 'We could read only one page'],
  [/^No contact or quote form detected/, 'No contact or quote form'],
  [/^No direct call or WhatsApp/, 'No phone number or WhatsApp link to tap'],
  [/^No testimonials/, 'No customer reviews on the site'],
  [/^No credentials/, 'No license or certificate is shown'],
  [/^Outdated copyright year (\d+)/, (match) => `The footer still says ${match[1]}`],
  [/^Legacy hosting/, 'Very old hosting'],
  [/^HTTPS certificate validation/, 'The security certificate is not valid'],
  [/^Site is HTTP-only/, 'The connection is not secure (no HTTPS)'],
  [/^No online booking, scheduling/, 'No online booking'],
  [/^No e-commerce/, 'Nothing is sold online'],
  [/^Website is unreachable/, 'The website does not open'],
  [/^HTTP status (\w+)/, (match) => `The page answered with error ${match[1]}`],
  [/^(\d+) image\(s\) lack/, (match) => `Pictures without a description for blind visitors: ${match[1]}`],
  [/^(\d+) form control\(s\)/, (match) => `Form fields without a name: ${match[1]}`],
  [/^Heading hierarchy/, 'The headings are not in order'],
  [/^No semantic layout/, 'The parts of the page are not marked for screen readers'],
];
/** One finding of the website check in plain words. */
export function findingInWords(finding: string): string {
  for (const [old, words] of OLD_FINDINGS) {
    const match = finding.match(old);
    if (match) return typeof words === 'string' ? words : words(match);
  }
  return finding;
}

/** The window shows these in rows of their own, or they say nothing about the business. */
const OWN_ROW = /^(?:No contact or quote form|No online booking|The page is not set up for phone|The footer still says|The security certificate|The connection is not secure|Nothing is sold online|We could read only one page|The website does not open)/;
/** What is weak about the website, without what has a row of its own. What only a developer cares about stays in the score details. */
export function weakPoints(site?: EnrichmentOutput | null): string[] {
  if (!site?.hasWebsite || site.unreadReason) return [];
  const notes = (site.signals || []).filter((note) => !SHOWN_ELSEWHERE.test(note));
  const findings = Object.entries(site.websiteAudit?.dimensions || {})
    .filter(([part, result]) => part !== 'accessibility' && result.status === 'observed')
    .flatMap(([, result]) => (result.deficiencies || []).map(findingInWords))
    .filter((finding) => !OWN_ROW.test(finding));
  return [...new Set([...notes, ...findings])];
}

/** What the website shows about the software and the paperwork of the business. */
export function softwareFacts(site?: EnrichmentOutput | null): Array<{ name: string; words: string; url: string | null }> {
  const clues = site?.softwareClues;
  const app = site?.ownApp;
  const forms = clues?.paperForms || [];
  const inStore = Boolean(clues?.appStoreIds.length || clues?.playStoreIds.length);
  const facts: Array<{ name: string; words: string | false | null | undefined; url?: string | null }> = [
    { name: 'App', url: app?.url || (clues?.playStoreIds[0] ? `https://play.google.com/store/apps/details?id=${clues.playStoreIds[0]}` : null), words: app ? [
      app.name,
      app.rating && app.ratingCount ? `${starRating(app.rating)} from ${app.ratingCount} ratings` : 'no ratings yet',
      app.updatedAt && `last update ${new Date(app.updatedAt).toLocaleDateString()}`,
      !app.publishedByThem && `published by ${app.publisher || 'another company'}, not by them`,
    ].filter(Boolean).join(', ') : inStore && 'The website links to one, but we could not read about it' },
    { name: 'Customer login', words: clues?.portal && 'At their own address', url: clues?.portal },
    { name: 'Paper forms', words: forms.length > 0 && forms.slice(0, 3).map((form) => form.label).join(', '), url: forms[0]?.url },
    { name: 'Google Form', words: clues?.googleForm && (clues.googleForm.label || 'Yes'), url: clues?.googleForm?.url },
    { name: 'Looks for', words: clues?.officeJob },
    { name: 'WordPress', words: clues?.wordpress && `Version ${clues.wordpress}` },
  ];
  return facts.filter((fact): fact is { name: string; words: string; url?: string | null } => Boolean(fact.words)).map((fact) => ({ ...fact, url: fact.url || null }));
}

/** How the owner treats bad reviews, counted over the reviews that we read. */
export function ownerReplies(reviews?: ReviewIntelligence | null): string | null {
  const bad = reviews?.negativeReviewCount || 0;
  if (!bad) return null;
  const answered = bad - (reviews!.unansweredNegativeReviewCount ?? bad);
  if (bad === 1) return `We read 1 bad review, and the owner ${answered ? 'answered it' : 'did not answer it'}.`;
  return `We read ${bad} bad reviews, and the owner answered ${answered === 0 ? 'none' : answered === bad ? 'all' : answered} of them.`;
}

/** What the lead window cannot show, each with the reason, in place of empty boxes. */
export function notKnown(lead: LeadRecord): string[] {
  const { raw, enrichment: site } = lead;
  if (!site) return ['The app has not read the website of this business yet, so most details are missing. They come when it works on this lead.'];
  const read = site.reviewIntelligence?.analyzedReviewCount || 0;
  return [
    !raw.decisionMakerResearch && !site.ownerName && 'The name of the owner: neither the website nor a signed reply to a review gives one.',
    !site.detectedEmail && !raw.email && 'An email address: none is published, or no guess could be confirmed.',
    !raw.phone && 'A phone number: Google lists none.',
    !read && ((raw.rating || 0) >= 4.95 && (raw.userRatingsTotal || 0) < 60
      ? 'What customers complain about: with this rating there can be no bad review, so none were read.'
      : 'What customers complain about: no review was read. That needs an Apify or SerpAPI key, and the app reads them only for leads that it works on.'),
    !raw.openingHours?.length && 'Opening hours: Google gave none.',
    !raw.rating && 'A Google rating: there is none.',
    site.pageSpeed === undefined && site.hasWebsite && !site.unreadReason && 'The Google speed test: it did not run for this website.',
  ].filter((line): line is string => Boolean(line));
}

const SOCIAL = [['facebook.com', 'facebook'], ['instagram.com', 'instagram'], ['linkedin.com', 'linkedin'], ['tiktok.com', 'tiktok'], ['youtube.com', 'youtube'], ['twitter.com', 'x'], ['x.com', 'x']] as const;

/** Every social page of the business, once. */
export function socialPages(lead: LeadRecord): Array<{ platform: string; url: string }> {
  const { raw } = lead;
  const urls = [
    ...(raw.socialLinks || []).map((link) => link.url),
    ...(lead.enrichment?.detectedSocialUrls || []),
    ...[raw.socialProfile, ...(raw.socialProfiles || [])].map((profile) => profile?.canonicalUrl || profile?.profileUrl),
  ].filter((url): url is string => /^https?:\/\//i.test(url || ''));
  const pages = new Map<string, { platform: string; url: string }>();
  for (const url of urls) {
    let host = '';
    let key = '';
    try { const parsed = new URL(url); host = parsed.hostname.toLowerCase(); key = `${host.replace(/^(?:www|m|web)\./, '')}${parsed.pathname.replace(/\/+$/, '').toLowerCase()}`; } catch { continue; }
    const platform = SOCIAL.find(([domain]) => host === domain || host.endsWith(`.${domain}`))?.[1];
    if (!pages.has(key)) pages.set(key, { platform: platform ? channelLabel(platform === 'x' ? 'X' : platform) : host.replace(/^www\./, ''), url });
  }
  return [...pages.values()];
}

const SIGNAL_SOURCES: Record<HarvestedSignal['source'], string> = {
  local_html: 'Their website', psi_api: 'Google speed test', places_api: 'Google Maps', apify_maps: 'Google Maps', google_search: 'Google search', app_store: 'App Store',
  operator: 'The page you sent them', temporal_change: 'Compared with the last check',
};
const FROM_REVIEWS = new Set([
  'customer_reported_unreachable', 'unanswered_negative_reviews', 'directional_review_pain', 'rating_below_threshold', 'high_review_volume',
  'booking_complaint', 'website_complaint', 'office_mistakes', 'customers_ask_for_app', 'app_faults',
]);
/** Where a signal comes from, in the words of the user and not of the code. */
export const signalSource = (signal: Pick<HarvestedSignal, 'type' | 'source'>): string =>
  FROM_REVIEWS.has(signal.type) && signal.source === 'apify_maps' ? 'Google reviews' : SIGNAL_SOURCES[signal.source] || humanize(signal.source);

const FACT_NAMES: Record<string, string> = {
  official_website: 'Website', website_existence: 'Does the website open?', website_quality: 'Website in one word', website_audit_score: 'Website score',
  website_crawl_coverage: 'Pages that we read', business_name: 'Business name', business_address: 'Address', phone_number: 'Phone', email_address: 'Email',
  business_category: 'Trade', commercial_eligibility: 'Fits the search rules', review_intelligence: 'Complaints in reviews', registered_company: 'Company register',
  decision_maker: 'Owner', booking_capability: 'Online booking', ssl_status: 'Secure connection', mobile_optimization: 'Phone screens',
  detected_social_platforms: 'Social pages', marketing_instrumentation: 'Advertising', hiring_signal: 'Hiring', contact_form: 'Contact form', whatsapp_link: 'WhatsApp',
};
const FACT_WORDS: Record<string, Record<string, string>> = {
  website_existence: {
    exists: 'Yes', none: 'There is no website', free_subdomain: 'Yes, at a free website-builder address', legacy_hosting: 'Yes, on very old hosting',
    inaccessible: 'No', suspicious_domain: 'No, the address is for sale or parked', js_rendered_uncertain: 'Not known, we could not read it',
  },
  booking_capability: { detected: 'Found', not_detected: 'Not found on the pages that we read' },
  ssl_status: { https: 'Yes', https_invalid_certificate: 'No, the certificate is not valid', http_only: 'No', none: 'No', unknown: 'Not known' },
  mobile_optimization: { responsive: 'The site fits phone screens', not_detected: 'The site is not set up for phone screens', uncertain: 'Not known' },
  commercial_eligibility: { eligible: 'Yes', excluded: 'No', needs_review: 'Not sure' },
};
const YES_NO_FACTS = new Set(['marketing_instrumentation', 'hiring_signal']);

/** One stored fact as a name and a value that a person can read. */
export function factInWords(claim: { predicate: string; value: unknown; observation?: string | null }): { name: string; text: string } {
  const { predicate, value, observation } = claim;
  const name = FACT_NAMES[predicate] || humanize(predicate.replace(/^signal_/, ''));
  if (predicate.startsWith('signal_') || YES_NO_FACTS.has(predicate)) return { name, text: observation || formatValue(value) };
  if (predicate === 'website_quality') return { name, text: websiteLabel(String(value)) };
  if (predicate === 'website_audit_score') return { name, text: `${formatValue(value)} of 100` };
  if (predicate === 'website_crawl_coverage') {
    const crawl = (value || {}) as { pagesInspected?: number; pageTypes?: string[] };
    return { name, text: `${crawl.pagesInspected ?? 0}${crawl.pageTypes?.length ? ` (${crawl.pageTypes.join(', ')})` : ''}` };
  }
  if (predicate === 'review_intelligence' && Array.isArray(value)) {
    return { name, text: value.map((theme) => `${humanize(theme?.theme)}: ${theme?.count} ${theme?.count === 1 ? 'review' : 'reviews'}`).join('. ') };
  }
  const words = typeof value === 'string' ? FACT_WORDS[predicate]?.[value] : undefined;
  if (words) return { name, text: words };
  if (value && typeof value === 'object' && !Array.isArray(value)) return { name, text: observation || formatValue(value) };
  return { name, text: formatValue(value) };
}

const SOURCE_NAMES: Record<string, string> = {
  google_maps: 'Google Maps', apify_google_maps: 'Google Maps', serpapi: 'Google Maps', openstreetmap: 'OpenStreetMap', osm: 'OpenStreetMap', directory: 'Google Maps', website: 'Their website', search: 'A web search', operator: 'Added by you',
};
/** Where a business was found, in plain words. */
export const sourceName = (kind?: string | null): string => (kind ? SOURCE_NAMES[kind] || humanize(kind) : '');
