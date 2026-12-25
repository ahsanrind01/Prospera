import { EnrichmentFeatureDetections } from '../../src/types';
import { logger } from '../../lib/core/logger';
import { HeadlessBrowserResult, ScrapedSignals } from './types';
import { fetchPublicPage, fetchWithHeadlessBrowser, PublicPage, robotsAllowed, securityOf, shouldRenderWithHeadlessBrowser } from './crawler';
import { parseFeaturesAndSignals } from './featureParser';
import { pageOwner } from './lib/websiteUrl';

const websiteInspectionCache = new Map<string, { expiresAt: number; result: ScrapedSignals }>();
const WEBSITE_CACHE_TTL_MS = Math.max(60_000, Number(process.env.WEBSITE_INSPECTION_CACHE_TTL_MS || 48 * 60 * 60 * 1000));
const WEBSITE_FAILURE_CACHE_TTL_MS = Math.max(60_000, Number(process.env.WEBSITE_FAILURE_CACHE_TTL_MS || 6 * 60 * 60 * 1000));

function websiteCacheKey(value: string | null): string | null {
  if (!value) return null;
  try {
    const url = new URL(value.startsWith('http') ? value : `https://${value}`);
    const pathname = url.pathname.replace(/\/+$/, '') || '/';
    return `${url.protocol}//${url.hostname.toLowerCase()}${pathname}`;
  } catch {
    return null;
  }
}

