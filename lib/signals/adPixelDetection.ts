import { EnrichmentOutput, HarvestedSignal } from '../../src/types';

/**
 * Stage 0 — free, local, pure. No network calls.
 *
 * Detects paid-acquisition and commerce technology by case-insensitive substring
 * match over HTML already captured for the lead. The critical rule: a bare GA4
 * analytics tag is NOT proof of ad spend and must never be upgraded to an
 * ad-conversion signal — it is emitted as `analytics_only` (weak) only.
 *
 * The caller supplies the raw HTML per page (enrichment persists page metadata
 * on `websiteCrawl.pages` but not the raw bodies, so the harvester sources HTML
 * as a free Stage-0 read and passes it in here). Booking SaaS is read from the
 * existing enrichment booking detection rather than from HTML.
 */
export interface PixelDetectionPage {
  url: string;
  html: string;
}

interface Hit {
  found: boolean;
  url: string | null;
  evidence: string;
}

function scan(pages: PixelDetectionPage[], test: (html: string) => string | null): Hit {
  for (const page of pages) {
    const html = (page.html || '').toLowerCase();
    if (!html) continue;
    const evidence = test(html);
    if (evidence) return { found: true, url: page.url || null, evidence };
  }
  return { found: false, url: null, evidence: '' };
}

/** Meta Pixel: connect.facebook.net, fbevents.js, fbq( */
function metaPixelToken(html: string): string | null {
  if (html.includes('connect.facebook.net')) return 'connect.facebook.net';
  if (html.includes('fbevents.js')) return 'fbevents.js';
  if (html.includes('fbq(')) return 'fbq(';
  return null;
}

/**
 * Google Ads conversion: `AW-` immediately following gtag('config','
 * (quote/space tolerant), or googleads.g.doubleclick.net, or gtag/js?id=AW-.
 */
