import type { SiteTool, SiteToolKind, SoftwareClues } from '../../../src/types';
import { FIRST_NAMES } from '../../../lib/leadEngine/firstNames';

/**
 * Facts read straight from a website's HTML. No network calls and no guesses:
 * every function returns only what the page itself shows.
 *
 * Booking, forms, chat, advertising and "is this business already covered?"
 * all read the same tool list, so two parts of the app cannot disagree.
 */

/** kind, display name, hosts or paths. */
const TOOLS: Array<[SiteToolKind, string, string[]]> = [
  // Already answers missed calls or website enquiries by text message.
  ['text_back', 'Podium', ['podium.com']],
  ['text_back', 'Birdeye', ['birdeye.com']],
  ['text_back', 'Weave', ['getweave.com']],
  ['text_back', 'Thryv', ['thryv.com']],
  ['text_back', 'vcita', ['vcita.com']],
  ['text_back', 'Broadly', ['broadly.com']],
  ['text_back', 'Hatch', ['usehatchapp.com']],
  ['text_back', 'Kenect', ['kenect.com']],
  ['text_back', 'Smith.ai', ['smith.ai']],
  ['text_back', 'GoHighLevel', ['leadconnectorhq.com', 'msgsndr.com']],
  ['text_back', 'Swell', ['swellcx.com']],
  ['text_back', 'Signpost', ['signpost.com']],
  ['text_back', 'Emitrr', ['emitrr.com']],
  ['text_back', 'Numa', ['numa.com']],

  // Pays to measure which advert makes the phone ring.
  ['call_tracking', 'CallRail', ['callrail.com']],
  ['call_tracking', 'CallTrackingMetrics', ['tctm.co', 'calltrackingmetrics.com']],
  ['call_tracking', 'WhatConverts', ['iconnode.com', 'whatconverts.com']],
  ['call_tracking', 'Invoca', ['invocacdn.com']],
  ['call_tracking', 'Infinity', ['infinity-tracking.net', 'infinity-tracking.com']],
  ['call_tracking', 'ResponseTap', ['responsetap.com']],
  ['call_tracking', 'Ruler Analytics', ['ruleranalytics.com']],

  // Pays a monthly fee for software that runs the jobs.
  ['field_service', 'ServiceTitan', ['servicetitan.com', 'scheduleengine.net']],
  ['field_service', 'Housecall Pro', ['housecallpro.com']],
  ['field_service', 'Jobber', ['getjobber.com', 'd3ey4dbjkt2f6s.cloudfront.net']],
  ['field_service', 'Workiz', ['workiz.com']],
  ['field_service', 'FieldEdge', ['fieldedge.com']],
  ['field_service', 'ServiceM8', ['servicem8.com']],
  ['field_service', 'Commusoft', ['commusoft.co.uk']],

  // Pays a directory for customers.
  ['lead_marketplace', 'Checkatrade', ['checkatrade.com']],
  ['lead_marketplace', 'TrustATrader', ['trustatrader.com']],
  ['lead_marketplace', 'MyBuilder', ['mybuilder.com']],
  ['lead_marketplace', 'Rated People', ['ratedpeople.com']],
  ['lead_marketplace', 'Bark', ['bark.com']],
  ['lead_marketplace', 'Thumbtack', ['thumbtack.com']],
  ['lead_marketplace', 'Angi', ['angi.com', 'angieslist.com']],
  ['lead_marketplace', 'HomeAdvisor', ['homeadvisor.com']],
  ['lead_marketplace', 'Houzz', ['houzz.com', 'houzz.co.uk']],

  // Live chat. Someone still has to answer it.
  ['chat', 'tawk.to', ['tawk.to']],
  ['chat', 'Tidio', ['tidio.co']],
  ['chat', 'Intercom', ['intercom.io', 'intercomcdn.com']],
  ['chat', 'Drift', ['driftt.com']],
  ['chat', 'LiveChat', ['livechatinc.com']],
  ['chat', 'Crisp', ['crisp.chat']],
  ['chat', 'Zendesk', ['zdassets.com', 'zopim.com']],
  ['chat', 'Olark', ['olark.com']],
  ['chat', 'JivoChat', ['jivosite.com']],
  ['chat', 'HubSpot chat', ['usemessages.com']],
  ['chat', 'Smartsupp', ['smartsuppchat.com']],
  ['chat', 'Ngage', ['ngageics.com']],
  ['chat', 'ApexChat', ['apex.live', 'apexchat.com', 'blazeo.com']],

  // Customers can book without phoning.
  ['booking', 'Calendly', ['calendly.com']],
  ['booking', 'Acuity Scheduling', ['acuityscheduling.com', 'as.me']],
  ['booking', 'Square Appointments', ['squareup.com/appointments', 'book.squareup.com', 'app.squareup.com/appointments']],
  ['booking', 'Google Calendar', ['calendar.google.com/calendar/appointments', 'calendar.google.com/calendar/u/0/appointments', 'calendar.app.google']],
  ['booking', 'Housecall Pro', ['book.housecallpro.com', 'online-booking.housecallpro.com']],
  ['booking', 'ServiceTitan', ['scheduleengine.net']],
  ['booking', 'Booksy', ['booksy.com']],
  ['booking', 'Fresha', ['fresha.com']],
  ['booking', 'Vagaro', ['vagaro.com']],
  ['booking', 'Mindbody', ['mindbodyonline.com']],
  ['booking', 'Setmore', ['setmore.com']],
  ['booking', 'SimplyBook', ['simplybook.me', 'simplybook.it', 'simplybook.asia']],
  ['booking', 'Schedulista', ['schedulista.com']],
  ['booking', 'Schedulicity', ['schedulicity.com']],
  ['booking', 'StyleSeat', ['styleseat.com']],
  ['booking', 'GlossGenius', ['glossgenius.com']],
  ['booking', 'Boulevard', ['joinblvd.com', 'blvd.co']],
  ['booking', 'Zenoti', ['zenoti.com']],
  ['booking', 'Phorest', ['phorest.com']],
  ['booking', 'Treatwell', ['treatwell.co.uk', 'treatwell.com']],
  ['booking', 'Timely', ['gettimely.com']],
  ['booking', 'Zocdoc', ['zocdoc.com']],
  ['booking', 'Jane', ['janeapp.com', 'janeapp.co.uk', 'jane.app']],
  ['booking', 'Cliniko', ['cliniko.com']],
  ['booking', 'NexHealth', ['nexhealth.com']],
  ['booking', 'LocalMed', ['localmed.com']],
  ['booking', 'Dentally', ['dentally.co', 'dentally.me']],
  ['booking', 'Doctolib', ['doctolib.com', 'doctolib.fr', 'doctolib.de']],
  ['booking', 'Vetstoria', ['vetstoria.com']],
  ['booking', 'PetDesk', ['petdesk.com']],
  ['booking', 'OpenTable', ['opentable.com', 'opentable.co.uk']],
  ['booking', 'Resy', ['resy.com']],
  ['booking', 'SevenRooms', ['sevenrooms.com']],
  ['booking', 'Tock', ['exploretock.com']],
  ['booking', 'Quandoo', ['quandoo.co.uk', 'quandoo.com']],
  ['booking', 'ResDiary', ['resdiary.com']],
  ['booking', 'DesignMyNight', ['designmynight.com']],
  ['booking', 'WordPress booking plugin', ['wp-content/plugins/ameliabooking', 'wp-content/plugins/bookly-responsive-appointment-booking-tool', 'wp-content/plugins/simply-schedule-appointments', 'wp-content/plugins/latepoint']],

  // The site has an enquiry form, even when it is drawn by a script.
  ['form', 'Typeform', ['typeform.com']],
  ['form', 'Jotform', ['jotform.com', 'jotform.co']],
  ['form', 'Google Forms', ['docs.google.com/forms', 'forms.gle']],
  ['form', 'Wufoo', ['wufoo.com']],
  ['form', 'Formstack', ['formstack.com']],
  ['form', 'Cognito Forms', ['cognitoforms.com']],
  ['form', 'HubSpot forms', ['hsforms.com', 'hsforms.net']],
  ['form', 'Paperform', ['paperform.co']],
  ['form', 'Formspree', ['formspree.io']],
  ['form', 'Tally', ['tally.so']],
  ['form', 'Jobber request form', ['clienthub.getjobber.com', 'd3ey4dbjkt2f6s.cloudfront.net']],
  ['form', 'GoHighLevel form', ['link.msgsndr.com/js/form_embed.js', 'api.leadconnectorhq.com/widget/form']],
  ['form', 'WordPress form', ['wp-content/plugins/contact-form-7', 'wp-content/plugins/gravityforms', 'wp-content/plugins/wpforms', 'wp-content/plugins/wpforms-lite', 'wp-content/plugins/ninja-forms', 'wp-content/plugins/fluentform']],

  // Takes money online.
  ['payments', 'Shopify', ['cdn.shopify.com', 'myshopify.com']],
  ['payments', 'WooCommerce', ['wp-content/plugins/woocommerce']],
  ['payments', 'Stripe', ['js.stripe.com', 'checkout.stripe.com', 'buy.stripe.com']],
];