const NO_FEATURES: EnrichmentFeatureDetections = {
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

/** The result when no page could be read. Only the given facts are known. */
function unreadSite(facts: Partial<ScrapedSignals> & Pick<ScrapedSignals, 'websiteExistenceStatus' | 'rawTextSample'>): ScrapedSignals {
  return {
    hasWebsite: true,
    sslStatus: 'unknown',
    fetchSucceeded: false,
    mobileOptimizedHint: false,
    mobileDetectionStatus: 'uncertain',
    staleYearDetected: null,
    hasBookingOrPayment: false,
    bookingDetectionStatus: 'uncertain',
    detectedSocials: [],
    detectedEmail: null,
    heuristicFlags: [facts.rawTextSample],
    features: { ...NO_FEATURES },
    seoData: { title: null, metaDescription: null, h1: null, hasCanonical: false, hasSchemaOrg: false },
    detectedAdSpend: false,
    detectedEcommercePlatform: null,
    hiringSignal: false,
    ...facts,
  };
}

/** Every browser warns about these. A missing intermediate certificate is left out: browsers repair that by themselves. */
const BAD_CERTIFICATE = /CERT_HAS_EXPIRED|CERT_NOT_YET_VALID|ERR_TLS_CERT_ALTNAME_INVALID|DEPTH_ZERO_SELF_SIGNED/i;
const LEGACY_HOSTING = /~|\.tripod\.com|geocities/i;
/** The server says the page is gone or broken. 503 is left out: it is also how sites turn robots away. */
const isDeadStatus = (status: number | undefined) => status === 404 || status === 410 || (status !== undefined && status >= 500 && status !== 503);

/**
 * Reads a website in two ways and uses the better one. The browser shows what
 * scripts add; the plain request still works when the browser is not available.
 */
export async function inspectWebsiteUncached(
  websiteUrl: string | null,
  render: (url: string) => Promise<HeadlessBrowserResult> = fetchWithHeadlessBrowser
): Promise<ScrapedSignals> {
  if (!websiteUrl?.trim()) {
    return unreadSite({ hasWebsite: false, websiteExistenceStatus: 'none', sslStatus: 'none', rawTextSample: 'The business profile lists no website.' });
  }

  const address = /^https?:\/\//i.test(websiteUrl.trim()) ? websiteUrl.trim() : `https://${websiteUrl.trim()}`;
  let plain: PublicPage | null = null;
  let plainError = '';
  try {
    if (!(await robotsAllowed(new URL(address)))) {
      return unreadSite({ websiteExistenceStatus: 'js_rendered_uncertain', unreadReason: 'robots', rawTextSample: 'The site asks robots not to read it (robots.txt), so it was not read. Check it by hand.' });
    }
    plain = await fetchPublicPage(address);
  } catch (error: any) {
    plainError = String(error?.cause?.code || error?.message || error);
  }
  if (plain && isDeadStatus(plain.status)) {
    return unreadSite({
      websiteExistenceStatus: 'inaccessible',
      unreadReason: plain.status >= 500 ? 'server_error' : 'gone',
      sslStatus: plain.url.startsWith('https:') ? 'https' : 'unknown',
      statusCode: plain.status,
      rawTextSample: `The website answers with error ${plain.status}.`,
    });
  }
  if (/ENOTFOUND|ENODATA|not allowed|private or reserved/i.test(plainError)) {
    // Some sites answer at "www." only. Without this, a healthy site would be called dead.
    const bare = new URL(address);
    if (/ENOTFOUND|ENODATA/i.test(plainError) && !bare.hostname.startsWith('www.')) {
      bare.hostname = `www.${bare.hostname}`;
      const withWww = await inspectWebsiteUncached(bare.toString(), render);
      if (withWww.unreadReason !== 'gone') return withWww;
    }
    return unreadSite({ websiteExistenceStatus: 'inaccessible', unreadReason: 'gone', rawTextSample: `The website address does not lead to a public server (${plainError}).` });
  }

  const plainIsComplete = Boolean(plain && plain.status < 400 && !shouldRenderWithHeadlessBrowser(plain.html, plain.status));
  const useBrowser = process.env.WEBSITE_HEADLESS_FIRST !== 'false' || !plainIsComplete;
  const rendered = useBrowser ? await render(plain?.url || address) : null;
  const renderedIsComplete = Boolean(rendered?.html && !isDeadStatus(rendered.status) && !shouldRenderWithHeadlessBrowser(rendered.html, 200));
  logger.debug({ address, plainStatus: plain?.status, plainError, plainIsComplete, renderedIsComplete }, '[Inspector] Website read');

  const read = async (html: string, url: string, complete: boolean): Promise<ScrapedSignals> => {
    const security = await securityOf(url);
    const site = await parseFeaturesAndSignals(
      html, url, security !== 'http_only', pageOwner(url) === 'free_builder', LEGACY_HOSTING.test(url), 200, !complete,
      {
        performanceTiming: rendered?.performanceTiming || (plain ? { responseMs: plain.responseMs, domContentLoadedMs: plain.responseMs, totalMs: plain.responseMs } : undefined),
        requestedUrls: rendered?.requestedUrls,
      }
    );
    return security === 'unknown' ? { ...site, sslStatus: 'unknown' } : site;
  };
  if (renderedIsComplete) return read(rendered!.html, rendered!.finalUrl, true);
  if (plainIsComplete) return read(plain!.html, plain!.url, true);
  if (rendered?.html && !isDeadStatus(rendered.status)) return read(rendered.html, rendered.finalUrl, false);
  if (plain && plain.status < 400 && plain.html) return read(plain.html, plain.url, false);

  if (plain) {
    return unreadSite({
      websiteExistenceStatus: 'js_rendered_uncertain',
      unreadReason: 'blocked',
      sslStatus: plain.url.startsWith('https:') ? 'https' : 'unknown',
      statusCode: plain.status,
      rawTextSample: `The website turned the automatic check away (status ${plain.status}). Check it by hand.`,
    });
  }
  const badCertificate = Boolean(rendered?.tlsError) || BAD_CERTIFICATE.test(plainError);
  return unreadSite({
    websiteExistenceStatus: 'inaccessible',
    unreadReason: badCertificate ? 'certificate' : 'no_answer',
    sslStatus: badCertificate ? 'https_invalid_certificate' : 'unknown',
    statusCode: rendered?.status,
    rawTextSample: badCertificate
      ? 'Browsers warn that the security certificate of this website is not valid.'
      : `The website did not answer (${plainError || 'no response'}).`,
  });
}

/** Short-lived domain cache prevents duplicate website audits across runs. */
export async function inspectWebsite(websiteUrl: string | null): Promise<ScrapedSignals> {
  const key = websiteCacheKey(websiteUrl);
  const cached = key ? websiteInspectionCache.get(key) : undefined;
  if (cached && cached.expiresAt > Date.now()) return structuredClone(cached.result);
  const result = await inspectWebsiteUncached(websiteUrl);
  if (key) {
    const ttl = result.fetchSucceeded ? WEBSITE_CACHE_TTL_MS : WEBSITE_FAILURE_CACHE_TTL_MS;
    websiteInspectionCache.set(key, { expiresAt: Date.now() + ttl, result: structuredClone(result) });
  }
  return result;
}
