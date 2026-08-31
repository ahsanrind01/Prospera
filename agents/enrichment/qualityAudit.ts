import {
  WebsiteQuality,
  WebsiteAuditDimension,
  WebsiteAuditScore,
  ConversionOpportunity,
  RawLeadData,
} from '../../src/types';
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
      const base = words < 200 ? 1 : words < 800 ? 4 : words < 2000 ? 7 : 9;
      const depthBonus = Math.min(1, Math.max(0, (scraped.pageCount || 1) - 1) * 0.25);
      const score = Math.min(10, base + depthBonus + Number(Boolean(scraped.seoData.title)) * 0.5 + Number(Boolean(scraped.seoData.h1)) * 0.5);
      return auditDimension(10, score, 'observed', 'medium', [words < 200 ? `Thin visible content (${words} words inspected)` : '', !scraped.seoData.h1 ? 'Missing clear H1 service heading' : '', (scraped.pageCount || 1) <= 1 ? 'Only one page was inspected; service depth is unverified' : ''].filter(Boolean), [`${words} visible words inspected across ${scraped.pageCount || 1} page(s)`, `Page types inspected: ${(scraped.pageTypes || ['home']).join(', ')}`]);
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

/** Detects concrete customer-conversion losses from corroborated business and website signals. */
export function detectConversionOpportunities(lead: RawLeadData, scraped: ScrapedSignals): ConversionOpportunity[] {
  const opportunities: ConversionOpportunity[] = [];
  const category = `${lead.category || ''} ${lead.name || ''}`.toLowerCase();
  const highReviewBusiness = (lead.userRatingsTotal || 0) >= 50 || (lead.rating || 0) >= 4.2;
  const activeSocial = Boolean(lead.socialProfile || lead.socialLinks?.length || lead.socialDiscovery?.instagramHandle || scraped.detectedSocials.length >= 1);
  const uncertain = ['js_rendered_uncertain', 'inaccessible'].includes(scraped.websiteExistenceStatus);
  const add = (opportunity: ConversionOpportunity) => opportunities.push(opportunity);

  if (!uncertain && scraped.hasWebsite && !scraped.hasBookingOrPayment && highReviewBusiness && (scraped.features.hasPhoneCta || Boolean(lead.phone))) {
    const isRestaurant = /restaurant|cafe|bakery|bar|food|diner|pizza|takeout|catering/.test(category);
    add({ type: isRestaurant ? 'reservation_system' : 'online_booking', title: isRestaurant ? 'Online reservation system' : 'Online appointment system', severity: 'high', confidence: 0.9, evidence: [`${lead.userRatingsTotal || 0} public reviews or strong rating indicates existing demand`, 'No booking or reservation capability was detected', 'Customers are primarily directed to call or use a basic contact path'], recommendedSolution: isRestaurant ? 'Reservation and table-booking integration' : 'Online appointment and scheduling integration', outreachAngle: isRestaurant ? 'Make it easier for customers to reserve without calling' : 'Make it easier for customers to book without calling during business hours' });
  }

  if (!uncertain && /restaurant|cafe|bakery|bar|food|diner|pizza|takeout|catering/.test(category) && !scraped.features.hasOnlineOrderingOrShop && activeSocial) {
    add({ type: 'online_ordering', title: 'Online ordering funnel', severity: highReviewBusiness ? 'high' : 'medium', confidence: highReviewBusiness ? 0.88 : 0.72, evidence: ['Food-service business signals detected', activeSocial ? 'Active social presence detected' : 'Business has a public digital presence', 'No online ordering or checkout capability was detected'], recommendedSolution: 'Mobile-first online ordering and payment integration', outreachAngle: 'Turn social interest into direct orders instead of sending customers to phone-only ordering' });
  }

  if (!uncertain && scraped.hasWebsite && !scraped.features.hasContactForm && !scraped.features.hasQuoteRequest) {
    add({ type: 'quote_intake', title: 'Quote or enquiry intake form', severity: highReviewBusiness ? 'high' : 'medium', confidence: highReviewBusiness ? 0.84 : 0.7, evidence: ['A public business website was inspected', 'No verified quote request or enquiry form was detected', scraped.features.hasPhoneCta || lead.phone ? 'Primary conversion path is phone-based' : 'No direct conversion path was detected'], recommendedSolution: 'Short service-specific quote or consultation intake form', outreachAngle: 'Capture enquiries from visitors who are not ready to call immediately' });
  }

  if (!uncertain && scraped.hasWebsite && activeSocial && !scraped.hasBookingOrPayment && !scraped.features.hasContactForm) {
    add({ type: 'social_to_website_funnel', title: 'Social-to-website conversion funnel', severity: highReviewBusiness ? 'high' : 'medium', confidence: highReviewBusiness ? 0.86 : 0.7, evidence: ['Active social presence detected', 'No booking, ordering, or lead-capture path was detected on the website'], recommendedSolution: 'Campaign landing page with tracked CTA, booking, ordering, or enquiry flow', outreachAngle: 'Give existing social attention a measurable path to enquiries or bookings' });
  }

  if (!uncertain && scraped.hasWebsite && !scraped.mobileOptimizedHint && (scraped.features.hasPhoneCta || scraped.features.hasContactForm || lead.phone)) {
    add({ type: 'mobile_conversion', title: 'Mobile conversion repair', severity: 'high', confidence: 0.82, evidence: ['Responsive mobile layout heuristics failed', 'A phone or contact path exists that mobile visitors may struggle to use'], recommendedSolution: 'Responsive mobile redesign with one-tap conversion actions', outreachAngle: 'Improve the path from mobile visitors to calls, enquiries, or bookings' });
  }

  if (!uncertain && scraped.hasWebsite && scraped.detectedEcommercePlatform === null && /shop|store|retail|boutique|product|fashion|jewel|furniture/.test(category) && !scraped.features.hasOnlineOrderingOrShop) {
    add({ type: 'ecommerce_enablement', title: 'E-commerce enablement', severity: 'medium', confidence: 0.68, evidence: ['Retail or product-oriented business signals detected', 'No product catalog, cart, checkout, or online ordering capability was detected'], recommendedSolution: 'Product catalog and checkout experience', outreachAngle: 'Let customers browse and purchase without leaving the business website' });
  }

  return opportunities.slice(0, 5);
}

