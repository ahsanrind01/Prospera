import { EnrichmentFeatureDetections } from '../../src/types';
import { assertSafeRemoteUrl } from './lib/remoteUrlSecurity';
import { logger } from '../../lib/core/logger';
import { ScrapedSignals } from './types';
import { robotsAllowed, fetchWithHeadlessBrowser, shouldRenderWithHeadlessBrowser, readResponseTextBounded } from './crawler';
import { parseFeaturesAndSignals } from './featureParser';
import { auditInquiryPaths } from './lib/inquiryPathAudit';

export const websiteInspectionCache = new Map<string, { expiresAt: number; result: ScrapedSignals }>();
export const WEBSITE_CACHE_TTL_MS = Math.max(60_000, Number(process.env.WEBSITE_INSPECTION_CACHE_TTL_MS || 48 * 60 * 60 * 1000));
export const WEBSITE_FAILURE_CACHE_TTL_MS = Math.max(60_000, Number(process.env.WEBSITE_FAILURE_CACHE_TTL_MS || 6 * 60 * 60 * 1000));
export const FETCH_BODY_TIMEOUT_MS = Math.max(1000, Number(process.env.PROSPERA_FETCH_BODY_TIMEOUT_MS || 6000));
export const MAX_HTML_BYTES = Math.max(64 * 1024, Number(process.env.PROSPERA_MAX_HTML_BYTES || 2 * 1024 * 1024));

export function websiteCacheKey(value: string | null): string | null {
  if (!value) return null;
  try {
    const url = new URL(value.startsWith('http') ? value : `https://${value}`);
    const pathname = url.pathname.replace(/\/+$/, '') || '/';
    return `${url.protocol}//${url.hostname.replace(/^www\./i, '').toLowerCase()}${pathname}`;
  } catch {
    return null;
  }
}

/**
 * Deep HTML and network inspector extracting technical, conversion, trust, local & SEO signals.
 */
