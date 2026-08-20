import { EligibilityAssessment, RawLeadData } from '../src/types';
import { logger } from '../lib/logger';
import { LLMClient } from '../lib/llmClient';
import { Type } from '@google/genai';
import { discoverSocialFirstLeads, enrichLeadWithSocialPresence } from './socialFinder';
import { discoverWebSearchLeads } from './webSearchFinder';
import { isDuplicateLead, normalizeName } from '../lib/dedupe';
import { runGoogleMapsActor, ApifyMapsResult, ApifyRunError, ApifyRunResponse } from '../lib/apifyClient';
import { apifyBudgetTracker } from '../lib/apifyBudgetTracker';
import { expandCategoryToQueries } from '../lib/categoryExpansion';
import { getCitySubAreas } from '../lib/geoCoverage';
import { enrichLeadWithApifySocial } from './socialEnrichment';
import { findSocialHandles } from '../lib/apifySocialClient';
import { db } from '../server/db/database';


export interface FinderInput {
  category: string;
  city: string;
  limit?: number;
  runId?: string;
  onProgress?: (message: string, data?: Record<string, unknown>) => void;
  shouldCancel?: () => Promise<boolean>;
}

export interface CandidatePrequalification {
  accepted: boolean;
  score: number;
  reasons: string[];
}

const DISCOVERY_HARD_REJECT_MARKERS = [
  'directory',
  'association',
  'chamber of commerce',
  'corporate office',
  'head office',
  'government office',
  'ministry',
  'municipality',
  'public authority',
  'school board',
  'department of',
];

// These are usually controlled by a central procurement team. They are not
// automatically deleted from discovery, but are held for human review so the
// agency does not spend enrichment/drafting calls on them.
const CENTRAL_PROCUREMENT_MARKERS = [
  'headquarters',
  'head office',
  'regional office',
  'corporate office',
  'corporate center',
  'corporate centre',
  'franchise',
  'holding company',
  'international group',
  'national chain',
];

/**
 * Cheap, deterministic gate applied before website crawling and LLM agents.
 * This is a discovery-quality score, not the final sales score.
 */
export function prequalifyCandidate(lead: RawLeadData, minimumScore: number = Number(process.env.FINDER_MIN_PREQUALIFICATION_SCORE || 35)): CandidatePrequalification {
  const name = (lead.name || '').toLowerCase();
  const reasons: string[] = [];
  const hasPhone = Boolean(lead.phone && lead.phone.replace(/[^0-9+]/g, '').length >= 7);
  const hasWebsite = Boolean(lead.website && lead.website.trim());
  const hasSocial = Boolean(lead.socialDiscovery?.instagramHandle || lead.socialProfile);
  const reviewCount = lead.userRatingsTotal || 0;
  const rating = lead.rating || 0;

  const hardMarker = DISCOVERY_HARD_REJECT_MARKERS.find((marker) => name.includes(marker));
  if (hardMarker) {
    return { accepted: false, score: 0, reasons: [`Discovery hard reject: ${hardMarker}`] };
  }
  if (lead.businessStatus === 'CLOSED_PERMANENTLY' || lead.businessStatus === 'CLOSED_TEMPORARILY') {
    return { accepted: false, score: 0, reasons: [`Business status is ${lead.businessStatus}`] };
  }

  const procurementMarker = CENTRAL_PROCUREMENT_MARKERS.find((marker) => name.includes(marker));
  if (procurementMarker) {
    return {
      accepted: false,
      score: 0,
      reasons: [`Central-procurement review required: ${procurementMarker}`],
    };
  }

  // A record with no activity, identity, contact, website, reputation, or
  // social signal is a directory artifact rather than a usable prospect.
  if (!hasPhone && !hasWebsite && !hasSocial && reviewCount === 0 && rating <= 0 && !lead.estimatedPopularity) {
    return { accepted: false, score: 0, reasons: ['No contact, website, reputation, activity, or social evidence'] };
  }

  let score = 0;
  if (lead.businessStatus === 'OPERATIONAL') {
    score += 20;
    reasons.push('Operational business status');
  } else {
    score += 8;
    reasons.push('Business status not explicitly confirmed');
  }
  if (hasPhone) {
    score += 20;
    reasons.push('Usable phone number');
  }
  if (hasWebsite) {
    score += 12;
    reasons.push('Official website available for audit');
  } else {
    score += 12;
    reasons.push('No website listed; potential digital-gap opportunity');
  }
  if (reviewCount >= 100) {
    score += 20;
    reasons.push('Established reputation with 100+ reviews');
  } else if (reviewCount >= 25) {
    score += 15;
    reasons.push('Meaningful reputation with 25+ reviews');
  } else if (reviewCount >= 5 || rating >= 4) {
    score += 8;
    reasons.push('Some reputation/activity evidence');
  }
  if (rating >= 4.2) score += 5;
  if (hasSocial) {
    score += 8;
    reasons.push('Social presence available for verification');
  }
  if (lead.address && lead.address.trim().length > 8) score += 5;
  if (lead.priceLevel) score += 3;
  if (lead.estimatedPopularity !== undefined && lead.estimatedPopularity !== null) score += 5;

  const accepted = score >= minimumScore;
  if (!accepted) reasons.push(`Prequalification score ${score} is below minimum ${minimumScore}`);
  return { accepted, score, reasons };
}

function annotatePrequalification(lead: RawLeadData): RawLeadData | null {
  const result = prequalifyCandidate(lead);
  if (!result.accepted) {
    logger.info({ name: lead.name, score: result.score, reasons: result.reasons }, '[Finder] Discarded low-potential discovery candidate before pipeline');
    return null;
  }
  return {
    ...lead,
    prequalificationScore: result.score,
    prequalificationReasons: result.reasons,
    prequalificationStatus: 'accepted',
  };
}

async function enrichTopSocialCandidates(leads: RawLeadData[], limit: number, onProgress?: FinderInput['onProgress']): Promise<RawLeadData[]> {
  const maxProfiles = Math.max(1, Math.min(Number(process.env.INSTALOADER_MAX_PROFILES_PER_RUN || 5), 10));
  const eligibleIndexes = leads
    .map((lead, index) => ({ lead, index }))
    .filter(({ lead }) => {
      const handles = findSocialHandles(lead);
      return Boolean(handles.instagram || handles.facebook);
    })
    .slice(0, Math.max(maxProfiles, Math.min(limit * 2, maxProfiles)));

  const enriched = [...leads];
  if (eligibleIndexes.length > 0) {
    onProgress?.(`Checking social profiles for ${eligibleIndexes.length} candidate(s).`, { provider: 'apify_social', candidates: eligibleIndexes.length });
  }
  for (const { lead, index } of eligibleIndexes) {
    onProgress?.(`Checking social presence for "${lead.name}"…`, { provider: 'apify_social', leadName: lead.name });
    enriched[index] = await enrichLeadWithApifySocial(lead);
  }
  if (eligibleIndexes.length > 0) onProgress?.('Social profile checks completed.', { provider: 'apify_social', candidates: eligibleIndexes.length });
  return enriched;
}

function markSourceMetadata(lead: RawLeadData, source: RawLeadData['discoverySource'], geographyStatus: RawLeadData['geographyStatus']): RawLeadData {
  const sources = Array.from(new Set([...(lead.discoverySources || []), source].filter(Boolean))) as NonNullable<RawLeadData['discoverySources']>;
  return {
    ...lead,
    discoverySource: lead.discoverySource || source,
    discoverySources: sources,
    geographyStatus: lead.geographyStatus || geographyStatus,
    sourceOverlapCount: Math.max(lead.sourceOverlapCount || 0, sources.length),
  };
}

function mergeDiscoveryCandidates(primary: RawLeadData[], supplemental: RawLeadData[]): RawLeadData[] {
  const merged: RawLeadData[] = primary.map((lead) => markSourceMetadata(lead, lead.discoverySource, lead.geographyStatus || 'verified'));
  for (const candidate of supplemental) {
    const existing = merged.find((lead) => isDuplicateLead(lead, candidate));
    if (existing) {
      const sources = Array.from(new Set([...(existing.discoverySources || []), ...(candidate.discoverySources || []), candidate.discoverySource].filter(Boolean))) as NonNullable<RawLeadData['discoverySources']>;
      existing.discoverySources = sources;
      existing.sourceOverlapCount = sources.length;
      existing.discoveryEvidence = Array.from(new Set([...(existing.discoveryEvidence || []), ...(candidate.discoveryEvidence || [])])).slice(0, 12);
      continue;
    }
    merged.push(candidate);
  }
  return merged.sort((a, b) =>
    (b.prequalificationScore || 0) - (a.prequalificationScore || 0) ||
    (b.sourceOverlapCount || 0) - (a.sourceOverlapCount || 0) ||
    Number(Boolean(b.phone)) - Number(Boolean(a.phone))
  );
}

