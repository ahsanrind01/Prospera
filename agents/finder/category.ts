import { CategoryValidationResult } from './types';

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

export function matchesMarker(text: string, marker: string): boolean {
  const escaped = marker.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s+');
  return new RegExp(`(?:^|[^a-z0-9])${escaped}(?:$|[^a-z0-9])`, 'i').test(text);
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
    .filter((word) => word.length >= 3 && !['business', 'service', 'services', 'local', 'company', 'center', 'centre', 'centers', 'centres', 'agency', 'agencies'].includes(word));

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
      /\b(plumb\w*|hvac|heating|air conditioning|roof\w*|solar|contractor|electrician|landscap\w*|remodel\w*|restor\w*|tree service|tree care)\b/.test(candidateText);
    const isRealEstateSearch = /\b(real estate|realtor|property|estate agent|property management)\b/.test(normCategory);
    const hasRealEstateEquivalentLabel = isRealEstateSearch &&
      /\b(real estate|realtor|realty|property management|property manager|estate agent|broker|brokerage|rental agency)\b/.test(candidateText);
    const isHotelSearch = /\b(hotel|motel|guest house|lodging|accommodation)\b/.test(normCategory);
    const hasHotelEquivalentLabel = isHotelSearch &&
      /\b(hotel|motel|guest house|guesthouse|inn|resort|lodging|bed and breakfast|hostel)\b/.test(candidateText);
    const isStaffingSearch = /\b(staffing|recruiting|employment|recruit|talent|search firm)\b/.test(normCategory);
    const hasStaffingEquivalentLabel = isStaffingSearch &&
      /\b(employment agency|staffing agency|recruiter|recruitment|recruitment agency|executive search|temp agency|job agency|employment center)\b/.test(candidateText);
    const isHomeCareSearch = /\b(home care|senior care|companion care|in-home care|elder care)\b/.test(normCategory);
    const hasHomeCareEquivalentLabel = isHomeCareSearch &&
      /\b(home care|senior care|companion care|in-home care|home health|home health care|elderly care|assisted living|home health care service)\b/.test(candidateText);
    const isFreightSearch = /\b(freight|3pl|logistics|brokerage|shipping)\b/.test(normCategory);
    const hasFreightEquivalentLabel = isFreightSearch &&
      /\b(freight|freight broker|freight forwarder|logistics|logistics service|3pl|trucking|trucking company|shipping service|transportation service)\b/.test(candidateText);
    const isLegalSearch = /\b(attorney|lawyer|law firm|legal|immigration|probate|estate planning|workers compensation)\b/.test(normCategory);
    const hasLegalEquivalentLabel = isLegalSearch &&
      /\b(attorney|lawyer|law firm|legal services|advocate|solicitor|barrister|counsel|counselor|law office)\b/.test(candidateText);
    const isMortgageSearch = /\b(mortgage|loan|lender)\b/.test(normCategory);
    const hasMortgageEquivalentLabel = isMortgageSearch &&
      /\b(mortgage|mortgage broker|mortgage lender|loan agency|loan officer|financial consultant|broker)\b/.test(candidateText);
    const isStorageSearch = /\b(storage|self-storage|self storage|warehouse)\b/.test(normCategory);
    const hasStorageEquivalentLabel = isStorageSearch &&
      /\b(storage|self-storage|self storage facility|storage facility|warehouse|moving and storage service)\b/.test(candidateText);

    const hasHumanLabelMatch = matchedWords.length > 0;
    const hasEquivalent = Boolean(
      hasClinicEquivalentLabel ||
      hasHospitalityEquivalentLabel ||
      hasFitnessEquivalentLabel ||
      hasBeautyEquivalentLabel ||
      hasAutomotiveEquivalentLabel ||
      hasHomeServiceEquivalentLabel ||
      hasRealEstateEquivalentLabel ||
      hasHotelEquivalentLabel ||
      hasStaffingEquivalentLabel ||
      hasHomeCareEquivalentLabel ||
      hasFreightEquivalentLabel ||
      hasLegalEquivalentLabel ||
      hasMortgageEquivalentLabel ||
      hasStorageEquivalentLabel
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
export function isExpandedTermAllowedForNiche(term: string, baseCategory: string): boolean {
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
