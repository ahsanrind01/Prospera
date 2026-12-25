import { EnrichmentOutput, HarvestedSignal, RawLeadData, SiteToolKind } from '../../src/types';
import { ageDaysFromTimestamp } from './recency';

/** What the business's own website shows, from the facts stored when it was read. No network. */
export function detectWebsiteSignals(enrichment: EnrichmentOutput, raw: RawLeadData): HarvestedSignal[] {
  const observedAt = new Date().toISOString();
  const signals: HarvestedSignal[] = [];
  const add = (kind: 'money' | 'pain', type: string, strength: HarvestedSignal['strength'], weight: number, detail: string, value: unknown = null) =>
    signals.push({ kind, type, strength, weight, detail, value, source: 'local_html', sourceUrl: raw.website || null, observedAt, corroborated: false });

  // Money: the business pays to be found, or pays for tools that handle customers.
  const tags = enrichment.adTags;
  if (tags?.googleAds) add('money', 'google_ads_pixel', 'strong', 35, 'The site measures clicks from Google Ads.');
  if (tags?.metaPixel) add('money', 'meta_pixel', 'strong', 30, 'The site measures clicks from Facebook and Instagram ads.');
  if (tags?.tiktokPixel) add('money', 'tiktok_pixel', 'medium', 20, 'The site measures clicks from TikTok ads.');

  const tools = (kind: SiteToolKind) => (enrichment.siteTools || []).filter((tool) => tool.kind === kind).map((tool) => tool.name);
  const addTool = (kind: SiteToolKind, type: string, weight: number, say: (names: string) => string, extra: string[] = []) => {
    const names = [...new Set([...tools(kind), ...extra])];
    if (names.length) add('money', type, weight >= 30 ? 'strong' : 'medium', weight, say(names.join(', ')), { tools: names });
  };
  addTool('call_tracking', 'call_tracking', 35, (names) => `The business pays for call tracking (${names}), so phone calls are worth money to it.`);
  addTool('field_service', 'field_service_software', 25, (names) => `The business runs its jobs with ${names}.`);
  addTool('booking', 'booking_saas', 25, (names) => `Customers book through ${names}.`, enrichment.bookingProvider ? [enrichment.bookingProvider] : []);
  addTool('lead_marketplace', 'aggregator_listing', 20, (names) => `The business gets customers from ${names}.`);
  if (enrichment.detectedEcommercePlatform) add('money', 'ecommerce_platform', 'medium', 15, `The site sells online with ${enrichment.detectedEcommercePlatform}.`, { platform: enrichment.detectedEcommercePlatform });
  if (enrichment.hiringSignal) add('money', 'hiring_signal', 'weak', 15, 'The site says that the business is hiring.');

  // Pain: a customer who wants to buy has no working way in.
  const paths = enrichment.inquiryPathAudit;
  const proof = (paths?.failureReasons || []).slice(0, 2).join(' ');
  if (enrichment.possibleWebsite) {
    // A site with this name exists. Until we know whose it is, "no website" could be false.
  } else if (enrichment.hasWebsite === false || enrichment.websiteExistenceStatus === 'none') {
    add('pain', 'no_website_or_dead', 'strong', 30, 'The business profile lists no website.');
  } else if (enrichment.unreadReason === 'gone' || enrichment.websiteExistenceStatus === 'suspicious_domain') {
    add('pain', 'no_website_or_dead', 'strong', 45, `The business profile sends customers to ${raw.website}, but no website is there.`, { gone: true });
  }
  const open = ['exists', 'free_subdomain', 'legacy_hosting'].includes(enrichment.websiteExistenceStatus || '');
  if (enrichment.sslStatus === 'https_invalid_certificate') add('pain', 'no_secure_connection', 'strong', 40, 'Browsers warn that the security certificate of the website is not valid.', { invalid: true });
  else if (open && enrichment.sslStatus === 'http_only') add('pain', 'no_secure_connection', 'strong', 35, 'The website has no secure address (HTTPS), so browsers warn visitors before they open it.');
  if (paths?.bookingStatus === 'broken') add('pain', 'booking_path_broken', 'strong', 45, `The booking link on the site does not work. ${proof}`.trim());
  if (paths?.formStatus === 'broken') add('pain', 'inquiry_form_broken', 'strong', 45, `The contact page that the site links to does not work. ${proof}`.trim());
  if (enrichment.websiteExistenceStatus === 'exists') {
    if (paths?.bookingStatus === 'missing') add('pain', 'no_booking_capability', 'medium', 20, 'The site has no online booking.');
    if (paths?.formCaptureRisk?.level === 'at_risk') add('pain', 'form_capture_at_risk', 'medium', 25, paths.formCaptureRisk.reasons.join(' '), { capped: true });
    if (paths?.mobileStatus === 'degraded') add('pain', 'inquiry_path_mobile_failure', 'medium', 20, 'The site is not set up for phone screens.');
  }
  return signals;
}

/** An ad that was seen longer ago may have ended. */
const AD_IS_CURRENT_DAYS = 90;

/** An ad that Google showed. A tag on the website can be years old; an ad costs money today. */
export function detectGoogleAds(raw: RawLeadData): HarvestedSignal[] {
  const ad = raw.googleAds;
  if (!ad || (ageDaysFromTimestamp(ad.observedAt) ?? 0) > AD_IS_CURRENT_DAYS) return [];
  const local = ad.kind === 'local_services';
  return [{
    kind: 'money', type: local ? 'local_services_ads' : 'google_ads_active', strength: 'strong', weight: local ? 50 : 45,
    detail: ad.detail, value: { kind: ad.kind || 'search' },
    source: ad.kind === 'maps' ? 'apify_maps' : 'google_search', sourceUrl: ad.sourceUrl, observedAt: ad.observedAt, corroborated: false,
  }];
}

const PAID_TRAFFIC = new Set(['google_ads_active', 'google_ads_pixel', 'meta_pixel', 'tiktok_pixel']);

/**
 * The business pays for visitors who then meet a broken or missing contact path,
 * or a page that is very slow on a phone. A site that we could not read proves nothing.
 */
export function detectAdsToWeakLanding(signals: HarvestedSignal[], enrichment: EnrichmentOutput, websiteUrl: string | null): HarvestedSignal | null {
  const paid = signals.filter((signal) => signal.kind === 'money' && PAID_TRAFFIC.has(signal.type));
  if (!paid.length) return null;
  const paths = enrichment.inquiryPathAudit;
  const speed = enrichment.pageSpeed?.performanceScore;
  const [weight, problem] =
    paths?.bookingStatus === 'broken' || paths?.formStatus === 'broken' ? [45, 'the booking or contact link does not work'] as const
      : enrichment.websiteExistenceStatus === 'exists' && paths?.bookingStatus === 'missing' && paths.formStatus === 'missing' ? [40, 'the site has no form and no online booking'] as const
        : typeof speed === 'number' && speed < 40 ? [20, `the page is very slow on a phone (Google speed score ${Math.round(speed)} of 100)`] as const
          : [0, ''] as const;
  if (!weight) return null;
  return {
    kind: 'pain', type: 'ads_to_weak_landing', strength: weight >= 40 ? 'strong' : 'medium', weight,
    detail: `The business advertises, but ${problem}.`,
    value: { paidTraffic: paid.map((signal) => signal.type), pageSpeedScore: speed ?? null, problem },
    source: 'local_html', sourceUrl: websiteUrl, observedAt: new Date().toISOString(),
    // The page is one source. An ad that Google showed is the second one.
    corroborated: paid.some((signal) => signal.source !== 'local_html'),
  };
}