async function discoverSupplementalCandidates(category: string, city: string, limit: number, onProgress?: FinderInput['onProgress']): Promise<RawLeadData[]> {
  if (process.env.ENABLE_MULTI_SOURCE_DISCOVERY === 'false') return [];

  const supplemental: RawLeadData[] = [];
  const placesKey = process.env.GEOAPIFY_PLACES_KEY || process.env.GEOAPIFY_API_KEY;
  if (placesKey && placesKey !== 'YOUR_GEOAPIFY_PLACES_KEY' && placesKey !== 'MY_GEOAPIFY_API_KEY') {
    try {
      onProgress?.('Geoapify is checking additional local businesses after primary discovery.', { provider: 'geoapify' });
      supplemental.push(...(await searchGeoapifyPlaces(category, city, Math.max(limit, 2), placesKey, process.env.GEOAPIFY_DETAILS_KEY || placesKey)));
      onProgress?.(`Geoapify returned ${supplemental.length} supplemental candidate(s).`, { provider: 'geoapify', candidates: supplemental.length });
    } catch (err: any) {
      logger.warn({ err: err.message }, '[Finder] Supplemental Geoapify discovery failed; retaining primary source results');
    }
  }

  const [social, web] = await Promise.all([
    discoverSocialFirstLeads(category, city, Math.max(limit, 2)),
    discoverWebSearchLeads(category, city, Math.max(limit, 2)),
  ]);

  for (const candidate of [...social, ...web] as RawLeadData[]) {
    const source = candidate.socialDiscovery?.discoverySource || 'web_search';
    const explicitAddress = Boolean(candidate.address && candidate.address.trim() && candidate.address.trim().toLowerCase() !== city.trim().toLowerCase());
    if (explicitAddress && classifyAddressGeography(candidate.address, city) === 'mismatch') {
      candidate.geographyStatus = 'outside_requested_area';
      continue;
    }
    candidate.geographyStatus = 'unverified';
    candidate.categoryMatchStatus = 'unverified';
    candidate.discoveryEvidence = Array.from(new Set([...(candidate.discoveryEvidence || []), candidate.address, candidate.website || ''].filter(Boolean)));
    supplemental.push(markSourceMetadata(candidate, source, 'unverified'));
  }
  return supplemental;
}

const PUBLIC_ENTITY_MARKERS = [
  'government',
  'govt',
  'public school',
  'public university',
  'state school',
  'state university',
  'district school',
  'district education',
  'municipal',
  'federal',
  'ministry',
  'department of education',
  'education department',
  'school board',
  'board of education',
  'public authority',
  'government authority',
  'council school',
  'court',
  'courthouse',
  'police',
  'fire department',
  'public library',
  'county office',
  'county department',
  'transit authority',
  'transport authority',
  'water district',
  'public utility',
  'utility authority',
  'embassy',
  'consulate',
  'public hospital',
  'state hospital',
  'state department',
  'public works',
];

const NONPROFIT_MARKERS = ['nonprofit', 'non-profit', 'charity', 'ngo', '501c3', 'volunteer organization', 'community foundation', 'religious organization'];
const DIRECTORY_MARKERS = [
  'directory',
  'business listings',
  'listing service',
  'aggregator',
  'marketplace',
  'yellow pages',
  'yelp',
  'tripadvisor',
  'thumbtack',
  'houzz',
  'angi list',
  'chamber of commerce',
  'association',
  'society',
  'business portal',
  'city guide',
  'top 10',
];
const PRIVATE_EDUCATION_MARKERS = [
  'private school',
  'private academy',
  'academy',
  'montessori',
  'grammar school',
  'international school',
  'preschool',
  'pre-school',
  'kindergarten',
  'daycare',
  'tuition',
  'coaching center',
  'tutorial center',
];
const NON_COMMERCIAL_CATEGORY_MARKERS = [
  'administrative',
  'political',
  'government',
  'public_service',
  'public authority',
  'military',
  'religion',
];

const CENTRAL_PROCUREMENT_ENTITY_MARKERS = [
  'headquarters',
  'head office',
  'regional office',
  'corporate office',
  'franchise',
  'holding company',
  'international group',
  'national chain',
  'corporate group',
  'hospital system',
  'health network',
  'bank branch',
  'telecom',
  'airlines',
  'corporation',
  'holding',
  'chain',
];

interface EligibilityEvidenceContext {
  phone?: string;
  businessStatus?: RawLeadData['businessStatus'];
  userRatingsTotal?: number;
  rating?: number;
  estimatedPopularity?: number | null;
}

/**
 * Classifies commercial eligibility before expensive agents run. This is a
 * deliberately conservative gate: explicit public-sector signals are hard
 * exclusions, while ambiguous education entities are held for review.
 */
