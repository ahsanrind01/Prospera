import { EligibilityAssessment, EligibilityDecision, EligibilityEvidenceRef, OperatingStatus, RawLeadData } from '../src/types';
import { logger } from '../lib/logger';
import { LLMClient } from '../lib/llmClient';
import { Type } from '@google/genai';
import { discoverSocialFirstLeads, enrichLeadWithSocialPresence } from './socialFinder';
import { discoverWebSearchLeads } from './webSearchFinder';
import { isDuplicateLead, normalizeName, normalizeE164Phone, getLeadBlockingKeys, normalizeAddress, normalizePhone, normalizeWebsiteHost } from '../lib/dedupe';
import { runGoogleMapsActor, getApifyAccountTokens, ApifyMapsResult, ApifyRunError, ApifyRunResponse } from '../lib/apifyClient';
import { expandCategoryToQueries } from '../lib/categoryExpansion';
import { getCitySubAreas } from '../lib/geoCoverage';
import { enrichLeadWithApifySocial, selectSocialLinksForScrape } from './socialEnrichment';
import { findSocialHandles } from '../lib/apifySocialClient';
import { db } from '../server/db/database';
import { isOwnedBusinessWebsite, canonicalizeWebsiteUrl } from '../lib/websiteUrl';
import { getFinderThresholds } from '../lib/finderConfig';

export interface FinderInput {
  category: string;
  city: string;
  /** Country is required so same-name cities cannot silently resolve elsewhere. */
  country: string;
  limit?: number;
  candidatePoolSize?: number;
  verificationPoolSize?: number;
  outputLimit?: number;
  nearMissLimit?: number;
  runId?: string;
  onProgress?: (message: string, data?: Record<string, unknown>) => void;
  shouldCancel?: () => Promise<boolean>;
}

export interface FinderFailureState {
  query: string;
  code: string;
  message: string;
}

export type FinderLeadList = RawLeadData[] & {
  nearMisses: RawLeadData[];
  failures: FinderFailureState[];
};

export interface CandidatePrequalification {
  accepted: boolean;
  score: number;
  reasons: string[];
}

export interface CategoryValidationResult {
  isDisqualified: boolean;
  isMatch: boolean;
  isUnverified: boolean;
  confidence: number;
  matchedTerms: string[];
  reason?: string;
}

export interface GeographyValidationResult {
  status: 'verified' | 'probable' | 'uncertain' | 'outside_area';
  reason?: string;
}

const DISCOVERY_HARD_REJECT_MARKERS = [
  'directory',
  'association',
  'chamber of commerce',
  'government office',
  'ministry',
  'municipality',
  'public authority',
  'school board',
  'department of',
];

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

const PUBLIC_ENTITY_MARKERS = ['government', 'govt', 'municipal', 'federal', 'ministry', 'public authority', 'court', 'courthouse', 'police', 'fire department', 'public library', 'county office', 'transit authority', 'embassy', 'consulate', 'public hospital'];
const NONPROFIT_MARKERS = ['nonprofit', 'non-profit', 'charity', 'ngo', '501c3', 'community foundation', 'religious organization'];
const DIRECTORY_MARKERS = ['directory', 'business listings', 'listing service', 'aggregator', 'marketplace', 'yellow pages', 'yelp', 'tripadvisor', 'thumbtack', 'houzz', 'angi list', 'chamber of commerce', 'association', 'society', 'business portal', 'city guide', 'top 10'];
const PRIVATE_EDUCATION_MARKERS = ['private school', 'private academy', 'academy', 'montessori', 'grammar school', 'international school', 'preschool', 'kindergarten', 'daycare', 'tuition', 'coaching center', 'tutorial center'];
const NON_COMMERCIAL_CATEGORY_MARKERS = ['administrative', 'political', 'government', 'public_service', 'public authority', 'military', 'religion'];
const CENTRAL_PROCUREMENT_ENTITY_MARKERS = CENTRAL_PROCUREMENT_MARKERS;

interface EligibilityEvidenceContext {
  phone?: string;
  businessStatus?: RawLeadData['businessStatus'];
  userRatingsTotal?: number;
  rating?: number;
  estimatedPopularity?: number | null;
}

