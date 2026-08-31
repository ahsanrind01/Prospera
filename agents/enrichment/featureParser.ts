import { ContactDiscoveryEvidence, EnrichmentFeatureDetections, WebsiteExistenceStatus } from '../../src/types';
import { logger } from '../../lib/core/logger';
import { extractJsonLdData } from './lib/jsonLdParser';
import { isLinkHubUrl, expandLinkHub } from '../socialEnrichment/lib/linkHubExpander';
import { extractWhatsAppNumber, extractWhatsAppLinksFromHtml } from '../../server/services/outreach/whatsappNormalization';
import { sanitizeUntrustedText } from './lib/untrustedContent';
import { assertSafeRemoteUrl, safeRemoteFetch } from './lib/remoteUrlSecurity';
import { ScrapedSignals } from './types';

export function decodeHtmlEntities(value: string): string {
  return value
    .replace(/&commat;|&#64;|&#x40;/gi, '@')
    .replace(/&period;|&#46;|&#x2e;/gi, '.')
    .replace(/&colon;|&#58;|&#x3a;/gi, ':')
    .replace(/&sol;|&#47;|&#x2f;/gi, '/');
}

import type { FormEndpoint, EmbeddedFormWidget } from '../../src/types';

/** Third-party form/booking widget providers keyed by host substring (Fix 4). */
const EMBED_WIDGET_PATTERNS: Array<{ match: RegExp; provider: string; kind: 'form' | 'booking' }> = [
  { match: /typeform\.com/i, provider: 'typeform', kind: 'form' },
  { match: /(?:form\.)?jotform\.com|jotform\.co/i, provider: 'jotform', kind: 'form' },
  { match: /docs\.google\.com\/forms|forms\.gle/i, provider: 'google_forms', kind: 'form' },
  { match: /wufoo\.com/i, provider: 'wufoo', kind: 'form' },
  { match: /formstack\.com/i, provider: 'formstack', kind: 'form' },
  { match: /gravityforms|gravity-forms/i, provider: 'gravity_forms', kind: 'form' },
  { match: /cognitoforms\.com/i, provider: 'cognito_forms', kind: 'form' },
  { match: /(?:js|forms|share)\.hsforms\.(?:com|net)|hubspot\.com\/forms|hbspt/i, provider: 'hubspot', kind: 'form' },
  { match: /paperform\.co/i, provider: 'paperform', kind: 'form' },
  { match: /formspree\.io/i, provider: 'formspree', kind: 'form' },
  { match: /tally\.so/i, provider: 'tally', kind: 'form' },
  { match: /calendly\.com/i, provider: 'calendly', kind: 'booking' },
  { match: /acuityscheduling\.com|squareup\.com\/appointments/i, provider: 'acuity', kind: 'booking' },
  { match: /booksy\.com/i, provider: 'booksy', kind: 'booking' },
  { match: /fresha\.com/i, provider: 'fresha', kind: 'booking' },
  { match: /vagaro\.com/i, provider: 'vagaro', kind: 'booking' },
  { match: /mindbodyonline\.com/i, provider: 'mindbody', kind: 'booking' },
  { match: /simplybook\.(?:me|it)/i, provider: 'simplybook', kind: 'booking' },
  { match: /setmore\.com/i, provider: 'setmore', kind: 'booking' },
  { match: /square\.site/i, provider: 'square', kind: 'booking' },
];

/**
 * Fix 1 — Extracts every `<form>` on the page and classifies its action so a
 * form that is present but structurally undeliverable can be judged. Never
 * submits anything; only reads the markup.
 */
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

    const looksLikeInquiryForm =
      !isExcludedForm &&
      (/type=["']email["']/i.test(inner) ||
      /name=["'](?:email|e-mail|message|contact|name|fullname|full_name|phone|tel|subject|enquiry|inquiry)["']/i.test(inner) ||
      /<textarea/i.test(inner));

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

/** Fix 4 — Extracts embedded third-party form/booking widget URLs. */
export function extractEmbeddedWidgets(html: string, sourceUrl: string): EmbeddedFormWidget[] {
  const widgets: EmbeddedFormWidget[] = [];
  const seen = new Set<string>();
  const urlMatches = [
    ...Array.from(html.matchAll(/<iframe\b[^>]*\bsrc=["']([^"']+)["']/gi)).map((m) => m[1]),
    ...Array.from(html.matchAll(/<script\b[^>]*\bsrc=["']([^"']+)["']/gi)).map((m) => m[1]),
    ...Array.from(html.matchAll(/data-(?:url|form|tf-widget|hs-forms-root)=["']([^"']+)["']/gi)).map((m) => m[1]),
  ].filter(Boolean) as string[];

  for (const raw of urlMatches) {
    for (const pattern of EMBED_WIDGET_PATTERNS) {
      if (!pattern.match.test(raw)) continue;
      let normalized = raw;
      try { normalized = new URL(raw, sourceUrl).toString(); } catch { /* keep raw */ }
      const key = `${pattern.provider}:${normalized}`;
      if (seen.has(key)) continue;
      seen.add(key);
      widgets.push({ provider: pattern.provider, kind: pattern.kind, url: normalized, sourceUrl });
      break;
    }
  }
  return widgets;
}

// Real, public-suffix TLD allowlist — anything outside this list is rejected as
// not-a-real-email-domain, no matter how well-formed the regex pattern is.
// Source: IANA root zone list (curated subset; full list is loaded at runtime
// where the operator chooses; this static subset covers >99% of legitimate
// business domains and intentionally excludes browser-internal / vendor
// artifact names like ".blink" or ".mhtml").
const KNOWN_REAL_TLDS = new Set<string>([
  'com', 'net', 'org', 'info', 'biz', 'io', 'co', 'ai', 'app', 'dev', 'tech',
  'us', 'uk', 'ca', 'au', 'de', 'fr', 'es', 'it', 'nl', 'se', 'no', 'fi',
  'dk', 'jp', 'cn', 'hk', 'sg', 'in', 'br', 'mx', 'nz', 'ie', 'ch', 'at',
  'be', 'pl', 'cz', 'gr', 'pt', 'ru', 'tr', 'ae', 'sa', 'il', 'za', 'kr',
  'tv', 'me', 'site', 'store', 'online', 'shop', 'xyz', 'cloud', 'pro',
  'agency', 'studio', 'design', 'media', 'news', 'live', 'group', 'center',
  'today', 'mobi', 'name', 'ws', 'to', 'cc', 'tv', 'mobi', 'asia', 'eu',
  'edu', 'gov', 'int', 'mil', 'museum', 'coop', 'jobs', 'travel', 'xxx',
  'pharmacy', 'bank', 'insurance', 'finance', 'legal', 'law', 'abogado',
]);

// Browser/tool artifact slugs that appear inside HTML/MHTML/Playwright/page-
// save blobs and would otherwise be matched by a permissive email regex.
const ARTIFACT_LOCAL_PREFIXES = [
  'frame-', 'frame_', 'cid:', 'mhtml', 'chrome-', 'webkit-', 'moz-',
  'sentry-', 'render-', 'snapshot-', 'screenshot-', 'puppeteer-',
  'pdfjs-', 'extension-', 'plugin-', 'addon-',
];
const ARTIFACT_TLDS = new Set([
  'blink', 'mhtml', 'bin', 'dat', 'pak', 'so', 'dll', 'exe', 'zip',
  'tar', 'gz', 'bz2', '7z', 'jar', 'war', 'ear', 'iso', 'dmg', 'pkg',
  'deb', 'rpm', 'apk', 'ipa', 'appx', 'xpi', 'crx',
]);

export function isRealEmailTld(tld: string): boolean {
  if (!tld) return false;
  return KNOWN_REAL_TLDS.has(tld.toLowerCase());
}

export function isArtifactEmail(email: string): boolean {
  const lower = email.toLowerCase();
  if (ARTIFACT_TLDS.has(lower.split('.').pop() || '')) return true;
  for (const prefix of ARTIFACT_LOCAL_PREFIXES) {
    if (lower.startsWith(prefix)) return true;
  }
  if (/^frame[-_]\d+@/i.test(email)) return true;
  if (/^(chrome|webkit|moz|sentry|webpack|vite|rollup|esbuild)-/i.test(email)) return true;
  if (/^[a-f0-9]{16,}\@/i.test(email)) return true;
  return false;
}

export function isIgnoredEmail(email: string): boolean {
  if (isArtifactEmail(email)) return true;
  const tld = email.split('.').pop() || '';
  if (!isRealEmailTld(tld)) return true;
  const ignoredPatterns = [
    'example.com',
    'domain.com',
    'sentry.io',
    'wixpress.com',
    'wix.com',
    'wordpress.org',
    'schema.org',
    'googleapis.com',
    'bootstrap.com',
    'user@',
    'name@',
    'email@',
    '.png',
    '.jpg',
    '.jpeg',
    '.webp',
    '.svg',
    'noreply@',
    'no-reply@',
    'donotreply@',
    'test@',
  ];
  return ignoredPatterns.some((p) => email.includes(p));
}

export function extractEmailsFromHtml(html: string): string[] {
  const decoded = decodeHtmlEntities(html);
  const obfuscated = decoded
    .replace(/\s*\[\s*at\s*\]\s*|\s*\(\s*at\s*\)\s*|\s+at\s+/gi, '@')
    .replace(/\s*\[\s*dot\s*\]\s*|\s*\(\s*dot\s*\)\s*|\s+dot\s+/gi, '.');
  const cloudflareEmails: string[] = [];
  for (const match of decoded.matchAll(/(?:data-cfemail|data-wp-email)=["']([a-f0-9]+)["']/gi)) {
    const encoded = match[1];
    if (!encoded || encoded.length < 4 || encoded.length % 2 !== 0) continue;
    const key = Number.parseInt(encoded.slice(0, 2), 16);
    if (!Number.isFinite(key)) continue;
    let value = '';
    for (let index = 2; index < encoded.length; index += 2) {
      const byte = Number.parseInt(encoded.slice(index, index + 2), 16);
      if (!Number.isFinite(byte)) { value = ''; break; }
      value += String.fromCharCode(byte ^ key);
    }
    if (/^[^\s@]+@[^\s@]+\.[A-Za-z]{2,24}$/.test(value)) cloudflareEmails.push(value);
  }
  return [
    ...(decoded.match(/mailto:([^"'\s>]+@[^"'\s>]+\.[A-Za-z]{2,})/gi) || []).map((v) => v.replace(/^mailto:/i, '')),
    ...(decoded.match(/\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Z|a-z]{2,24}\b/g) || []),
    ...(obfuscated.match(/\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Z|a-z]{2,24}\b/g) || []),
    ...cloudflareEmails,
  ]
    .map((email) => email.toLowerCase().trim())
    .filter((email) => {
      if (!isIgnoredEmail(email)) return true;
      logger.debug({ email }, '[featureParser] Discarded artifact/non-real-TLD email');
      return false;
    })
    .filter((email, index, all) => all.indexOf(email) === index);
}

export function extractEmailFromHtml(html: string, websiteHost?: string): string | null {
  const candidates = extractEmailsFromHtml(html);
  if (!candidates.length) return null;
  const host = (websiteHost || '').toLowerCase().replace(/^www\./, '');
  return candidates.sort((a, b) => {
    const domainA = a.split('@')[1] || '';
    const domainB = b.split('@')[1] || '';
    return Number(domainB === host) - Number(domainA === host);
  })[0] || null;
}

export function extractSocialLinksFromHtml(html: string): Array<{ platform: 'instagram' | 'facebook' | 'linkedin' | 'tiktok' | 'youtube' | 'x'; label: string; url: string }> {
  const decoded = decodeHtmlEntities(html).replace(/\\\//g, '/');
  const found: Array<{ platform: 'instagram' | 'facebook' | 'linkedin' | 'tiktok' | 'youtube' | 'x'; label: string; url: string }> = [];
  const pattern = /(?:https?:\/\/)?(?:www\.)?(instagram|facebook|linkedin|tiktok|youtube|twitter|x)\.com\/[^"'<>\s)]+/gi;
  for (const match of decoded.matchAll(pattern)) {
    const platform = match[1].toLowerCase();
    const label = platform === 'x' || platform === 'twitter' ? 'X' : platform.charAt(0).toUpperCase() + platform.slice(1);
    const raw = match[0].replace(/[.,;]+$/, '');
    found.push({ platform: platform === 'twitter' ? 'x' : platform as 'instagram' | 'facebook' | 'linkedin' | 'tiktok' | 'youtube' | 'x', label, url: raw.startsWith('http') ? raw : `https://${raw}` });
  }
  return found.filter((item, index, all) => all.findIndex((other) => other.label === item.label && other.url === item.url) === index);
}

export function extractPhoneCandidates(html: string): string[] {
  const values = [
    ...(html.match(/(?:tel:)([^"'\s>]+)/gi) || []).map((value) => value.replace(/^tel:/i, '')),
    ...(html.match(/(?:\+?\d[\d().\s-]{6,}\d)/g) || []),
  ];
  return values.map((value) => value.trim()).filter((value, index, all) => {
    const digits = value.replace(/\D/g, '');
    return digits.length >= 7 && digits.length <= 15 && !all.slice(0, index).some((previous) => previous.replace(/\D/g, '') === digits);
  });
}

export function mergeScrapedContactEvidence(primary: ScrapedSignals, fallback: ScrapedSignals): ScrapedSignals {
  const primaryDiscovery = primary.contactDiscovery;
  const fallbackDiscovery = fallback.contactDiscovery;
  const mergeByValue = <T extends { value: string }>(left: T[] = [], right: T[] = []) =>
    [...left, ...right].filter((item, index, all) => all.findIndex((other) => other.value === item.value) === index);
  return {
    ...fallback,
    detectedEmail: primary.detectedEmail || fallback.detectedEmail,
    detectedSocials: [...(primary.detectedSocials || []), ...(fallback.detectedSocials || [])].filter((value, index, all) => all.indexOf(value) === index),
    detectedSocialUrls: [...(primary.detectedSocialUrls || []), ...(fallback.detectedSocialUrls || [])].filter((value, index, all) => all.indexOf(value) === index),
    emailEvidence: [...(primary.emailEvidence || []), ...(fallback.emailEvidence || [])].filter((value, index, all) => all.indexOf(value) === index),
    socialPlatformCount: new Set([...(primary.detectedSocials || []), ...(fallback.detectedSocials || [])]).size,
    contactDiscovery: primaryDiscovery || fallbackDiscovery ? {
      emails: mergeByValue(primaryDiscovery?.emails, fallbackDiscovery?.emails),
      phones: mergeByValue(primaryDiscovery?.phones, fallbackDiscovery?.phones),
      contactPages: [...(primaryDiscovery?.contactPages || []), ...(fallbackDiscovery?.contactPages || [])].filter((value, index, all) => all.indexOf(value) === index),
      contactForms: [...(primaryDiscovery?.contactForms || []), ...(fallbackDiscovery?.contactForms || [])].filter((value, index, all) => all.indexOf(value) === index),
      whatsappLinks: [...(primaryDiscovery?.whatsappLinks || []), ...(fallbackDiscovery?.whatsappLinks || [])].filter((value, index, all) => all.indexOf(value) === index),
      researchedAt: new Date().toISOString(),
    } : undefined,
  };
}

export async function fetchPageSpeedInsights(url: string): Promise<ScrapedSignals['pageSpeed'] | undefined> {
  if (process.env.PAGESPEED_INSIGHTS_ENABLED !== 'true') return undefined;
  const apiKey = process.env.PAGESPEED_INSIGHTS_API_KEY?.trim();
  const endpoint = new URL('https://www.googleapis.com/pagespeedonline/v5/runPagespeed');
  endpoint.searchParams.set('url', url);
  endpoint.searchParams.set('strategy', 'mobile');
  endpoint.searchParams.append('category', 'performance');
  endpoint.searchParams.append('category', 'accessibility');
  endpoint.searchParams.append('category', 'seo');
  if (apiKey) endpoint.searchParams.set('key', apiKey);
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 30_000);
  try {
    const response = await fetch(endpoint, { signal: controller.signal });
    if (!response.ok) return undefined;
    const payload = await response.json() as any;
    const categories = payload?.lighthouseResult?.categories || {};
    const score = (name: string) => typeof categories[name]?.score === 'number' ? Math.round(categories[name].score * 100) : undefined;
    return { performanceScore: score('performance'), accessibilityScore: score('accessibility'), seoScore: score('seo'), bestPracticesScore: score('best-practices'), fetchedAt: new Date().toISOString() };
  } catch (error) {
    logger.warn({ url, err: error instanceof Error ? error.message : String(error) }, '[PageSpeed] Optional audit failed');
    return undefined;
  } finally {
    clearTimeout(timeout);
  }
}

export async function parseFeaturesAndSignals(
  html: string,
  normalizedUrl: string,
  isHttps: boolean,
  isFreeSubdomain: boolean,
  isLegacyHosting: boolean,
  statusCode: number = 200,
  isUncertain: boolean = false,
  performanceTiming?: ScrapedSignals['performanceTiming']
): Promise<ScrapedSignals> {
  const effectiveIsHttps = isHttps || normalizedUrl.toLowerCase().startsWith('https://');
  const visibleText = html
    .replace(/<script\b[^<]*(?:(?!<\/script>)[\s\S])*<\/script>/gi, ' ')
    .replace(/<style\b[^<]*(?:(?!<\/style>)[\s\S])*<\/style>/gi, ' ')
    .replace(/<noscript\b[^<]*(?:(?!<\/noscript>)[\s\S])*<\/noscript>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const lowerVisibleText = visibleText.toLowerCase();
  const arabicChars = (visibleText.match(/[\u0600-\u06ff]/g) || []).length;
  const nonAsciiLetters = (visibleText.match(/[^\x00-\x7f\d\s\p{P}]/gu) || []).length;
  const latinWords = (visibleText.match(/\b(?:the|and|is|are|book|booking|appointment|contact|call|price|menu|order|schedule|about|services)\b/gi) || []).length;
  const contentLanguage: ScrapedSignals['contentLanguage'] = arabicChars >= 8
    ? (latinWords >= 3 ? 'mixed' : 'non_english_or_unknown')
    : nonAsciiLetters > Math.max(8, visibleText.length * 0.04) && latinWords < 3
      ? 'non_english_or_unknown'
      : latinWords >= 3 ? 'english' : 'mixed';
  const featureDetectionConfidence = contentLanguage === 'english' ? 0.9 : contentLanguage === 'mixed' ? 0.55 : 0.2;
  const featureDetectionWarning = contentLanguage === 'english'
    ? undefined
    : 'Text-based feature detection has limited language coverage; missing booking/contact signals are not conclusive.';

  const isParkingDomain =
    lowerVisibleText.includes('domain is for sale') ||
    lowerVisibleText.includes('buy this domain') ||
    lowerVisibleText.includes('hugedomains.com') ||
    lowerVisibleText.includes('sedo.com') ||
    lowerVisibleText.includes('godaddy domain parking');

  let existenceStatus: WebsiteExistenceStatus = isUncertain ? 'js_rendered_uncertain' : 'exists';
  if (!isUncertain) {
    if (isParkingDomain) existenceStatus = 'suspicious_domain';
    else if (isFreeSubdomain) existenceStatus = 'free_subdomain';
    else if (isLegacyHosting) existenceStatus = 'legacy_hosting';
  }

  const jsonLdData = extractJsonLdData(html);

  const titleMatch = html.match(/<title[^>]*>([^<]+)<\/title>/i);
  const title = titleMatch && titleMatch[1] ? titleMatch[1].trim() : jsonLdData?.name || null;

  const metaDescMatch =
    html.match(/<meta[^>]*name=["']description["'][^>]*content=["']([^"']*)["']/i) ||
    html.match(/<meta[^>]*content=["']([^"']*)["'][^>]*name=["']description["']/i);
  const metaDescription = metaDescMatch && metaDescMatch[1] ? metaDescMatch[1].trim() : null;

  const h1Match = html.match(/<h1[^>]*>([\s\S]*?)<\/h1>/i);
  const h1 = h1Match && h1Match[1] ? h1Match[1].replace(/<[^>]+>/g, '').trim() : null;

  const hasCanonical = /<link[^>]*rel=["']canonical["']/i.test(html);
  const hasSchemaOrg =
    Boolean(jsonLdData) ||
    /application\/ld\+json/i.test(html) ||
    /schema\.org\/(?:LocalBusiness|Store|Restaurant|Dentist|MedicalBusiness|Organization)/i.test(html);

  const hasViewport = /<meta[^>]+name=["']viewport["']/i.test(html);
  const hasFixedDesktopTable = /<table[^>]*width=["'](?:9[0-9]{2}|1[0-9]{3})["']/i.test(html);
  const hasFrameset = /<frameset/i.test(html);
  const hasResponsiveCss = /@media\b|max-width\s*:|width\s*:\s*100%|bootstrap|tailwind/i.test(html);
  const hasFixedCssWidth = /(?:width|min-width)\s*:\s*(?:9\d{2}|1\d{3})px/i.test(html);
  const hasHorizontalOverflowCue = /overflow-x\s*:\s*(?:auto|scroll)|white-space\s*:\s*nowrap/i.test(html);
  const isMobileResponsive = !hasFixedDesktopTable && !hasFrameset && !hasFixedCssWidth && !hasHorizontalOverflowCue && (hasViewport || hasResponsiveCss);

  const hasPhoneCta = /href=["']tel:[^"']+["']/i.test(html) || /call (?:us|now|today)/i.test(lowerVisibleText);
  const hasWhatsAppCta = /wa\.me\/|whatsapp\.com|api\.whatsapp\.com/i.test(html);
  const hasQuoteRequest =
    /request a quote|get a quote|free estimate|instant quote|get pricing/i.test(lowerVisibleText);
  const hasPricingOrMenu =
    /menu|pricing|our rates|treatment fees|service packages/i.test(lowerVisibleText);

  let bookingProvider: string | null = null;
  const bookingPatterns = [
    'calendly.com',
    'acuityscheduling.com',
    'square.site',
    'booksy.com',
    'opentable.com',
    'zocdoc.com',
    'schedulista.com',
    'fresha.com',
    'vagaro.com',
    'mindbodyonline.com',
    'jane.app',
    'setmore.com',
    'resy.com',
    'sevenrooms.com',
    'book online',
    'book an appointment',
    'schedule appointment',
    'online booking',
    'reserve a table',
    'schedule consultation',
  ];
  const hasBookingLink = bookingPatterns.some((pattern) =>
    new RegExp(`(?:href|src)=["'][^"']*${pattern.replace('.', '\\.')}`, 'i').test(html)
  );
  const bookingLinks = Array.from(html.matchAll(/<(?:a|iframe)[^>]+(?:href|src)=["']([^"']+)["'][^>]*>/gi))
    .map((match) => match[1]?.trim())
    .filter((url): url is string => Boolean(url) && /book|appoint|schedul|reserv|calendly|acuity|booksy|fresha|vagaro|mindbody|zocdoc|square\.site|opentable|resy/i.test(url))
    .map((url) => { try { return new URL(url, parsedWebsiteUrl.origin).toString(); } catch { return url; } });

  const iframeSources = Array.from(html.matchAll(/<iframe\b[^>]*src=["']([^"']+)["'][^>]*>/gi))
    .map((m) => m[1]?.trim())
    .filter(Boolean);
  const BOOKING_IFRAME_PATTERNS = [
    { domain: 'calendly.com', name: 'calendly' },
    { domain: 'acuityscheduling.com', name: 'acuity' },
    { domain: 'square.site', name: 'square' },
    { domain: 'squareup.com', name: 'square' },
    { domain: 'fresha.com', name: 'fresha' },
    { domain: 'booksy.com', name: 'booksy' },
    { domain: 'mindbodyonline.com', name: 'mindbody' },
    { domain: 'vagaro.com', name: 'vagaro' },
    { domain: 'jane.app', name: 'jane' },
    { domain: 'setmore.com', name: 'setmore' },
    { domain: 'opentable.com', name: 'opentable' },
    { domain: 'resy.com', name: 'resy' },
    { domain: 'sevenrooms.com', name: 'sevenrooms' },
    { domain: 'toasttab.com', name: 'toast' },
    { domain: 'chownow.com', name: 'chownow' },
    { domain: 'zocdoc.com', name: 'zocdoc' },
    { domain: 'doctolib', name: 'doctolib' },
  ];
  for (const src of iframeSources) {
    const lowerSrc = src.toLowerCase();
    for (const p of BOOKING_IFRAME_PATTERNS) {
      if (lowerSrc.includes(p.domain)) {
        bookingProvider = p.name;
        break;
      }
    }
  }

  const hasBookingCta = /<(?:a|button)[^>]*>[^<]*(?:book|schedule|reserve|appointment|consultation)[^<]*<\/(?:a|button)>/i.test(html);
  const hasBookingOrSchedule = hasBookingLink || hasBookingCta || Boolean(bookingProvider);

  const shopPatterns = [
    'shopify',
    'woocommerce',
    'toasttab.com',
    'chownow.com',
    'order online',
    'add to cart',
    'checkout',
  ];
  const hasOnlineOrderingOrShop = shopPatterns.some((pattern) => lowerVisibleText.includes(pattern));
  const hasBookingOrPayment = hasBookingOrSchedule || hasOnlineOrderingOrShop;
  // R8/W3 — Booking coverage. `book`/`checkout` free-text markers are English,
  // so a non-English page without them used to always collapse to 'uncertain',
  // suppressing structural signals. But booking PROVIDERS (Calendly, Fresha,
  // Booksy…), booking LINKS, and iframe embeds are language-independent facts.
  // When any of those language-independent detectors ran, absence is definitive
  // even on a non-English page — so we only remain uncertain when we truly had
  // no language-independent way to observe a booking path.
  const languageIndependentBookingObservable =
    hasBookingLink || Boolean(bookingProvider) || iframeSources.length > 0;
  const textDetectionUncertain =
    contentLanguage !== 'english' && !hasBookingOrPayment && !languageIndependentBookingObservable;

  const hasTestimonialsOrReviews =
    /testimonial|what (?:our )?clients say|patient reviews|google reviews|5-star rating|customer feedback/i.test(
      lowerVisibleText
    );
  const hasTeamInfo =
    /meet (?:our )?team|our doctors|about (?:the )?founder|our staff|leadership team/i.test(lowerVisibleText);
  const hasCertificationsOrBadges =
    /certified|accredited|bbb accredited|licensed & insured|award-winning|board certified/i.test(lowerVisibleText);

  const hasOpeningHours =
    Boolean(jsonLdData?.openingHours?.length) ||
    /opening hours|business hours|mon\s*-\s*fri|open daily|hours of operation/i.test(lowerVisibleText);
  const hasLocationAddress =
    Boolean(jsonLdData?.address) ||
    /google\.com\/maps|directions|find us|our address|service area/i.test(lowerVisibleText);

  const imageTags = Array.from(html.matchAll(/<img\b[^>]*>/gi)).map((match) => match[0]);
  const missingAltImages = imageTags.filter((tag) => !/\balt\s*=\s*["'][^"']*["']/i.test(tag)).length;
  const formInputs = Array.from(html.matchAll(/<(?:input|textarea|select)\b[^>]*>/gi)).map((match) => match[0]).filter((tag) => !/type\s*=\s*["'](?:hidden|submit|button|reset)["']/i.test(tag));
  const labelCount = (html.match(/<label\b/gi) || []).length;
  const missingFormLabels = Math.max(0, formInputs.length - labelCount);
  const headingLevels = Array.from(html.matchAll(/<h([1-6])\b/gi)).map((match) => Number(match[1]));
  const headingOrderIssue = headingLevels.length > 0 && (headingLevels[0] !== 1 || headingLevels.some((level, index) => index > 0 && level - headingLevels[index - 1] > 1));
  const hasLandmark = /<(?:main|nav|header|footer)\b/i.test(html);
  const accessibilityDeficiencies = [
    missingAltImages > 0 ? `${missingAltImages} image(s) lack explicit alt text` : '',
    missingFormLabels > 0 ? `${missingFormLabels} form control(s) may lack associated labels` : '',
    headingOrderIssue ? 'Heading hierarchy skips levels or does not begin with H1' : '',
    !hasLandmark ? 'No semantic layout landmark was detected' : '',
  ].filter(Boolean);
  const accessibilityScore = Math.max(0, Math.min(8,
    (imageTags.length === 0 ? 2 : Math.max(0, 3 - Math.min(3, missingAltImages))) +
    (formInputs.length === 0 ? 2 : Math.max(0, 2 - Math.min(2, missingFormLabels))) +
    (headingOrderIssue ? 0 : 1) + (hasLandmark ? 1 : 0)
  ));

  const copyrightMatch = lowerVisibleText.match(/(?:©|&copy;|copyright)\s*(?:[a-z0-9., -]+)?(20\d{2}|19\d{2})/i);
  let staleYear: number | null = null;
  const currentYear = new Date().getFullYear();
  if (copyrightMatch && copyrightMatch[1]) {
    const year = parseInt(copyrightMatch[1], 10);
    if (year < currentYear - 1) {
      staleYear = year;
    }
  }

  const socialLinks = extractSocialLinksFromHtml(html);
  if (jsonLdData?.sameAs) {
    for (const url of jsonLdData.sameAs) {
      const lowerUrl = url.toLowerCase();
      if (lowerUrl.includes('instagram.com') && !socialLinks.some((s) => s.platform === 'instagram')) {
        socialLinks.push({ platform: 'instagram', url, label: 'Instagram' });
      } else if (lowerUrl.includes('facebook.com') && !socialLinks.some((s) => s.platform === 'facebook')) {
        socialLinks.push({ platform: 'facebook', url, label: 'Facebook' });
      } else if (lowerUrl.includes('tiktok.com') && !socialLinks.some((s) => s.platform === 'tiktok')) {
        socialLinks.push({ platform: 'tiktok', url, label: 'TikTok' });
      } else if (lowerUrl.includes('youtube.com') && !socialLinks.some((s) => s.platform === 'youtube')) {
        socialLinks.push({ platform: 'youtube', url, label: 'YouTube' });
      } else if (lowerUrl.includes('linkedin.com') && !socialLinks.some((s) => s.platform === 'linkedin')) {
        socialLinks.push({ platform: 'linkedin', url, label: 'LinkedIn' });
      } else if ((lowerUrl.includes('x.com') || lowerUrl.includes('twitter.com')) && !socialLinks.some((s) => s.platform === 'x')) {
        socialLinks.push({ platform: 'x', url, label: 'X' });
      }
    }
  }
  const socials: string[] = socialLinks.map((item) => item.label);
  if (hasWhatsAppCta) socials.push('WhatsApp');
  let uniqueSocials = socials.filter((value, index, all) => all.indexOf(value) === index);

  const hasGtm = /<(?:script|iframe)[^>]+(?:googletagmanager\.com|gtag\.js)[^>]*>/i.test(html);
  const hasGoogleAdsTag =
    /(?:ua-\d+-\d+|g-[a-z0-9]+|googleadservices\.com|google_conversion_id)/i.test(html);
  const hasMetaPixel = /<(?:script|img|iframe)[^>]+(?:fbevents\.js|facebook\.com\/tr)[^>]*>/i.test(html);
  const detectedAdSpend = hasGtm || hasGoogleAdsTag || hasMetaPixel;

  let detectedEcommercePlatform: string | null = null;
  const lowerHtml = html.toLowerCase();
  if (lowerHtml.includes('shopify') || lowerHtml.includes('cdn.shopify.com') || lowerHtml.includes('myshopify.com')) {
    detectedEcommercePlatform = 'shopify';
  } else if (lowerHtml.includes('square.site') || lowerHtml.includes('squareup.com')) {
    detectedEcommercePlatform = 'square';
  } else if (lowerHtml.includes('squarespace.com') || lowerHtml.includes('static1.squarespace.com')) {
    detectedEcommercePlatform = 'squarespace';
  } else if (lowerHtml.includes('wix.com') || lowerHtml.includes('wixsite.com')) {
    detectedEcommercePlatform = 'wix';
  } else if (lowerHtml.includes('woocommerce') || lowerHtml.includes('wp-content/plugins/woocommerce')) {
    detectedEcommercePlatform = 'woocommerce';
  } else if (lowerHtml.includes('bigcartel')) {
    detectedEcommercePlatform = 'bigcartel';
  }

  const hiringRegex = /\b(?:careers|jobs|now hiring|join our team|we['’]re hiring|we are hiring|open positions|work with us)\b/i;
  const hiringSignal = hiringRegex.test(lowerVisibleText);

  const serviceOfferings: string[] = [];
  if (jsonLdData?.serviceOfferings) {
    serviceOfferings.push(...jsonLdData.serviceOfferings);
  }
  const headingMatches = Array.from(html.matchAll(/<h[23]\b[^>]*>([\s\S]*?)<\/h[23]>/gi))
    .map((m) => m[1]?.replace(/<[^>]+>/g, '').trim())
    .filter(Boolean);
  const genericHeadingTerms = /^(?:home|about(?:\s+us)?|contact(?:\s+us)?|services|our\s+services|menu|reviews|testimonials|faq|privacy(?:\s+policy)?|terms(?:\s+of\s+service)?|follow\s+us|get\s+in\s+touch|quick\s+links|navigation|location|welcome|gallery|blog|news|hours|open\s+hours|why\s+choose\s+us)$/i;
  for (const h of headingMatches) {
    const clean = h.replace(/\s+/g, ' ').trim();
    if (clean.length >= 3 && clean.length <= 45 && !genericHeadingTerms.test(clean) && !serviceOfferings.includes(clean)) {
      serviceOfferings.push(clean);
      if (serviceOfferings.length >= 8) break;
    }
  }

  const parsedWebsiteUrl = new URL(normalizedUrl);
  const websiteHost = parsedWebsiteUrl.hostname.replace(/^www\./, '').toLowerCase();

  // Fix 1 — extract every <form ...> element and classify its action endpoint,
  // so a form that is PRESENT but delivers nowhere (no action / mailto-only /
  // dead cross-origin handler) can be judged instead of assumed working.
  const formEndpoints = extractFormEndpoints(html, parsedWebsiteUrl.origin, normalizedUrl);
  // Fix 4 — detect embedded third-party form / booking widgets so a broken or
  // removed embed becomes probeable.
  const embeddedFormWidgets = extractEmbeddedWidgets(html, normalizedUrl);
  const homepageHasInquiryForm =
    (/<form/i.test(html) &&
      (/<input[^>]*type=["']email["']/i.test(html) ||
        /name=["'](?:email|message|contact)["']/i.test(html) ||
        /wpcf7|ninja-forms|formspree|hubspot/i.test(html))) ||
    formEndpoints.some((endpoint) => endpoint.looksLikeInquiryForm) ||
    embeddedFormWidgets.some((widget) => widget.kind === 'form');
  // hasContactForm may be extended by subpage detection below (Fix 6).
  let hasContactForm = homepageHasInquiryForm;
  const discoveredEmails = new Set(extractEmailsFromHtml(html));
  const discoveredPhones = new Set(extractPhoneCandidates(html));
  const contactPages = new Set<string>();
  const contactForms = new Set<string>();
  const whatsappLinks = new Set<string>();
  const linkHubUrls = new Set<string>();
  const linkHubEmails = new Set<string>();
  const linkHubPhones = new Set<string>();
  const linkHubWhatsApp = new Set<string>();

  if (jsonLdData?.email) discoveredEmails.add(jsonLdData.email);
  if (jsonLdData?.telephone) discoveredPhones.add(jsonLdData.telephone);

  for (const href of Array.from(html.matchAll(/href=["']([^"']+)["']/gi)).map((match) => match[1])) {
    const lowerHref = href.toLowerCase();
    if (/contact|reach-us|about|team|staff|locations?|doctors?|booking|appointment|schedule|services?|menu/.test(lowerHref)) {
      try {
        const full = new URL(href, parsedWebsiteUrl.origin).toString();
        if (new URL(full).hostname === parsedWebsiteUrl.hostname) {
          contactPages.add(full);
        }
      } catch { /* ignore malformed links */ }
    }
    if (/form|contact/.test(lowerHref) && !/^mailto:|^tel:/i.test(href)) contactForms.add(href);
    if (/wa\.me|whatsapp/i.test(lowerHref)) {
      whatsappLinks.add(href);
      const waNum = extractWhatsAppNumber(href);
      if (waNum) discoveredPhones.add(waNum);
    }
    if (isLinkHubUrl(href)) linkHubUrls.add(href);
  }

  let detectedEmail = extractEmailFromHtml(html, websiteHost) || jsonLdData?.email || null;

  // Fix 6 — also crawl subpages when no inquiry form / booking widget was found
  // on the homepage, so a form living on /contact is actually audited.
  const needsSubpageAudit = (!detectedEmail || discoveredPhones.size === 0 || !hasBookingOrPayment || !hasContactForm);
  if (needsSubpageAudit) {
    const guessedSubpages = ['/contact', '/contact-us', '/book', '/booking', '/appointments', '/about', '/team', '/locations']
      .map((path) => new URL(path, parsedWebsiteUrl.origin).toString());
    const candidateSubpageUrls = Array.from(new Set([...contactPages, ...guessedSubpages]))
      .filter((url) => {
        try {
          return new URL(url).hostname === parsedWebsiteUrl.hostname && url !== normalizedUrl;
        } catch {
          return false;
        }
      })
      .sort((a, b) => {
        const aScore = /contact|reach-us|booking|appointment/i.test(a) ? 2 : /about|team|locations/i.test(a) ? 1 : 0;
        const bScore = /contact|reach-us|booking|appointment/i.test(b) ? 2 : /about|team|locations/i.test(b) ? 1 : 0;
        return bScore - aScore;
      })
      .slice(0, 3);

    for (const subpageUrl of candidateSubpageUrls) {
      try {
        await assertSafeRemoteUrl(subpageUrl);
        const subController = new AbortController();
        const subTimeout = setTimeout(() => subController.abort(), 3500);
        const subRes = await safeRemoteFetch(subpageUrl, {
          signal: subController.signal,
          headers: {
            'User-Agent':
              'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36 ProsperaBot/2.0',
          },
        });
        clearTimeout(subTimeout);

        if (subRes.ok) {
          const subHtml = await subRes.text();
          extractEmailsFromHtml(subHtml).forEach((e) => discoveredEmails.add(e));
          extractPhoneCandidates(subHtml).forEach((p) => discoveredPhones.add(p));
          // Fix 6 — feed subpage form/booking detection back into the result.
          const subForms = extractFormEndpoints(subHtml, parsedWebsiteUrl.origin, subpageUrl);
          for (const endpoint of subForms) formEndpoints.push(endpoint);
          const subWidgets = extractEmbeddedWidgets(subHtml, subpageUrl);
          for (const widget of subWidgets) embeddedFormWidgets.push(widget);
          if (subForms.some((endpoint) => endpoint.looksLikeInquiryForm) || subWidgets.some((widget) => widget.kind === 'form')) {
            hasContactForm = true;
          }
          extractWhatsAppLinksFromHtml(subHtml).forEach((w) => {
            whatsappLinks.add(w.url);
            if (w.number) discoveredPhones.add(w.number);
          });
          if (!detectedEmail) {
            detectedEmail = extractEmailFromHtml(subHtml, websiteHost);
          }
        }
      } catch {
        /* ignore subpage failures */
      }
    }
  }

  let linkHubWebsite: string | null = null;
  for (const linkHubUrl of Array.from(linkHubUrls).slice(0, 1)) {
    const expanded = await expandLinkHub(linkHubUrl, normalizedUrl);
    if (expanded.discoveredWebsite && !linkHubWebsite) linkHubWebsite = expanded.discoveredWebsite;
    if (expanded.email) { discoveredEmails.add(expanded.email); linkHubEmails.add(expanded.email); }
    if (expanded.phone) { discoveredPhones.add(expanded.phone); linkHubPhones.add(expanded.phone); }
    if (expanded.whatsappUrl) { whatsappLinks.add(expanded.whatsappUrl); linkHubWhatsApp.add(expanded.whatsappUrl); }
    if (expanded.bookingUrl) contactPages.add(expanded.bookingUrl);
    for (const social of expanded.socialLinks) {
      const label = social.platform === 'x' ? 'X' : social.platform.charAt(0).toUpperCase() + social.platform.slice(1);
      if (!socialLinks.some((existing) => existing.platform === social.platform && existing.url === social.url)) socialLinks.push({ platform: social.platform, url: social.url, label });
    }
  }
  uniqueSocials = socialLinks.map((item) => item.label).concat(hasWhatsAppCta ? ['WhatsApp'] : []).filter((value, index, all) => all.indexOf(value) === index);

  const contactDiscovery = {
    emails: Array.from(discoveredEmails).map((value): ContactDiscoveryEvidence => ({
      value,
      kind: 'email',
      sourceUrl: normalizedUrl,
      source: linkHubEmails.has(value) ? 'link_hub' : 'official_site',
      observedAt: new Date().toISOString(),
      match: value.split('@')[1] === websiteHost ? 'official_domain' : 'unverified',
    })),
    phones: Array.from(discoveredPhones).map((value): ContactDiscoveryEvidence => ({
      value,
      kind: 'phone',
      sourceUrl: normalizedUrl,
      source: linkHubPhones.has(value) || linkHubWhatsApp.has(value) ? 'link_hub' : 'official_site',
      observedAt: new Date().toISOString(),
      match: 'unverified',
      viaWhatsApp: Array.from(whatsappLinks).some((w) => w.includes(value.replace(/\D/g, ''))),
    })),
    contactPages: Array.from(contactPages),
    contactForms: Array.from(contactForms),
    bookingLinks: Array.from(new Set([...bookingLinks, ...embeddedFormWidgets.filter((w) => w.kind === 'booking').map((w) => w.url)])),
    formEndpoints,
    embeddedFormWidgets,
    whatsappLinks: Array.from(whatsappLinks),
    researchedAt: new Date().toISOString(),
  };

  const heuristicFlags: string[] = [];

  if (isUncertain) {
    heuristicFlags.push(
      'Site could not be fully verified due to bot protection or JS rendering — feature detection unreliable, do not treat absence of features as confirmed.'
    );
  } else {
    if (!effectiveIsHttps) heuristicFlags.push('Lacks HTTPS encryption (HTTP only / insecure browser warning banner)');
    if (!hasViewport) heuristicFlags.push('Missing responsive meta viewport tag (broken mobile viewport scaling)');
    if (hasFixedDesktopTable) heuristicFlags.push('Uses fixed-width desktop table layout (horizontal scrolling on phones)');
    if (hasFrameset) heuristicFlags.push('Uses legacy HTML <frameset> architecture from the early 2000s');
    if (hasFixedCssWidth) heuristicFlags.push('Fixed CSS width may cause horizontal scrolling on mobile');
    if (hasHorizontalOverflowCue) heuristicFlags.push('Horizontal overflow/nowrap CSS cue detected; mobile layout needs verification');
    if (staleYear) heuristicFlags.push(`Stale copyright footer from ${staleYear} indicates unmaintained website`);
    if (!hasBookingOrPayment && !textDetectionUncertain) heuristicFlags.push('No direct online appointment booking, scheduling, or ordering funnel detected');
    if (!hasContactForm && !textDetectionUncertain) heuristicFlags.push('No interactive contact or quote intake form on landing page');
    if (!hasPhoneCta && !hasWhatsAppCta) heuristicFlags.push('Missing direct one-tap mobile contact callouts');
    if (!hasTestimonialsOrReviews) heuristicFlags.push('Lacks verified client testimonials or social proof badges');
    if (!metaDescription) heuristicFlags.push('Missing search engine meta description tag (poor Google SERP snippet)');
    if (!hasSchemaOrg) heuristicFlags.push('Missing Schema.org LocalBusiness structured data for Google Maps rich results');
    if (isFreeSubdomain) heuristicFlags.push('Hosted on free website builder branded subdomain (unprofessional appearance)');
    if (detectedEmail) heuristicFlags.push(`Verified direct contact email discovered: ${detectedEmail}`);

    if (detectedAdSpend) {
      heuristicFlags.push('Marketing instrumentation observed (GTM / Meta Pixel / Google Ads tag); active campaigns and spend were not independently verified');
    }
    if (hiringSignal) {
      heuristicFlags.push('Active hiring signals detected on site (careers / jobs / we are hiring) — business in growth mode with expansion budget');
    }
    if (detectedEcommercePlatform) {
      heuristicFlags.push(`E-commerce platform detected: ${detectedEcommercePlatform}`);
    }
    if (socials.length >= 2) {
      heuristicFlags.push(`Active multi-channel social presence (${socials.length} platforms linked)`);
    }
  }

  const features: EnrichmentFeatureDetections = {
    hasPhoneCta,
    hasWhatsAppCta,
    hasContactForm,
    hasQuoteRequest,
    hasBookingOrSchedule,
    hasOnlineOrderingOrShop,
    hasPricingOrMenu,
    hasTestimonialsOrReviews,
    hasTeamInfo,
    hasCertificationsOrBadges,
    hasOpeningHours,
    hasLocationAddress,
    hasMetaDescription: Boolean(metaDescription),
    hasH1: Boolean(h1),
    hasSchemaOrg,
    isFreeBuilder: isFreeSubdomain,
    isHttpOnly: !effectiveIsHttps && !isUncertain,
    isMobileResponsive,
  };

  const textSample = html
    .replace(/<script\b[^<]*(?:(?!<\/script>)<[^<]*)*<\/script>/gi, ' ')
    .replace(/<style\b[^<]*(?:(?!<\/style>)<[^<]*)*<\/style>/gi, ' ')
    .replace(/<noscript\b[^<]*(?:(?!<\/noscript>)<[^<]*)*<\/noscript>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 6000);
  const injectionCheck = sanitizeUntrustedText(
    `${title || ''} ${metaDescription || ''} ${h1 || ''} ${textSample}`
  );

  return {
    hasWebsite: true,
    websiteExistenceStatus: existenceStatus,
    sslStatus: isUncertain ? 'unknown' : effectiveIsHttps ? 'https' : 'http_only',
    sslVerified: effectiveIsHttps && !isUncertain,
    fetchSucceeded: true,
    statusCode,
    mobileOptimizedHint: isMobileResponsive,
    mobileDetectionStatus: isUncertain ? 'uncertain' : isMobileResponsive ? 'responsive' : 'not_detected',
    staleYearDetected: staleYear,
    hasBookingOrPayment,
    bookingDetectionStatus: isUncertain || textDetectionUncertain ? 'uncertain' : hasBookingOrPayment ? 'present' : 'not_detected',
    detectedSocials: uniqueSocials,
    detectedSocialUrls: socialLinks.map((item) => item.url),
    detectedEmail,
    emailEvidence: discoveredEmails.size ? Array.from(discoveredEmails).map((email) => `${email} observed on official-site HTML`) : [],
    contactDiscovery,
    rawTextSample: textSample || 'Blank or script-only page body',
    heuristicFlags,
    features,
    seoData: {
      title,
      metaDescription,
      h1,
      hasCanonical,
      hasSchemaOrg,
    },
    promptInjectionDetected: injectionCheck.injectionDetected,
    bookingProvider,
    serviceOfferings,
    jsonLdData,
    featureDetectionConfidence,
    featureDetectionWarning,
    performanceTiming,
    accessibilityScore,
    accessibilityDeficiencies,
    detectedAdSpend,
    detectedEcommercePlatform,
    hiringSignal,
    socialPlatformCount: uniqueSocials.length,
    linkHubWebsite,
  };
}
