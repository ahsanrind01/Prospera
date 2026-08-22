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
}

export const INDUSTRY_PROFILES: IndustryProfile[] = [
  {
    categoryKeywords: ['roof', 'hvac', 'plumb', 'solar', 'water damage', 'remediation', 'electrician', 'contractor'],
    avgDealSize: 'high',
    typicalSalesCycle: 'short',
    weights: { need: 1.0, viability: 1.3, reachability: 1.0, fit: 1.0, timing: 1.4 },
    minViableScore: 50, // lower floor because these are urgent-need high-ticket businesses
    timingSeasonality: [3, 4, 5, 6, 9, 10], // spring/fall
  },
  {
    displayName: 'Healthcare & Clinics',
    categoryKeywords: ['dental', 'implant', 'cosmetic', 'medical spa', 'aesthetic', 'chiropractic', 'clinic', 'plastic surgery'],
    avgDealSize: 'high',
    typicalSalesCycle: 'medium',
    weights: { need: 1.2, viability: 1.2, reachability: 1.0, fit: 1.0, timing: 1.0 },
    minViableScore: 55,
  },
  {
    categoryKeywords: ['cafe', 'bakery', 'coffee', 'pizza', 'burger', 'catering', 'restaurant', 'food'],
    avgDealSize: 'low',
    typicalSalesCycle: 'short',
    weights: { need: 1.1, viability: 0.8, reachability: 1.1, fit: 1.0, timing: 1.2 },
    minViableScore: 60, // higher floor — low ticket, price sensitive
  },
  {
    categoryKeywords: ['law', 'attorney', 'legal', 'accountant', 'cpa', 'wealth', 'advisory', 'consulting'],
    avgDealSize: 'enterprise',
    typicalSalesCycle: 'long',
    weights: { need: 0.9, viability: 1.4, reachability: 1.0, fit: 1.3, timing: 0.8 },
    minViableScore: 50, // high budget capacity but slower buying cycle
  },
  {
    categoryKeywords: ['hotel', 'motel', 'guest house', 'bnb', 'resort', 'lodging'],
    avgDealSize: 'high',
    typicalSalesCycle: 'medium',
    weights: { need: 1.3, viability: 1.1, reachability: 1.0, fit: 1.0, timing: 1.2 },
    minViableScore: 55,
  },
  {
    categoryKeywords: ['photograph', 'photography', 'videograph', 'video studio', 'wedding studio', 'photo studio'],
    avgDealSize: 'medium',
    typicalSalesCycle: 'medium',
    weights: { need: 1.2, viability: 1.0, reachability: 1.1, fit: 1.2, timing: 1.0 },
    minViableScore: 55,
    timingSeasonality: [3, 4, 5, 6, 9, 10, 11, 12],
  },
  {
    categoryKeywords: ['gym', 'fitness', 'crossfit', 'yoga', 'pilates', 'wellness', 'personal training'],
    avgDealSize: 'medium',
    typicalSalesCycle: 'short',
    weights: { need: 1.2, viability: 1.0, reachability: 1.2, fit: 1.1, timing: 1.1 },
    minViableScore: 55,
    timingSeasonality: [1, 2, 3, 9, 10],
  },
  {
    categoryKeywords: ['tutor', 'tutoring', 'tuition', 'learning center', 'training center', 'academy', 'preschool'],
    avgDealSize: 'medium',
    typicalSalesCycle: 'medium',
    weights: { need: 1.1, viability: 1.0, reachability: 1.1, fit: 1.1, timing: 1.3 },
    minViableScore: 52,
    timingSeasonality: [1, 2, 7, 8, 9],
  },
  {
    categoryKeywords: ['salon', 'barber', 'beauty', 'spa', 'hair', 'nail'],
    avgDealSize: 'low',
    typicalSalesCycle: 'short',
    weights: { need: 1.2, viability: 0.9, reachability: 1.2, fit: 1.1, timing: 1.0 },
    minViableScore: 55,
  },
  {
    categoryKeywords: ['auto repair', 'mechanic', 'car service', 'body shop', 'detailing', 'automotive'],
    avgDealSize: 'medium',
    typicalSalesCycle: 'short',
    weights: { need: 1.1, viability: 1.1, reachability: 1.2, fit: 1.1, timing: 1.0 },
    minViableScore: 55,
  },
  {
    categoryKeywords: ['real estate', 'realtor', 'property management', 'estate agent'],
    avgDealSize: 'high',
    typicalSalesCycle: 'medium',
    weights: { need: 1.1, viability: 1.2, reachability: 1.1, fit: 1.1, timing: 1.0 },
    minViableScore: 55,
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