export function assessCommercialEligibility(
  name = '', address = '', category = '', types: string[] = [], website: string | null = null,
  context: EligibilityEvidenceContext = {}
): EligibilityAssessment {
  const identityText = `${name} ${category} ${types.join(' ')}`.toLowerCase();
  const fullText = `${name} ${address} ${category} ${types.join(' ')} ${website || ''}`.toLowerCase();
  const now = new Date().toISOString();

  // Determine operating status from context
  let operatingStatus: OperatingStatus = 'unknown';
  if (context.businessStatus === 'OPERATIONAL') operatingStatus = 'operational';
  else if (context.businessStatus === 'CLOSED_TEMPORARILY') operatingStatus = 'temporarily_closed';
  else if (context.businessStatus === 'CLOSED_PERMANENTLY') operatingStatus = 'permanently_closed';

  const baseReturn = (partial: Partial<EligibilityAssessment>): EligibilityAssessment => {
    const commercialEligibility = partial.commercialEligibility || 'needs_review';
    const decision: EligibilityDecision = partial.decision || (
      commercialEligibility === 'eligible'
        ? (operatingStatus === 'temporarily_closed' ? 'wait' : 'pursue')
        : commercialEligibility === 'excluded'
        ? 'suppress'
        : (operatingStatus === 'temporarily_closed' ? 'wait' : 'review')
    );

    const legacyReasons = partial.reasons || [];
    const legacyEvidence = partial.evidence || [name, category, website || address].filter(Boolean);

    const structuredEvidence: EligibilityEvidenceRef[] = partial.structuredEvidence || legacyEvidence.map((ev, idx) => ({
      id: `elig_ev_${idx + 1}`,
      claim: legacyReasons[0] || 'Eligibility evidence observed',
      claimType: 'observed_fact',
      sourceKind: 'directory',
      sourceField: website && ev === website ? 'website' : ev === name ? 'name' : ev === category ? 'category' : 'address',
      sourceUrl: website || undefined,
      observedAt: now,
      confidence: partial.confidence && partial.confidence >= 80 ? 'high' : partial.confidence && partial.confidence >= 50 ? 'medium' : 'low',
    }));

    return {
      entityType: partial.entityType || 'unknown',
      commercialEligibility,
      confidence: partial.confidence ?? 50,
      reasons: legacyReasons,
      evidence: legacyEvidence,
      operatingStatus: partial.operatingStatus || operatingStatus,
      procurementModel: partial.procurementModel || 'unknown',
      decision,
      reasonCodes: partial.reasonCodes || [],
      structuredEvidence,
      missingEvidence: partial.missingEvidence || [],
      conflicts: partial.conflicts || [],
      assessedAt: now,
      policyVersion: '2026.08',
      confidenceSemantics: 'uncalibrated_evidence_score',
    };
  };

  // 1. Education-specific handling (Distinguish Private vs Public vs Ambiguous)
  const hasEducationKeyword = /school|academy|education|university|college|institute|tuition|tutor|preschool|kindergarten|daycare|learning center|training/.test(identityText);
  if (hasEducationKeyword) {
    const explicitPublicEdu = /public school|public university|state school|state university|school district|board of education|department of education|community college|municipal school/.test(identityText) || /\.(edu)(\.[a-z]{2,})?(\/|$)/i.test(website || '');
    const explicitPrivateEdu = /private school|private academy|tutoring|tuition|preschool|kindergarten|daycare|driving school|dance academy|music academy|martial arts|flight school|montessori|grammar school|commercial academy/.test(identityText);

    if (explicitPublicEdu) {
      return baseReturn({
        entityType: 'public_institution',
        commercialEligibility: 'excluded',
        confidence: 95,
        reasons: ['Explicit public-sector education institution'],
        evidence: [name, category, website || address].filter(Boolean),
        reasonCodes: ['PUBLIC_EDUCATION_EXCLUDED'],
      });
    }

    if (explicitPrivateEdu) {
      return baseReturn({
        entityType: 'private_education',
        commercialEligibility: 'eligible',
        confidence: 85,
        procurementModel: 'local_owner',
        reasons: ['Explicit commercial/private education entity'],
        evidence: [name, category, website || address].filter(Boolean),
        reasonCodes: ['PRIVATE_EDUCATION_ELIGIBLE'],
      });
    }

    // Ambiguous education (e.g. "Austin Academy" without explicit private/public markers)
    return baseReturn({
      entityType: 'unknown',
      commercialEligibility: 'needs_review',
      confidence: 55,
      reasons: ['Education entity lacks explicit private/commercial or public corroboration'],
      evidence: [name, category, website || 'No website'].filter(Boolean),
      reasonCodes: ['AMBIGUOUS_EDUCATION_ENTITY'],
      missingEvidence: ['Need proof whether institution is private or public'],
    });
  }

  // 2. Explicit government, public authority, or gov domain
  const publicMarker = PUBLIC_ENTITY_MARKERS.find((marker) => identityText.includes(marker));
  const isGovDomain = /\.(gov|gob|govt|mil)(\.[a-z]{2,})?(\/|$)/i.test(website || '');
  if (publicMarker || isGovDomain) {
    return baseReturn({
      entityType: 'government_entity',
      commercialEligibility: 'excluded',
      confidence: 98,
      reasons: [`Explicit public-sector marker: ${publicMarker || 'government domain'}`],
      evidence: [name, website || address].filter(Boolean),
      reasonCodes: ['EXPLICIT_PUBLIC_SECTOR'],
    });
  }

  // 3. Non-commercial category conflict from provider types
  const categoryConflict = types.find((type) => NON_COMMERCIAL_CATEGORY_MARKERS.some((marker) => type.toLowerCase().includes(marker)));
  if (categoryConflict) {
    return baseReturn({
      entityType: 'public_institution',
      commercialEligibility: 'excluded',
      confidence: 92,
      reasons: [`Non-commercial directory category: ${categoryConflict}`],
      evidence: [categoryConflict],
      reasonCodes: ['NON_COMMERCIAL_CATEGORY'],
    });
  }

  // 4. Directory or aggregator entity itself (not just discovered via directory)
  const directoryMarker = DIRECTORY_MARKERS.find((marker) => identityText.includes(marker));
  if (directoryMarker) {
    return baseReturn({
      entityType: 'directory',
      commercialEligibility: 'excluded',
      confidence: 96,
      reasons: [`Directory or aggregator marker: ${directoryMarker}`],
      evidence: [name, category, website || address].filter(Boolean),
      reasonCodes: ['DIRECTORY_AGGREGATOR_ENTITY'],
    });
  }

  // 5. Nonprofit / charity markers
  const nonprofitMarker = NONPROFIT_MARKERS.find((marker) => identityText.includes(marker));
  if (nonprofitMarker) {
    const nonprofitPolicy = String(process.env.ELIGIBILITY_NONPROFIT_POLICY || 'review').toLowerCase();
    if (nonprofitPolicy === 'allow') {
      return baseReturn({
        entityType: 'nonprofit',
        commercialEligibility: 'eligible',
        confidence: 70,
        reasons: [`Explicit nonprofit marker retained by outreach policy: ${nonprofitMarker}`],
        evidence: [name, address].filter(Boolean),
        reasonCodes: ['NONPROFIT_ALLOWED_BY_POLICY'],
      });
    }
    if (nonprofitPolicy === 'exclude') {
      return baseReturn({
        entityType: 'nonprofit',
        commercialEligibility: 'excluded',
        confidence: 90,
        reasons: [`Explicit nonprofit marker: ${nonprofitMarker}`],
        evidence: [name, address].filter(Boolean),
        reasonCodes: ['NONPROFIT_EXCLUDED_BY_POLICY'],
      });
    }
    return baseReturn({
      entityType: 'nonprofit',
      commercialEligibility: 'needs_review',
      confidence: 60,
      reasons: [`Nonprofit marker requires policy review: ${nonprofitMarker}`],
      evidence: [name, address].filter(Boolean),
      reasonCodes: ['NONPROFIT_NEEDS_REVIEW'],
      missingEvidence: ['Need confirmation whether nonprofit is in scope for current outreach campaign'],
    });
  }

  // 6. Central procurement or franchise signals (Commercial Business with Franchise/Centralized Procurement)
  const procurementMarker = CENTRAL_PROCUREMENT_ENTITY_MARKERS.find((marker) => identityText.includes(marker));
  if (procurementMarker) {
    return baseReturn({
      entityType: 'commercial_business',
      commercialEligibility: 'needs_review',
      procurementModel: /franchise/.test(procurementMarker) ? 'franchise' : 'centralized',
      confidence: 82,
      reasons: [`Commercial business with central procurement or franchise signal: ${procurementMarker}`],
      evidence: [name, category, website || address].filter(Boolean),
      reasonCodes: ['CENTRAL_PROCUREMENT_SIGNAL'],
      missingEvidence: ['Need local versus centralized procurement evidence'],
    });
  }

  // 7. Positive commercial evidence evaluation (Minimum 2 positive signals)
  const positiveSignals: string[] = [];
  if (context.phone && context.phone.replace(/\D/g, '').length >= 7) positiveSignals.push('Reachable business telephone');
  if (website && isOwnedBusinessWebsite(website)) positiveSignals.push('Owned business website');
  if (category.trim() && !/^(business|local business|company|service|commercial)$/i.test(category.trim())) positiveSignals.push(`Specific business category: ${category.trim()}`);
  if (address.trim().length > 8) positiveSignals.push('Valid physical business address');
  if (operatingStatus === 'operational') positiveSignals.push('Operational business status');
  if (Number(context.userRatingsTotal || 0) >= 5 || Number(context.rating || 0) >= 4) positiveSignals.push('Customer review proof');

  if (positiveSignals.length < 2) {
    return baseReturn({
      entityType: 'unknown',
      commercialEligibility: 'needs_review',
      confidence: 45,
      procurementModel: 'unknown',
      reasons: ['Insufficient positive commercial signals (minimum 2 required) to confirm an independent commercial prospect'],
      evidence: [name, category, address, website || 'No owned website'].filter(Boolean),
      reasonCodes: ['INSUFFICIENT_POSITIVE_SIGNALS'],
      missingEvidence: ['Need minimum 2 positive commercial signals (phone, owned website, operational status, or review proof)'],
    });
  }

  return baseReturn({
    entityType: 'commercial_business',
    commercialEligibility: 'eligible',
    procurementModel: 'local_owner',
    confidence: Math.min(95, 60 + positiveSignals.length * 5),
    reasons: [`Confirmed by ${positiveSignals.length} positive commercial signals: ${positiveSignals.join(', ')}`],
    evidence: [name, category, address, website || 'No owned website'].filter(Boolean),
    reasonCodes: ['INDEPENDENT_COMMERCIAL_BUSINESS'],
  });
}