const escapeRegex = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Matches a host only inside a URL (after "/" or "."), never as a word in a sentence. */
const TOOL_PATTERNS = TOOLS.map(([kind, name, hosts]) => ({
  kind,
  name,
  pattern: new RegExp(`[/.](?:${hosts.map(escapeRegex).join('|')})(?![a-z0-9-])`, 'i'),
}));

/** Text-back and similar tools first, forms and payments last. */
export function detectSiteTools(html: string, requestedUrls: string[] = []): SiteTool[] {
  const source = `${html}\n${requestedUrls.join('\n')}`;
  const found: SiteTool[] = [];
  for (const { kind, name, pattern } of TOOL_PATTERNS) {
    if (kind === 'form') continue;
    if (pattern.test(source)) found.push({ name, kind });
  }
  return found;
}

/** The tool of one of these kinds that an address belongs to, if we know it. */
export function toolBehind<K extends SiteToolKind>(url: string, kinds: readonly K[]): { name: string; kind: K } | null {
  const hit = TOOL_PATTERNS.find((tool) => (kinds as readonly SiteToolKind[]).includes(tool.kind) && tool.pattern.test(url));
  return hit ? { name: hit.name, kind: hit.kind as K } : null;
}

export function hasKnownFormTool(html: string, requestedUrls: string[] = []): boolean {
  const source = `${html}\n${requestedUrls.join('\n')}`;
  return TOOL_PATTERNS.some((tool) => tool.kind === 'form' && tool.pattern.test(source));
}