const GTAG_AW_CONFIG = /gtag\(\s*['"]config['"]\s*,\s*['"]aw-/i;
function googleAdsToken(html: string): string | null {
  if (GTAG_AW_CONFIG.test(html)) return "gtag('config','AW-";
  if (html.includes('googleads.g.doubleclick.net')) return 'googleads.g.doubleclick.net';
  if (html.includes('gtag/js?id=aw-')) return 'gtag/js?id=AW-';
  return null;
}

/** TikTok pixel: analytics.tiktok.com */
function tiktokToken(html: string): string | null {
  return html.includes('analytics.tiktok.com') ? 'analytics.tiktok.com' : null;
}

/** Bare GA4 / Universal Analytics with no ad-conversion pixel. */
function analyticsOnlyToken(html: string): string | null {
  if (html.includes('gtag/js?id=g-')) return 'gtag/js?id=G-';
  if (html.includes('google-analytics.com/analytics.js')) return 'google-analytics.com/analytics.js';
  return null;
}

/** Ecommerce / payment platforms. */
function ecommerceToken(html: string): string | null {
  const tokens = ['cdn.shopify.com', 'shopify.js', 'woocommerce', 'wp-content/plugins/woocommerce', 'stripe.com/v3', 'checkout.stripe.com'];
  for (const token of tokens) if (html.includes(token)) return token;
  return null;
}

/** Marketplace / Aggregator platform profiles. */
function aggregatorToken(html: string): string | null {
  const platforms = [
    { token: 'booksy.com', name: 'Booksy' },
    { token: 'zocdoc.com', name: 'Zocdoc' },
    { token: 'fresha.com', name: 'Fresha' },
    { token: 'treatwell.', name: 'Treatwell' },
    { token: 'thumbtack.com', name: 'Thumbtack' },
    { token: 'angi.com', name: 'Angi' },
    { token: 'angieslist.com', name: 'Angi' },
    { token: 'houzz.com', name: 'Houzz' },
    { token: 'doctolib.', name: 'Doctolib' },
    { token: 'practo.com', name: 'Practo' },
    { token: 'marham.pk', name: 'Marham' },
    { token: 'oladoc.com', name: 'Oladoc' },
    { token: 'styleseat.com', name: 'StyleSeat' },
    { token: 'vagaro.com', name: 'Vagaro' },
    { token: 'mindbodyonline.com', name: 'Mindbody' },
    { token: 'classpass.com', name: 'ClassPass' },
  ];
  for (const { token, name } of platforms) {
    if (html.includes(token)) return name;
  }
  return null;
}

export function detectAdPixels(pages: PixelDetectionPage[], enrichment: EnrichmentOutput, discoveredUrls: string[] = []): HarvestedSignal[] {
  const observedAt = new Date().toISOString();
  const signals: HarvestedSignal[] = [];
  const safePages = Array.isArray(pages) ? pages : [];

  const meta = scan(safePages, metaPixelToken);
  if (meta.found) {
    signals.push({ kind: 'money', type: 'meta_pixel', strength: 'strong', weight: 30, detail: `Meta Pixel detected (${meta.evidence}).`, value: { token: meta.evidence }, source: 'local_html', sourceUrl: meta.url, observedAt, corroborated: false });
  }

  const googleAds = scan(safePages, googleAdsToken);
  if (googleAds.found) {
    signals.push({ kind: 'money', type: 'google_ads_pixel', strength: 'strong', weight: 35, detail: `Google Ads conversion tag detected (${googleAds.evidence}).`, value: { token: googleAds.evidence }, source: 'local_html', sourceUrl: googleAds.url, observedAt, corroborated: false });
  }

  const tiktok = scan(safePages, tiktokToken);
  if (tiktok.found) {
    signals.push({ kind: 'money', type: 'tiktok_pixel', strength: 'medium', weight: 20, detail: `TikTok pixel detected (${tiktok.evidence}).`, value: { token: tiktok.evidence }, source: 'local_html', sourceUrl: tiktok.url, observedAt, corroborated: false });
  }

  // Analytics alone does not prove ad spend. Only emit when NO Google Ads
  // conversion tag was found; never upgrade a bare GA4 tag.
  if (!googleAds.found) {
    const analytics = scan(safePages, analyticsOnlyToken);
    if (analytics.found) {
      signals.push({ kind: 'money', type: 'analytics_only', strength: 'weak', weight: 5, detail: `Web analytics only, no ad-conversion pixel (${analytics.evidence}).`, value: { token: analytics.evidence }, source: 'local_html', sourceUrl: analytics.url, observedAt, corroborated: false });
    }
  }

  const ecommerce = scan(safePages, ecommerceToken);
  if (ecommerce.found) {
    signals.push({ kind: 'money', type: 'ecommerce_platform', strength: 'medium', weight: 25, detail: `Ecommerce/payment platform detected (${ecommerce.evidence}).`, value: { token: ecommerce.evidence, platform: enrichment.detectedEcommercePlatform ?? null }, source: 'local_html', sourceUrl: ecommerce.url, observedAt, corroborated: false });
  }

  // Booking SaaS comes from the existing enrichment booking detection.
  if (enrichment.bookingProvider || enrichment.bookingDetectionStatus === 'present') {
    const firstUrl = safePages[0]?.url ?? enrichment.websiteCrawl?.pages?.[0]?.url ?? null;
    signals.push({ kind: 'money', type: 'booking_saas', strength: 'medium', weight: 25, detail: `Paid booking software detected${enrichment.bookingProvider ? ` (${enrichment.bookingProvider})` : ''}.`, value: { provider: enrichment.bookingProvider ?? null }, source: 'local_html', sourceUrl: firstUrl, observedAt, corroborated: false });
  }

  // Aggregator / marketplace listing detection
  const aggregator = scan(safePages, aggregatorToken);
  const externalAggregator = (Array.isArray(discoveredUrls) ? discoveredUrls : [])
    .map((url) => ({ url, platform: aggregatorToken(String(url).toLowerCase()) }))
    .find((entry) => Boolean(entry.platform));
  if (aggregator.found || externalAggregator) {
    const platform = aggregator.found ? aggregator.evidence : externalAggregator!.platform!;
    signals.push({ kind: 'money', type: 'aggregator_listing', strength: 'medium', weight: 20, detail: `Aggregator/marketplace listing detected (${platform}).`, value: { marketplace: platform, detection: aggregator.found ? 'website_html' : 'discovered_link' }, source: 'local_html', sourceUrl: aggregator.url || externalAggregator?.url || null, observedAt, corroborated: false });
  }

  return signals;
}

export function detectAdsToWeakLanding(signals: HarvestedSignal[], enrichment: EnrichmentOutput, websiteUrl: string | null): HarvestedSignal | null {
  const observedAt = new Date().toISOString();
  const acquisitionSignals = signals.filter((s) => s.kind === 'money' && ['meta_active_ads', 'meta_sustained_ads', 'google_ads_pixel', 'meta_pixel', 'tiktok_pixel'].includes(s.type));
  const hasAds = acquisitionSignals.length > 0;
  if (!hasAds) return null;

  const pageSpeedScore = enrichment.pageSpeed?.performanceScore;
  const isMobileDegraded = enrichment.inquiryPathAudit?.mobileStatus === 'degraded' || (typeof pageSpeedScore === 'number' && pageSpeedScore < 50);
  const isPathBroken = enrichment.inquiryPathAudit?.bookingStatus === 'broken' || enrichment.inquiryPathAudit?.formStatus === 'broken' || enrichment.inquiryPathAudit?.quoteStatus === 'broken';
  const isPathMissing = enrichment.inquiryPathAudit?.bookingStatus === 'missing' || enrichment.inquiryPathAudit?.formStatus === 'missing' || enrichment.inquiryPathAudit?.quoteStatus === 'missing' || enrichment.inquiryPathAudit?.overallStatus === 'missing';
  const isSiteMissing = enrichment.hasWebsite === false || enrichment.websiteExistenceStatus === 'none' || enrichment.websiteExistenceStatus === 'inaccessible';

  if (isMobileDegraded || isPathBroken || isPathMissing || isSiteMissing) {
    const issueReason = isSiteMissing
      ? 'Paid ads/pixels detected without a verified functional website'
      : isPathBroken
      ? 'Acquisition traffic detected against a broken booking/inquiry path'
      : isPathMissing
      ? 'Acquisition traffic detected without a booking, quote, or inquiry path'
      : 'Paid ads running to a degraded mobile/slow landing page';

    return {
      kind: 'pain',
      type: 'ads_to_weak_landing',
      strength: 'strong',
      weight: 40,
      detail: `Potential acquisition-to-inquiry loss: ${issueReason}. This is diagnostic evidence, not proof of paid spend or lost lead volume.`,
      value: { acquisitionSignals: acquisitionSignals.map((signal) => signal.type), isMobileDegraded, isPathBroken, isPathMissing, isSiteMissing, pageSpeedScore },
      source: 'local_html',
      sourceUrl: websiteUrl,
      observedAt,
      corroborated: true,
    };
  }

  return null;
}