export const DISQUALIFIED_CATEGORY_PREFIXES = [
  'museum',
  'sights',
  'attraction',
  'artwork',
  'zoo',
  'aquarium',
  'university',
  'college',
  'school',
  'secondary_school',
  'primary_school',
  'administrative',
  'political',
  'religion',
  'natural',
  'public_transport',
  'heritage',
  'theme_park',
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

const COUNTRY_ALIASES: Record<string, string[]> = {
  'united states': ['united states', 'usa', 'us', 'u.s.', 'u.s.a.'],
  canada: ['canada', 'ca'],
  'united kingdom': ['united kingdom', 'uk', 'great britain', 'gb', 'england', 'scotland', 'wales'],
  pakistan: ['pakistan', 'pk'],
  'united arab emirates': ['united arab emirates', 'uae', 'ae', 'dubai', 'abu dhabi'],
  australia: ['australia', 'au'],
  germany: ['germany', 'de', 'deutschland'],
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

const COUNTRY_COORDINATE_BOUNDS: Record<string, [number, number, number, number]> = {
  'united states': [24, 49.5, -125, -66],
  canada: [41, 84, -141, -52],
  'united kingdom': [49.5, 61, -8.5, 2],
  pakistan: [23, 37, 60, 78],
  'united arab emirates': [22.5, 26.5, 51, 56.5],
  australia: [-44, -10, 112, 154],
  germany: [47, 55.2, 5.5, 15.5],
};

function matchesMarker(text: string, marker: string): boolean {
  const escaped = marker.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s+');
  return new RegExp(`(?:^|[^a-z0-9])${escaped}(?:$|[^a-z0-9])`, 'i').test(text);
}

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
 * 4-state geography classifier:
 * - verified: address explicitly contains requested city name
 * - probable: address contains requested state/region
 * - uncertain: address is ambiguous, lacks state/country qualifier, or coordinates have low precision
 * - outside_area: explicit country/state mismatch or invalid lat/lng bounds
 */
export function classifyAddressGeography(
  address: string,
  requestedCity: string,
  requestedCountry?: string,
  lat?: number,
  lon?: number
): GeographyValidationResult {
  if (!address && !requestedCity) {
    return { status: 'uncertain', reason: 'No address or requested city provided' };
  }

  // 1. Lat/Lng sanity check
  if (typeof lat === 'number' && typeof lon === 'number') {
    if (!Number.isFinite(lat) || !Number.isFinite(lon) || lat < -90 || lat > 90 || lon < -180 || lon > 180) {
      return { status: 'outside_area', reason: 'Invalid or out-of-bounds geographic coordinates' };
    }
    // Null Island (0,0) check
    if (Math.abs(lat) < 0.0001 && Math.abs(lon) < 0.0001) {
      return { status: 'uncertain', reason: 'Null Island (0,0) coordinates detected' };
    }

    if (requestedCountry) {
      const canonicalCountry = Object.keys(COUNTRY_ALIASES).find((name) =>
        name === locationText(requestedCountry) || COUNTRY_ALIASES[name].some((alias) => locationText(alias) === locationText(requestedCountry))
      );
      const countryBounds = canonicalCountry ? COUNTRY_COORDINATE_BOUNDS[canonicalCountry] : undefined;
      if (countryBounds && (lat < countryBounds[0] || lat > countryBounds[1] || lon < countryBounds[2] || lon > countryBounds[3])) {
        return { status: 'outside_area', reason: `Coordinates are implausible for requested country "${requestedCountry}"` };
      }
    }
  }

  const addressText = locationText(address || '');
  const requestedParts = requestedCity.split(',').map((part) => part.trim()).filter(Boolean);
  const cityName = requestedParts[0] || '';
  const stateOrRegion = requestedParts[1] || '';
  const country = requestedCountry || requestedParts.slice(2).join(' ');

  // 2. Check country match if country is specified
  if (country) {
    const requestedCountryAliases = COUNTRY_ALIASES[locationText(country)] || [locationText(country)];
    const knownCountryConflict = Object.entries(COUNTRY_ALIASES).some(([countryName, aliases]) =>
      locationText(countryName) !== locationText(country) && aliases.some((alias) => containsLocationTerm(addressText, alias))
    );
    if (knownCountryConflict && !requestedCountryAliases.some((alias) => containsLocationTerm(addressText, alias))) {
      return { status: 'outside_area', reason: `Country mismatch with requested "${country}"` };
    }
  }

  // 3. Check state conflict
  if (stateOrRegion) {
    const requestedStateAliases = US_STATE_ALIASES[locationText(stateOrRegion)] || [locationText(stateOrRegion)];
    const hasRequestedState = requestedStateAliases.some((alias) => containsLocationTerm(addressText, alias));
    const conflictingState = Object.entries(US_STATE_ALIASES).some(([stateName, aliases]) =>
      locationText(stateName) !== locationText(stateOrRegion) && aliases.some((alias) => containsLocationTerm(addressText, alias))
    );
    if (conflictingState && !hasRequestedState) {
      return { status: 'outside_area', reason: `State/region mismatch with requested "${stateOrRegion}"` };
    }
  }

  // 4. Detect same-name ambiguous cities without state/country
  const isAmbiguousCityOnly = requestedParts.length === 1 && !country;
  if (isAmbiguousCityOnly) {
    return { status: 'uncertain', reason: `Requested city "${cityName}" has no state or country qualifier` };
  }

  // 5. Check city match
  if (cityName && containsLocationTerm(addressText, cityName)) {
    return { status: 'verified', reason: `Address explicitly matches city "${cityName}"` };
  }

  // 6. If state matches but city name was omitted from address
  if (stateOrRegion) {
    const requestedStateAliases = US_STATE_ALIASES[locationText(stateOrRegion)] || [locationText(stateOrRegion)];
    if (requestedStateAliases.some((alias) => containsLocationTerm(addressText, alias))) {
      return { status: 'probable', reason: `Address matches requested state "${stateOrRegion}"` };
    }
  }

  return { status: 'uncertain', reason: 'Address could not be definitively verified against city' };
}

/**
 * Validates whether candidate categories or candidate business name match the target category.
 * Returns confidence score (0.0 to 1.0) and matched terms.
 */
export function validateCategoryRelevance(
  candidateCategories: string[] = [],
  targetCategory: string = '',
  candidateName: string = ''
): CategoryValidationResult {
  const normCategory = targetCategory.toLowerCase();
  const normName = candidateName.toLowerCase();
  const categoryWords = normCategory
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter((word) => word.length >= 3 && !['business', 'service', 'services', 'local', 'company', 'center', 'centre'].includes(word));

  // 1. Name-based contradiction check
  for (const term of DISQUALIFIED_NAME_TERMS) {
    if (matchesMarker(normName, term) && !matchesMarker(normCategory, term)) {
      return {
        isDisqualified: true,
        isMatch: false,
        isUnverified: false,
        confidence: 0,
        matchedTerms: [],
        reason: `Name contains non-commercial or conflicting term "${term}"`,
      };
    }
  }

  // 2. Check candidate categories against target category
  if (Array.isArray(candidateCategories) && candidateCategories.length > 0) {
    const normCandidateCats = candidateCategories.map((c) => c.toLowerCase());

    // Check for explicit conflicting / disqualified categories
    for (const disqPrefix of DISQUALIFIED_CATEGORY_PREFIXES) {
      if (!normCategory.includes(disqPrefix)) {
        if (normCandidateCats.some((cc) => cc === disqPrefix || cc.includes(disqPrefix))) {
          return {
            isDisqualified: true,
            isMatch: false,
            isUnverified: false,
            confidence: 0,
            matchedTerms: [disqPrefix],
            reason: `Category "${disqPrefix}" conflicts with target "${targetCategory}"`,
          };
        }
      }
    }

    // Check for positive keyword and equivalent label match
    const candidateText = normCandidateCats.join(' ').replace(/[^a-z0-9\s]/g, ' ');
    const singularize = (word: string) => word.length > 4 && word.endsWith('s') ? word.slice(0, -1) : word;
    const normalizedTargetWords = categoryWords.map(singularize);
    const matchedWords = normalizedTargetWords.filter((word) =>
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

    const hasHumanLabelMatch = matchedWords.length > 0;
    const hasEquivalent = Boolean(
      hasClinicEquivalentLabel ||
      hasHospitalityEquivalentLabel ||
      hasFitnessEquivalentLabel ||
      hasBeautyEquivalentLabel ||
      hasAutomotiveEquivalentLabel ||
      hasHomeServiceEquivalentLabel ||
      hasRealEstateEquivalentLabel ||
      hasHotelEquivalentLabel
    );

    if (hasHumanLabelMatch || hasEquivalent) {
      const confidence = hasHumanLabelMatch && hasEquivalent ? 1.0 : hasHumanLabelMatch ? 0.95 : 0.85;
      return {
        isDisqualified: false,
        isMatch: true,
        isUnverified: false,
        confidence,
        matchedTerms: Array.from(new Set([...matchedWords, ...candidateCategories])),
      };
    }

    // Check if categories are purely generic
    const GENERIC_CATEGORY_TOKENS = new Set([
      'commercial',
      'service',
      'services',
      'amenity',
      'building',
      'place',
      'point_of_interest',
      'point of interest',
      'establishment',
      'store',
      'local business',
      'business',
    ]);
    const isPurelyGeneric = normCandidateCats.every((cc) =>
      GENERIC_CATEGORY_TOKENS.has(cc.trim()) ||
      GENERIC_CATEGORY_TOKENS.has(cc.trim().replace(/[\s_]+/g, '_')) ||
      GENERIC_CATEGORY_TOKENS.has(cc.trim().replace(/[\s_]+/g, ' '))
    );

    if (isPurelyGeneric) {
      const nameMatchedWords = categoryWords.filter((word) => normName.includes(word));
      if (nameMatchedWords.length > 0) {
        return {
          isDisqualified: false,
          isMatch: true,
          isUnverified: false,
          confidence: 0.70,
          matchedTerms: nameMatchedWords,
          reason: 'Generic directory category with positive name match',
        };
      }
      return {
        isDisqualified: false,
        isMatch: false,
        isUnverified: true,
        confidence: 0.40,
        matchedTerms: [],
        reason: 'Generic directory category without specific sub-match',
      };
    }

    return {
      isDisqualified: true,
      isMatch: false,
      isUnverified: false,
      confidence: 0.10,
      matchedTerms: [],
      reason: `Categories [${candidateCategories.join(', ')}] do not match target category "${targetCategory}"`,
    };
  }

  // 3. No candidate categories provided
  const hasNameCategoryMatch = categoryWords.filter((word) => normName.includes(word));
  if (hasNameCategoryMatch.length > 0) {
    return {
      isDisqualified: false,
      isMatch: true,
      isUnverified: false,
      confidence: 0.75,
      matchedTerms: hasNameCategoryMatch,
    };
  }
  return {
    isDisqualified: false,
    isMatch: false,
    isUnverified: true,
    confidence: 0.35,
    matchedTerms: [],
    reason: 'No explicit category classifications available',
  };
}

/**
 * Niche guardrail for LLM category expansion queries
 */
function isExpandedTermAllowedForNiche(term: string, baseCategory: string): boolean {
  const normTerm = term.toLowerCase().trim();
  const normBase = baseCategory.toLowerCase().trim();
  if (normTerm === normBase) return true;

  for (const disq of DISQUALIFIED_NAME_TERMS) {
    if (normTerm.includes(disq) && !normBase.includes(disq)) return false;
  }
  for (const disq of DISQUALIFIED_CATEGORY_PREFIXES) {
    if (normTerm.includes(disq) && !normBase.includes(disq)) return false;
  }

  const baseWords = normBase.split(/\s+/).filter((w) => w.length >= 3);
  const termWords = normTerm.split(/\s+/).filter((w) => w.length >= 3);
  // Require lexical overlap with the requested niche. This is intentionally
  // conservative: an unrelated LLM synonym must not spend Apify credits.
  return baseWords.some((bw) => termWords.some((tw) =>
    tw.includes(bw) || bw.includes(tw) || (bw.length >= 4 && tw.length >= 4 && bw.slice(0, 4) === tw.slice(0, 4))
  ));
}

/**
 * Prequalification scoring executed AFTER cheap identity, geography, and category validation.
 */
export function prequalifyCandidate(lead: RawLeadData, minimumScore: number = getFinderThresholds().minPrequalificationScore): CandidatePrequalification {
  const name = (lead.name || '').toLowerCase();
  const reasons: string[] = [];
  const hasPhone = Boolean(lead.phone && lead.phone.replace(/[^0-9+]/g, '').length >= 7);
  const hasWebsite = Boolean(lead.website && lead.website.trim());
  const hasSocial = Boolean(lead.socialDiscovery?.instagramHandle || lead.socialProfile);
  const reviewCount = lead.userRatingsTotal || 0;
  const rating = lead.rating || 0;

  const hardMarker = DISCOVERY_HARD_REJECT_MARKERS.find((marker) => matchesMarker(name, marker));
  if (hardMarker) {
    return { accepted: false, score: 0, reasons: [`Discovery hard reject: ${hardMarker}`] };
  }
  if (lead.businessStatus === 'CLOSED_PERMANENTLY' || lead.businessStatus === 'CLOSED_TEMPORARILY') {
    return { accepted: false, score: 0, reasons: [`Business status is ${lead.businessStatus}`] };
  }

  const procurementMarker = CENTRAL_PROCUREMENT_MARKERS.find((marker) => matchesMarker(name, marker));
  if (procurementMarker) {
    reasons.push(`Central-procurement review required: ${procurementMarker}`);
  }

  if (!hasPhone && !hasWebsite && !hasSocial && reviewCount === 0 && rating <= 0) {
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
    lat,
    lon,
    city,
    country: item.country || item.countryCode || country || undefined,
    fieldAvailability: {
      phone: hasPhoneField ? (phone ? 'observed' : 'empty') : 'unknown',
      website: hasWebsiteField ? (website ? 'observed' : 'empty') : 'unknown',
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
    discoverySources: ['apify_google_maps'],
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

export function annotateLeadEligibility(lead: RawLeadData): RawLeadData {
  const assessment = assessCommercialEligibility(lead.name, lead.address, lead.category, lead.types || [], lead.website, {
    phone: lead.phone,
    businessStatus: lead.businessStatus,
    userRatingsTotal: lead.userRatingsTotal,
    rating: lead.rating,
    estimatedPopularity: lead.estimatedPopularity,
  });
  return {
    ...lead,
    entityType: assessment.entityType,
    commercialEligibility: assessment.commercialEligibility,
    eligibilityConfidence: assessment.confidence,
    eligibilityReasons: assessment.reasons,
    eligibilityEvidence: assessment.evidence,
  };
}

/**
 * Calculates a balanced candidate ranking score avoiding single review-volume dominance.
 */
function calculateCandidateRank(lead: RawLeadData): number {
  const geoWeight = lead.geographyStatus === 'verified' ? 25 : lead.geographyStatus === 'probable' ? 18 : 8;
  const catWeight = Math.round((lead.categoryConfidence ?? 0.5) * 35);
  const phoneBonus = lead.phone ? 15 : 0;
  const websiteBonus = lead.website ? 10 : 0;
  const operationalBonus = lead.businessStatus === 'OPERATIONAL' ? 5 : 0;
  const rawReviews = lead.userRatingsTotal || 0;
  const cappedReputation = Math.min(15, Math.round(Math.log10(Math.max(1, rawReviews)) * 7.5));
  return geoWeight + catWeight + phoneBonus + websiteBonus + operationalBonus + cappedReputation;
}

/**
 * Targeted Web Corroboration:
 * Runs 1 targeted search only for promising candidates missing website or phone.
 * Requires at least TWO independent matching signals before merging.
 */
async function corroborateMissingSignals(
  candidates: RawLeadData[],
  city: string,
  country: string,
  onProgress?: FinderInput['onProgress']
): Promise<RawLeadData[]> {
  const needsCorroboration = candidates.filter((c) =>
    c.commercialEligibility !== 'excluded' &&
    (!c.website || !c.phone) &&
    (c.geographyStatus === 'verified' || c.geographyStatus === 'probable') &&
    (c.categoryConfidence || 0) >= 0.6
  ).slice(0, 5);

  if (needsCorroboration.length === 0) return candidates;

  onProgress?.(`Running targeted web corroboration for ${needsCorroboration.length} candidate(s) missing website/phone...`, {
    provider: 'web_corroboration',
    count: needsCorroboration.length,
  });

  const updatedMap = new Map<string, RawLeadData>();
  for (const cand of needsCorroboration) {
    try {
      const searchResults = await discoverWebSearchLeads(cand.name, cand.address || city, 3, onProgress, country);
      for (const webRes of searchResults) {
        const nameMatches = normalizeName(webRes.name) === normalizeName(cand.name) ||
          normalizeName(webRes.name).includes(normalizeName(cand.name)) ||
          normalizeName(cand.name).includes(normalizeName(webRes.name));

        const addressMatches = Boolean(cand.address && webRes.address && normalizeAddress(cand.address) === normalizeAddress(webRes.address));
        const phoneMatches = Boolean(cand.phone && webRes.phone && normalizePhone(cand.phone) === normalizePhone(webRes.phone));
        const domainMatches = Boolean(cand.website && webRes.website && normalizeWebsiteHost(cand.website) === normalizeWebsiteHost(webRes.website));

        // Name + city is not independent corroboration: both can originate
        // from the same directory query and common names collide. Promotion
        // requires the business name plus a strong second identity axis.
        const hasStrongIndependentIdentityAxis = addressMatches || phoneMatches || domainMatches;
        if (nameMatches && hasStrongIndependentIdentityAxis) {
          const canonicalWeb = canonicalizeWebsiteUrl(webRes.website);
          if (!cand.website && canonicalWeb) {
            cand.website = canonicalWeb;
            cand.discoveryEvidence = Array.from(new Set([...(cand.discoveryEvidence || []), canonicalWeb]));
            logger.info({ name: cand.name, website: canonicalWeb }, '[Finder] Corroborated website with 2-signal match');
          }
          if (!cand.phone && webRes.phone) {
            cand.phone = normalizeE164Phone(webRes.phone, country || cand.city);
            cand.discoveryEvidence = Array.from(new Set([...(cand.discoveryEvidence || []), cand.phone]));
            logger.info({ name: cand.name, phone: cand.phone }, '[Finder] Corroborated phone with 2-signal match');
          }
          break;
        }
      }
      updatedMap.set(cand.placeId, cand);
    } catch (err: any) {
      logger.warn({ err: err.message, name: cand.name }, '[Finder] Targeted corroboration failed for candidate');
    }
  }

  return candidates.map((c) => updatedMap.get(c.placeId) || c);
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

function prepareWebFallbackLeads(candidates: RawLeadData[], category: string, city: string, country?: string): RawLeadData[] {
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

/**
 * Curated Finder Agent Pipeline:
 * Multi-query plan (exact + synonym + neighborhood) -> Apify Google Maps (no early return) ->
 * Cheap gates (Geo 4-state + Category confidence + Blocking Keys) -> Prequalification ->
 * Targeted 2-signal web corroboration -> Diversity-aware ranking -> Output + Near-Misses.
 */
export async function runFinderAgent(input: FinderInput): Promise<FinderLeadList> {
  const { category, city, country, runId } = input;
  if (!country || !country.trim()) {
    throw new Error('Finder requires an explicit country to disambiguate same-name cities');
  }
  const outputLimit = input.outputLimit || input.limit || 4;
  const candidatePoolSize = Math.max(input.candidatePoolSize || 25, outputLimit * 4);
  const verificationPoolSize = Math.max(input.verificationPoolSize || candidatePoolSize * 2, outputLimit * 8);
  const nearMissLimit = input.nearMissLimit || 5;

  const apifyAccounts = getApifyAccountTokens();
  const maxResultsPerQuery = parseInt(
    process.env.APIFY_MAX_RESULTS_PER_QUERY || process.env.APIFY_MAX_RESULTS_PER_SEARCH || '15',
    10
  );

  input.onProgress?.('Finder is preparing multi-query discovery plan.', { providers: ['apify_google_maps', 'web_search', 'social_first'] });

  // 1. Build Multi-Query Plan (Exact, Validated Synonym, Neighborhood/Area)
  const queryPlan: Array<{ term: string; area: string; queryType: 'exact' | 'synonym' | 'area_variant' }> = [];
  queryPlan.push({ term: category, area: city, queryType: 'exact' });

  try {
    const [expandedCategories, subAreas] = await Promise.all([
      expandCategoryToQueries(category),
      getCitySubAreas(city),
    ]);

    for (const syn of expandedCategories) {
      if (syn.toLowerCase() === category.toLowerCase()) continue;
      if (isExpandedTermAllowedForNiche(syn, category)) {
        queryPlan.push({ term: syn, area: city, queryType: 'synonym' });
        break;
      }
    }

    for (const area of subAreas) {
      if (area.toLowerCase() !== city.toLowerCase()) {
        queryPlan.push({ term: category, area, queryType: 'area_variant' });
        break;
      }
    }
  } catch (err: any) {
    logger.warn({ err: err.message }, '[Finder] Query expansion failed, using exact query');
  }

  // Deduplicate near-identical query strings
  const uniqueQueryPlan = Array.from(
    new Map(queryPlan.map((q) => [`${q.term.toLowerCase()}|${q.area.toLowerCase()}`, q])).values()
  );

  logger.info({
    category,
    city,
    queries: uniqueQueryPlan.map((q) => `${q.term} in ${q.area} [${q.queryType}]`),
  }, '[Finder] Executing multi-query discovery plan');

  const rawCandidatePool: RawLeadData[] = [];
  const nearMissPool: RawLeadData[] = [];
  const knownBlockingKeys = new Set<string>();
  const failures: FinderFailureState[] = [];
  let verificationAttempts = 0;

  // 2. Apify Google Maps Discovery across full query plan (NO early return!)
  if (apifyAccounts.length > 0) {
    try {
      input.onProgress?.(`Executing ${uniqueQueryPlan.length} Google Maps query variant(s)...`, {
        provider: 'apify_google_maps',
        queries: uniqueQueryPlan.map((q) => `${q.term} in ${q.area}`),
      });

      for (const { term, area, queryType } of uniqueQueryPlan) {
        try {
          logger.info({ term, area, queryType }, '[Finder] Running Apify Google Maps actor query');
          const { results, costUsd, provenance } = await runGoogleMapsActor(term, area, maxResultsPerQuery, input.onProgress, {
            localRunId: runId,
            shouldCancel: input.shouldCancel,
          });

          await db.recordCost({
            id: `cost_apify_${runId || 'standalone'}_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
            runId: runId || null,
            stage: 'finder',
            provider: 'apify',
            amountUsd: costUsd,
            units: results.length,
            metadata: { term, area, queryType, source: 'google_maps' },
            createdAt: new Date().toISOString(),
          });

          for (const item of results) {
            if (verificationAttempts >= verificationPoolSize) continue;
            verificationAttempts += 1;
            const rawLead = mapApifyResultToRawLead(item, city, category, provenance, country);
            rawLead.discoveryQuery = `${term} in ${area}`;

            // Gate 1: Geography Check
            const itemAddress = [item.address || item.formattedAddress || '', item.city, item.state, item.country]
              .filter((value): value is string => Boolean(value))
              .join(', ');
            const geoCheck = classifyAddressGeography(itemAddress, city, country, rawLead.lat, rawLead.lon);
            if (geoCheck.status === 'outside_area') {
              logger.info({ name: rawLead.name, address: itemAddress, reason: geoCheck.reason }, '[Finder] Rejected candidate outside area');
              continue;
            }
            rawLead.geographyStatus = geoCheck.status;

            // Gate 2: Category Validation Check
            const providerCategories = Array.isArray(item.categories)
              ? item.categories
              : item.categoryName
              ? [item.categoryName]
              : [];
            const categoryCheck = validateCategoryRelevance(providerCategories, category, rawLead.name);
            rawLead.categoryConfidence = categoryCheck.confidence;
            rawLead.categoryMatchedTerms = categoryCheck.matchedTerms;

            if (categoryCheck.isDisqualified) {
              logger.info({ name: rawLead.name, categories: item.categories, reason: categoryCheck.reason }, '[Finder] Skipping disqualified category candidate');
              continue;
            }

            if (rawLead.commercialEligibility === 'excluded') {
              logger.info({ name: rawLead.name, reasons: rawLead.eligibilityReasons }, '[Finder] Excluded non-commercial lead');
              continue;
            }

            // Gate 3: Deduplication via Blocking Keys
            const blockingKeys = getLeadBlockingKeys(rawLead);
            const hasDuplicateKey = blockingKeys.some((k) => knownBlockingKeys.has(k));
            if (hasDuplicateKey && rawCandidatePool.some((existing) => isDuplicateLead(existing, rawLead))) {
              continue;
            }

            // Update statuses based on validated gates
            rawLead.categoryMatchStatus = categoryCheck.isMatch ? 'matched' : 'unverified';
            rawLead.categoryUnverified = !categoryCheck.isMatch;
            const identityValidated = Boolean(
              rawLead.name.trim() &&
              rawLead.address.trim() &&
              rawLead.address.trim() !== city.trim() &&
              (rawLead.placeId || rawLead.phone || rawLead.website)
            );
            if (geoCheck.status === 'verified' && categoryCheck.isMatch && identityValidated) {
              rawLead.verificationStatus = 'directory_verified';
              rawLead.verificationReasons = ['Identity, geography, and category gates passed'];
            } else if (!identityValidated) {
              rawLead.verificationStatus = 'needs_review';
              rawLead.verificationReasons = ['Business identity could not be independently confirmed at ingest'];
            }

            // Gate 4: Prequalification Scoring
            const prequalified = annotatePrequalification(rawLead);
            if (prequalified) {
              for (const k of blockingKeys) knownBlockingKeys.add(k);
              if (rawCandidatePool.length < candidatePoolSize) rawCandidatePool.push(prequalified);
            } else if (categoryCheck.confidence >= 0.4 && (geoCheck.status === 'verified' || geoCheck.status === 'probable')) {
              // Marginal candidate preserved in near-miss review lane
              nearMissPool.push(rawLead);
            }
          }
        } catch (queryErr: any) {
          if (input.shouldCancel && await input.shouldCancel()) throw queryErr;
          const code = queryErr instanceof ApifyRunError ? queryErr.failureCode : 'execution_failed';
          failures.push({ query: `${term} in ${area}`, code, message: queryErr?.message || String(queryErr) });
          input.onProgress?.(`Apify query failed (${code}) for "${term} in ${area}"; continuing the plan.`, {
            provider: 'apify_google_maps', status: 'failed', failureCode: code, query: `${term} in ${area}`,
          });
          logger.warn({ err: queryErr.message, term, area }, '[Finder] Apify query failed, continuing plan');
        }
      }
    } catch (apifyErr: any) {
      if (input.shouldCancel && await input.shouldCancel()) throw apifyErr;
      logger.warn({ err: apifyErr.message || String(apifyErr) }, '[Finder] Apify discovery encountered an error');
    }
  }

  // 3. Supplemental discovery is always allowed to fill data gaps and improve
  // recall; it is not gated on whether Apify happened to hit outputLimit.
  if (rawCandidatePool.length < candidatePoolSize) {
    input.onProgress?.('Supplementing discovery pool with organic web & social sources.', { provider: 'web_search' });
    const [webFallbackLeads, socialLeads] = await Promise.all([
      discoverWebSearchLeads(category, city, Math.max(outputLimit * 2, 4), input.onProgress, country),
      discoverSocialFirstLeads(category, city, Math.max(outputLimit * 2, 4), country),
    ]);

    const webPrepared = prepareWebFallbackLeads(webFallbackLeads as RawLeadData[], category, city, country);
    const socialPrepared = prepareWebFallbackLeads(socialLeads as RawLeadData[], category, city, country);
    if (socialLeads && Array.isArray((socialLeads as any).nearMisses)) {
      for (const nm of (socialLeads as any).nearMisses) {
        const candidate = nm.candidate || nm;
        if (candidate && !nearMissPool.some((existing) => isDuplicateLead(existing, candidate))) {
          nearMissPool.push(candidate);
        }
      }
    }
    const supplementalMerged = mergeDiscoveryCandidates(webPrepared, socialPrepared);

    for (const supp of supplementalMerged) {
      if (rawCandidatePool.length >= candidatePoolSize) break;
      const blockingKeys = getLeadBlockingKeys(supp);
      const hasBlockingCollision = blockingKeys.some((k) => knownBlockingKeys.has(k));
      const isDup = hasBlockingCollision && rawCandidatePool.some((existing) => isDuplicateLead(existing, supp));
      if (!isDup) {
        for (const k of blockingKeys) knownBlockingKeys.add(k);
        rawCandidatePool.push(supp);
      }
    }
  }

  // 4. Targeted Web Corroboration (2-Signal Rule for Missing Website/Phone)
  const corroboratedPool = await corroborateMissingSignals(rawCandidatePool, city, country, input.onProgress);

  // 5. Diversity-Aware Ranking & Selection
  corroboratedPool.sort((a, b) => calculateCandidateRank(b) - calculateCandidateRank(a));
  const topCandidateRank = corroboratedPool[0] ? calculateCandidateRank(corroboratedPool[0]) : 0;
  // Diversity is only allowed among candidates within a small relevance band
  // of the best candidate. It must not displace a materially stronger,
  // better-verified business merely because it came from another query.
  const relevanceFloor = Math.max(0, topCandidateRank - 10);
  const relevanceQualifiedPool = corroboratedPool.filter((lead) => calculateCandidateRank(lead) >= relevanceFloor);

  // Diversity distribution: prevent 1 query source variant from starving others
  const selectedLeads: RawLeadData[] = [];
  const selectedKeys = new Set<string>();
  const byQuery = new Map<string, RawLeadData[]>();

  for (const lead of relevanceQualifiedPool) {
    const qKey = lead.discoveryQuery || 'default';
    if (!byQuery.has(qKey)) byQuery.set(qKey, []);
    byQuery.get(qKey)!.push(lead);
  }

  const queryBuckets = Array.from(byQuery.values());
  let round = 0;
  while (selectedLeads.length < outputLimit && round < 20) {
    let addedInRound = false;
    for (const bucket of queryBuckets) {
      if (selectedLeads.length >= outputLimit) break;
      if (bucket[round]) {
        const lead = bucket[round];
        if (!selectedKeys.has(lead.placeId)) {
          selectedKeys.add(lead.placeId);
          selectedLeads.push(lead);
          addedInRound = true;
        }
      }
    }
    if (!addedInRound) break;
    round++;
  }

  // Fill remaining slots if any from sorted pool
  for (const lead of corroboratedPool) {
    if (selectedLeads.length >= outputLimit) break;
    if (!selectedKeys.has(lead.placeId)) {
      selectedKeys.add(lead.placeId);
      selectedLeads.push(lead);
    }
  }

  // 6. Social Profile Enrichment for top candidates
  const finalLeads = await enrichTopSocialCandidates(selectedLeads, outputLimit, input.onProgress);

  input.onProgress?.(`Finder completed: ${finalLeads.length} qualified leads returned, ${nearMissPool.slice(0, nearMissLimit).length} near-misses preserved.`, {
    qualifiedCount: finalLeads.length,
    nearMissCount: nearMissPool.slice(0, nearMissLimit).length,
  });

  const result = finalLeads as FinderLeadList;
  result.nearMisses = nearMissPool.slice(0, nearMissLimit);
  result.failures = failures;
  return result;
}

async function enrichTopSocialCandidates(leads: RawLeadData[], limit: number, onProgress?: FinderInput['onProgress']): Promise<RawLeadData[]> {
  const thresholds = getFinderThresholds();
  const maxProfiles = Math.max(1, Math.min(Number(process.env.INSTALOADER_MAX_PROFILES_PER_RUN || 5), 10));
  const eligibleIndexes = leads
    .map((lead, index) => ({ lead, index }))
    .filter(({ lead }) => {
      if (lead.geographyStatus !== 'verified' || lead.commercialEligibility === 'excluded') return false;
      if ((lead.prequalificationScore || 0) < thresholds.socialEnrichmentScore) return false;
      const handles = findSocialHandles(lead);
      return Boolean(handles.instagram || handles.facebook || selectSocialLinksForScrape(lead).length);
    })
    .slice(0, Math.min(maxProfiles, Math.max(1, limit * 2)));

  const enriched = [...leads];
  if (eligibleIndexes.length > 0) {
    onProgress?.(`Checking social profiles for ${eligibleIndexes.length} candidate(s).`, { provider: 'apify_social', candidates: eligibleIndexes.length });
  }
  for (const { lead, index } of eligibleIndexes) {
    onProgress?.(`Checking social presence for "${lead.name}"…`, { provider: 'apify_social', leadName: lead.name });
    enriched[index] = await enrichLeadWithApifySocial(lead, {
      priority: (lead.prequalificationScore || 0) >= thresholds.socialPriorityScore ? 'P1' : 'P2',
    });
  }
  if (eligibleIndexes.length > 0) onProgress?.('Social profile checks completed.', { provider: 'apify_social', candidates: eligibleIndexes.length });
  return enriched;
}