// ---- Booking ----------------------------------------------------------------

const BOOKING_TEXT = new RegExp([
  "(?<!\\b(?:e-|guest |our |the |my |audio |price |look |cook |face ))\\bbook\\b(?! (?:club|shop|store|review|reviews|value|list)\\b)",
  '\\bbookings?\\b(?!\\.com)',
  '\\breserve\\b(?! fund)',
  '\\breservations?\\b',
  '\\b(?:schedule|make|request|set up|get|arrange)\\b(?: \\w+){0,3} (?:appointment|visit|consultation|consult|service|estimate|inspection|call)\\b',
  '\\bschedule (?:now|online|today|here)\\b',
  '(?<!\\bby )\\bappointments?\\b',
].join('|'), 'i');

const BOOKING_WORDS = new Set([
  'book', 'booking', 'bookings', 'booknow', 'bookonline', 'appointment', 'appointments',
  'reserve', 'reservation', 'reservations', 'schedule', 'scheduling', 'scheduler', 'schedulenow', 'scheduleonline',
]);
const NOT_A_BOOKING_PATH = /\/(?:blog|news|article|articles|post|posts|tag|category|product|products|shop|store|wp-content|class-schedule|event-schedule)(?:\/|$)/i;
const NOT_A_BOOKING_HOST = /(?:^|\.)(?:facebook|instagram|linkedin|twitter|x|tiktok|youtube|pinterest|yelp|google|amazon|apple)\.[a-z.]{2,6}$/i;
const STATIC_FILE = /\.(?:js|css|png|jpe?g|gif|svg|webp|ico|woff2?|ttf|json|xml|pdf)(?:$|\?)/i;