export function deriveWebsiteQuality(scraped: ScrapedSignals, modelQuality: WebsiteQuality, audit: WebsiteAuditScore): { quality: WebsiteQuality; evidence: string[] } {
  if (!scraped.hasWebsite || ['none', 'suspicious_domain'].includes(scraped.websiteExistenceStatus)) {
    return { quality: 'none', evidence: ['No usable owned website was verified.'] };
  }
  if (['inaccessible', 'js_rendered_uncertain'].includes(scraped.websiteExistenceStatus)) {
    return { quality: 'decent', evidence: ['Website quality is provisional because the page could not be fully inspected; model quality claims were capped to avoid treating unverified features as observed.'] };
  }
  const severeTechnicalFailure = scraped.sslStatus === 'http_only' || scraped.sslStatus === 'https_invalid_certificate' || scraped.statusCode === undefined || scraped.statusCode >= 500 || scraped.websiteExistenceStatus === 'legacy_hosting';
  if (severeTechnicalFailure) return { quality: 'poor', evidence: audit.deficiencies.slice(0, 4) };
  if (audit.score >= 80 && scraped.mobileOptimizedHint && scraped.sslStatus === 'https') return { quality: 'excellent', evidence: ['HTTPS, responsive layout, and strong measured website signals were observed.'] };
  if (audit.score >= 65 && scraped.mobileOptimizedHint && scraped.sslStatus === 'https') return { quality: 'good', evidence: ['Website is reachable over HTTPS with responsive layout; remaining gaps are optimization opportunities.'] };
  if (audit.score >= 45 && scraped.sslStatus === 'https') return { quality: 'decent', evidence: ['Website is functional and secure, with measurable SEO, trust, or conversion gaps.'] };
  return { quality: modelQuality === 'excellent' ? 'decent' : modelQuality, evidence: audit.deficiencies.slice(0, 4) };
}
