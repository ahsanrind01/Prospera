export interface IndustryProfile {
  displayName?: string;
  categoryKeywords: string[];
  avgDealSize: 'low' | 'medium' | 'high' | 'enterprise'; // <2k, 2-10k, 10-50k, 50k+
  typicalSalesCycle: 'short' | 'medium' | 'long';
  // Rubric weight multipliers (default 1.0)
  weights: {
    need: number;
    viability: number;
    reachability: number;
    fit: number;
    timing: number;
  };
  // Threshold adjustments
  minViableScore: number; // override REJECT_BELOW_SCORE for this vertical
  timingSeasonality?: number[]; // months when this industry buys (e.g., roofing: [3,4,5,6,9,10])
  // --- Money/pain hunting constants (see MODES.md) ---
  /**
   * Does a missed enquiry perish? 'immediate' = appointment/quote/booking
   * businesses where a lost message is a lost sale (clinics, installers, legal,
   * venues, travel, admissions). 'delayed' = walk-in retail/cafés where the
   * customer returns. 'none' = no discrete enquiry to lose. Drives the ai_agent
   * confidence penalty.
   */
  inquiryPerishability: 'immediate' | 'delayed' | 'none';
  /** Category competition. 'high' records a Decider confidence penalty (never a hard fail). */
  saturationLevel: 'low' | 'medium' | 'high';
  /** Starting point for deterministic deal-value estimation, USD one-off equivalent. */
  baseDealValue: number;
}

export const INDUSTRY_PROFILES: IndustryProfile[] = [
  {
    categoryKeywords: ['roof', 'hvac', 'plumb', 'solar', 'water damage', 'remediation', 'electrician', 'contractor', 'renovation'],
    avgDealSize: 'high',
    typicalSalesCycle: 'short',
    weights: { need: 1.0, viability: 1.3, reachability: 1.0, fit: 1.0, timing: 1.4 },
    minViableScore: 50, // lower floor because these are urgent-need high-ticket businesses
    timingSeasonality: [3, 4, 5, 6, 9, 10], // spring/fall
    inquiryPerishability: 'immediate',
    saturationLevel: 'low',
    baseDealValue: 450,
  },
  {
    displayName: 'Healthcare & Clinics',
    categoryKeywords: ['dental', 'implant', 'cosmetic', 'medical spa', 'aesthetic', 'chiropractic', 'clinic', 'plastic surgery'],
    avgDealSize: 'high',
    typicalSalesCycle: 'medium',
    weights: { need: 1.2, viability: 1.2, reachability: 1.0, fit: 1.0, timing: 1.0 },
    minViableScore: 55,
    inquiryPerishability: 'immediate',
    saturationLevel: 'high',
    baseDealValue: 300,
  },
  {
    categoryKeywords: ['cafe', 'bakery', 'coffee', 'pizza', 'burger', 'restaurant', 'food'],
    avgDealSize: 'low',
    typicalSalesCycle: 'short',
    weights: { need: 1.1, viability: 0.8, reachability: 1.1, fit: 1.0, timing: 1.2 },
    minViableScore: 60, // higher floor — low ticket, price sensitive
    inquiryPerishability: 'delayed',
    saturationLevel: 'high',
    baseDealValue: 70,
  },
  {
    displayName: 'Caterers & Venues',
    categoryKeywords: ['caterer', 'catering', 'venue', 'banquet', 'event hall', 'wedding hall'],
    avgDealSize: 'medium',
    typicalSalesCycle: 'medium',
    weights: { need: 1.1, viability: 1.0, reachability: 1.0, fit: 1.1, timing: 1.1 },
    minViableScore: 52,
    inquiryPerishability: 'immediate',
    saturationLevel: 'low',
    baseDealValue: 4000,
  },
  {
    categoryKeywords: ['law', 'attorney', 'legal', 'accountant', 'cpa', 'wealth', 'advisory', 'consulting'],
    avgDealSize: 'enterprise',
    typicalSalesCycle: 'long',
    weights: { need: 0.9, viability: 1.4, reachability: 1.0, fit: 1.3, timing: 0.8 },
    minViableScore: 50, // high budget capacity but slower buying cycle
    inquiryPerishability: 'immediate',
    saturationLevel: 'low',
    baseDealValue: 2500,
  },
  {
    displayName: 'Travel Operators',
    categoryKeywords: ['travel', 'tour operator', 'tourism', 'holiday', 'visa consultant'],
    avgDealSize: 'medium',
    typicalSalesCycle: 'medium',
    weights: { need: 1.1, viability: 1.0, reachability: 1.0, fit: 1.1, timing: 1.1 },
    minViableScore: 52,
    inquiryPerishability: 'immediate',
    saturationLevel: 'low',
    baseDealValue: 1200,
  },
  {
    categoryKeywords: ['hotel', 'motel', 'guest house', 'bnb', 'resort', 'lodging'],
    avgDealSize: 'high',
    typicalSalesCycle: 'medium',
    weights: { need: 1.3, viability: 1.1, reachability: 1.0, fit: 1.0, timing: 1.2 },
    minViableScore: 55,
    inquiryPerishability: 'immediate',
    saturationLevel: 'medium',
    baseDealValue: 1500,
  },
  {
    displayName: 'Schools & Admissions',
    categoryKeywords: ['school', 'university', 'college', 'admission', 'education'],
    avgDealSize: 'high',
    typicalSalesCycle: 'long',
    weights: { need: 1.1, viability: 1.1, reachability: 1.0, fit: 1.1, timing: 1.2 },
    minViableScore: 52,
    inquiryPerishability: 'immediate',
    saturationLevel: 'low',
    baseDealValue: 1200,
  },
  {
    categoryKeywords: ['photograph', 'photography', 'videograph', 'video studio', 'wedding studio', 'photo studio'],
    avgDealSize: 'medium',
    typicalSalesCycle: 'medium',
    weights: { need: 1.2, viability: 1.0, reachability: 1.1, fit: 1.2, timing: 1.0 },
    minViableScore: 55,
    timingSeasonality: [3, 4, 5, 6, 9, 10, 11, 12],
    inquiryPerishability: 'immediate',
    saturationLevel: 'medium',
    baseDealValue: 1500,
  },
  {
    categoryKeywords: ['gym', 'fitness', 'crossfit', 'yoga', 'pilates', 'wellness', 'personal training'],
    avgDealSize: 'medium',
    typicalSalesCycle: 'short',
    weights: { need: 1.2, viability: 1.0, reachability: 1.2, fit: 1.1, timing: 1.1 },
    minViableScore: 55,
    timingSeasonality: [1, 2, 3, 9, 10],
    inquiryPerishability: 'delayed',
    saturationLevel: 'medium',
    baseDealValue: 800,
  },
  {
    categoryKeywords: ['tutor', 'tutoring', 'tuition', 'learning center', 'training center', 'academy', 'preschool'],
    avgDealSize: 'medium',
    typicalSalesCycle: 'medium',
    weights: { need: 1.1, viability: 1.0, reachability: 1.1, fit: 1.1, timing: 1.3 },
    minViableScore: 52,
    timingSeasonality: [1, 2, 7, 8, 9],
    inquiryPerishability: 'immediate',
    saturationLevel: 'low',
    baseDealValue: 800,
  },
  {
    categoryKeywords: ['salon', 'barber', 'beauty', 'spa', 'hair', 'nail'],
    avgDealSize: 'low',
    typicalSalesCycle: 'short',
    weights: { need: 1.2, viability: 0.9, reachability: 1.2, fit: 1.1, timing: 1.0 },
    minViableScore: 55,
    inquiryPerishability: 'immediate',
    saturationLevel: 'high',
    baseDealValue: 70,
  },
  {
    categoryKeywords: ['auto repair', 'mechanic', 'car service', 'body shop', 'detailing', 'automotive'],
    avgDealSize: 'medium',
    typicalSalesCycle: 'short',
    weights: { need: 1.1, viability: 1.1, reachability: 1.2, fit: 1.1, timing: 1.0 },
    minViableScore: 55,
    inquiryPerishability: 'immediate',
    saturationLevel: 'medium',
    baseDealValue: 450,
  },
  {
    categoryKeywords: ['real estate', 'realtor', 'property management', 'estate agent'],
    avgDealSize: 'high',
    typicalSalesCycle: 'medium',
    weights: { need: 1.1, viability: 1.2, reachability: 1.1, fit: 1.1, timing: 1.0 },
    minViableScore: 55,
    inquiryPerishability: 'immediate',
    saturationLevel: 'high',
    baseDealValue: 2000,
  },
];