/** Page address without tel:, mailto:, script links and same-page anchors. */
export function absolutePageUrl(href: string, baseUrl: string): string | null {
  const raw = href.trim();
  if (!raw || raw.startsWith('#')) return null;
  try {
    const base = new URL(baseUrl);
    const url = new URL(raw, base);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
    if (url.hash && url.origin === base.origin && url.pathname === base.pathname) return null;
    return url.toString();
  } catch {
    return null;
  }
}

function textOf(html: string): string {
  return html.replace(/<[^>]+>/g, ' ').replace(/&nbsp;/gi, ' ').replace(/&amp;/gi, '&').replace(/\s+/g, ' ').trim();
}

function isBookingPath(url: URL): boolean {
  if (NOT_A_BOOKING_PATH.test(url.pathname)) return false;
  const lastSegment = url.pathname.split('/').filter(Boolean).pop() || '';
  if (lastSegment.split(/[-_]/).length > 5) return false; // a long slug is an article title
  return url.pathname.toLowerCase().split(/[^a-z]+/).some((word) => BOOKING_WORDS.has(word));
}

/** Pages where a customer can book, as absolute addresses. */
export function findBookingLinks(html: string, baseUrl: string): string[] {
  const links = new Set<string>();
  const consider = (href: string, label: string) => {
    const address = absolutePageUrl(href, baseUrl);
    if (!address || STATIC_FILE.test(address)) return;
    const url = new URL(address);
    const knownTool = toolBehind(address, ['booking']) !== null;
    if (knownTool || (!NOT_A_BOOKING_HOST.test(url.hostname) && (isBookingPath(url) || BOOKING_TEXT.test(label)))) links.add(address);
  };
  for (const match of html.matchAll(/<a\b[^>]*?\bhref=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi)) consider(match[1], textOf(match[2]));
  for (const match of html.matchAll(/(?:<iframe\b[^>]*?\bsrc|\bdata-url)=["']([^"']+)["']/gi)) consider(match[1], '');
  return [...links];
}

