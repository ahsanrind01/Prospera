import { WebsiteQuality, WebsiteAuditDimension, WebsiteAuditScore } from '../../src/types';
import { ScrapedSignals } from './types';

function auditDimension(max: number, score: number, status: WebsiteAuditDimension['status'], confidence: WebsiteAuditDimension['confidence'], deficiencies: string[], evidence: string[]): WebsiteAuditDimension {
  return { max, score: Math.max(0, Math.min(max, Math.round(score))), status, confidence, deficiencies, evidence };
}

/** Converts verified crawler observations into a transparent 100-point quality score. */
export function buildWebsiteAuditScore(scraped: ScrapedSignals, scoredAt = new Date().toISOString()): WebsiteAuditScore {
  const uncertain = ['js_rendered_uncertain', 'inaccessible'].includes(scraped.websiteExistenceStatus);
  const unavailable = ['none', 'suspicious_domain'].includes(scraped.websiteExistenceStatus);
  const unknown = (max: number, reason: string) => auditDimension(max, Math.round(max / 2), 'unknown', 'low', [reason], ['This dimension was not reliably measurable from the captured page']);
  const dimensions = {
    performance: scraped.performanceTiming
      ? auditDimension(10, scraped.pageSpeed?.performanceScore !== undefined ? scraped.pageSpeed.performanceScore / 10 : scraped.performanceTiming.domContentLoadedMs <= 1500 ? 10 : scraped.performanceTiming.domContentLoadedMs <= 3000 ? 7 : scraped.performanceTiming.domContentLoadedMs <= 5000 ? 4 : 1, 'observed', scraped.pageSpeed ? 'high' : 'medium', scraped.performanceTiming.domContentLoadedMs > 3000 ? [`DOM content loaded after ${scraped.performanceTiming.domContentLoadedMs}ms`] : [], [`Initial response in ${scraped.performanceTiming.responseMs}ms`, `DOM content loaded in ${scraped.performanceTiming.domContentLoadedMs}ms`, ...(scraped.pageSpeed?.performanceScore !== undefined ? [`PageSpeed mobile performance score ${scraped.pageSpeed.performanceScore}/100`] : [])])
      : unknown(10, 'Page timing was not captured'),
    mobileUx: uncertain ? unknown(10, 'Mobile layout could not be fully verified') : auditDimension(10, scraped.mobileOptimizedHint ? 10 : 3, 'observed', 'high', scraped.mobileOptimizedHint ? [] : ['Missing reliable responsive mobile layout'], scraped.mobileOptimizedHint ? ['Responsive viewport and layout heuristics passed'] : ['Viewport/layout heuristics failed']),
    accessibility: uncertain || (scraped.accessibilityScore === undefined && scraped.pageSpeed?.accessibilityScore === undefined)
      ? unknown(8, 'Accessibility could not be measured from the captured page')
      : auditDimension(8, scraped.accessibilityScore ?? ((scraped.pageSpeed?.accessibilityScore || 0) / 100 * 8), 'observed', 'medium', scraped.accessibilityDeficiencies || [], ['Basic image alt text, form-label, heading-order, landmark, or PageSpeed accessibility checks inspected']),
    seo: uncertain ? unknown(10, 'SEO signals could not be fully verified') : auditDimension(10, [scraped.seoData.title, scraped.seoData.metaDescription, scraped.seoData.h1, scraped.seoData.hasCanonical, scraped.seoData.hasSchemaOrg].filter(Boolean).length * 2, 'observed', 'medium', [!scraped.seoData.metaDescription ? 'Missing meta description' : '', !scraped.seoData.hasCanonical ? 'Missing canonical link' : '', !scraped.seoData.hasSchemaOrg ? 'Missing LocalBusiness Schema.org markup' : ''].filter(Boolean), ['Title, description, H1, canonical, and structured-data presence inspected']),
    contentQuality: uncertain ? unknown(10, 'Content quality could not be fully verified') : (() => {
      const words = scraped.rawTextSample.trim().split(/\s+/).filter(Boolean).length;
      const pageCount = scraped.pages?.length || 1;
      const base = words < 200 ? 1 : words < 800 ? 4 : words < 2000 ? 7 : 9;
      const depthBonus = Math.min(1, (pageCount - 1) * 0.25);
      const score = Math.min(10, base + depthBonus + Number(Boolean(scraped.seoData.title)) * 0.5 + Number(Boolean(scraped.seoData.h1)) * 0.5);
      return auditDimension(10, score, 'observed', 'medium', [words < 200 ? `Thin visible content (${words} words inspected)` : '', !scraped.seoData.h1 ? 'Missing clear H1 service heading' : '', pageCount === 1 ? 'Only one page was inspected; service depth is unverified' : ''].filter(Boolean), [`${words} visible words inspected across ${pageCount} page(s)`]);
    })(),
    conversionUx: uncertain ? unknown(12, 'Conversion paths could not be fully verified') : auditDimension(12, Math.min(12, Number(scraped.features.hasPhoneCta) * 2 + Number(scraped.features.hasWhatsAppCta) * 2 + Number(scraped.features.hasContactForm) * 3 + Number(scraped.features.hasQuoteRequest) * 2 + Number(scraped.features.hasPricingOrMenu) * 1 + Number(scraped.features.hasLocationAddress) * 1 + Number(scraped.features.hasOpeningHours) * 1), 'observed', 'medium', [!scraped.features.hasContactForm ? 'No contact or quote form detected' : '', !scraped.features.hasPhoneCta && !scraped.features.hasWhatsAppCta ? 'No direct call or WhatsApp CTA detected' : ''].filter(Boolean), ['Phone, WhatsApp, form, quote, pricing, hours, and address signals inspected']),
    trust: uncertain ? unknown(8, 'Trust signals could not be fully verified') : auditDimension(8, Number(scraped.features.hasTestimonialsOrReviews) * 3 + Number(scraped.features.hasTeamInfo) * 2 + Number(scraped.features.hasCertificationsOrBadges) * 2 + Number(scraped.features.hasLocationAddress), 'observed', 'medium', [!scraped.features.hasTestimonialsOrReviews ? 'No testimonials or review proof detected' : '', !scraped.features.hasCertificationsOrBadges ? 'No credentials or trust badges detected' : ''].filter(Boolean), ['Testimonials, team, credentials, and location signals inspected']),
    modernity: uncertain ? unknown(8, 'Modernity could not be fully verified') : auditDimension(8, Math.max(0, 8 - Number(Boolean(scraped.staleYearDetected)) * 3 - Number(scraped.websiteExistenceStatus === 'legacy_hosting') * 3 - Number(scraped.features.isFreeBuilder) * 2), 'observed', 'medium', [scraped.staleYearDetected ? `Outdated copyright year ${scraped.staleYearDetected}` : '', scraped.websiteExistenceStatus === 'legacy_hosting' ? 'Legacy hosting signal detected' : ''].filter(Boolean), ['Copyright, hosting, and responsive-layout signals inspected']),
    security: uncertain ? unknown(8, 'Security could not be fully verified') : auditDimension(8, scraped.sslStatus === 'https' ? 8 : scraped.sslStatus === 'https_invalid_certificate' ? 0 : 2, 'observed', 'high', scraped.sslStatus === 'https' ? [] : [scraped.sslStatus === 'https_invalid_certificate' ? 'HTTPS certificate validation failed' : 'Site is HTTP-only or lacks verified HTTPS'], [`SSL status observed as ${scraped.sslStatus}`]),
    bookingCapability: uncertain ? unknown(6, 'Booking capability could not be fully verified') : auditDimension(6, scraped.bookingDetectionStatus === 'present' ? 6 : 0, 'observed', 'medium', scraped.bookingDetectionStatus === 'present' ? [] : ['No online booking, scheduling, or ordering capability detected'], ['Booking links, CTAs, and ordering markers inspected']),
    ecommerceCapability: uncertain ? unknown(4, 'E-commerce capability could not be fully verified') : auditDimension(4, scraped.detectedEcommercePlatform || scraped.features.hasOnlineOrderingOrShop ? 4 : 0, 'observed', 'medium', scraped.detectedEcommercePlatform || scraped.features.hasOnlineOrderingOrShop ? [] : ['No e-commerce or online ordering capability detected'], ['Cart, checkout, ordering, and commerce-platform markers inspected']),
    technicalHealth: unavailable ? auditDimension(6, 0, 'observed', 'high', ['Website is unreachable or technically unavailable'], ['Fetch did not complete successfully']) : uncertain ? unknown(6, 'Technical health could not be fully verified') : auditDimension(6, scraped.statusCode && scraped.statusCode < 400 ? 6 : 2, 'observed', 'high', scraped.statusCode && scraped.statusCode < 400 ? [] : [`HTTP status ${scraped.statusCode || 'unknown'}`], [`HTTP status ${scraped.statusCode || 'unknown'} and fetch success=${scraped.fetchSucceeded}`]),
  };
  const values = Object.values(dimensions);
  const observed = values.filter((dimension) => dimension.status === 'observed');
  const totalMax = values.reduce((sum, dimension) => sum + dimension.max, 0);
  const observedMax = observed.reduce((sum, dimension) => sum + dimension.max, 0);
  const rawScore = observed.reduce((sum, dimension) => sum + dimension.score, 0);
  const coverage = totalMax > 0 ? Math.round((observedMax / totalMax) * 100) : 0;
  // Unknown dimensions do not contribute a midpoint or penalty to the audit.
  // Coverage tells consumers how much of the score is actually supported.
  const observedScore = observedMax > 0 ? Math.round((rawScore / observedMax) * 100) : 0;
  // Do not let a partially observed website look as strong as a fully
  // inspected one. The canonical score is coverage-adjusted; the observed
  // score is retained separately for diagnosis and UI explanation.
  const uncertaintyAdjustedScore = Math.round((rawScore / totalMax) * 100);
  return {
    score: uncertaintyAdjustedScore,
    max: 100,
    coverage,
    rawScore,
    observedMax,
    uncertaintyAdjustedScore,
    dimensions,
    deficiencies: values.flatMap((dimension) => dimension.deficiencies).slice(0, 20),
    evidence: values.flatMap((dimension) => dimension.evidence).slice(0, 30),
    scoredAt,
    ...(observedScore !== uncertaintyAdjustedScore ? { observedScore } : {}),
  };
}