/**
 * Resolves the matching IndustryProfile for a business category string.
 */
export function getIndustryProfile(category: string = ''): IndustryProfile | undefined {
  const normCat = category.toLowerCase().trim();
  if (!normCat) return undefined;

  let bestMatch: { profile: IndustryProfile; keywordLength: number } | undefined;
  for (const profile of INDUSTRY_PROFILES) {
    for (const keyword of profile.categoryKeywords) {
      if (normCat.includes(keyword) && (!bestMatch || keyword.length > bestMatch.keywordLength)) {
        bestMatch = { profile, keywordLength: keyword.length };
      }
    }
  }
  return bestMatch?.profile;
}

/**
 * Documented fallback for categories that match no profile. Chosen conservatively:
 * treat the enquiry as non-perishable (weaker ai_agent pitch), assume mid
 * competition, and anchor deal value to a mid Tier-A/B one-off.
 */
export const DEFAULT_PROFILE_FIELDS: Pick<IndustryProfile, 'inquiryPerishability' | 'saturationLevel' | 'baseDealValue'> = {
  inquiryPerishability: 'delayed',
  saturationLevel: 'medium',
  baseDealValue: 700,
};

export function getInquiryPerishability(category: string = ''): IndustryProfile['inquiryPerishability'] {
  return getIndustryProfile(category)?.inquiryPerishability ?? DEFAULT_PROFILE_FIELDS.inquiryPerishability;
}

export function getSaturationLevel(category: string = ''): IndustryProfile['saturationLevel'] {
  return getIndustryProfile(category)?.saturationLevel ?? DEFAULT_PROFILE_FIELDS.saturationLevel;
}

export function getBaseDealValue(category: string = ''): number {
  return getIndustryProfile(category)?.baseDealValue ?? DEFAULT_PROFILE_FIELDS.baseDealValue;
}