export function assessCommercialEligibility(
  name: string = '',
  address: string = '',
  category: string = '',
  types: string[] = [],
  website: string | null = null,
  context: EligibilityEvidenceContext = {}
): EligibilityAssessment {
  const text = `${name} ${address} ${category} ${types.join(' ')} ${website || ''}`.toLowerCase();
  const identityText = `${name} ${category} ${types.join(' ')}`.toLowerCase();
  const reasons: string[] = [];
  const evidence: string[] = [];
  const isEducation = /school|academy|education|university|college|institute|tuition|tutor|preschool|kindergarten/.test(identityText);

  const hasMarker = (marker: string) => new RegExp(`(?:^|\\s)${marker.replace(/[.*+?^${}()|[\\]\\\\]/g, '\\\\$&')}(?:$|\\s)`, 'i').test(text);
  const publicMarker = PUBLIC_ENTITY_MARKERS.find(hasMarker);
  if (publicMarker || /\.(gov|gob|govt|mil)(\.[a-z]{2,})?(\/|$)/i.test(website || '')) {
    const reason = publicMarker
      ? `Explicit public-sector marker: ${publicMarker}`
      : 'Official government domain detected';
    return {
      entityType: 'government_entity',
      commercialEligibility: 'excluded',
      confidence: 98,
      reasons: [reason],
      evidence: [name, website || address].filter(Boolean),
    };
  }

  const categoryConflict = types.find((type) =>
    NON_COMMERCIAL_CATEGORY_MARKERS.some((marker) => type.toLowerCase().includes(marker))
  );
  if (categoryConflict) {
    return {
      entityType: 'public_institution',
      commercialEligibility: 'excluded',
      confidence: 92,
      reasons: [`Non-commercial directory category: ${categoryConflict}`],
      evidence: [categoryConflict],
    };
  }

  const directoryMarker = DIRECTORY_MARKERS.find((marker) => identityText.includes(marker) || text.includes(marker));
  if (directoryMarker) {
    return {
      entityType: 'directory',
      commercialEligibility: 'excluded',
      confidence: 96,
      reasons: [`Directory or aggregator marker: ${directoryMarker}`],
      evidence: [name, category, website || address].filter(Boolean),
    };
  }

  const nonprofitMarker = NONPROFIT_MARKERS.find(hasMarker);
  if (nonprofitMarker) {
    return {
      entityType: 'nonprofit',
      commercialEligibility: 'excluded',
      confidence: 90,
      reasons: [`Explicit nonprofit marker: ${nonprofitMarker}`],
      evidence: [name, address].filter(Boolean),
    };
  }

  const procurementMarker = CENTRAL_PROCUREMENT_ENTITY_MARKERS.find((marker) => identityText.includes(marker));
  if (procurementMarker) {
    return {
      entityType: 'unknown',
      commercialEligibility: 'needs_review',
      confidence: 82,
      reasons: [`Central procurement or franchise signal: ${procurementMarker}`],
      evidence: [name, category, website || address].filter(Boolean),
    };
  }

  if (isEducation) {
    const privateMarker = PRIVATE_EDUCATION_MARKERS.find((marker) => identityText.includes(marker));
    if (privateMarker) {
      return {
        entityType: 'private_education',
        commercialEligibility: 'eligible',
        confidence: 86,
        reasons: [`Private/commercial education marker: ${privateMarker}`],
        evidence: [name, category, website || 'No website'].filter(Boolean),
      };
    }
    return {
      entityType: 'unknown',
      commercialEligibility: 'needs_review',
      confidence: 55,
      reasons: ['Education entity is not explicitly identified as private/commercial'],
      evidence: [name, category, website || 'No website'].filter(Boolean),
    };
  }

  const hasValidPhone = Boolean(context.phone && (context.phone.match(/[0-9]/g) || []).length >= 7);
  const hasOwnedWebsite = Boolean(website && /^https?:\/\//i.test(website) && !/(directory|yelp|yellowpages|facebook|instagram|linkedin|tripadvisor)/i.test(website));
  const hasSpecificCategory = Boolean(category.trim() && !/^(business|local business|company|service|commercial)$/i.test(category.trim()));
  const hasPhysicalAddress = address.trim().length > 8;
  const hasReputation = Number(context.userRatingsTotal || 0) >= 5 || Number(context.rating || 0) >= 4 || Number(context.estimatedPopularity || 0) >= 20;
  const positiveSignals = [
    hasValidPhone,
    hasOwnedWebsite,
    hasSpecificCategory,
    hasPhysicalAddress,
    context.businessStatus === 'OPERATIONAL',
    hasReputation,
  ].filter(Boolean).length;

  if (positiveSignals < 2) {
    return {
      entityType: 'unknown',
      commercialEligibility: 'needs_review',
      confidence: 45,
      reasons: ['Insufficient positive evidence to confirm an independent commercial prospect'],
      evidence: [name, category, address, website || 'No owned website'].filter(Boolean),
    };
  }

  return {
    entityType: 'commercial_business',
    commercialEligibility: 'eligible',
    confidence: Math.min(95, 60 + positiveSignals * 5),
    reasons: reasons.length ? reasons : [`Confirmed by ${positiveSignals} positive commercial signals`],
    evidence: evidence.length ? evidence : [name, category, address, website || 'No owned website'].filter(Boolean),
  };
}

export function annotateLeadEligibility(lead: RawLeadData): RawLeadData {
  const assessment = assessCommercialEligibility(
    lead.name,
    lead.address,
    lead.category,
    lead.types || [],
    lead.website,
    {
      phone: lead.phone,
      businessStatus: lead.businessStatus,
      userRatingsTotal: lead.userRatingsTotal,
      rating: lead.rating,
      estimatedPopularity: lead.estimatedPopularity,
    }
  );
  return {
    ...lead,
    entityType: assessment.entityType,
    commercialEligibility: assessment.commercialEligibility,
    eligibilityConfidence: assessment.confidence,
    eligibilityReasons: assessment.reasons,
    eligibilityEvidence: assessment.evidence,
  };
}

export const categoryClassificationCache = new Map<string, string>();

export const GEOAPIFY_TAXONOMY_OPTIONS = [
  'healthcare.dentist',
  'healthcare.clinic',
  'healthcare.hospital',
  'catering.cafe',
  'catering.bakery',
  'catering.restaurant',
  'catering.fast_food',
  'service.repair',
  'service.beauty.hairdresser',
  'service.beauty.spa',
  'service.vehicle',
  'service.photography',
  'service.cleaning',
  'office.lawyer',
  'office.accountant',
  'office.company',
  'accommodation.hotel',
  'accommodation.motel',
  'leisure.fitness_centre',
  'leisure.sport',
  'education',
  'commercial.trade',
  'commercial.houseware',
  'commercial.clothing',
];

/**
 * Classifies an unmatched category into specific Geoapify taxonomy strings using LLM.
 */
export async function classifyCategoryWithLLM(category: string): Promise<string> {
  const norm = category.toLowerCase().trim();
  if (categoryClassificationCache.has(norm)) {
    return categoryClassificationCache.get(norm)!;
  }

  try {
    const prompt = `
You are the CATEGORY CLASSIFIER for Prospera's business lead finder.
Given the user's business category "${category}", select 1 to 3 best-matching Geoapify taxonomy categories from the allowed list:

ALLOWED GEOAPIFY CATEGORIES:
${GEOAPIFY_TAXONOMY_OPTIONS.map((c) => `- ${c}`).join('\n')}

Examples:
- "Photography Studio" -> ["service.photography", "commercial"]
- "CrossFit Gym" -> ["leisure.fitness_centre", "leisure.sport"]
- "Tutoring Center" -> ["education", "office.company"]
- "Interior Designer" -> ["service.repair", "commercial.houseware", "office.company"]

Also distinguish commercial intent from taxonomy. For education queries, private schools,
academies, tutoring, and preschools may be commercial; government/public schools,
universities, ministries, school boards, and public education departments must be excluded
or marked for review rather than treated as normal sales prospects.

Select the most relevant matching categories. Return JSON.`;

    const schema = {
      type: Type.OBJECT,
      properties: {
        categories: {
          type: Type.ARRAY,
          items: { type: Type.STRING },
          description: '1-3 matching Geoapify categories',
        },
      },
      required: ['categories'],
    };

    const result = await LLMClient.generate<{ categories: string[] }>('finder', prompt, schema, {
      temperature: 0.1,
      systemInstruction: 'You map business categories to Geoapify taxonomy strings. Return JSON only.',
    });

    if (result && Array.isArray(result.categories) && result.categories.length > 0) {
      const mapped = result.categories.filter((c) => typeof c === 'string' && c.trim().length > 0).join(',');
      if (mapped) {
        categoryClassificationCache.set(norm, mapped);
        return mapped;
      }
    }
  } catch (err: any) {
    logger.warn({ err: err.message, category }, '[Finder] LLM category classification failed, falling back');
  }

  return '';
}

/**
 * Maps natural language business categories to Geoapify category taxonomies.
 * Uses fast-path keyword matching, then LLM classification, and only falls back to broad catch-all if both fail.
 */
export async function mapCategoryToGeoapify(category: string): Promise<string> {
  const cat = category.toLowerCase();

  if (cat.includes('dent') || cat.includes('tooth') || cat.includes('teeth')) {
    return 'healthcare.dentist,healthcare.clinic';
  }
  if (cat.includes('cafe') || cat.includes('coffee') || cat.includes('bakery') || cat.includes('bake')) {
    return 'catering.cafe,catering.bakery,catering.fast_food,catering.restaurant';
  }
  if (cat.includes('restaurant') || cat.includes('food') || cat.includes('burger') || cat.includes('pizza')) {
    return 'catering.restaurant,catering.fast_food,catering.cafe,catering';
  }
  if (cat.includes('plumb') || cat.includes('hvac') || cat.includes('repair') || cat.includes('electric')) {
    return 'service.repair,service,commercial,commercial.trade';
  }
  if (cat.includes('law') || cat.includes('legal') || cat.includes('attorney')) {
    return 'office.lawyer,office.legal,office,commercial';
  }
  if (cat.includes('account') || cat.includes('tax') || cat.includes('cpa') || cat.includes('audit')) {
    return 'office.accountant,office.financial,office,commercial';
  }
  if (cat.includes('clinic') || cat.includes('doctor') || cat.includes('hospital') || cat.includes('physician')) {
    return 'healthcare.clinic,healthcare.hospital,healthcare';
  }
  if (cat.includes('salon') || cat.includes('barber') || cat.includes('spa') || cat.includes('hair')) {
    return 'service.beauty.hairdresser,service.beauty.spa,service.beauty,commercial';
  }
  if (cat.includes('auto') || cat.includes('car') || cat.includes('mechanic')) {
    return 'service.vehicle,service.repair,commercial.vehicle';
  }
  if (cat.includes('hotel') || cat.includes('motel') || cat.includes('stay')) {
    return 'accommodation.hotel,accommodation.motel,accommodation';
  }
  if (cat.includes('gym') || cat.includes('fitness') || cat.includes('athletic') || cat.includes('crossfit') || cat.includes('yoga') || cat.includes('pilates') || cat.includes('wellness')) {
    return 'leisure.fitness_centre,leisure.sport,commercial';
  }

  // LLM classification fallback for categories not in the static keyword list
  const llmMapped = await classifyCategoryWithLLM(category);
  if (llmMapped) {
    return llmMapped;
  }

  // Do not silently broaden an unknown category across unrelated verticals.
  // A generic query is still useful as a discovery fallback, but every result
  // remains explicitly unverified and must not be treated as category-confirmed.
  logger.warn({ category }, '[Finder] Category mapping unavailable; using commercial-only review fallback');
  return 'commercial';
}

/**
 * Maps a raw Apify Google Places scraper item into RawLeadData.
 */
export function mapApifyResultToRawLead(
  item: ApifyMapsResult,
  city: string,
  category: string,
  provenance?: ApifyRunResponse['provenance']
): RawLeadData {
  const name = item.title || item.name || `${category} Business`;
  const address = item.address || item.formattedAddress || city;
  const phone = item.phone || item.phoneUnformatted || '';

  const socialLinks = [
    item.website,
    item.facebook,
    item.facebookUrl,
    item.instagram,
    item.instagramUrl,
    item.tiktok,
    item.youtube,
  ]
    .filter((value): value is string => typeof value === 'string' && /^https?:\/\//i.test(value))
    .map((url) => {
      const lower = url.toLowerCase();
      const platform = lower.includes('facebook.com') ? 'facebook' : lower.includes('instagram.com') ? 'instagram' : lower.includes('tiktok.com') ? 'tiktok' : lower.includes('youtube.com') ? 'youtube' : null;
      return platform ? { platform: platform as 'facebook' | 'instagram' | 'tiktok' | 'youtube', url, source: 'directory' as const } : null;
    })
    .filter(Boolean) as NonNullable<RawLeadData['socialLinks']>;
  const uniqueSocialLinks = Array.from(new Map(socialLinks.map((link) => [`${link.platform}:${link.url}`, link])).values());

  let website: string | null = null;
  if (item.website && typeof item.website === 'string' && /^https?:\/\//i.test(item.website)) {
    if (!/(instagram|facebook|linkedin|tiktok|youtube|twitter|x\.com)\.com/i.test(item.website)) {
      website = item.website;
    }
  }

  const lat = item.location?.lat ?? item.lat ?? item.latitude;
  const lon = item.location?.lng ?? item.lng ?? item.longitude;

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
  const businessFreshness = earliestObservedDate && freshnessAgeDays !== null && freshnessAgeDays <= 180 && (userRatingsTotal || 0) <= 50
    ? {
        status: 'recently_opened' as const,
        score: Math.max(0, Math.min(100, 100 - Math.round((freshnessAgeDays / 180) * 50))),
        evidence: [`Earliest observed opening/review date: ${earliestObservedDate.toISOString().slice(0, 10)}`, `Only ${userRatingsTotal || 0} public reviews were observed at discovery`],
        observedAt: new Date().toISOString(),
        source: datedSignals.length ? 'apify_google_maps' as const : 'inferred_review_history' as const,
      }
    : earliestObservedDate
    ? {
        status: 'established' as const,
        score: Math.max(0, Math.min(100, (freshnessAgeDays || 0) > 730 ? 15 : 35)),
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
    phone,
    website,
    lat,
    lon,
    city,
    category,
    rating,
    userRatingsTotal,
    types: Array.isArray(item.categories) && item.categories.length > 0 ? item.categories : [category.toLowerCase()],
    isSynthetic: Boolean((item as any).isSynthetic) || provenance?.actorId === 'mock/google-maps',
    isEstimatedFromHeuristic: false,
    verificationStatus: 'directory_verified',
    openingHours,
    businessStatus,
    priceLevel: item.price || item.priceLevel,
    popularTimesAvailable,
    googleMapsUrl: item.url || item.googleMapsUrl,
    thumbnailUrl: item.imageUrl || item.thumbnailUrl || item.image,
    discoverySource: 'apify_google_maps',
    socialLinks: uniqueSocialLinks,
    businessFreshness,
    discoverySources: ['apify_google_maps'],
    geographyStatus: 'verified',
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

type GeographyMatch = 'verified' | 'uncertain' | 'mismatch';

const COUNTRY_ALIASES: Record<string, string[]> = {
  'united states': ['united states', 'usa', 'us', 'u.s.', 'u.s.a.'],
  canada: ['canada'],
  'united kingdom': ['united kingdom', 'uk', 'great britain', 'england', 'scotland', 'wales'],
  pakistan: ['pakistan'],
  'united arab emirates': ['united arab emirates', 'uae'],
  australia: ['australia'],
  germany: ['germany'],
};

const US_STATE_ALIASES: Record<string, string[]> = {
  alabama: ['alabama', 'al'], alaska: ['alaska', 'ak'], arizona: ['arizona', 'az'],
  arkansas: ['arkansas', 'ar'], california: ['california', 'ca'], colorado: ['colorado', 'co'],
  connecticut: ['connecticut', 'ct'], florida: ['florida', 'fl'], georgia: ['georgia', 'ga'],
  illinois: ['illinois', 'il'], indiana: ['indiana', 'in'], maryland: ['maryland', 'md'],
  massachusetts: ['massachusetts', 'ma'], michigan: ['michigan', 'mi'], minnesota: ['minnesota', 'mn'],
  missouri: ['missouri', 'mo'], nevada: ['nevada', 'nv'], 'new jersey': ['new jersey', 'nj'],
  'new york': ['new york', 'ny'], 'north carolina': ['north carolina', 'nc'], ohio: ['ohio', 'oh'],
  oregon: ['oregon', 'or'], pennsylvania: ['pennsylvania', 'pa'], tennessee: ['tennessee', 'tn'],
  texas: ['texas', 'tx'], utah: ['utah', 'ut'], virginia: ['virginia', 'va'], washington: ['washington', 'wa'],
  'district of columbia': ['district of columbia', 'dc'], wisconsin: ['wisconsin', 'wi'],
};

function locationText(value: string): string {
  return value
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function containsLocationTerm(text: string, term: string): boolean {
  const normalizedTerm = locationText(term);
  return Boolean(normalizedTerm && (` ${text} `).includes(` ${normalizedTerm} `));
}

/**
 * Classifies an address without treating a formatted-address omission as a
 * hard mismatch. Directory providers frequently return "Back Bay, MA 02116"
 * instead of "Back Bay, Boston, MA". Such records remain unverified, while a
 * confirmed country/state conflict is still rejected.
 */
function classifyAddressGeography(address: string, requestedCity: string): GeographyMatch {
  if (!address || !requestedCity) return 'uncertain';
  const addressText = locationText(address);
  const requestedParts = requestedCity.split(',').map((part) => part.trim()).filter(Boolean);
  const cityName = requestedParts[0] || '';
  const stateOrRegion = requestedParts[1] || '';
  const country = requestedParts.slice(2).join(' ');

  if (containsLocationTerm(addressText, cityName)) return 'verified';

  const requestedCountryAliases = COUNTRY_ALIASES[locationText(country)] || [locationText(country)];
  const knownCountryConflict = Object.entries(COUNTRY_ALIASES).some(([countryName, aliases]) =>
    locationText(countryName) !== locationText(country) && aliases.some((alias) => containsLocationTerm(addressText, alias))
  );
  if (knownCountryConflict && !requestedCountryAliases.some((alias) => containsLocationTerm(addressText, alias))) {
    return 'mismatch';
  }

  const requestedStateAliases = US_STATE_ALIASES[locationText(stateOrRegion)] || [locationText(stateOrRegion)];
  const hasRequestedState = requestedStateAliases.some((alias) => containsLocationTerm(addressText, alias));
  const conflictingState = Object.entries(US_STATE_ALIASES).some(([stateName, aliases]) =>
    locationText(stateName) !== locationText(stateOrRegion) && aliases.some((alias) => containsLocationTerm(addressText, alias))
  );
  if (conflictingState && !hasRequestedState) return 'mismatch';

  // Matching state/country or an address with no explicit city is not proof of
  // location, but it is also not enough evidence to discard the lead.
  return hasRequestedState || requestedCountryAliases.some((alias) => containsLocationTerm(addressText, alias))
    ? 'uncertain'
    : 'uncertain';
}

/**
 * Finder Agent: Multi-Source Discovery step.
 * Uses Apify Google Maps Scraper as primary discovery source with query expansion and geographic coverage,
 * backed by budget guard and automatic Geoapify fallback.
 */
function prepareWebFallbackLeads(candidates: RawLeadData[], category: string, city: string, geoCategories: string): RawLeadData[] {
  const accepted: RawLeadData[] = [];
  for (const candidate of candidates) {
    if (candidate.address && candidate.address.trim() && candidate.address.trim().toLowerCase() !== city.trim().toLowerCase() && classifyAddressGeography(candidate.address, city) === 'mismatch') {
      continue;
    }
    const lead = annotateLeadEligibility({
      ...candidate,
      categoryUnverified: true,
      categoryMatchStatus: 'unverified',
      verificationStatus: 'web_unverified',
      geographyStatus: 'unverified',
      discoverySource: 'web_search',
      discoverySources: ['web_search'],
    });
    const categoryCheck = validateCategoryRelevance(lead.types || [], geoCategories, lead.name, category);
    if (categoryCheck.isDisqualified || lead.commercialEligibility === 'excluded' || !lead.name || accepted.some((existing) => isDuplicateLead(existing, lead))) continue;
    lead.categoryMatchStatus = categoryCheck.isMatch ? 'matched' : 'unverified';
    lead.verificationReasons = [...(lead.verificationReasons || []), 'Category and business identity require manual verification'];
    accepted.push(annotatePrequalification(lead));
  }
  return accepted.filter(Boolean) as RawLeadData[];
}

export async function runFinderAgent(input: FinderInput): Promise<RawLeadData[]> {
  const { category, city, limit = 4, runId } = input;

  const apifyToken = process.env.APIFY_API_TOKEN?.trim();
  const maxQueries = Math.max(1, Math.min(parseInt(process.env.APIFY_MAX_QUERIES_PER_CATEGORY || '1', 10), 5));
  const maxResultsPerQuery = parseInt(
    process.env.APIFY_MAX_RESULTS_PER_QUERY || process.env.APIFY_MAX_RESULTS_PER_SEARCH || '15',
    10
  );
  const perQueryCost = apifyBudgetTracker.estimateCost(maxResultsPerQuery);
  let retainedApifyLeads: RawLeadData[] = [];
  input.onProgress?.('Finder is preparing the source waterfall: Apify → web search → Geoapify fallback.', { providers: ['apify_google_maps', 'web_search', 'geoapify'] });

  // 1. Apify Google Maps Discovery (Primary Source)
  if (apifyToken) {
    try {
      // Resolve the requested category once so Maps results are positively
      // matched, not merely accepted because they survived red-flag checks.
      const apifyTaxonomy = await mapCategoryToGeoapify(category);
      input.onProgress?.('Apify Google Maps is the primary discovery source for this run.', { provider: 'apify_google_maps', category, city });
      // Spend the first paid query on the exact request. Only diversify after
      // that, so a small monthly budget is not consumed by overlapping areas.
      const categoryTerms = maxQueries > 1 ? await expandCategoryToQueries(category) : [category];
      const subAreas = maxQueries > 1 ? await getCitySubAreas(city) : [city];

      const queryCandidates: { term: string; area: string }[] = [];
      queryCandidates.push({ term: category, area: city });

      // Fill remaining query budget slots with category variants against primary city
      for (const term of categoryTerms) {
        if (queryCandidates.length >= maxQueries) break;
        if (term.toLowerCase() === category.toLowerCase()) continue;
        queryCandidates.push({ term, area: city });
      }

      for (const area of subAreas) {
        if (queryCandidates.length >= maxQueries) break;
        if (area.toLowerCase() !== city.toLowerCase()) queryCandidates.push({ term: category, area });
      }

      logger.info(
        {
          category,
          city,
          maxQueries,
          plannedQueries: queryCandidates.map((q) => `${q.term} in ${q.area}`),
        },
        '[Finder] Constructed cartesian Google Maps search queries'
      );

      if (queryCandidates.length > 0) {
        const apifyLeads: RawLeadData[] = [];

        for (const { term, area } of queryCandidates) {
          const reservationId = apifyBudgetTracker.tryReserve(perQueryCost);
          if (!reservationId) {
            logger.warn({ term, area }, '[Finder] Mid-run budget limit reached, stopping further queries');
            break;
          }

          try {
            logger.info({ term, area, maxResultsPerQuery }, '[Finder] Executing Apify Google Maps query');
            const { results, costUsd, provenance } = await runGoogleMapsActor(term, area, maxResultsPerQuery, input.onProgress, {
              localRunId: runId,
              shouldCancel: input.shouldCancel,
            });
            apifyBudgetTracker.settleReservation(reservationId, costUsd);
            await db.recordCost({
              id: `cost_apify_${runId || 'standalone'}_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
              runId: runId || null,
              stage: 'finder',
              provider: 'apify',
              amountUsd: costUsd,
              units: results.length,
              metadata: { term, area, maxResultsPerQuery, source: 'google_maps' },
              createdAt: new Date().toISOString(),
            });

            for (const item of results) {
              const itemAddress = item.address || item.formattedAddress || '';
              const geographyMatch = classifyAddressGeography(itemAddress, city);
              if (geographyMatch === 'mismatch') {
                logger.info({ name: item.title || item.name, address: itemAddress, city }, '[Finder] Rejected Apify result outside requested city');
                continue;
              }
              const lead = mapApifyResultToRawLead(item, city, category, provenance);
              if (geographyMatch === 'uncertain') lead.geographyStatus = 'unverified';
              lead.discoveryQuery = `${term} in ${area}`;
              const categoryCheck = validateCategoryRelevance(item.categories || [], apifyTaxonomy, lead.name, category);
              if (categoryCheck.isDisqualified || !categoryCheck.isMatch) {
                logger.info(
                  { name: lead.name, categories: item.categories || [], target: category, reason: categoryCheck.reason },
                  '[Finder] Rejected Apify result without positive category match'
                );
                continue;
              }
              lead.categoryMatchStatus = 'matched';
              const prequalified = annotatePrequalification(lead);
              if (
                prequalified &&
                prequalified.commercialEligibility !== 'excluded' &&
                prequalified.name &&
                !apifyLeads.some((existing) => isDuplicateLead(existing, prequalified))
              ) {
                apifyLeads.push(prequalified);
              }
            }
            input.onProgress?.(`Validated ${apifyLeads.length} usable places from Google Maps.`, { validPlaces: apifyLeads.length, rawPlaces: results.length });
          } catch (queryErr: any) {
            if (input.shouldCancel && await input.shouldCancel()) {
              throw queryErr;
            }
            // A failed actor may still incur provider-side usage; retain the
            // conservative estimate so failures cannot create free retries.
            apifyBudgetTracker.settleReservation(reservationId, perQueryCost);
            logger.warn(
              { err: queryErr.message || String(queryErr), term, area },
              '[Finder] Apify query failed, proceeding with remaining queries'
            );
          }
        }

        if (apifyLeads.length > 0) {
          logger.info(
            { totalDiscovered: apifyLeads.length, queriesExecuted: queryCandidates.length },
            '[Finder] Apify discovery successful across query set'
          );

          // Do not spend optional social credits on the whole Maps result set.
          // Keep only a small, useful candidate buffer for downstream agents.
          apifyLeads.sort((a, b) =>
            (b.prequalificationScore || 0) - (a.prequalificationScore || 0) ||
            Number(Boolean(b.phone)) - Number(Boolean(a.phone)) ||
            (b.userRatingsTotal || 0) - (a.userRatingsTotal || 0)
          );
          const configuredBuffer = Number(process.env.FINDER_MAX_PIPELINE_CANDIDATES || limit * 2);
          const candidateBuffer = apifyLeads.slice(0, Math.max(limit, Math.min(configuredBuffer, 10)));

          retainedApifyLeads = candidateBuffer;
          if (apifyLeads.length >= limit) {
            return await enrichTopSocialCandidates(candidateBuffer.slice(0, limit), limit, input.onProgress);
          }
          logger.warn({ apifyLeads: apifyLeads.length, requested: limit }, '[Finder] Apify returned fewer valid leads than requested; trying web-search fallback before Geoapify');
        }

        logger.warn('[Finder] All Apify queries completed but returned 0 valid leads, trying web-search fallback before Geoapify');
      }
    } catch (apifyErr: any) {
      if (input.shouldCancel && await input.shouldCancel()) {
        throw apifyErr;
      }
      logger.warn(
        { err: apifyErr.message || String(apifyErr) },
        `Apify run failed: ${apifyErr.message || String(apifyErr)}, falling back to Geoapify`
      );
    }
  } else {
    logger.warn('Apify skipped: APIFY_API_TOKEN not set, trying web-search fallback before Geoapify');
  }

  // 2. Web-search fallback. Firecrawl is used after the existing free/SerpAPI
  // search attempts inside discoverWebSearchLeads; no result pages are
  // crawled here, preserving Firecrawl credits for targeted enrichment.
  input.onProgress?.('Primary discovery was below target; checking web-search sources (Tavily/Firecrawl/search fallback).', { provider: 'web_search' });
  const webFallbackLeads = await discoverWebSearchLeads(category, city, Math.max(limit * 2, 4), input.onProgress);
  input.onProgress?.(`Web-search discovery returned ${webFallbackLeads.length} candidate(s) before validation.`, { provider: 'web_search', candidates: webFallbackLeads.length });
  const webFallbackPrepared = prepareWebFallbackLeads(webFallbackLeads, category, city, await mapCategoryToGeoapify(category));
  const webAndApify = mergeDiscoveryCandidates(retainedApifyLeads, webFallbackPrepared);
  if (webAndApify.length >= limit) {
    return await enrichTopSocialCandidates(webAndApify.slice(0, limit), limit, input.onProgress);
  }

  // 3. Geoapify fallback (geographic source of last resort)
  const placesSearchKey = process.env.GEOAPIFY_PLACES_KEY || process.env.GEOAPIFY_API_KEY;
  const placeDetailsKey = process.env.GEOAPIFY_DETAILS_KEY || placesSearchKey;

  if (!placesSearchKey || placesSearchKey === 'YOUR_GEOAPIFY_PLACES_KEY' || placesSearchKey === 'MY_GEOAPIFY_API_KEY') {
    logger.warn('GEOAPIFY_PLACES_KEY not configured, falling back to social & web search discovery modules');
    input.onProgress?.('Geoapify is unavailable; continuing with social and web-search candidates.', { provider: 'geoapify', status: 'unavailable' });
    const [socialLeads] = await Promise.all([
      discoverSocialFirstLeads(category, city, limit * 2),
    ]);

    const geoCategories = await mapCategoryToGeoapify(category);
    const merged: RawLeadData[] = [];

    for (const candidate of [...socialLeads, ...webAndApify] as RawLeadData[]) {
      if (candidate.address && candidate.address.trim() && candidate.address.trim().toLowerCase() !== city.trim().toLowerCase() && classifyAddressGeography(candidate.address, city) === 'mismatch') {
        candidate.geographyStatus = 'outside_requested_area';
        continue;
      }
      const l = annotateLeadEligibility(candidate);
      const catCheck = validateCategoryRelevance(l.types || [], geoCategories, l.name, category);
      if (
        !catCheck.isDisqualified &&
        l.commercialEligibility !== 'excluded' &&
        l.name &&
        !merged.some((existing) => isDuplicateLead(existing, l))
      ) {
        l.categoryUnverified = l.categoryUnverified !== undefined ? l.categoryUnverified : true;
        l.categoryMatchStatus = catCheck.isMatch ? 'matched' : 'unverified';
        l.verificationStatus = l.verificationStatus || (l.socialDiscovery?.discoverySource === 'social_first' ? 'social_unverified' : 'web_unverified');
        l.verificationReasons = [...(l.verificationReasons || []), 'Category and business identity require manual verification'];
        l.discoverySource = l.socialDiscovery?.discoverySource || 'web_search';
        l.discoverySources = [l.discoverySource];
        l.geographyStatus = l.geographyStatus || 'unverified';
        const prequalified = annotatePrequalification(l);
        if (prequalified) merged.push(prequalified);
      }
    }

    return await enrichTopSocialCandidates(merged, limit, input.onProgress);
  }

  input.onProgress?.('Geoapify is running the geographic fallback and place-detail checks.', { provider: 'geoapify', category, city });
  const geoapifyLeads = await searchGeoapifyPlaces(category, city, Math.max(limit, limit - webFallbackPrepared.length), placesSearchKey, placeDetailsKey || placesSearchKey, input.onProgress);
  input.onProgress?.(`Geoapify fallback produced ${geoapifyLeads.length} validated candidate(s).`, { provider: 'geoapify', candidates: geoapifyLeads.length });
  const taggedGeoLeads = geoapifyLeads.map((l) => ({
    ...l,
    discoverySource: 'geoapify_fallback' as const,
    discoverySources: ['geoapify_fallback' as const],
    geographyStatus: l.geographyStatus || 'verified',
  }));

  const mergedFallbacks = mergeDiscoveryCandidates(webAndApify, taggedGeoLeads);
  return await enrichTopSocialCandidates(mergedFallbacks.slice(0, limit), limit, input.onProgress);
}

export interface CategoryValidationResult {
  isDisqualified: boolean;
  isMatch: boolean;
  isUnverified: boolean;
  reason?: string;
}

export const DISQUALIFIED_CATEGORY_PREFIXES = [
  'tourism.museum',
  'tourism.sights',
  'tourism.attraction',
  'tourism.artwork',
  'tourism.zoo',
  'tourism.aquarium',
  'education.university',
  'education.college',
  'education.school',
  'education.secondary_school',
  'education.primary_school',
  'administrative',
  'political',
  'religion',
  'natural',
  'public_transport',
  'heritage',
  'entertainment.theme_park',
  'entertainment.zoo',
  'military',
];

export const DISQUALIFIED_NAME_TERMS = [
  'museum',
  'university',
  'polytechnic',
  'college',
  'high school',
  'elementary school',
  'embassy',
  'consulate',
  'police station',
  'army',
  'military',
  'cantonment',
  'railway station',
  'airport',
  'ministry of',
  'department of',
  'city hall',
  'memorial',
  'national park',
];

/**
 * Validates whether candidate categories or candidate business name match the target category taxonomy.
 * Rejects category mismatches (e.g. museums, universities, government entities when searching dentists).
 */
export function validateCategoryRelevance(
  candidateCategories: string[] = [],
  targetTaxonomy: string = '',
  candidateName: string = '',
  targetCategory: string = ''
): CategoryValidationResult {
  const normCategory = targetCategory.toLowerCase();
  const normName = candidateName.toLowerCase();
  const categoryWords = normCategory
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter((word) => word.length >= 4 && !['business', 'service', 'local', 'company', 'center', 'centre'].includes(word));

  // 1. Name-based contradiction check
  for (const term of DISQUALIFIED_NAME_TERMS) {
    if (normName.includes(term) && !normCategory.includes(term)) {
      return {
        isDisqualified: true,
        isMatch: false,
        isUnverified: false,
        reason: `Name contains non-commercial or conflicting term "${term}"`,
      };
    }
  }

  // 2. Check candidate categories against target taxonomy
  const targetCategories = targetTaxonomy
    .split(',')
    .map((c) => c.trim().toLowerCase())
    .filter(Boolean);

  const genericTaxonomies = new Set(['commercial', 'service', 'healthcare', 'catering', 'office', 'leisure', 'accommodation']);
  const specificTargetCategories = targetCategories.filter((c) => !genericTaxonomies.has(c));
  const targetPrefixes = specificTargetCategories.map((c) => c.split('.')[0]);

  // If candidate has categories from Geoapify
  if (Array.isArray(candidateCategories) && candidateCategories.length > 0) {
    const normCandidateCats = candidateCategories.map((c) => c.toLowerCase());

    // Check for explicit conflicting / non-matching categories
    for (const disqPrefix of DISQUALIFIED_CATEGORY_PREFIXES) {
      const isTargetInterested = targetCategories.some((tc) => tc.startsWith(disqPrefix.split('.')[0]));
      if (!isTargetInterested) {
        if (normCandidateCats.some((cc) => cc === disqPrefix || cc.startsWith(disqPrefix + '.'))) {
          return {
            isDisqualified: true,
            isMatch: false,
            isUnverified: false,
            reason: `Geoapify category "${disqPrefix}" conflicts with target "${targetCategory}"`,
          };
        }
      }
    }

    // Check for positive taxonomy overlap
    const hasDirectMatch = normCandidateCats.some((cc) =>
      specificTargetCategories.some((tc) => cc === tc || cc.startsWith(tc) || tc.startsWith(cc))
    );

    const hasPrefixMatch = normCandidateCats.some((cc) => {
      const prefix = cc.split('.')[0];
      return targetPrefixes.includes(prefix);
    });

    if (hasDirectMatch || hasPrefixMatch) {
      return {
        isDisqualified: false,
        isMatch: true,
        isUnverified: false,
      };
    }

    // Apify commonly returns human-readable labels ("Dentist", "Dental
    // Clinic") instead of Geoapify taxonomy IDs. Use meaningful word overlap
    // as a positive match, while leaving generic labels unverified.
    const candidateText = normCandidateCats.join(' ').replace(/[^a-z0-9\s]/g, ' ');
    const singularize = (word: string) => word.length > 4 && word.endsWith('s') ? word.slice(0, -1) : word;
    const normalizedTargetWords = categoryWords.map(singularize);
    const hasHumanLabelMatch = normalizedTargetWords.some((word) =>
      candidateText.split(/\s+/).some((candidateWord) => singularize(candidateWord) === word)
    );
    const isGeneralClinicSearch = /\bclinics?\b/.test(normCategory) &&
      !/\b(dental|dentist|dermatology|aesthetic|fertility|veterinary|physiotherapy|physical therapy|chiropractic)\b/.test(normCategory);
    const hasClinicEquivalentLabel = isGeneralClinicSearch &&
      /\b(clinic|clinics|polyclinic|hospital|medical center|medical centre|health center|health centre)\b/.test(candidateText);
    const isHospitalitySearch = /\b(cafe|cafes|restaurant|restaurants|food|coffee|bakery|breakfast|brunch)\b/.test(normCategory);
    const hasHospitalityEquivalentLabel = isHospitalitySearch &&
      /\b(cafe|cafes|coffee|coffee shop|espresso|tea house|breakfast restaurant|brunch|restaurant|bakery|fast food)\b/.test(candidateText);
    const isFitnessSearch = /\b(gym|gyms|fitness|athletic|crossfit|yoga|pilates|wellness)\b/.test(normCategory);
    const hasFitnessEquivalentLabel = isFitnessSearch &&
      /\b(gym|fitness|fitness center|fitness centre|athletic club|personal trainer|crossfit|yoga|pilates|wellness|physical fitness program)\b/.test(candidateText);
    const isBeautySearch = /\b(salon|salons|spa|spas|beauty|hair|barber|esthetic|aesthetic)\b/.test(normCategory);
    const hasBeautyEquivalentLabel = isBeautySearch &&
      /\b(salon|spa|day spa|facial spa|massage spa|beauty salon|hair salon|barber|barbershop|hairdresser|esthetician|esthetic|skincare|skin care|wellness center|wellness centre|nail salon|eyebrow bar|waxing)\b/.test(candidateText);
    const isAutomotiveSearch = /\b(auto|automotive|car|vehicle|mechanic|detailing)\b/.test(normCategory);
    const hasAutomotiveEquivalentLabel = isAutomotiveSearch &&
      /\b(auto|automotive|car|vehicle|mechanic|auto repair|car repair|body shop|detailing|ceramic coating|tire|tyre)\b/.test(candidateText);
    const isHomeServiceSearch = /\b(plumb|hvac|roof|solar|contract|electric|landscap|remodel|restoration|tree care)\b/.test(normCategory);
    const hasHomeServiceEquivalentLabel = isHomeServiceSearch &&
      /\b(plumb|hvac|heating|air conditioning|roof|solar|contractor|electrician|landscap|remodel|restoration|tree service|tree care)\b/.test(candidateText);
    const isRealEstateSearch = /\b(real estate|realtor|property|estate agent)\b/.test(normCategory);
    const hasRealEstateEquivalentLabel = isRealEstateSearch &&
      /\b(real estate|realtor|realty|property management|estate agent|broker|brokerage)\b/.test(candidateText);
    const isHotelSearch = /\b(hotel|motel|guest house|lodging|accommodation)\b/.test(normCategory);
    const hasHotelEquivalentLabel = isHotelSearch &&
      /\b(hotel|motel|guest house|guesthouse|inn|resort|lodging|bed and breakfast|hostel)\b/.test(candidateText);
    if (hasHumanLabelMatch || hasClinicEquivalentLabel || hasHospitalityEquivalentLabel || hasFitnessEquivalentLabel || hasBeautyEquivalentLabel || hasAutomotiveEquivalentLabel || hasHomeServiceEquivalentLabel || hasRealEstateEquivalentLabel || hasHotelEquivalentLabel) {
      return {
        isDisqualified: false,
        isMatch: true,
        isUnverified: false,
      };
    }

    // Check if categories are purely generic
    const isPurelyGeneric = normCandidateCats.every((cc) =>
      ['commercial', 'service', 'amenity', 'building', 'place'].includes(cc)
    );

    if (isPurelyGeneric) {
      return {
        isDisqualified: false,
        isMatch: false,
        isUnverified: true,
        reason: 'Generic Geoapify category without specific taxonomy sub-match',
      };
    }

    return {
      isDisqualified: true,
      isMatch: false,
      isUnverified: false,
      reason: `Categories [${candidateCategories.join(', ')}] do not match target taxonomy [${targetTaxonomy}]`,
    };
  }

  // 3. No candidate categories provided
  const hasNameCategoryMatch = categoryWords.some((word) => normName.includes(word));
  if (hasNameCategoryMatch) {
    return {
      isDisqualified: false,
      isMatch: true,
      isUnverified: false,
    };
  }
  return {
    isDisqualified: false,
    isMatch: false,
    isUnverified: true,
    reason: 'No explicit taxonomy categories available',
  };
}

/**
 * Real Geoapify Places Search & Deep Place Details extraction with robust multi-strategy deduplication
 * and social-first lead discovery integration.
 */
async function searchGeoapifyPlaces(
  category: string,
  city: string,
  limit: number,
  placesKey: string,
  detailsKey: string,
  onProgress?: FinderInput['onProgress']
): Promise<RawLeadData[]> {
  try {
    logger.info({ category, city, limit }, 'Querying Geoapify Geocoding & Places Search');
    onProgress?.('Geoapify is geocoding the requested city and searching local place records.', { provider: 'geoapify', category, city, limit });

    // 1. Geocode target city to get center coordinates & bounding bias
    let lat: number | null = null;
    let lon: number | null = null;

    try {
      const geocodeUrl = `https://api.geoapify.com/v1/geocode/search?text=${encodeURIComponent(
        city
      )}&apiKey=${placesKey}`;
      const geoRes = await fetch(geocodeUrl);
      if (geoRes.ok) {
        const geoData = (await geoRes.json()) as any;
        if (geoData.features && geoData.features.length > 0) {
          const first = geoData.features[0];
          lat = first.properties.lat || first.geometry.coordinates[1];
          lon = first.properties.lon || first.geometry.coordinates[0];
        }
      }
    } catch (geoErr: any) {
      logger.warn({ err: geoErr.message }, 'Geocoding city center failed, trying direct text search');
    }

    const geoCategories = await mapCategoryToGeoapify(category);
    const rawCandidates: any[] = [];

    // 2. Query Geoapify Places API v2 if lat/lon found (with radius widening)
    if (lat !== null && lon !== null) {
      // Keep discovery city-local. The previous 60km widening routinely pulled
      // businesses from neighboring cities and made the city field misleading.
      const searchRadii = [15000, 30000];
      for (const radius of searchRadii) {
        if (rawCandidates.length >= limit * 4) break;

        const placesUrl = `https://api.geoapify.com/v2/places?categories=${encodeURIComponent(
          geoCategories
        )}&filter=circle:${lon},${lat},${radius}&bias=proximity:${lon},${lat}&limit=${Math.max(limit * 4, 12)}&apiKey=${placesKey}`;

        const placesRes = await fetch(placesUrl);
        if (placesRes.ok) {
          const placesData = (await placesRes.json()) as any;
          if (placesData.features && placesData.features.length > 0) {
            for (const feat of placesData.features) {
              const placeId = feat.properties?.place_id;
              if (!placeId || !rawCandidates.some((existing) => existing.properties?.place_id === placeId)) {
                rawCandidates.push(feat);
              }
            }
          }
        }
      }
    }

    // 3. Supplemental search via Geoapify Geocoding text search with STRICT category relevance filtering
    if (rawCandidates.length < limit * 4) {
      try {
        const textSearchUrl = `https://api.geoapify.com/v1/geocode/search?text=${encodeURIComponent(
          `${category} ${city}`
        )}&limit=${Math.max(limit * 4, 12)}&apiKey=${placesKey}`;
        const textRes = await fetch(textSearchUrl);
        if (textRes.ok) {
          const textData = (await textRes.json()) as any;
          if (textData.features && textData.features.length > 0) {
            for (const feat of textData.features) {
              const props = feat.properties || {};
              const featCategories: string[] = Array.isArray(props.categories) ? props.categories : [];
              const featName: string = props.name || props.address_line1 || '';

              if (props.result_type === 'city' || props.result_type === 'administrative' || props.result_type === 'street' || props.result_type === 'postcode') {
                continue;
              }

              const catCheck = validateCategoryRelevance(featCategories, geoCategories, featName, category);
              if (catCheck.isDisqualified) {
                logger.info({ name: featName, categories: featCategories, targetCategory: category, reason: catCheck.reason }, '[Finder] Rejected geocode fallback candidate due to category mismatch');
                continue;
              }

              feat._categoryUnverified = catCheck.isUnverified;
              rawCandidates.push(feat);
            }
          }
        }
      } catch (textErr: any) {
        logger.warn({ err: textErr.message }, 'Geoapify geocode fallback search failed');
      }
    }

    // 4. Robust Deduplication: by isDuplicateLead (name, coordinates, placeId, city)
    const uniqueCandidates: any[] = [];

    for (const feat of rawCandidates) {
      const props = feat.properties || {};
      const placeId = props.place_id;
      const name = props.name || props.address_line1 || '';
      const featLat = props.lat || (feat.geometry?.coordinates ? feat.geometry.coordinates[1] : undefined);
      const featLon = props.lon || (feat.geometry?.coordinates ? feat.geometry.coordinates[0] : undefined);

      if (!name || props.result_type === 'city' || props.result_type === 'administrative') {
        continue;
      }

      const candidateStub: RawLeadData = {
        placeId: placeId || '',
        name,
        address: props.formatted || city,
        phone: '',
        website: null,
        city,
        lat: featLat,
        lon: featLon,
      };

      const isDup = uniqueCandidates.some((existingFeat) => {
        const exProps = existingFeat.properties || {};
        const exLat = exProps.lat || (existingFeat.geometry?.coordinates ? existingFeat.geometry.coordinates[1] : undefined);
        const exLon = exProps.lon || (existingFeat.geometry?.coordinates ? existingFeat.geometry.coordinates[0] : undefined);
        const existingStub: RawLeadData = {
          placeId: exProps.place_id || '',
          name: exProps.name || exProps.address_line1 || '',
          address: exProps.formatted || city,
          phone: '',
          website: null,
          city,
          lat: exLat,
          lon: exLon,
        };
        return isDuplicateLead(existingStub, candidateStub);
      });

      if (!isDup) {
        uniqueCandidates.push(feat);
      }
    }

    const overfetchPoolSize = Math.min(uniqueCandidates.length, limit * 4);
    const selectedFeatures = uniqueCandidates.slice(0, overfetchPoolSize);
    const leads: RawLeadData[] = [];

    // 5. Extract details for each place using Key 2 (Place Details API)
    for (const feature of selectedFeatures) {
      const props = feature.properties || {};
      const placeId = props.place_id;
      const featLat = props.lat || (feature.geometry?.coordinates ? feature.geometry.coordinates[1] : undefined);
      const featLon = props.lon || (feature.geometry?.coordinates ? feature.geometry.coordinates[0] : undefined);
      let detailedProps = { ...props };

      if (placeId && detailsKey) {
        try {
          const detailUrl = `https://api.geoapify.com/v2/place-details?id=${encodeURIComponent(
            placeId
          )}&apiKey=${detailsKey}`;
          const detailRes = await fetch(detailUrl);
          if (detailRes.ok) {
            const detailData = (await detailRes.json()) as any;
            if (detailData.features && detailData.features.length > 0) {
              detailedProps = { ...props, ...detailData.features[0].properties };
            }
          }
        } catch (detailErr: any) {
          logger.warn({ err: detailErr.message, placeId }, 'Geoapify place details lookup error');
        }
      }

      // Extract best website URL
      // Only retain an actual owned website here. Social profiles are evidence
      // of presence, not the business website to audit.
      const websiteCandidates = [
        detailedProps.website ||
        detailedProps.contact?.website ||
        detailedProps.datasource?.raw?.website ||
        detailedProps.datasource?.raw?.['contact:website'] ||
        null,
      ].filter((value): value is string => typeof value === 'string' && /^https?:\/\//i.test(value));
      const website = websiteCandidates.find((value) => !/(instagram|facebook|linkedin|tiktok|youtube|twitter|x\.com)\.com/i.test(value)) || null;

      const socialUrl =
        detailedProps.datasource?.raw?.['contact:facebook'] ||
        detailedProps.datasource?.raw?.['contact:instagram'] ||
        detailedProps.contact?.facebook ||
        detailedProps.contact?.instagram ||
        null;

      // Extract best phone number
      const phone =
        detailedProps.contact?.phone ||
        detailedProps.contact?.mobile ||
        detailedProps.datasource?.raw?.phone ||
        detailedProps.datasource?.raw?.mobile ||
        detailedProps.datasource?.raw?.['contact:phone'] ||
        '';

      const businessName =
        detailedProps.name ||
        props.name ||
        props.address_line1 ||
        `${category} Specialist`;

      const formattedAddress =
        detailedProps.formatted ||
        props.formatted ||
        `${props.address_line1 ? props.address_line1 + ', ' : ''}${city}`;

      const geographyMatch = classifyAddressGeography(formattedAddress, city);
      if (geographyMatch === 'mismatch') {
        logger.info({ name: businessName, address: formattedAddress, city }, '[Finder] Rejected Geoapify result outside requested city');
        continue;
      }

      const featCategories: string[] = detailedProps.categories || props.categories || [];
      const catCheck = validateCategoryRelevance(featCategories, geoCategories, businessName, category);

      if (catCheck.isDisqualified) {
        logger.info({ name: businessName, categories: featCategories, target: category, reason: catCheck.reason }, '[Finder] Skipping lead candidate due to category mismatch');
        continue;
      }

      const isUnverified = catCheck.isUnverified || (feature as any)._categoryUnverified || false;

      const popularityScore = props.rank?.popularity !== undefined ? Math.round(props.rank.popularity * 100) : null;
      const confidenceScore = props.rank?.confidence !== undefined ? Number(props.rank.confidence.toFixed(2)) : null;

      let leadCandidate: RawLeadData = {
        placeId: placeId || `geoapify_${city.toLowerCase().replace(/\s+/g, '_')}_${normalizeName(businessName)}`,
        name: businessName,
        address: formattedAddress,
        phone,
        website,
        lat: featLat,
        lon: featLon,
        estimatedPopularity: popularityScore,
        estimatedConfidence: confidenceScore,
        types: featCategories.length > 0 ? featCategories : [category.toLowerCase()],
        city,
        category,
        categoryUnverified: isUnverified,
        categoryMatchStatus: catCheck.isMatch ? 'matched' : 'unverified',
        discoverySources: ['geoapify_fallback'],
        geographyStatus: geographyMatch === 'uncertain' ? 'unverified' : 'verified',
        discoveryQuery: `${category} in ${city}`,
        verificationStatus: isUnverified ? 'needs_review' : 'directory_verified',
        verificationReasons: isUnverified ? ['Directory category did not provide a specific match'] : [],
        isSynthetic: false,
        socialDiscovery: {
          ...(socialUrl ? { hasLinktree: false } : {}),
          discoverySource: 'geoapify',
        },
      };

      leadCandidate = annotateLeadEligibility(leadCandidate);

      if (leadCandidate.commercialEligibility === 'excluded') {
        logger.info(
          { name: businessName, reasons: leadCandidate.eligibilityReasons },
          '[Finder] Excluded non-commercial/public-sector candidate before enrichment'
        );
        continue;
      }

      if (!leads.some((existing) => isDuplicateLead(existing, leadCandidate))) {
        const prequalified = annotatePrequalification(leadCandidate);
        if (prequalified) leads.push(prequalified);
      }
    }

    // 6. Social Discovery Backfill if candidates pool is low
    if (leads.length < limit * 2) {
      logger.info({ leadsCount: leads.length, target: limit * 2 }, 'Triggering social discovery backfill for hidden leads');
      const socialCandidates = await discoverSocialFirstLeads(category, city, Math.max(limit * 2 - leads.length, 3));
      for (const sc of socialCandidates) {
        const candidateLead: RawLeadData = {
          placeId: sc.placeId || `social_${Date.now()}_${Math.random().toString(36).substring(2, 6)}`,
          name: sc.name || '',
          address: sc.address || city,
          phone: sc.phone || '',
          website: sc.website || null,
          city,
          category,
          categoryUnverified: true,
          categoryMatchStatus: 'unverified',
          geographyStatus: 'unverified',
          discoverySources: ['social_first'],
          isSynthetic: false,
          isEstimatedFromHeuristic: true,
          estimatedPopularity: sc.estimatedPopularity || 60,
          socialDiscovery: sc.socialDiscovery || {
            discoverySource: 'social_first',
          },
        };
        const catCheck = validateCategoryRelevance([], geoCategories, candidateLead.name, category);
        const prequalified = annotatePrequalification(candidateLead);
        if (prequalified && !catCheck.isDisqualified && prequalified.name && !leads.some((existing) => isDuplicateLead(existing, prequalified))) {
          leads.push(prequalified);
        }
      }
    }

    // 7. Web Search Discovery Backfill if candidate pool is still thin (< limit * 3)
    if (leads.length < limit * 3) {
      logger.info(
        { leadsCount: leads.length, target: limit * 3 },
        'Triggering web search discovery backfill for unindexed owner-operated leads'
      );
      const webCandidates = await discoverWebSearchLeads(category, city, Math.max(limit * 3 - leads.length, 3));
      for (const wc of webCandidates) {
        if (wc.address && wc.address.trim() && classifyAddressGeography(wc.address, city) === 'mismatch' && wc.address.trim().toLowerCase() !== city.trim().toLowerCase()) {
          wc.geographyStatus = 'outside_requested_area';
          continue;
        }
        wc.geographyStatus = wc.geographyStatus || 'unverified';
        wc.categoryMatchStatus = wc.categoryMatchStatus || 'unverified';
        const catCheck = validateCategoryRelevance(wc.types || [], geoCategories, wc.name, category);
        const prequalified = annotatePrequalification(wc);
        if (prequalified && !catCheck.isDisqualified && prequalified.name && !leads.some((existing) => isDuplicateLead(existing, prequalified))) {
          prequalified.categoryUnverified = prequalified.categoryUnverified !== undefined ? prequalified.categoryUnverified : true;
          leads.push(prequalified);
        }
      }
    }

    // 8. Enrich leads with missing websites with social presence inspection
    const enrichedLeads: RawLeadData[] = [];
    for (const l of leads) {
      if (!l.website || l.website.trim() === '') {
        const enriched = await enrichLeadWithSocialPresence(l);
        enrichedLeads.push(enriched);
      } else {
        enrichedLeads.push(l);
      }
    }

    logger.info({ totalLeads: enrichedLeads.length }, 'Successfully returned real business leads with multi-source discovery');
    onProgress?.(`Geoapify completed local place and detail checks: ${enrichedLeads.length} candidate(s).`, { provider: 'geoapify', candidates: enrichedLeads.length });
    return enrichedLeads;
  } catch (err: any) {
    logger.error({ err: err.message }, 'Geoapify search error');
    // Distinguish provider failure from a valid zero-result search so the run
    // is not incorrectly reported as successfully finding nothing.
    throw new Error(`Geoapify discovery provider failed: ${err.message || String(err)}`);
  }
}