/** A button or link that says "book", even when a script opens the calendar. A phone link is not a booking. */
export function hasBookingButton(html: string): boolean {
  for (const match of html.matchAll(/<(a|button)\b([^>]*)>([\s\S]*?)<\/\1>/gi)) {
    if (/\bhref=["']\s*(?:tel|sms|mailto):/i.test(match[2])) continue;
    const label = textOf(match[3]);
    if (label.length <= 60 && BOOKING_TEXT.test(label) && !/\bcall\b.*\bto (?:book|schedule)\b/i.test(label)) return true;
  }
  return false;
}

// ---- Advertising --------------------------------------------------------------

export interface AdTags {
  googleAds: boolean;
  metaPixel: boolean;
  tiktokPixel: boolean;
}

/** Advertising tags on the page. Analytics alone is not advertising. */
export function readAdTags(html: string, requestedUrls: string[] = []): AdTags & { tagManagerIds: string[] } {
  const source = `${html}\n${requestedUrls.join('\n')}`;
  return {
    googleAds: /["'=/]AW-\d{6,}/.test(source) || /googleadservices\.com\/pagead\/conversion|google_conversion_id\s*=|googleads\.g\.doubleclick\.net\/pagead/i.test(source),
    metaPixel: /connect\.facebook\.net\/[^"'\s]*fbevents\.js|fbq\(\s*["']init["']|facebook\.com\/tr\/?\?/i.test(source),
    tiktokPixel: /analytics\.tiktok\.com|ttq\.load\(/i.test(source),
    tagManagerIds: [...new Set(source.match(/\bGTM-[A-Z0-9]{4,10}\b/g) || [])],
  };
}

/** Advertising tags inside a published Google Tag Manager container. */
export function readTagManagerContainer(script: string): AdTags {
  return {
    googleAds: /"__(?:awct|sp)"/.test(script) || /"AW-\d{6,}/.test(script),
    metaPixel: /fbevents\.js|fbq\(/.test(script),
    tiktokPixel: /analytics\.tiktok\.com|ttq\.load/.test(script),
  };
}

// ---- What the site promises ----------------------------------------------------

const EMERGENCY = /\baround the clock\b|\b(?:emergency|same[- ]day emergency) (?:service|services|repair|repairs|call|calls|call[- ]?outs?|plumb\w*|electric\w*|locksmith\w*|response|appointments?|dentist|vet)\b/i;
/** "Book online 24/7" is about a page, not about people. */
const ANY_HOUR = /(?<!\b(?:online|booking|portal)\s+)\b24\s*\/\s*7\b(?!\s+(?:online|booking|access|portal))/i;
/** "Open 24 hours", but not "we answer within 24 hours" or "24 hours' notice". */
const ALL_DAY = /(?<!\b(?:within|in|under|than|after|every|next|first|last|least|about|around|for|to|approximately)\s+(?:the\s+)?)\b24[- ]?(?:hours?|hrs?)\b(?!['\u2019]?\s*(?:notice|before|in advance|of|prior|after|turn[- ]?around|response|cancell?ation|delivery))/i;

/** The site tells customers they can call at any hour. */
export function promisesEmergencyService(text: string): boolean {
  return EMERGENCY.test(text) || ANY_HOUR.test(text) || ALL_DAY.test(text);
}

/** The site itself says that the business is looking for staff. */
export function isHiring(text: string): boolean {
  return /\bwe(?:['’]| a)re (?:currently |always |now )?(?:hiring|recruiting)\b|\bnow hiring\b|\bjoin our team\b|\b(?:open positions|job openings|current (?:vacancies|openings))\b/i.test(text);
}

// ---- Work by hand, and the software of the business -------------------------------

/** A form that a customer fills in to join, book or order. */
const PAPER_FORM = /\b(?:registration|enrol(?:l)?ment|admissions?|intake|consent|booking|order|membership|referral|permission|sign-?up|request|medical history|health history|new (?:patient|client|student|customer|member)|patient|client|student|rental)\b[\w '&-]*\b(?:forms?|application|packet|paperwork|questionnaire|agreement)\b|\bwaivers?\b/i;
/** Not something that a customer fills in for the business. */
const OTHER_PAPER = /\b(?:employment|employee|job|career|volunteer|tax|w-?9|privacy|hipaa|notice|polic(?:y|ies)|sample|brochure|instructions?)\b/i;
const FORM_BACK = /\b(?:e-?mail|fax|mail|bring|return|drop off|send)\b[^.!?\n]{0,40}\b(?:completed|filled[- ]?(?:in|out)|signed|printed)\b[^.!?\n]{0,25}\b(?:forms?|paperwork|application|packet)\b|\b(?:download|print)\b[^.!?\n]{0,40}\b(?:forms?|paperwork|application|packet)\b[^.!?\n]{0,60}\b(?:bring|e-?mail|fax|return|drop)\b[^.!?\n]{0,30}/i;
const OFFICE_JOB = /\b(?:hiring|recruiting|looking for|seeking|vacanc(?:y|ies)|position)\b[^.!?\n]{0,60}?\b(receptionist|dispatcher|office (?:manager|assistant|administrator)|administrative assistant|admin assistant|administrator|data entry clerk|front[- ]desk (?:assistant|coordinator|agent)|scheduler|call handler|customer service (?:representative|advisor|agent))\b/i;
const CUSTOMER_LOGIN = /\b(?:student|parent|client|customer|patient|member|tenant|owner|resident)s?'?\s+(?:portal|log-?\s?in|area|account|zone|dashboard)\b/i;

/** "student-registration-2026.pdf" becomes "Student registration". */
function readableFileName(url: string): string {
  const file = new URL(url).pathname.split('/').pop() || '';
  let name = file;
  try { name = decodeURIComponent(file); } catch { /* keep it as it is */ }
  const words = name.replace(/\.\w+$/, '').replace(/[-_+.]+/g, ' ').replace(/\b\d+\b/g, ' ').replace(/\s+/g, ' ').trim();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/** What the pages show about the work in the office, the customer login and the apps of the business. */
export function readSoftwareClues(pages: Array<{ url: string; html: string }>, text: string): SoftwareClues {
  const paperForms = new Map<string, string>();
  let googleForm: SoftwareClues['googleForm'] = null;
  let portal: string | null = null;
  for (const page of pages) {
    const host = new URL(page.url).hostname.replace(/^www\./, '');
    const embedded = [...page.html.matchAll(/<iframe\b[^>]*?\bsrc=["']([^"']+)["']/gi)].map((match) => [match[1], ''] as const);
    const linked = [...page.html.matchAll(/<a\b[^>]*?\bhref=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi)].map((match) => [match[1], textOf(match[2])] as const);
    for (const [href, label] of [...linked, ...embedded]) {
      const url = absolutePageUrl(href.replace(/&amp;/g, '&'), page.url);
      if (!url) continue;
      if (/\.(?:pdf|docx?)(?:$|[?#])/i.test(url)) {
        const said = label.replace(/\s*[([]?\s*\b(?:pdf|docx?)\b\s*[)\]]?/gi, '').replace(/^(?:download|print|click here for)\s+(?:our |the |a )?/i, '').trim();
        const name = [said, readableFileName(url)].find((words) => PAPER_FORM.test(words));
        if (name && name.length <= 60 && !OTHER_PAPER.test(`${label} ${url}`)) paperForms.set(url, name);
      } else if (/^https:\/\/(?:docs\.google\.com\/forms|forms\.gle)\//i.test(url)) {
        googleForm ||= { label: label && label.length <= 60 ? label : null, url };
      } else {
        const target = new URL(url);
        const own = target.hostname.replace(/^www\./, '');
        if ((own === host || own.endsWith(`.${host}`)) && (CUSTOMER_LOGIN.test(label) || /^portal\./i.test(own) || /\/(?:[a-z]+-)?portal(?:\/|$)/i.test(target.pathname))) portal ||= url;
      }
    }
  }
  const html = pages.map((page) => page.html).join('\n');
  const ids = (pattern: RegExp) => [...new Set([...html.matchAll(pattern)].map((match) => match[1]))].slice(0, 3);
  const back = text.match(FORM_BACK)?.[0].replace(/\s+/g, ' ').trim() || null;
  return {
    paperForms: [...paperForms].slice(0, 3).map(([url, label]) => ({ label, url })),
    googleForm,
    formsByEmail: back && !OTHER_PAPER.test(back) ? back : null,
    officeJob: isHiring(text) ? text.match(OFFICE_JOB)?.[1].toLowerCase() || null : null,
    portal,
    appStoreIds: ids(/(?:apps|itunes)\.apple\.com\/[^"'\s<>]*?\/?id(\d{6,12})/gi),
    playStoreIds: ids(/play\.google\.com\/store\/apps\/details\?(?:[^"'\s<>]*?&(?:amp;)?)?id=([\w.]+)/gi),
    wordpress: html.match(/<meta\b[^>]*\bcontent=["']WordPress (\d+\.\d+)/i)?.[1] || null,
  };
}

// ---- Owner ----------------------------------------------------------------------

const NAME_WORD = "[A-Z][A-Za-z'’]+(?:-[A-Z][A-Za-z]+)?";
const PERSON = `(${NAME_WORD}(?: [A-Z]\\.?)? ${NAME_WORD})`;
const ROLE = '(?:(?:Business |Company |Practice |Clinic |business |practice )?(?:Owner|owner|OWNER|Founder|founder|FOUNDER|Co-?[Ff]ounder|co-founder|Proprietor|proprietor|Managing Director|managing director|Director|President))';
const OWNER_PATTERNS = [
  new RegExp(`${PERSON}\\s*(?:[,–—|(:-]|is the|is our)?\\s*(?:the |our )?${ROLE}\\b`, 'g'),
  new RegExp(`${ROLE}\\b(?:\\s*(?:&|and|/)\\s*[A-Za-z]+)?\\s*[,:–—|-]?\\s*${PERSON}`, 'g'),
  new RegExp(`(?:[Ff]ounded|[Oo]wned(?: and operated| & operated)?|[Ss]tarted|[Ee]stablished) (?:in \\d{4} )?by ${PERSON}`, 'g'),
];
const COMMON_WORDS = new Set(['the', 'and', 'inc', 'llc', 'ltd', 'co', 'company', 'service', 'services', 'group']);
const tokens = (value: string) => value.toLowerCase().match(/[a-z0-9]{3,}/g)?.filter((word) => !COMMON_WORDS.has(word)) || [];

function titleCase(name: string): string {
  return name === name.toUpperCase() ? name.toLowerCase().replace(/(^|[ '’-])([a-z])/g, (_all, gap, letter) => gap + letter.toUpperCase()) : name;
}

/**
 * The owner's name, only when the page says who the owner is. Names from a
 * customer testimonial ("Ann Lee, owner of Lee Diner") are skipped when the
 * business name is known and does not match.
 */
export function findOwnerName(text: string, businessName?: string | null): string | null {
  const own = new Set(tokens(businessName || ''));
  for (const pattern of OWNER_PATTERNS) {
    for (const match of text.matchAll(pattern)) {
      const person = match[1];
      if (!FIRST_NAMES.has(person.split(' ')[0].toLowerCase())) continue;
      const after = text.slice(match.index! + match[0].length, match.index! + match[0].length + 60);
      const otherBusiness = after.match(/^\s*(?:,|-|–|of|at)\s+(?:the )?([A-Z][\w&'’]*(?: [A-Z&][\w&'’]*){0,4})/)?.[1];
      if (otherBusiness && own.size && !tokens(otherBusiness).some((word) => own.has(word))) continue;
      return titleCase(person.trim());
    }
  }
  return null;
}

/**
 * The owner's name from the end of a reply to a review: "Thanks again! Mike
 * Alvarez, Owner". The customer who is being thanked is not the owner, so the
 * name must start the signature.
 */
export function findSignedOwner(replies: string[], businessName?: string | null): string | null {
  for (const reply of replies) {
    const parts = reply.split(/[.!?\n]+|\s[-–—~]+\s*|\b(?:regards|sincerely|(?<!the )best|cheers|respectfully),\s*/i).map((text) => text?.trim()).filter(Boolean);
    for (const signature of [parts[parts.length - 1], parts.slice(-2).join(', ')]) {
      const name = signature && findOwnerName(signature, businessName);
      if (name && signature.toLowerCase().startsWith(name.toLowerCase())) return name;
    }
  }
  return null;
}

// ---- The company behind the site -------------------------------------------------

/** The registration number that British companies must print on their website. */
export function findCompanyNumber(text: string): string | null {
  const found = text.match(/(?:\bcompany\b|\bregistered in (?:england|scotland|wales|northern ireland|the uk)\b)[^\d]{0,40}?\b((?:SC|NI|OC|SO)\s?\d{6}|\d{7,8})\b/i)?.[1];
  return found ? found.replace(/\s/g, '').toUpperCase().padStart(8, '0') : null;
}
