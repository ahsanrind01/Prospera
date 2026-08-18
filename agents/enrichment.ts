import { LLMClient } from '../lib/llmClient';
import { logger } from '../lib/logger';
import {
  EnrichmentOutput,
  EnrichmentEvidence,
  EnrichmentFeatureDetections,
  RawLeadData,
  WebsiteQuality,
  WebsiteExistenceStatus,
} from '../src/types';
import { Type } from '@google/genai';
import { chromium, Browser } from 'playwright';

export interface ScrapedSignals {
  hasWebsite: boolean;
  websiteExistenceStatus: WebsiteExistenceStatus;
  sslStatus: 'https' | 'http_only' | 'none';
  fetchSucceeded: boolean;
  statusCode?: number;
  mobileOptimizedHint: boolean;
  staleYearDetected: number | null;
  hasBookingOrPayment: boolean;
  detectedSocials: string[];
  detectedEmail: string | null;
  rawTextSample: string;
  heuristicFlags: string[];
  features: EnrichmentFeatureDetections;
  seoData: {
    title: string | null;
    metaDescription: string | null;
    h1: string | null;
    hasCanonical: boolean;
    hasSchemaOrg: boolean;
  };
  detectedAdSpend: boolean;
  detectedEcommercePlatform: string | null;
  hiringSignal: boolean;
  socialPlatformCount: number;
}

let headlessBrowserPromise: Promise<Browser> | null = null;

async function getHeadlessBrowser(): Promise<Browser> {
  if (!headlessBrowserPromise) {
    headlessBrowserPromise = chromium.launch({
      headless: true,
      args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage', '--disable-gpu'],
    });
  }
  try {
    const browser = await headlessBrowserPromise;
    if (!browser.isConnected()) {
      headlessBrowserPromise = chromium.launch({
        headless: true,
        args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage', '--disable-gpu'],
      });
      return await headlessBrowserPromise;
    }
    return browser;
  } catch (err) {
    headlessBrowserPromise = null;
    throw err;
  }
}

/**
 * Executes a headless browser fetch with Playwright (max 8s timeout, networkidle or 5s cap).
 */
export async function fetchWithHeadlessBrowser(url: string): Promise<string | null> {
  try {
    const browser = await getHeadlessBrowser();
    const context = await browser.newContext({
      userAgent:
        'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36',
      viewport: { width: 1280, height: 800 },
    });
    const page = await context.newPage();
    try {
      await page.goto(url, {
        timeout: 8000,
        waitUntil: 'domcontentloaded',
      });

      await Promise.race([
        page.waitForLoadState('networkidle').catch(() => {}),
        new Promise((resolve) => setTimeout(resolve, 5000)),
      ]);

      const content = await page.content();
      return content;
    } finally {
      await page.close().catch(() => {});
      await context.close().catch(() => {});
    }
  } catch (err: any) {
    logger.warn({ err: err?.message, url }, 'Headless browser rendering failed or timed out');
    return null;
  }
}

/**
 * Detects if a page is a JavaScript-rendered SPA or bot-protected page that requires headless browser rendering.
 */
