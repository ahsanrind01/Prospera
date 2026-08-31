import { RawLeadData } from '../../src/types';
import { normalizeName, normalizeE164Phone, getLeadBlockingKeys, isDuplicateLead } from '../../lib/leadEngine/dedupe';
import { ApifyMapsResult, ApifyRunResponse } from '../../lib/budget/apifyClient';
import { canonicalizeWebsiteUrl } from '../enrichment/lib/websiteUrl';
import { getFinderThresholds } from './lib/finderConfig';
import { annotateLeadEligibility } from './eligibility';
import { classifyAddressGeography } from './geography';
import { validateCategoryRelevance } from './category';
import { annotatePrequalification, calculateCandidateRank } from './prequalification';
import { isPlausibleBusinessEmail } from '../../lib/leadEngine/emailSanity';

/**
 * Maps raw Apify Google Places scraper item into RawLeadData.
 * Initializes candidate as unverified/observed until verified through cheap gates.
 */
export function mapApifyResultToRawLead(
  item: ApifyMapsResult,
  city: string,
  category: string,
  provenance?: ApifyRunResponse['provenance'],
  country?: string
): RawLeadData {
  const name = item.title || item.name || `${category} Business`;
  // Search context is not a physical address. Keep the canonical address
  // empty when the provider did not actually return one.
  const address = item.address || item.formattedAddress || '';
  const rawPhone = item.phone || item.phoneUnformatted || '';
  const phone = normalizeE164Phone(rawPhone, item.countryCode || item.country || country || city);
  const hasPhoneField = Object.prototype.hasOwnProperty.call(item, 'phone') || Object.prototype.hasOwnProperty.call(item, 'phoneUnformatted');
  const hasWebsiteField = Object.prototype.hasOwnProperty.call(item, 'website');

  const socialLinks = [
    item.website,
    item.facebook,
    item.facebookUrl,
    item.instagram,
    item.instagramUrl,
    item.tiktok,
    item.youtube,
    item.linkedin,
    item.linkedinUrl,
    item.twitter,
    item.twitterUrl,
    item.x,
    item.xUrl,
  ]
    .filter((value): value is string => typeof value === 'string' && /^https?:\/\//i.test(value))
    .map((url) => {
      const lower = url.toLowerCase();
      const platform = lower.includes('facebook.com') ? 'facebook' : lower.includes('instagram.com') ? 'instagram' : lower.includes('tiktok.com') ? 'tiktok' : lower.includes('youtube.com') ? 'youtube' : lower.includes('linkedin.com') ? 'linkedin' : (lower.includes('twitter.com') || lower.includes('x.com')) ? 'x' : null;
      return platform ? { platform: platform as 'facebook' | 'instagram' | 'tiktok' | 'youtube' | 'linkedin' | 'x', url, source: 'directory' as const } : null;
    })
    .filter(Boolean) as NonNullable<RawLeadData['socialLinks']>;
  const uniqueSocialLinks = Array.from(new Map(socialLinks.map((link) => [`${link.platform}:${link.url}`, link])).values());

  const website = canonicalizeWebsiteUrl(item.website);

  const lat = item.location?.lat ?? item.lat ?? item.latitude;
  const lon = item.location?.lng ?? item.lng ?? item.longitude;

  // OPTION A (orchestrator decision 2026-08-30): surface the contact email
  // when the Apify actor extracts one from the Google place detail page.
  // The actor emits email under several possible shapes depending on its
  // version and the contact-extraction flags the operator enabled. We match
  // every shape we have seen in production so a single shape change does not
  // silently break email visibility.
  const detectedEmailFromApify = pickApifyContactEmail(item);
  const detectedEmailFromEditorial = pickApifyEditorialEmail(item);
  const detectedEmail = detectedEmailFromApify || detectedEmailFromEditorial || '';

  const placeId =
    item.placeId ||
    item.cid ||
    item.id ||
    `apify_${city.toLowerCase().replace(/\s+/g, '_')}_${normalizeName(name)}`;

  const rating =
    typeof item.totalScore === 'number'
      ? item.totalScore
      : typeof item.stars === 'number'
      ? item.stars
      : item.rating;

  const userRatingsTotal =
    typeof item.reviewsCount === 'number' ? item.reviewsCount : item.userRatingsTotal;

  const datedSignals = [item.openingDate, item.dateOpened, item.dateEstablished, item.firstReviewDate]
    .map((value) => (value ? new Date(String(value)) : null))
    .filter((value): value is Date => Boolean(value && !Number.isNaN(value.getTime())));
  const datedReviews = [...(Array.isArray(item.reviews) ? item.reviews : []), ...(Array.isArray(item.latestReviews) ? item.latestReviews : [])]
    .map((review: any) => review?.publishedAt || review?.publishedAtDate || review?.date || review?.datePublished)
    .map((value) => (value ? new Date(String(value)) : null))
    .filter((value): value is Date => Boolean(value && !Number.isNaN(value.getTime())));
  const earliestObservedDate = [...datedSignals, ...datedReviews].sort((a, b) => a.getTime() - b.getTime())[0];
  const freshnessAgeDays = earliestObservedDate ? Math.floor((Date.now() - earliestObservedDate.getTime()) / 86400000) : null;
  const freshnessThresholds = getFinderThresholds();
  const businessFreshness = earliestObservedDate && freshnessAgeDays !== null && freshnessAgeDays <= freshnessThresholds.recentBusinessDays && (userRatingsTotal || 0) <= 50
    ? {
        status: 'recently_opened' as const,
        score: Math.max(0, Math.min(100, 100 - Math.round((freshnessAgeDays / freshnessThresholds.recentBusinessDays) * 50))),
        evidence: [`Earliest observed opening/review date: ${earliestObservedDate.toISOString().slice(0, 10)}`, `Only ${userRatingsTotal || 0} public reviews were observed at discovery`],
        observedAt: new Date().toISOString(),
        source: datedSignals.length ? 'apify_google_maps' as const : 'inferred_review_history' as const,
      }
    : earliestObservedDate
    ? {
        status: 'established' as const,
        score: Math.max(0, Math.min(100, (freshnessAgeDays || 0) > freshnessThresholds.establishedBusinessDays ? 15 : 35)),
        evidence: [`Earliest observed opening/review date: ${earliestObservedDate.toISOString().slice(0, 10)}`],
        observedAt: new Date().toISOString(),
        source: datedSignals.length ? 'apify_google_maps' as const : 'inferred_review_history' as const,
      }
    : {
        status: 'unknown' as const,
        score: null,
        evidence: ['No reliable opening date or review-history date was supplied by the directory source'],
        observedAt: new Date().toISOString(),
        source: 'unknown' as const,
      };

  let openingHours: { day: string; hours: string }[] | undefined;
  if (Array.isArray(item.openingHours)) {
    openingHours = item.openingHours.map((h: any) => ({
      day: h.day || h.dayName || '',
      hours: h.hours || h.time || '',
    }));
  }

  let businessStatus: 'OPERATIONAL' | 'CLOSED_TEMPORARILY' | 'CLOSED_PERMANENTLY' | undefined;
  if (item.businessStatus) {
    const statusUpper = String(item.businessStatus).toUpperCase();
    if (statusUpper.includes('CLOSED_PERMANENTLY') || statusUpper.includes('PERMANENTLY')) {
      businessStatus = 'CLOSED_PERMANENTLY';
    } else if (statusUpper.includes('CLOSED_TEMPORARILY') || statusUpper.includes('TEMPORARILY')) {
      businessStatus = 'CLOSED_TEMPORARILY';
    } else if (statusUpper.includes('OPERATIONAL') || statusUpper.includes('OPEN')) {
      businessStatus = 'OPERATIONAL';
    }
  }

  const popularTimesAvailable = Boolean(
    item.popularTimesHistogram || item.popularTimesLiveText || item.popularTimesLivePercent
  );

  const rawLead: RawLeadData = {
    placeId,
    name,
    address,
    searchCityContext: city,
    phone,
    website,
    email: detectedEmail || null,
    lat,
    lon,
    city,
    country: item.country || item.countryCode || country || undefined,
    fieldAvailability: {
      phone: hasPhoneField ? (phone ? 'observed' : 'empty') : 'unknown',
      website: hasWebsiteField ? (website ? 'observed' : 'empty') : 'unknown',
      // 'observed' only when the provider actually published a usable address.
      // 'unknown' (not 'empty') when absent, because the provider omitting the
      // field is not evidence that the business has no email.
      email: detectedEmail ? 'observed' : 'unknown',
    },
    category,
    rating,
    userRatingsTotal,
    types: Array.isArray(item.categories) && item.categories.length > 0
      ? item.categories
      : item.categoryName
      ? [item.categoryName]
      : [],
    isSynthetic: Boolean((item as any).isSynthetic) || provenance?.actorId === 'mock/google-maps',
    isEstimatedFromHeuristic: false,
    verificationStatus: 'unverified',
    openingHours,
    businessStatus,
    priceLevel: item.price || item.priceLevel,
    popularTimesAvailable,
    googleMapsUrl: item.url || item.googleMapsUrl,
    thumbnailUrl: item.imageUrl || item.thumbnailUrl || item.image,
    discoverySource: 'apify_google_maps',
    socialLinks: uniqueSocialLinks,
    businessFreshness,
    discoverySources: detectedEmail
      ? ['apify_google_maps', 'apify_contact_email']
      : ['apify_google_maps'],
    geographyStatus: 'unverified',
    apifyRunId: provenance?.runId || null,
    apifyDatasetId: provenance?.datasetId || null,
    discoveryEvidence: [address, phone, website || '', item.url || item.googleMapsUrl || '', ...uniqueSocialLinks.map((link) => link.url)].filter(Boolean),
    sourceObservations: [{
      sourceKind: 'google_maps',
      provider: 'apify',
      actorId: provenance?.actorId || 'unknown',
      runId: provenance?.runId || null,
      datasetId: provenance?.datasetId || null,
      datasetItemId: item.id || null,
      sourceUrl: item.url || item.googleMapsUrl || null,
      observedAt: provenance?.retrievedAt || new Date().toISOString(),
    }],
    publicReviewSnippets: (Array.isArray(item.reviews) ? item.reviews : Array.isArray(item.latestReviews) ? item.latestReviews : [])
      .map((review: any) => ({
        text: String(review.text || review.textTranslated || review.reviewText || review.comment || '').trim(),
        rating: typeof review.rating === 'number' ? review.rating : undefined,
        publishedAt: review.publishedAt || review.publishedAtDate || review.date || null,
        sourceUrl: review.url || item.url || item.googleMapsUrl || null,
        source: 'apify_google_maps' as const,
      }))
      .filter((review: { text: string }) => review.text.length > 0)
      .slice(0, 100),
  };

  return annotateLeadEligibility(rawLead);
}

/**
 * Pulls the first email-shaped string we recognise from a single Apify
 * place-detail row. We do not synthesise patterns here — this returns
 * ONLY what the actor emitted for this business.
 *
 * Order of preference:
 *   1. contactInfo.email / contact.email (Google "Contact" panel)
 *   2. contactInfo.emails / emails (collected)
 *   3. editorials.summary (the famous "From the owner" paragraph, regex-extract)
 *   4. about.email / *about* blocks
 *
 * The function is defensive against the actor's various casing conventions
 * because the actor emits fields under different case schemes between
 * versions. Any candidate IS validated through a mechanical sanity regex
 * before being returned so we never silently accept garbage.
 */
function pickApifyContactEmail(item: ApifyMapsResult | Record<string, unknown>): string {
  const candidates: Array<unknown> = [
    (item as any).email,
    (item as any).contactEmail,
    (item as any).contact?.email,
    (item as any).contactInfo?.email,
    (item as any).contact_info?.email,
    (item as any).contact_data?.email,
    (item as any).contactData?.email,
    (item as any).placeDetail?.contact?.email,
    (item as any).details?.contact?.email,
    (item as any).businessEmail,
  ];
  for (const value of candidates) {
    if (typeof value === 'string' && isPlausibleBusinessEmail(value)) return value.trim().toLowerCase();
  }
  // Multi-email shapes.
  const listCandidates: unknown[] = [
    (item as any).emails,
    (item as any).contactInfo?.emails,
    (item as any).contact?.emails,
    (item as any).contact_emails,
  ];
  for (const value of listCandidates) {
    if (Array.isArray(value)) {
      for (const entry of value) {
        if (typeof entry === 'string' && isPlausibleBusinessEmail(entry)) return entry.trim().toLowerCase();
        if (entry && typeof entry === 'object' && isPlausibleBusinessEmail((entry as any).email || (entry as any).value || (entry as any).address)) {
          return String((entry as any).email || (entry as any).value || (entry as any).address).trim().toLowerCase();
        }
      }
    }
  }
  return '';
}

function pickApifyEditorialEmail(item: ApifyMapsResult | Record<string, unknown>): string {
  const editorial = (item as any).editorials?.summary
    || (item as any).editorial_summary
    || (item as any).editorialSummary
    || (item as any).about?.summary
    || (item as any).about?.description
    || '';
  if (!editorial || typeof editorial !== 'string') return '';
  const match = String(editorial).match(/[^\s@"'<>,]+@[^\s@"'<>,]+\.[^\s@"'<>,]+/);
  return match && isPlausibleBusinessEmail(match[0]) ? match[0].trim().toLowerCase() : '';
}

// The email-sanity rule lives in lib/leadEngine/emailSanity.ts so the Apify
// provider layer and this mapping layer apply exactly the same acceptance
// test. That keeps the observability count in the trace identical to the
// number of leads that actually receive an email field.
export function markSourceMetadata(lead: RawLeadData, source: RawLeadData['discoverySource'], geographyStatus: RawLeadData['geographyStatus']): RawLeadData {
  const sources = Array.from(new Set([...(lead.discoverySources || []), source].filter(Boolean))) as NonNullable<RawLeadData['discoverySources']>;
  return {
    ...lead,
    discoverySource: lead.discoverySource || source,
    discoverySources: sources,
    geographyStatus: lead.geographyStatus || geographyStatus,
    sourceOverlapCount: Math.max(lead.sourceOverlapCount || 0, sources.length),
  };
}

export function mergeDiscoveryCandidates(primary: RawLeadData[], supplemental: RawLeadData[]): RawLeadData[] {
  const safePrimary = primary.filter(Boolean);
  const safeSupplemental = supplemental.filter(Boolean);
  const merged: RawLeadData[] = safePrimary.map((lead) => markSourceMetadata(lead, lead.discoverySource, lead.geographyStatus || 'verified'));
  const blockingIndex = new Map<string, RawLeadData[]>();
  const indexLead = (lead: RawLeadData) => {
    for (const key of getLeadBlockingKeys(lead)) {
      const bucket = blockingIndex.get(key) || [];
      bucket.push(lead);
      blockingIndex.set(key, bucket);
    }
  };
  const confidenceRank = (confidence?: 'high' | 'medium' | 'low') => confidence === 'high' ? 3 : confidence === 'medium' ? 2 : 1;
  const mergeFieldProvenance = (existing: RawLeadData['fieldProvenance'], incoming: RawLeadData['fieldProvenance']) => {
    if (!incoming) return existing;
    const merged = { ...(existing || {}) };
    for (const field of ['name', 'phone', 'address', 'website'] as const) {
      const candidate = incoming[field];
      if (!candidate) continue;
      const current = merged[field];
      if (!current || confidenceRank(candidate.confidence) > confidenceRank(current.confidence)) merged[field] = candidate;
    }
    return merged;
  };
  for (const lead of merged) indexLead(lead);
  for (const candidate of safeSupplemental) {
    const possibleMatches = Array.from(new Set(getLeadBlockingKeys(candidate).flatMap((key) => blockingIndex.get(key) || [])));
    const existing = possibleMatches.find((lead) => isDuplicateLead(lead, candidate));
    if (existing) {
      existing.phone = existing.phone || candidate.phone;
      existing.website = existing.website || candidate.website;
      if ((!existing.address || existing.address === existing.city) && candidate.address) existing.address = candidate.address;
      existing.lat = existing.lat ?? candidate.lat;
      existing.lon = existing.lon ?? candidate.lon;
      existing.rating = existing.rating ?? candidate.rating;
      existing.userRatingsTotal = Math.max(existing.userRatingsTotal || 0, candidate.userRatingsTotal || 0) || undefined;
      existing.businessStatus = existing.businessStatus || candidate.businessStatus;
      existing.googleMapsUrl = existing.googleMapsUrl || candidate.googleMapsUrl;
      existing.socialLinks = Array.from(new Map([...(existing.socialLinks || []), ...(candidate.socialLinks || [])].map((link) => [`${link.platform}:${link.url}`, link])).values());
      existing.publicReviewSnippets = Array.from(new Map([...(existing.publicReviewSnippets || []), ...(candidate.publicReviewSnippets || [])].map((review) => [review.reviewId || review.textHash || review.text, review])).values()).slice(-100);
      const sources = Array.from(new Set([...(existing.discoverySources || []), ...(candidate.discoverySources || []), candidate.discoverySource].filter(Boolean))) as NonNullable<RawLeadData['discoverySources']>;
      existing.discoverySources = sources;
      existing.fieldProvenance = mergeFieldProvenance(existing.fieldProvenance, candidate.fieldProvenance);
      if (candidate.sourceObservations) {
        const observations = [...(existing.sourceObservations || []), ...candidate.sourceObservations];
        existing.sourceObservations = Array.from(new Map(observations.map((observation) => [
          [observation.provider, observation.actorId, observation.runId, observation.datasetItemId, observation.sourceUrl, observation.observedAt].join('|'),
          observation,
        ])).values());
      }
      continue;
    }
    merged.push(candidate);
    indexLead(candidate);
  }
  return merged.sort((a, b) =>
    calculateCandidateRank(b) - calculateCandidateRank(a)
  );
}

export function prepareWebFallbackLeads(candidates: RawLeadData[], category: string, city: string, country?: string): RawLeadData[] {
  const accepted: RawLeadData[] = [];
  for (const candidate of candidates) {
    const geoCheck = classifyAddressGeography(candidate.address, city, country, candidate.lat, candidate.lon);
    if (geoCheck.status === 'outside_area') continue;

    const lead = annotateLeadEligibility({
      ...candidate,
      address: candidate.address || '',
      searchCityContext: city,
      requestedCategory: category,
      candidateState: 'identity_pending',
      categoryUnverified: true,
      categoryMatchStatus: 'unverified',
      verificationStatus: 'web_unverified',
      geographyStatus: geoCheck.status,
      discoverySource: 'web_search',
      discoverySources: ['web_search'],
    });
    const categoryCheck = validateCategoryRelevance(lead.types || [], category, lead.name);
    if (categoryCheck.isDisqualified || lead.commercialEligibility === 'excluded' || !lead.name || accepted.some((existing) => isDuplicateLead(existing, lead))) continue;

    lead.categoryMatchStatus = categoryCheck.isMatch ? 'matched' : 'unverified';
    lead.categoryConfidence = categoryCheck.confidence;
    lead.categoryMatchedTerms = categoryCheck.matchedTerms;
    lead.verificationReasons = [...(lead.verificationReasons || []), 'Category and business identity require verification'];
    const prequalified = annotatePrequalification(lead);
    if (prequalified) accepted.push(prequalified);
  }
  return accepted.filter(Boolean) as RawLeadData[];
}
