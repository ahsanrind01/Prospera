import { EligibilityAssessment, RawLeadData } from '../src/types';
import { logger } from '../lib/logger';
import { LLMClient } from '../lib/llmClient';
import { Type } from '@google/genai';
import { discoverSocialFirstLeads, enrichLeadWithSocialPresence } from './socialFinder';
import { discoverWebSearchLeads } from './webSearchFinder';
import { isDuplicateLead, normalizeName } from '../lib/dedupe';
import { runGoogleMapsActor, ApifyMapsResult, ApifyRunError } from '../lib/apifyClient';
import { apifyBudgetTracker } from '../lib/apifyBudgetTracker';
import { expandCategoryToQueries } from '../lib/categoryExpansion';
import { getCitySubAreas } from '../lib/geoCoverage';
import { enrichLeadWithApifySocial } from './socialEnrichment';


export interface FinderInput {
  category: string;
  city: string;
  limit?: number;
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
];

const NONPROFIT_MARKERS = ['nonprofit', 'non-profit', 'charity', 'foundation', 'ngo', 'trust'];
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
  website: string | null = null
): EligibilityAssessment {
  const text = `${name} ${address} ${category} ${types.join(' ')} ${website || ''}`.toLowerCase();
  const identityText = `${name} ${category} ${types.join(' ')}`.toLowerCase();
  const reasons: string[] = [];
  const evidence: string[] = [];
  const isEducation = /school|academy|education|university|college|institute|tuition|tutor|preschool|kindergarten/.test(identityText);

  const hasMarker = (marker: string) => new RegExp(`(?:^|\\s)${marker.replace(/[.*+?^${}()|[\\]\\\\]/g, '\\\\$&')}(?:$|\\s)`, 'i').test(text);
  const publicMarker = PUBLIC_ENTITY_MARKERS.find(hasMarker);
  if (publicMarker || /\.(gov|gob|govt)(\.|$)/i.test(website || '')) {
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

  return {
    entityType: 'commercial_business',
    commercialEligibility: 'eligible',
    confidence: 72,
    reasons: reasons.length ? reasons : ['No public-sector, nonprofit, or institutional exclusion signal detected'],
    evidence: evidence.length ? evidence : [name, category, address].filter(Boolean),
  };
}

export function annotateLeadEligibility(lead: RawLeadData): RawLeadData {
  const assessment = assessCommercialEligibility(
    lead.name,
    lead.address,
    lead.category,
    lead.types || [],
    lead.website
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
  category: string
): RawLeadData {
  const name = item.title || item.name || `${category} Business`;
  const address = item.address || item.formattedAddress || city;
  const phone = item.phone || item.phoneUnformatted || '';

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
    isSynthetic: false,
    isEstimatedFromHeuristic: false,
    verificationStatus: 'directory_verified',
    openingHours,
    businessStatus,
    priceLevel: item.price || item.priceLevel,
    popularTimesAvailable,
    googleMapsUrl: item.url || item.googleMapsUrl,
    thumbnailUrl: item.imageUrl || item.thumbnailUrl || item.image,
    discoverySource: 'apify_google_maps',
    discoveryEvidence: [address, phone, website || '', item.url || item.googleMapsUrl || ''].filter(Boolean),
  };

  return annotateLeadEligibility(rawLead);
}

function isAddressInRequestedCity(address: string, requestedCity: string): boolean {
  if (!address || !requestedCity) return true;
  const cityName = requestedCity.split(',')[0].trim().toLowerCase();
  if (!cityName) return true;
  return address.toLowerCase().includes(cityName);
}

/**
 * Finder Agent: Multi-Source Discovery step.
 * Uses Apify Google Maps Scraper as primary discovery source with query expansion and geographic coverage,
 * backed by budget guard and automatic Geoapify fallback.
 */
export async function runFinderAgent(input: FinderInput): Promise<RawLeadData[]> {
  const { category, city, limit = 4 } = input;

  const apifyToken = process.env.APIFY_API_TOKEN?.trim();
  const maxQueries = Math.max(1, Math.min(parseInt(process.env.APIFY_MAX_QUERIES_PER_CATEGORY || '1', 10), 5));
  const maxResultsPerQuery = parseInt(
    process.env.APIFY_MAX_RESULTS_PER_QUERY || process.env.APIFY_MAX_RESULTS_PER_SEARCH || '15',
    10
  );
  const perQueryCost = apifyBudgetTracker.estimateCost(maxResultsPerQuery);

  // 1. Apify Google Maps Discovery (Primary Source)
  if (apifyToken) {
    try {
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
            const { results, costUsd } = await runGoogleMapsActor(term, area, maxResultsPerQuery);
            apifyBudgetTracker.settleReservation(reservationId, costUsd);

            for (const item of results) {
              const itemAddress = item.address || item.formattedAddress || '';
              if (!isAddressInRequestedCity(itemAddress, city)) {
                logger.info({ name: item.title || item.name, address: itemAddress, city }, '[Finder] Rejected Apify result outside requested city');
                continue;
              }
              const lead = mapApifyResultToRawLead(item, city, category);
              lead.discoveryQuery = `${term} in ${area}`;
              const categoryCheck = validateCategoryRelevance(item.categories || [], '', lead.name, category);
              if (categoryCheck.isDisqualified) continue;
              if (
                lead.commercialEligibility !== 'excluded' &&
                lead.name &&
                !apifyLeads.some((existing) => isDuplicateLead(existing, lead))
              ) {
                apifyLeads.push(lead);
              }
            }
          } catch (queryErr: any) {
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
            Number(Boolean(b.phone)) - Number(Boolean(a.phone)) ||
            Number(Boolean(b.website)) - Number(Boolean(a.website)) ||
            (b.userRatingsTotal || 0) - (a.userRatingsTotal || 0)
          );
          const candidateBuffer = apifyLeads.slice(0, Math.max(limit * 2, 5));

          const enrichedWithSocial: RawLeadData[] = [];
          for (const l of candidateBuffer) {
            const enriched = await enrichLeadWithApifySocial(l);
            enrichedWithSocial.push(enriched);
          }

          return enrichedWithSocial;
        }

        logger.warn('[Finder] All Apify queries completed but returned 0 valid leads, falling back to Geoapify');
      }
    } catch (apifyErr: any) {
      logger.warn(
        { err: apifyErr.message || String(apifyErr) },
        `Apify run failed: ${apifyErr.message || String(apifyErr)}, falling back to Geoapify`
      );
    }
  } else {
    logger.warn('Apify skipped: APIFY_API_TOKEN not set, falling back to Geoapify');
  }

  // 2. Geoapify Fallback (Zero-Cost Secondary Source)
  const placesSearchKey = process.env.GEOAPIFY_PLACES_KEY || process.env.GEOAPIFY_API_KEY;
  const placeDetailsKey = process.env.GEOAPIFY_DETAILS_KEY || placesSearchKey;

  if (!placesSearchKey || placesSearchKey === 'YOUR_GEOAPIFY_PLACES_KEY' || placesSearchKey === 'MY_GEOAPIFY_API_KEY') {
    logger.warn('GEOAPIFY_PLACES_KEY not configured, falling back to social & web search discovery modules');
    const [socialLeads, webLeads] = await Promise.all([
      discoverSocialFirstLeads(category, city, limit * 2),
      discoverWebSearchLeads(category, city, limit * 2),
    ]);

    const geoCategories = await mapCategoryToGeoapify(category);
    const merged: RawLeadData[] = [];

    for (const candidate of [...socialLeads, ...webLeads] as RawLeadData[]) {
      const l = annotateLeadEligibility(candidate);
      const catCheck = validateCategoryRelevance(l.types || [], geoCategories, l.name, category);
      if (
        !catCheck.isDisqualified &&
        l.commercialEligibility !== 'excluded' &&
        l.name &&
        !merged.some((existing) => isDuplicateLead(existing, l))
      ) {
        l.categoryUnverified = l.categoryUnverified !== undefined ? l.categoryUnverified : true;
        l.verificationStatus = l.verificationStatus || (l.socialDiscovery?.discoverySource === 'social_first' ? 'social_unverified' : 'web_unverified');
        l.verificationReasons = [...(l.verificationReasons || []), 'Category and business identity require manual verification'];
        l.discoverySource = 'geoapify_fallback';
        merged.push(l);
      }
    }

    return merged;
  }

  const geoapifyLeads = await searchGeoapifyPlaces(category, city, limit, placesSearchKey, placeDetailsKey || placesSearchKey);
  const taggedGeoLeads = geoapifyLeads.map((l) => ({ ...l, discoverySource: 'geoapify_fallback' as const }));

  const finalGeoLeads: RawLeadData[] = [];
  for (const l of taggedGeoLeads) {
    const enriched = await enrichLeadWithApifySocial(l);
    finalGeoLeads.push(enriched);
  }
  return finalGeoLeads;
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
  detailsKey: string
): Promise<RawLeadData[]> {
  try {
    logger.info({ category, city, limit }, 'Querying Geoapify Geocoding & Places Search');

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

      if (!isAddressInRequestedCity(formattedAddress, city)) {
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
        leads.push(leadCandidate);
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
          isSynthetic: false,
          isEstimatedFromHeuristic: true,
          estimatedPopularity: sc.estimatedPopularity || 60,
          socialDiscovery: sc.socialDiscovery || {
            discoverySource: 'social_first',
          },
        };
        const catCheck = validateCategoryRelevance([], geoCategories, candidateLead.name, category);
        if (!catCheck.isDisqualified && candidateLead.name && !leads.some((existing) => isDuplicateLead(existing, candidateLead))) {
          leads.push(candidateLead);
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
        const catCheck = validateCategoryRelevance(wc.types || [], geoCategories, wc.name, category);
        if (!catCheck.isDisqualified && wc.name && !leads.some((existing) => isDuplicateLead(existing, wc))) {
          wc.categoryUnverified = wc.categoryUnverified !== undefined ? wc.categoryUnverified : true;
          leads.push(wc);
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
    return enrichedLeads;
  } catch (err: any) {
    logger.error({ err: err.message }, 'Geoapify search error');
    return [];
  }
}