/** One word for the website, and the facts behind it. */
export function deriveWebsiteQuality(scraped: ScrapedSignals, audit: WebsiteAuditScore): { quality: WebsiteQuality; evidence: string[] } {
  if (!scraped.hasWebsite || scraped.unreadReason === 'gone' || ['none', 'suspicious_domain'].includes(scraped.websiteExistenceStatus)) return { quality: 'none', evidence: ['There is no website that works.'] };
  if (['inaccessible', 'js_rendered_uncertain'].includes(scraped.websiteExistenceStatus)) return { quality: 'unknown', evidence: ['We could not read the site.'] };
  const secure = scraped.sslStatus === 'https';
  const broken = !secure || (scraped.statusCode ?? 200) >= 500 || scraped.websiteExistenceStatus === 'legacy_hosting';
  if (!broken && scraped.mobileOptimizedHint && audit.score >= 80) return { quality: 'excellent', evidence: ['The site is secure, fits phone screens and passed most checks.'] };
  if (!broken && scraped.mobileOptimizedHint && audit.score >= 65) return { quality: 'good', evidence: ['The site is secure and fits phone screens.'] };
  if (!broken && audit.score >= 45) return { quality: 'decent', evidence: ['The site works and is secure, but some checks failed.'] };
  return { quality: 'poor', evidence: audit.deficiencies.slice(0, 4) };
}