export async function inspectWebsiteUncached(websiteUrl: string | null): Promise<ScrapedSignals> {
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
    await assertSafeRemoteUrl(normalizedUrl);
    const parsedTargetUrl = new URL(normalizedUrl);
    if (!(await robotsAllowed(parsedTargetUrl))) {
      return {
        hasWebsite: true,
        websiteExistenceStatus: 'js_rendered_uncertain',
        sslStatus: 'unknown',
        sslVerified: false,
        fetchSucceeded: false,
        statusCode: 0,
        mobileOptimizedHint: false,
        staleYearDetected: null,
        hasBookingOrPayment: false,
        bookingDetectionStatus: 'uncertain',
        detectedSocials: [],
        detectedEmail: null,
        rawTextSample: 'Automated inspection skipped because robots.txt disallows ProsperaBot for this path.',
        heuristicFlags: [
          'robots.txt disallows automated inspection for this URL — feature detection is unverified and requires manual review.',
        ],
        features: emptyFeatures,
        seoData: emptySeo,
        detectedAdSpend: false,
        detectedEcommercePlatform: null,
        hiringSignal: false,
        socialPlatformCount: 0,
      };
    }
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 6000);
    const nativeStartedAt = Date.now();

    const response = await fetch(normalizedUrl, {
      signal: controller.signal,
      redirect: 'manual',
      headers: {
        'User-Agent':
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36 ProsperaBot/2.0',
        Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
      },
    });
    clearTimeout(timeoutId);
    const nativeTiming: ScrapedSignals['performanceTiming'] = {
      responseMs: Date.now() - nativeStartedAt,
      domContentLoadedMs: Date.now() - nativeStartedAt,
      totalMs: Date.now() - nativeStartedAt,
    };

    const effectiveIsHttps = (response.url || normalizedUrl).toLowerCase().startsWith('https://');

    if (response.status >= 300 && response.status < 400) {
      const renderedRedirect = await fetchWithHeadlessBrowser(normalizedUrl);
      const redirectLocation = response.headers.get('location') || '';
      const redirectIsHttps = effectiveIsHttps || redirectLocation.toLowerCase().startsWith('https://');
      if (renderedRedirect && !shouldRenderWithHeadlessBrowser(renderedRedirect.html, 200)) {
        return await parseFeaturesAndSignals(
          renderedRedirect.html,
          renderedRedirect.finalUrl,
          redirectIsHttps || renderedRedirect.finalUrl.toLowerCase().startsWith('https://'),
          isFreeSubdomain,
          isLegacyHosting,
          200,
          false,
          renderedRedirect.performanceTiming
        );
      }
      return {
        hasWebsite: true,
        websiteExistenceStatus: 'inaccessible',
        sslStatus: renderedRedirect?.tlsError ? 'https_invalid_certificate' : effectiveIsHttps ? 'https' : 'unknown',
        sslVerified: effectiveIsHttps && !renderedRedirect?.tlsError,
        fetchSucceeded: false,
        statusCode: response.status,
        mobileOptimizedHint: false,
        staleYearDetected: null,
        hasBookingOrPayment: false,
        detectedSocials: [],
        detectedEmail: null,
        rawTextSample: 'Website returned a redirect, but the validated browser follow-up did not produce enough content for a reliable audit.',
        heuristicFlags: ['Website existence is confirmed, but the redirect target could not be fully audited automatically.'],
        features: emptyFeatures,
        seoData: emptySeo,
        detectedAdSpend: false,
        detectedEcommercePlatform: null,
        hiringSignal: false,
        socialPlatformCount: 0,
      };
    }

    if (!response.ok && (response.status === 403 || response.status === 503 || response.status === 429)) {
      logger.info({ status: response.status, url: normalizedUrl }, 'Bot protection status encountered; attempting headless Playwright rendering');
      const renderedHtml = await fetchWithHeadlessBrowser(normalizedUrl);
      if (renderedHtml && !shouldRenderWithHeadlessBrowser(renderedHtml.html, 200)) {
        return await parseFeaturesAndSignals(renderedHtml.html, renderedHtml.finalUrl, renderedHtml.finalUrl.toLowerCase().startsWith('https://'), isFreeSubdomain, isLegacyHosting, response.status, false, renderedHtml.performanceTiming);
      }

      return {
        hasWebsite: true,
        websiteExistenceStatus: 'js_rendered_uncertain',
        sslStatus: renderedHtml?.tlsError ? 'https_invalid_certificate' : effectiveIsHttps ? 'https' : 'unknown',
        sslVerified: effectiveIsHttps && !renderedHtml?.tlsError,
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
        sslStatus: effectiveIsHttps ? 'https' : 'unknown',
        sslVerified: effectiveIsHttps,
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

    const html = await readResponseTextBounded(response, controller, FETCH_BODY_TIMEOUT_MS, MAX_HTML_BYTES);

    const preferHeadless = process.env.WEBSITE_HEADLESS_FIRST !== 'false';
    if (preferHeadless || shouldRenderWithHeadlessBrowser(html, response.status)) {
      logger.info({ url: normalizedUrl, reason: preferHeadless ? 'headless-first' : 'thin-or-SPA-html' }, 'Attempting headless browser website audit');
      const renderedHtml = await fetchWithHeadlessBrowser(normalizedUrl);
      if (renderedHtml && !shouldRenderWithHeadlessBrowser(renderedHtml.html, 200)) {
        return await parseFeaturesAndSignals(renderedHtml.html, renderedHtml.finalUrl, renderedHtml.finalUrl.toLowerCase().startsWith('https://'), isFreeSubdomain, isLegacyHosting, response.status, false, renderedHtml.performanceTiming);
      }

      const fallbackHtml = renderedHtml?.html || html;
      return await parseFeaturesAndSignals(fallbackHtml, response.url || normalizedUrl, effectiveIsHttps, isFreeSubdomain, isLegacyHosting, response.status, true, renderedHtml?.performanceTiming);
    }

    return await parseFeaturesAndSignals(html, response.url || normalizedUrl, effectiveIsHttps, isFreeSubdomain, isLegacyHosting, response.status, false, nativeTiming);
  } catch (err: any) {
    return {
      hasWebsite: true,
      websiteExistenceStatus: 'inaccessible',
      sslStatus: /CERT_|SSL_|TLS|ERR_SSL/i.test(String(err?.message || '')) && normalizedUrl.toLowerCase().startsWith('https://') ? 'https_invalid_certificate' : 'unknown',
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

/** Short-lived domain cache prevents duplicate website audits across runs. */
export async function inspectWebsite(websiteUrl: string | null): Promise<ScrapedSignals> {
  const key = websiteCacheKey(websiteUrl);
  if (key) {
    const cached = websiteInspectionCache.get(key);
    if (cached && cached.expiresAt > Date.now()) return structuredClone(cached.result);
    if (cached) websiteInspectionCache.delete(key);
  }
  const result = await inspectWebsiteUncached(websiteUrl);
  result.inquiryPathAudit = await auditInquiryPaths(websiteUrl || 'https://prospera.invalid', result);
  if (key) {
    const ttl = result.fetchSucceeded ? WEBSITE_CACHE_TTL_MS : WEBSITE_FAILURE_CACHE_TTL_MS;
    websiteInspectionCache.set(key, { expiresAt: Date.now() + ttl, result: structuredClone(result) });
  }
  return result;
}