export function shouldRenderWithHeadlessBrowser(html: string, statusCode: number = 200): boolean {
  // 1. Bot-protection status codes (403 Cloudflare/WAF, 503 challenge, 429 rate-limited)
  if (statusCode === 403 || statusCode === 503 || statusCode === 429) {
    return true;
  }

  // 2. Visible text content under 200 characters (after stripping script, style, tags)
  const strippedText = html
    .replace(/<script\b[^<]*(?:(?!<\/script>)<[^<]*)*<\/script>/gi, ' ')
    .replace(/<style\b[^<]*(?:(?!<\/style>)<[^<]*)*<\/style>/gi, ' ')
    .replace(/<noscript\b[^<]*(?:(?!<\/noscript>)<[^<]*)*<\/noscript>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  if (strippedText.length < 200) {
    return true;
  }

  // 3. Root container pattern with minimal children (e.g. <div id="root"></div>, <div id="app"></div>, <div id="__next"></div>)
  const emptySpaRoot =
    /<div[^>]*id=["'](?:root|app|__next|__nuxt|main-content)["'][^>]*>\s*<\/div>/i.test(html);
  if (emptySpaRoot) {
    return true;
  }

  const hasSpaContainer =
    /<div[^>]*id=["'](?:root|app|__next)["']/i.test(html) && strippedText.length < 500;
  if (hasSpaContainer) {
    return true;
  }

  return false;
}

/**
 * Extracts and filters clean contact emails from HTML, ignoring web assets & placeholders.
 */
function extractEmailFromHtml(html: string): string | null {
  // 1. Check mailto: links
  const mailtoMatch = html.match(/mailto:([a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,})/i);
  if (mailtoMatch && mailtoMatch[1]) {
    const email = mailtoMatch[1].toLowerCase().trim();
    if (!isIgnoredEmail(email)) return email;
  }

  // 2. Scan standard text regex
  const emailRegex = /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Z|a-z]{2,7}\b/g;
  const matches = html.match(emailRegex);
  if (matches) {
    for (const match of matches) {
      const email = match.toLowerCase().trim();
      if (!isIgnoredEmail(email)) {
        return email;
      }
    }
  }

  return null;
}

function isIgnoredEmail(email: string): boolean {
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
  ];
  return ignoredPatterns.some((p) => email.includes(p));
}

/**
 * Parses technical, conversion, trust, local & SEO features from HTML.
 */
export async function parseFeaturesAndSignals(
  html: string,
  normalizedUrl: string,
  isHttps: boolean,
  isFreeSubdomain: boolean,
  isLegacyHosting: boolean,
  statusCode: number = 200,
  isUncertain: boolean = false
): Promise<ScrapedSignals> {
  const lowerHtml = html.toLowerCase();

  // 1. Check for Domain Parking / Suspicious placeholder
  const isParkingDomain =
    lowerHtml.includes('domain is for sale') ||
    lowerHtml.includes('buy this domain') ||
    lowerHtml.includes('hugedomains.com') ||
    lowerHtml.includes('sedo.com') ||
    lowerHtml.includes('godaddy domain parking');

  let existenceStatus: WebsiteExistenceStatus = isUncertain ? 'js_rendered_uncertain' : 'exists';
  if (!isUncertain) {
    if (isParkingDomain) existenceStatus = 'suspicious_domain';
    else if (isFreeSubdomain) existenceStatus = 'free_subdomain';
    else if (isLegacyHosting) existenceStatus = 'legacy_hosting';
  }

  // 2. SEO & Head Meta Extraction
  const titleMatch = html.match(/<title[^>]*>([^<]+)<\/title>/i);
  const title = titleMatch && titleMatch[1] ? titleMatch[1].trim() : null;

  const metaDescMatch =
    html.match(/<meta[^>]*name=["']description["'][^>]*content=["']([^"']*)["']/i) ||
    html.match(/<meta[^>]*content=["']([^"']*)["'][^>]*name=["']description["']/i);
  const metaDescription = metaDescMatch && metaDescMatch[1] ? metaDescMatch[1].trim() : null;

  const h1Match = html.match(/<h1[^>]*>([\s\S]*?)<\/h1>/i);
  const h1 = h1Match && h1Match[1] ? h1Match[1].replace(/<[^>]+>/g, '').trim() : null;

  const hasCanonical = /<link[^>]*rel=["']canonical["']/i.test(html);
  const hasSchemaOrg =
    /application\/ld\+json/i.test(html) ||
    /schema\.org\/(?:LocalBusiness|Store|Restaurant|Dentist|MedicalBusiness|Organization)/i.test(html);

  // 3. Mobile Viewport & UX cues
  const hasViewport = /<meta[^>]+name=["']viewport["']/i.test(html);
  const hasFixedDesktopTable = /<table[^>]*width=["'](?:9[0-9]{2}|1[0-9]{3})["']/i.test(html);
  const hasFrameset = /<frameset/i.test(html);
  const isMobileResponsive = hasViewport && !hasFixedDesktopTable && !hasFrameset;

  // 4. Conversion CTA Patterns
  const hasPhoneCta = /href=["']tel:[^"']+["']/i.test(html) || /call (?:us|now|today)/i.test(lowerHtml);
  const hasWhatsAppCta = /wa\.me\/|whatsapp\.com|api\.whatsapp\.com/i.test(html);
  const hasContactForm =
    /<form/i.test(html) &&
    (/<input[^>]*type=["']email["']/i.test(html) ||
      /name=["'](?:email|message|contact)["']/i.test(html) ||
      /wpcf7|ninja-forms|formspree|hubspot/i.test(html));
  const hasQuoteRequest =
    /request a quote|get a quote|free estimate|instant quote|get pricing/i.test(lowerHtml);
  const hasPricingOrMenu =
    /menu|pricing|our rates|treatment fees|service packages/i.test(lowerHtml);

  // 5. Booking / Payment / E-commerce hooks
  const bookingPatterns = [
    'calendly.com',
    'acuityscheduling.com',
    'square.site',
    'booksy.com',
    'opentable.com',
    'zocdoc.com',
    'schedulista.com',
    'fresha.com',
    'book online',
    'book an appointment',
    'schedule appointment',
    'online booking',
    'reserve a table',
    'schedule consultation',
  ];
  const hasBookingOrSchedule = bookingPatterns.some((pattern) => lowerHtml.includes(pattern));

  const shopPatterns = [
    'shopify',
    'woocommerce',
    'toasttab.com',
    'chownow.com',
    'order online',
    'add to cart',
    'checkout',
    'stripe.com',
  ];
  const hasOnlineOrderingOrShop = shopPatterns.some((pattern) => lowerHtml.includes(pattern));
  const hasBookingOrPayment = hasBookingOrSchedule || hasOnlineOrderingOrShop;

  // 6. Trust & Proof Signals
  const hasTestimonialsOrReviews =
    /testimonial|what (?:our )?clients say|patient reviews|google reviews|5-star rating|customer feedback/i.test(
      lowerHtml
    );
  const hasTeamInfo =
    /meet (?:our )?team|our doctors|about (?:the )?founder|our staff|leadership team/i.test(lowerHtml);
  const hasCertificationsOrBadges =
    /certified|accredited|bbb accredited|licensed & insured|award-winning|board certified/i.test(lowerHtml);

  // 7. Local Presence Signals
  const hasOpeningHours =
    /opening hours|business hours|mon\s*-\s*fri|open daily|hours of operation/i.test(lowerHtml);
  const hasLocationAddress =
    /google\.com\/maps|directions|find us|our address|service area/i.test(lowerHtml);

  // 8. Copyright Year Detection
  const copyrightMatch = lowerHtml.match(/(?:©|&copy;|copyright)\s*(?:[a-z0-9., -]+)?(20\d{2}|19\d{2})/i);
  let staleYear: number | null = null;
  const currentYear = new Date().getFullYear();
  if (copyrightMatch && copyrightMatch[1]) {
    const year = parseInt(copyrightMatch[1], 10);
    if (year < currentYear - 1) {
      staleYear = year;
    }
  }

  // 9. Social Links
  const socials: string[] = [];
  if (lowerHtml.includes('instagram.com/')) socials.push('Instagram');
  if (lowerHtml.includes('facebook.com/')) socials.push('Facebook');
  if (lowerHtml.includes('tiktok.com/')) socials.push('TikTok');
  if (hasWhatsAppCta) socials.push('WhatsApp');
  if (lowerHtml.includes('linkedin.com/')) socials.push('LinkedIn');
  if (lowerHtml.includes('youtube.com/')) socials.push('YouTube');
  if (lowerHtml.includes('twitter.com/') || lowerHtml.includes('x.com/')) socials.push('X');

  // 10. Commercial Intent & Budget Proxies
  const hasGtm =
    lowerHtml.includes('googletagmanager.com') ||
    lowerHtml.includes('gtag.js') ||
    lowerHtml.includes('datalayer');
  const hasGoogleAdsTag =
    /(?:ua-\d+-\d+|g-[a-z0-9]+|googleadservices\.com|google_conversion_id)/i.test(html);
  const hasMetaPixel =
    lowerHtml.includes('fbevents.js') ||
    lowerHtml.includes('fbq(') ||
    lowerHtml.includes('facebook.com/tr');
  const detectedAdSpend = hasGtm || hasGoogleAdsTag || hasMetaPixel;

  let detectedEcommercePlatform: string | null = null;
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
  const hiringSignal = hiringRegex.test(lowerHtml);
  const socialPlatformCount = socials.length;

  // 11. Email Detection (Homepage + /contact subpage)
  let detectedEmail = extractEmailFromHtml(html);
  if (!detectedEmail && !isUncertain) {
    try {
      const contactHrefMatch = html.match(/href=["'](\/(?:contact|about|reach-us|contact-us)[^"']*)["']/i);
      if (contactHrefMatch && contactHrefMatch[1]) {
        const parsedBase = new URL(normalizedUrl);
        const subpageUrl = new URL(contactHrefMatch[1], parsedBase.origin).toString();
        const subController = new AbortController();
        const subTimeout = setTimeout(() => subController.abort(), 3500);
        const subRes = await fetch(subpageUrl, {
          signal: subController.signal,
          headers: {
            'User-Agent':
              'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36 ProsperaBot/2.0',
          },
        });
        clearTimeout(subTimeout);
        if (subRes.ok) {
          const subHtml = await subRes.text();
          detectedEmail = extractEmailFromHtml(subHtml);
        }
      }
    } catch {
      // Subpage lookup is best-effort
    }
  }

  // 12. Heuristic & Opportunity Flags
  const heuristicFlags: string[] = [];

  if (isUncertain) {
    heuristicFlags.push(
      'Site could not be fully verified due to bot protection or JS rendering — feature detection unreliable, do not treat absence of features as confirmed.'
    );
    if (!isHttps) heuristicFlags.push('Lacks HTTPS encryption (HTTP only / insecure browser warning banner)');
  } else {
    if (!isHttps) heuristicFlags.push('Lacks HTTPS encryption (HTTP only / insecure browser warning banner)');
    if (!hasViewport) heuristicFlags.push('Missing responsive meta viewport tag (broken mobile viewport scaling)');
    if (hasFixedDesktopTable) heuristicFlags.push('Uses fixed-width desktop table layout (horizontal scrolling on phones)');
    if (hasFrameset) heuristicFlags.push('Uses legacy HTML <frameset> architecture from the early 2000s');
    if (staleYear) heuristicFlags.push(`Stale copyright footer from ${staleYear} indicates unmaintained website`);
    if (!hasBookingOrPayment) heuristicFlags.push('No direct online appointment booking, scheduling, or ordering funnel detected');
    if (!hasContactForm) heuristicFlags.push('No interactive contact or quote intake form on landing page');
    if (!hasPhoneCta && !hasWhatsAppCta) heuristicFlags.push('Missing direct one-tap mobile contact callouts');
    if (!hasTestimonialsOrReviews) heuristicFlags.push('Lacks verified client testimonials or social proof badges');
    if (!metaDescription) heuristicFlags.push('Missing search engine meta description tag (poor Google SERP snippet)');
    if (!hasSchemaOrg) heuristicFlags.push('Missing Schema.org LocalBusiness structured data for Google Maps rich results');
    if (isFreeSubdomain) heuristicFlags.push('Hosted on free website builder branded subdomain (unprofessional appearance)');
    if (detectedEmail) heuristicFlags.push(`Verified direct contact email discovered: ${detectedEmail}`);

    // Commercial intent & budget flags
    if (detectedAdSpend) {
      heuristicFlags.push('Actively spending on digital ads (GTM / Meta Pixel / Google Ads tag detected) — verified marketing budget');
    }
    if (hiringSignal) {
      heuristicFlags.push('Active hiring signals detected on site (careers / jobs / now hiring) — business in growth mode with expansion budget');
    }
    if (detectedEcommercePlatform) {
      heuristicFlags.push(`E-commerce platform detected: ${detectedEcommercePlatform}`);
    }
    if (socialPlatformCount >= 2) {
      heuristicFlags.push(`Active multi-channel social presence (${socialPlatformCount} platforms linked)`);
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
    isHttpOnly: !isHttps,
    isMobileResponsive,
  };

  const textSample = html
    .replace(/<script\b[^<]*(?:(?!<\/script>)<[^<]*)*<\/script>/gi, ' ')
    .replace(/<style\b[^<]*(?:(?!<\/style>)<[^<]*)*<\/style>/gi, ' ')
    .replace(/<noscript\b[^<]*(?:(?!<\/noscript>)<[^<]*)*<\/noscript>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 1500);

  return {
    hasWebsite: true,
    websiteExistenceStatus: existenceStatus,
    sslStatus: isHttps ? 'https' : 'http_only',
    fetchSucceeded: true,
    statusCode,
    mobileOptimizedHint: isMobileResponsive,
    staleYearDetected: staleYear,
    hasBookingOrPayment,
    detectedSocials: socials,
    detectedEmail,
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
    detectedAdSpend,
    detectedEcommercePlatform,
    hiringSignal,
    socialPlatformCount,
  };
}

/**
 * Deep HTML and network inspector extracting technical, conversion, trust, local & SEO signals.
 */
export async function inspectWebsite(websiteUrl: string | null): Promise<ScrapedSignals> {
  const emptyFeatures: EnrichmentFeatureDetections = {
    hasPhoneCta: false,
    hasWhatsAppCta: false,
    hasContactForm: false,
    hasQuoteRequest: false,
    hasBookingOrSchedule: false,
    hasOnlineOrderingOrShop: false,
    hasPricingOrMenu: false,
    hasTestimonialsOrReviews: false,
    hasTeamInfo: false,
    hasCertificationsOrBadges: false,
    hasOpeningHours: false,
    hasLocationAddress: false,
    hasMetaDescription: false,
    hasH1: false,
    hasSchemaOrg: false,
    isFreeBuilder: false,
    isHttpOnly: false,
    isMobileResponsive: false,
  };

  const emptySeo = {
    title: null,
    metaDescription: null,
    h1: null,
    hasCanonical: false,
    hasSchemaOrg: false,
  };

  if (!websiteUrl || websiteUrl.trim() === '') {
    return {
      hasWebsite: false,
      websiteExistenceStatus: 'none',
      sslStatus: 'none',
      fetchSucceeded: false,
      mobileOptimizedHint: false,
      staleYearDetected: null,
      hasBookingOrPayment: false,
      detectedSocials: [],
      detectedEmail: null,
      rawTextSample: 'No website URL was found in directory profile.',
      heuristicFlags: [
        'No official domain registered in directory listing',
        'Relies purely on physical walk-ins, phone calls, or unverified directory mentions',
        'Zero owned digital conversion funnel',
      ],
      features: emptyFeatures,
      seoData: emptySeo,
      detectedAdSpend: false,
      detectedEcommercePlatform: null,
      hiringSignal: false,
      socialPlatformCount: 0,
    };
  }

  const cleanUrlLower = websiteUrl.toLowerCase().trim();
  const isFreeSubdomain =
    cleanUrlLower.includes('.wixsite.com') ||
    cleanUrlLower.includes('.wordpress.com') ||
    cleanUrlLower.includes('.weebly.com') ||
    cleanUrlLower.includes('.site123.me') ||
    cleanUrlLower.includes('.godaddysites.com') ||
    cleanUrlLower.includes('.mystrikingly.com') ||
    cleanUrlLower.includes('.carrd.co');

  const isLegacyHosting =
    cleanUrlLower.includes('~') ||
    cleanUrlLower.includes('.tripod.com') ||
    cleanUrlLower.includes('geocities');

  const isHttps = websiteUrl.toLowerCase().startsWith('https://');
  const normalizedUrl = websiteUrl.startsWith('http') ? websiteUrl : `https://${websiteUrl}`;

  try {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 6000);

    const response = await fetch(normalizedUrl, {
      signal: controller.signal,
      headers: {
        'User-Agent':
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36 ProsperaBot/2.0',
        Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
      },
    });

    clearTimeout(timeoutId);

    // Bot protection status codes: 403, 503, 429
    if (!response.ok && (response.status === 403 || response.status === 503 || response.status === 429)) {
      logger.info({ status: response.status, url: normalizedUrl }, 'Bot protection status encountered; attempting headless Playwright rendering');
      const renderedHtml = await fetchWithHeadlessBrowser(normalizedUrl);
      if (renderedHtml && !shouldRenderWithHeadlessBrowser(renderedHtml, 200)) {
        // Headless browser succeeded and bypassed protection
        return await parseFeaturesAndSignals(renderedHtml, normalizedUrl, isHttps, isFreeSubdomain, isLegacyHosting, response.status, false);
      }

      // Persistent bot challenge or thin content
      return {
        hasWebsite: true,
        websiteExistenceStatus: 'js_rendered_uncertain',
        sslStatus: isHttps ? 'https' : 'http_only',
        fetchSucceeded: false,
        statusCode: response.status,
        mobileOptimizedHint: false,
        staleYearDetected: null,
        hasBookingOrPayment: false,
        detectedSocials: [],
        detectedEmail: null,
        rawTextSample: `Site returned HTTP ${response.status} (bot-protection / challenge page). Automated inspection inconclusive.`,
        heuristicFlags: [
          'Site could not be fully verified due to bot protection or JS rendering — feature detection unreliable, do not treat absence of features as confirmed.',
        ],
        features: emptyFeatures,
        seoData: emptySeo,
        detectedAdSpend: false,
        detectedEcommercePlatform: null,
        hiringSignal: false,
        socialPlatformCount: 0,
      };
    }

    if (!response.ok && response.status >= 400) {
      return {
        hasWebsite: true,
        websiteExistenceStatus: 'inaccessible',
        sslStatus: isHttps ? 'https' : 'http_only',
        fetchSucceeded: false,
        statusCode: response.status,
        mobileOptimizedHint: false,
        staleYearDetected: null,
        hasBookingOrPayment: false,
        detectedSocials: [],
        detectedEmail: null,
        rawTextSample: `Web server returned HTTP error status ${response.status} ${response.statusText}`,
        heuristicFlags: [
          `Domain returns HTTP ${response.status} error code (server unreachable or dead page)`,
          'Potential hosting expiration, broken DNS records, or misconfigured server',
        ],
        features: emptyFeatures,
        seoData: emptySeo,
        detectedAdSpend: false,
        detectedEcommercePlatform: null,
        hiringSignal: false,
        socialPlatformCount: 0,
      };
    }

    const html = await response.text();

    // Check if headless rendering is needed (SPA shell, minimal text, etc.)
    if (shouldRenderWithHeadlessBrowser(html, response.status)) {
      logger.info({ url: normalizedUrl }, 'SPA shell or thin HTML detected; attempting headless Playwright rendering');
      const renderedHtml = await fetchWithHeadlessBrowser(normalizedUrl);
      if (renderedHtml && !shouldRenderWithHeadlessBrowser(renderedHtml, 200)) {
        return await parseFeaturesAndSignals(renderedHtml, normalizedUrl, isHttps, isFreeSubdomain, isLegacyHosting, response.status, false);
      }

      // Headless render still thin or timed out
      const fallbackHtml = renderedHtml || html;
      return await parseFeaturesAndSignals(fallbackHtml, normalizedUrl, isHttps, isFreeSubdomain, isLegacyHosting, response.status, true);
    }

    return await parseFeaturesAndSignals(html, normalizedUrl, isHttps, isFreeSubdomain, isLegacyHosting, response.status, false);
  } catch (err: any) {
    return {
      hasWebsite: true,
      websiteExistenceStatus: 'inaccessible',
      sslStatus: isHttps ? 'https' : 'http_only',
      fetchSucceeded: false,
      mobileOptimizedHint: false,
      staleYearDetected: null,
      hasBookingOrPayment: false,
      detectedSocials: [],
      detectedEmail: null,
      rawTextSample: `Website fetch timed out or failed: ${err.message || 'Connection unreachable'}`,
      heuristicFlags: [
        'Domain is registered but web server is unreachable or timing out',
        'Potential DNS misconfiguration, expired hosting, or broken SSL handshake',
      ],
      features: emptyFeatures,
      seoData: emptySeo,
      detectedAdSpend: false,
      detectedEcommercePlatform: null,
      hiringSignal: false,
      socialPlatformCount: 0,
    };
  }
}

/**
 * Upgraded Enrichment Agent: Performs a deep, multi-category sales-oriented website audit.
 */
export async function runEnrichmentAgent(
  lead: RawLeadData,
  retryFeedback?: string
): Promise<EnrichmentOutput> {
  const scraped = await inspectWebsite(lead.website);

  // Integrate social discovery signals if discovered
  if (lead.socialDiscovery?.instagramHandle) {
    scraped.heuristicFlags.push(
      `Active Instagram presence discovered (@${lead.socialDiscovery.instagramHandle}) — high engagement potential but no conversion funnel`
    );
    if (!scraped.detectedSocials.includes('Instagram')) {
      scraped.detectedSocials.push('Instagram');
      scraped.socialPlatformCount = scraped.detectedSocials.length;
    }
  }

  if (lead.socialDiscovery?.hasLinktree) {
    scraped.heuristicFlags.push(
      'Relies on temporary Linktree / bio link for customer intake instead of an owned branded website'
    );
  }

  const popInfo =
    lead.estimatedPopularity !== undefined && lead.estimatedPopularity !== null
      ? `Estimated Popularity Index: ${lead.estimatedPopularity}/100 (directory ranking metadata, NOT verified review count)`
      : lead.rating
      ? `${lead.rating}★ (${lead.userRatingsTotal || 0} reviews)`
      : 'No directory rating listed';

  const isUncertain = scraped.websiteExistenceStatus === 'js_rendered_uncertain';

  let prompt = `
You are the ENRICHMENT agent for Prospera.
You perform a deep, sales-oriented technical and commercial audit of a business's web presence.

ELIGIBILITY CONTEXT:
- Entity type: ${lead.entityType || 'unknown'}
- Commercial eligibility: ${lead.commercialEligibility || 'unknown'}
- Eligibility evidence: ${(lead.eligibilityReasons || []).join('; ') || 'None recorded'}
- If this is private education, prioritize admissions enquiries, parent trust, campus/tour requests,
  curriculum clarity, and mobile contact paths. Do not invent lost enquiries or claim urgency without evidence.

==================================================
OBJECTIVE
==================================================
Your task is to identify:
"What is wrong or missing from this business's digital presence, and does that problem create a commercially meaningful opportunity for a web design / development project?"

Translate all technical findings into concrete COMMERCIAL GAPS that a salesperson can pitch directly.

${
  isUncertain
    ? `==================================================
CRITICAL DIRECTIVE: UNVERIFIED / JS-RENDERED / BOT-PROTECTED SITE
==================================================
- Website Existence Status is 'js_rendered_uncertain'. The website is live but could not be fully verified due to client-side JS rendering or bot protection.
- All feature-detection fields (contact forms, booking, phone CTAs, schema.org, etc.) are UNVERIFIED, NOT confirmed absent.
- You MUST NOT assert that features are missing or create commercialGaps, conversionGaps, trustGaps, technicalGaps, or seoGaps claiming missing features based on unverified detection.
- Return empty arrays for commercialGaps, conversionGaps, trustGaps, technicalGaps, and seoGaps, or note that automated verification was inconclusive.
- In 'summary', explicitly state that the website could not be fully audited due to client-side rendering or bot protection, and feature verification requires manual review.
- Set websiteQuality to 'decent' based on verified domain existence rather than assuming complete absence of features.
`
    : ''
}
==================================================
AUDIT CATEGORIES TO EVALUATE
==================================================
1. WEBSITE EXISTENCE & STABILITY
   - Status: ${scraped.websiteExistenceStatus} (Has Website: ${scraped.hasWebsite}, Fetch Succeeded: ${scraped.fetchSucceeded})
2. TECHNICAL QUALITY
   - SSL: ${scraped.sslStatus}
   - Free/Legacy Builder: ${scraped.features.isFreeBuilder ? 'Yes' : 'No'}
   - Stale Copyright: ${scraped.staleYearDetected ? scraped.staleYearDetected : 'None'}
3. MOBILE UX
   - Mobile Responsive: ${scraped.features.isMobileResponsive ? 'Yes' : 'No / Broken Viewport'}
4. CONVERSION & LEAD CAPTURE
   - Direct Phone CTA: ${scraped.features.hasPhoneCta ? 'Yes' : 'No'}
   - Direct WhatsApp CTA: ${scraped.features.hasWhatsAppCta ? 'Yes' : 'No'}
   - Booking/Appointment Schedule: ${scraped.features.hasBookingOrSchedule ? 'Yes' : 'No'}
   - Online Ordering/Shop: ${scraped.features.hasOnlineOrderingOrShop ? 'Yes' : 'No'}
   - Contact Form: ${scraped.features.hasContactForm ? 'Yes' : 'No'}
   - Quote Request: ${scraped.features.hasQuoteRequest ? 'Yes' : 'No'}
5. TRUST & PROOF
   - Testimonials/Reviews: ${scraped.features.hasTestimonialsOrReviews ? 'Yes' : 'No'}
   - Team/Bio: ${scraped.features.hasTeamInfo ? 'Yes' : 'No'}
   - Certifications/Badges: ${scraped.features.hasCertificationsOrBadges ? 'Yes' : 'No'}
6. LOCAL RELEVANCE & SEO BASICS
   - Opening Hours: ${scraped.features.hasOpeningHours ? 'Yes' : 'No'}
   - Location/Address: ${scraped.features.hasLocationAddress ? 'Yes' : 'No'}
   - Meta Description: ${scraped.seoData.metaDescription ? `"${scraped.seoData.metaDescription}"` : 'Missing'}
   - H1 Tag: ${scraped.seoData.h1 ? `"${scraped.seoData.h1}"` : 'Missing'}
   - Schema.org LocalBusiness: ${scraped.seoData.hasSchemaOrg ? 'Present' : 'Missing'}
   - Socials: ${scraped.detectedSocials.join(', ') || 'None found'}
   - Contact Email: ${scraped.detectedEmail || 'None discovered'}
7. COMMERCIAL INTENT & BUDGET PROXIES
   - Active Ad Spend: ${scraped.detectedAdSpend ? 'YES (GTM / Google Ads / Meta Pixel detected - actively paying for marketing)' : 'None detected'}
   - Hiring Signals: ${scraped.hiringSignal ? 'YES (Careers / Jobs / We Are Hiring found - growth mode with budget)' : 'None'}
   - E-Commerce Platform: ${scraped.detectedEcommercePlatform || 'None'}
   - Social Platform Count: ${scraped.socialPlatformCount} (${scraped.detectedSocials.join(', ') || 'None'})

DETECTED HEURISTIC OBSERVATIONS:
${scraped.heuristicFlags.map((f) => `  * ${f}`).join('\n') || '  * None'}

SCRAPED TEXT SNIPPET:
"""
${scraped.rawTextSample}
"""

BUSINESS PROFILE:
- Name: ${lead.name}
- Category: ${lead.category || 'Local Business'}
- Address: ${lead.address}
- Stated Phone: ${lead.phone || 'None'}
- Directory Sourcing: ${popInfo}

==================================================
EVIDENCE GROUNDING & BUDGET RULES
==================================================
- Distinguish between OBSERVED FACTS (e.g. "No online booking form found") and INFERENCES (e.g. "Clients must call during working hours to book").
- Do NOT invent numbers or claims that lack evidence.
- If detectedAdSpend is true: Explicitly note this in 'signals' as "Actively spending on digital ads — has budget for marketing".
- If hiringSignal is true: Explicitly note "Currently hiring/growing — likely in expansion mode with budget".
- If detectedEcommercePlatform exists: Factor it into websiteQuality (Shopify + custom domain = decent/good, Wix free subdomain = poor).

==================================================
CLASSIFICATION CRITERIA (websiteQuality)
==================================================
- 'none': No website exists or domain is dead/inaccessible.
- 'poor': Outdated, lacks mobile responsiveness, missing HTTPS, stale copyright (>3 years old), or lacks essential customer conversion features.
- 'decent': Functional with basic info and SSL, but has noticeable conversion or trust gaps (or unverified JS/bot-protected site).
- 'good': Modern, responsive, clear contact pathways, active SSL, but room for bespoke optimizations.
- 'excellent': State-of-the-art e-commerce / automated booking funnel, flawless mobile UX, rich proof, fast.
`;

  if (retryFeedback) {
    prompt += `\n\n[SYSTEM RETRY NOTICE]: Your previous response was invalid because:\n${retryFeedback}\nCorrect this specific issue and return strictly valid JSON matching the schema.`;
  }

  const schema = {
    type: Type.OBJECT,
    properties: {
      hasWebsite: { type: Type.BOOLEAN, description: 'Whether the business has an active website' },
      websiteQuality: {
        type: Type.STRING,
        enum: ['none', 'poor', 'decent', 'good', 'excellent'],
        description: 'Overall commercial and technical quality grade',
      },
      websiteExistenceStatus: {
        type: Type.STRING,
        enum: ['exists', 'inaccessible', 'none', 'suspicious_domain', 'free_subdomain', 'legacy_hosting', 'js_rendered_uncertain'],
        description: 'Domain and hosting availability status',
      },
      signals: {
        type: Type.ARRAY,
        items: { type: Type.STRING },
        description: '3 to 6 empirical bullet points from the inspection',
      },
      summary: {
        type: Type.STRING,
        description: '2-3 sentences summarizing technical findings and naming the #1 sales lead-in signal',
      },
      commercialGaps: {
        type: Type.ARRAY,
        items: { type: Type.STRING },
        description: 'Commercial business bottlenecks caused by the digital deficit',
      },
      conversionGaps: {
        type: Type.ARRAY,
        items: { type: Type.STRING },
        description: 'Missing direct conversion or intake funnels',
      },
      trustGaps: {
        type: Type.ARRAY,
        items: { type: Type.STRING },
        description: 'Missing social proof, certifications, or trust markers',
      },
      technicalGaps: {
        type: Type.ARRAY,
        items: { type: Type.STRING },
        description: 'Technical flaws (SSL, mobile viewport, speed, stale assets)',
      },
      seoGaps: {
        type: Type.ARRAY,
        items: { type: Type.STRING },
        description: 'Missing SEO meta tags or Schema.org markup',
      },
      recommendedImprovements: {
        type: Type.ARRAY,
        items: { type: Type.STRING },
        description: 'Top 3-5 prioritized recommendations for a web project',
      },
      websiteOpportunitySummary: {
        type: Type.STRING,
        description: 'High-level commercial opportunity pitch summary for sales',
      },
      detectedAdSpend: {
        type: Type.BOOLEAN,
        description: 'Whether digital ad tracking or pixels were detected on page',
      },
      detectedEcommercePlatform: {
        type: Type.STRING,
        description: 'Detected e-commerce platform name if applicable (shopify, square, wix, woocommerce, etc)',
      },
      hiringSignal: {
        type: Type.BOOLEAN,
        description: 'Whether active hiring or careers indicators were discovered',
      },
      evidence: {
        type: Type.ARRAY,
        items: {
          type: Type.OBJECT,
          properties: {
            claim: { type: Type.STRING },
            category: { type: Type.STRING, enum: ['technical', 'mobile', 'conversion', 'trust', 'local_seo', 'commercial'] },
            evidence: { type: Type.STRING },
            source: { type: Type.STRING },
            confidence: { type: Type.STRING, enum: ['low', 'medium', 'high'] },
          },
          required: ['claim', 'category', 'evidence', 'source', 'confidence'],
        },
        description: 'Evidence audit trail for each major claim',
      },
    },
    required: [
      'hasWebsite',
      'websiteQuality',
      'signals',
      'summary',
      'commercialGaps',
      'conversionGaps',
      'trustGaps',
      'technicalGaps',
      'seoGaps',
      'recommendedImprovements',
      'websiteOpportunitySummary',
    ],
  };

  const rawResult = await LLMClient.generate<EnrichmentOutput>('enrichment', prompt, schema, {
    temperature: 0.15,
  });

  const validQualities: WebsiteQuality[] = ['none', 'poor', 'decent', 'good', 'excellent'];
  const websiteQuality: WebsiteQuality = validQualities.includes(rawResult.websiteQuality)
    ? rawResult.websiteQuality
    : scraped.hasWebsite
    ? 'poor'
    : 'none';

  const defaultEvidence: EnrichmentEvidence[] = [
    {
      claim: scraped.hasWebsite
        ? `Website evaluated with status ${scraped.websiteExistenceStatus}`
        : 'No website URL discovered in public directory listing',
      category: 'technical',
      evidence: scraped.hasWebsite
        ? `HTTP status ${scraped.statusCode || 200}, SSL: ${scraped.sslStatus}`
        : 'Stated website field is empty',
      source: 'crawler_audit',
      confidence: 'high',
    },
  ];

  return {
    hasWebsite: Boolean(rawResult.hasWebsite ?? scraped.hasWebsite),
    websiteQuality,
    websiteExistenceStatus: rawResult.websiteExistenceStatus || scraped.websiteExistenceStatus,
    signals: Array.isArray(rawResult.signals) && rawResult.signals.length > 0
      ? rawResult.signals
      : scraped.heuristicFlags,
    summary: rawResult.summary || 'Enrichment audit completed.',
    detectedSocials: scraped.detectedSocials,
    detectedEmail: scraped.detectedEmail,
    sslStatus: scraped.sslStatus,
    mobileOptimizedHint: scraped.mobileOptimizedHint,
    staleYearDetected: scraped.staleYearDetected,
    hasBookingOrPayment: scraped.hasBookingOrPayment,
    commercialGaps: Array.isArray(rawResult.commercialGaps) && rawResult.commercialGaps.length > 0
      ? rawResult.commercialGaps
      : scraped.hasWebsite
      ? ['Lacks dedicated automated customer conversion funnel.']
      : ['No owned digital footprint to capture high-intent local searchers.'],
    conversionGaps: Array.isArray(rawResult.conversionGaps) && rawResult.conversionGaps.length > 0
      ? rawResult.conversionGaps
      : ['No online booking or instant quote intake funnel.'],
    trustGaps: Array.isArray(rawResult.trustGaps) && rawResult.trustGaps.length > 0
      ? rawResult.trustGaps
      : ['Lacks verified client testimonials and trust badges.'],
    technicalGaps: Array.isArray(rawResult.technicalGaps) && rawResult.technicalGaps.length > 0
      ? rawResult.technicalGaps
      : scraped.heuristicFlags.slice(0, 3),
    seoGaps: Array.isArray(rawResult.seoGaps) && rawResult.seoGaps.length > 0
      ? rawResult.seoGaps
      : ['Missing structured Schema.org LocalBusiness markup.'],
    recommendedImprovements: Array.isArray(rawResult.recommendedImprovements) && rawResult.recommendedImprovements.length > 0
      ? rawResult.recommendedImprovements
      : [
          'Deploy conversion-focused responsive website',
          'Integrate one-tap WhatsApp / direct booking funnel',
          'Add customer testimonials and local SEO tags',
        ],
    websiteOpportunitySummary:
      rawResult.websiteOpportunitySummary ||
      (scraped.hasWebsite
        ? 'High-leverage modernization opportunity to convert passive visitors into paying customers.'
        : 'Prime greenfield opportunity to establish digital dominance in local search.'),
    detectedFeatures: scraped.features,
    evidence: Array.isArray(rawResult.evidence) && rawResult.evidence.length > 0
      ? rawResult.evidence
      : defaultEvidence,
    detectedAdSpend: Boolean(rawResult.detectedAdSpend ?? scraped.detectedAdSpend),
    detectedEcommercePlatform: rawResult.detectedEcommercePlatform || scraped.detectedEcommercePlatform || null,
    hiringSignal: Boolean(rawResult.hiringSignal ?? scraped.hiringSignal),
    socialPlatformCount: scraped.socialPlatformCount,
  };
}
