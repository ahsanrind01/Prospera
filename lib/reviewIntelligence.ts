import { PublicReviewSnippet, ReviewIntelligence, ReviewTheme, RawLeadData, DigitalPainOpportunity, WebsiteAuditScore, ConversionOpportunity } from '../src/types';
import { sanitizeUntrustedText } from './untrustedContent';

const themeRules: Array<{ theme: ReviewTheme['theme']; pattern: RegExp; linkedOpportunityTypes: ReviewTheme['linkedOpportunityTypes'] }> = [
  { theme: 'booking_friction', pattern: /book|booking|appointment|schedule|reservation|couldn't get in|hard to schedule|termin|buch|reservier|حجز|موعد|booking nahi|appointment nahi/i, linkedOpportunityTypes: ['online_booking', 'reservation_system'] },
  { theme: 'unanswered_phone', pattern: /phone|call|voicemail|never answer|no answer|couldn't reach|didn't pick up|telefon|anruf|nimmt.*ab|هاتف|اتصال|لا يرد|call ka jawab|phone nahi/i, linkedOpportunityTypes: ['online_booking', 'lead_capture'] },
  { theme: 'outdated_website', pattern: /website|web site|online information|old site|outdated|wrong information|broken link|webseite|veraltet|falsche information|موقع|معلومات قديمة|website purani/i, linkedOpportunityTypes: ['social_to_website_funnel', 'local_seo_conversion'] },
  { theme: 'online_ordering', pattern: /order online|online order|delivery|takeout|pickup|menu online|no ordering|online bestellen|lieferung|bestellung|طلب عبر الإنترنت|توصيل|online order nahi/i, linkedOpportunityTypes: ['online_ordering', 'ecommerce_enablement'] },
  { theme: 'pricing_clarity', pattern: /price|pricing|cost|料金|how much|quote|estimate|preis|teuer|kosten|سعر|غالي|mehnga|qeemat/i, linkedOpportunityTypes: ['quote_intake', 'lead_capture'] },
  { theme: 'wait_time', pattern: /wait|waiting|delay|slow|long time|warten|langsam|انتظار|بطيء|der|intezar|dair/i, linkedOpportunityTypes: [] },
  { theme: 'customer_service', pattern: /customer service|communication|response|rude|ignored|unhelpful|kundenservice|unfreundlich|keine antwort|خدمة العملاء|سيء|jawab nahi|bad service/i, linkedOpportunityTypes: ['lead_capture'] },
  { theme: 'availability', pattern: /available|availability|fully booked|couldn't get an appointment|no openings|verfügbar|keine termine|متاح|لا يوجد موعد|appointment nahi mila/i, linkedOpportunityTypes: ['online_booking', 'reservation_system'] },
];

const negativeLanguage = /can't|cannot|couldn't|could not|never|nobody|no\s+(?:one|way|online|booking|ordering|answer|information)|not\s+(?:available|working|clear|responding)|difficult|hard to|confusing|outdated|broken|slow|failed|wait(?:ed|ing)?|ignored|schlecht|schlechte|nicht|kein(?:e|en)?|nie|langsam|teuer|unfreundlich|keine antwort|لا|لم|ليس|سيء|بطيء|انتظار|غالي|ما في|nahi|nahin|kabhi nahi|jawab nahi|intezar|mehnga|kharab/i;
const supportedLanguageHint = /\b(the|and|was|were|not|very|good|bad|service|website|booking|price|der|die|das|und|nicht|schlecht|ال|من|لا|هذا|خدمة|nahi|nahin|hai|ka|ke|ki)\b/i;

function reviewCategoryMismatch(lead: RawLeadData, text: string): boolean {
  const business = `${lead.category || ''} ${lead.name || ''}`.toLowerCase();
  const review = text.toLowerCase();
  const realEstate = /real estate|property|realtor|realty|leasing|estate agency|broker/.test(business);
  if (realEstate && /hotel|resort|accommodation|room|check[- ]?in|bathroom|humidity|holiday stay|winter stay/.test(review) && !/property|apartment hunting|apartment search|agent|real estate|rent|lease|buy|seller/.test(review)) return true;
  const dental = /dental|dentist|clinic|medical|doctor/.test(business);
  if (dental && /hotel|resort|accommodation|room|check[- ]?in|bathroom|restaurant menu|apartment hunting/.test(review)) return true;
  return false;
}

export function analyzeReviewIntelligence(lead: RawLeadData, reviews: PublicReviewSnippet[] = lead.publicReviewSnippets || [], observedAt = new Date().toISOString()): ReviewIntelligence | undefined {
  if (!reviews.length) return undefined;
  const themes = new Map<ReviewTheme['theme'], ReviewTheme>();
  let injectionWarnings = 0;
  let analyzedReviewCount = 0;
  let englishLikeCount = 0;
  let negativeReviewCount = 0;
  let unansweredNegativeReviewCount = 0;
  let categoryMismatchCount = 0;
  for (const review of reviews.slice(0, 100)) {
    const safe = sanitizeUntrustedText(review.text, 700);
    if (!safe.text) continue;
    analyzedReviewCount++;
    if (reviewCategoryMismatch(lead, safe.text)) {
      categoryMismatchCount++;
      continue;
    }
    if (supportedLanguageHint.test(safe.text)) englishLikeCount++;
    if (safe.injectionDetected) injectionWarnings++;
    const negative = typeof review.rating === 'number' ? review.rating <= 3 : negativeLanguage.test(safe.text);
    if (negative) {
      negativeReviewCount++;
      if (!review.ownerResponse?.trim()) unansweredNegativeReviewCount++;
    }
    const complaintLanguage = negativeLanguage.test(safe.text);
    if (!complaintLanguage) continue;
    for (const rule of themeRules) {
      if (!rule.pattern.test(safe.text)) continue;
      const existing = themes.get(rule.theme) || { theme: rule.theme, count: 0, confidence: 0, examples: [], evidenceUrls: [], linkedOpportunityTypes: rule.linkedOpportunityTypes };
      existing.count++;
      if (existing.examples.length < 3) existing.examples.push(safe.text);
      if (review.sourceUrl && existing.evidenceUrls.length < 3 && !existing.evidenceUrls.includes(review.sourceUrl)) existing.evidenceUrls.push(review.sourceUrl);
      existing.confidence = existing.count >= 10 ? 0.92 : existing.count >= 4 ? 0.84 : existing.count >= 2 ? 0.68 : 0.45;
      themes.set(rule.theme, existing);
    }
  }
  const source = reviews.find((review) => review.source)?.source || 'operator';
  const languageCoverage = analyzedReviewCount === 0
    ? 'non_english_or_unknown'
    : englishLikeCount === analyzedReviewCount
      ? 'english'
      : englishLikeCount > 0
        ? 'mixed'
        : 'non_english_or_unknown';
  const coverageConfidence = languageCoverage === 'english' ? 0.9 : languageCoverage === 'mixed' ? 0.55 : 0.2;
  const negativeReviewsWithResponse = reviews.slice(0, 100).filter((review) => {
    if (reviewCategoryMismatch(lead, review.text)) return false;
    const negative = typeof review.rating === 'number' ? review.rating <= 3 : negativeLanguage.test(review.text);
    return negative && review.ownerResponse?.trim();
  }).length;
  const ownerResponseCoverage = negativeReviewCount > 0 ? negativeReviewsWithResponse / negativeReviewCount : null;
  const ownerResponseEvidence = negativeReviewCount > 0
    ? [`${negativeReviewCount} sampled negative review${negativeReviewCount === 1 ? '' : 's'} inspected`, `${negativeReviewsWithResponse} of those negative reviews had an observed owner response`, `${unansweredNegativeReviewCount} negative review${unansweredNegativeReviewCount === 1 ? '' : 's'} had no observed owner response`]
    : [];
  const entityMatchConfidence = analyzedReviewCount > 0 ? Math.max(0, Math.round((1 - categoryMismatchCount / analyzedReviewCount) * 100)) : 0;
  const reviewEntityWarning = categoryMismatchCount > 0
    ? `${categoryMismatchCount} sampled review${categoryMismatchCount === 1 ? '' : 's'} was excluded because its language appeared inconsistent with the business category.`
    : undefined;
  return {
    rating: typeof lead.rating === 'number' ? lead.rating : null,
    reviewCount: lead.userRatingsTotal || reviews.length,
    analyzedReviewCount,
    themes: Array.from(themes.values()).sort((a, b) => b.count - a.count),
    injectionWarnings,
    observedAt,
    source,
    languageCoverage,
    coverageConfidence,
    negativeReviewCount,
    ownerResponseCoverage,
    unansweredNegativeReviewCount,
    ownerResponseEvidence,
    categoryMismatchCount,
    entityMatchConfidence,
    reviewEntityWarning,
    interpretationWarning: languageCoverage === 'english'
      ? undefined
      : 'Review pain absence is not conclusive: deterministic multilingual phrase coverage is partial and is not a translation or sentiment guarantee.',
  };
}

export function buildDigitalPainOpportunity(reviewIntelligence: ReviewIntelligence | undefined, websiteAudit?: WebsiteAuditScore, opportunities: ConversionOpportunity[] = [], observedAt = new Date().toISOString()): DigitalPainOpportunity | undefined {
  if (!reviewIntelligence || reviewIntelligence.themes.length === 0) return undefined;
  const signals = reviewIntelligence.themes.map((theme) => {
    const highSeverity = ['booking_friction', 'unanswered_phone', 'outdated_website', 'online_ordering', 'pricing_clarity', 'availability'].includes(theme.theme);
    return { theme: theme.theme, count: theme.count, confidence: theme.confidence, severity: highSeverity ? 'high' as const : 'medium' as const, evidence: [`${theme.count} sampled review${theme.count === 1 ? '' : 's'} matched the ${theme.theme.replace(/_/g, ' ')} complaint theme`, ...(theme.examples.slice(0, 2))], linkedOpportunityTypes: theme.linkedOpportunityTypes };
  });
  const reviewPoints = Math.min(50, signals.reduce((sum, signal) => sum + Math.min(15, signal.count * 5), 0));
  const confidencePoints = Math.round((signals.reduce((sum, signal) => sum + signal.confidence, 0) / signals.length) * 20);
  const recommendedOpportunityTypes = Array.from(new Set(signals.flatMap((signal) => signal.linkedOpportunityTypes)));
  const corroborated = Boolean(websiteAudit && opportunities.some((opportunity) => recommendedOpportunityTypes.includes(opportunity.type)));
  const corroborationPoints = corroborated ? 30 : 0;
  const score = Math.min(100, reviewPoints + confidencePoints + corroborationPoints + (signals.some((signal) => signal.severity === 'high') ? 10 : 0));
  return { score, max: 100, signals, corroborated, evidence: [
    ...signals.slice(0, 4).flatMap((signal) => signal.evidence),
    ...(corroborated ? ['Review complaints align with an independently detected website or conversion gap'] : ['Review complaint themes have not yet been corroborated by a matching website gap']),
  ], recommendedOpportunityTypes, observedAt };
}

/**
 * Synthesizes a grounded 1-line personalized outreach opening hook from high-confidence review complaint themes.
 * Only generated when supported by verified review intelligence; never invented.
 */
export function synthesizePersonalizedOutreachHook(
  reviewIntelligence: ReviewIntelligence | undefined,
  businessName?: string
): string | undefined {
  if (!reviewIntelligence || !reviewIntelligence.themes || reviewIntelligence.themes.length === 0) {
    return undefined;
  }

  // Filter for high-confidence themes with at least 2 matching review examples
  const highConfidenceThemes = reviewIntelligence.themes.filter(
    (t) => t.confidence >= 0.65 && t.count >= 2
  );
  if (highConfidenceThemes.length === 0) return undefined;

  const topTheme = highConfidenceThemes[0];
  const name = businessName ? businessName.trim() : 'your business';

  switch (topTheme.theme) {
    case 'booking_friction':
      return `I noticed recent customer reviews mentioning difficulty scheduling appointments by phone — a direct online booking option could make that process easier.`;
    case 'unanswered_phone':
      return `Several recent reviews noted difficulty reaching ${name} by phone — an online enquiry or callback option could give customers another way to get in touch.`;
    case 'outdated_website':
      return `Customer feedback highlighted outdated information on your digital channels — refreshing the site with current hours and services could make that information easier to trust.`;
    case 'online_ordering':
      return `Recent customer reviews frequently requested online ordering and digital menus — a direct ordering option could make those requests easier to serve.`;
    case 'pricing_clarity':
      return `Multiple reviews mentioned uncertainty around service rates and estimates — clearer online pricing or an enquiry form could reduce that friction.`;
    case 'availability':
      return `Feedback showed clients struggling to find open appointment slots — showing availability or offering an online request form could simplify scheduling.`;
    case 'customer_service':
      return `Customer reviews pointed to delays in enquiry follow-up — a clearer digital contact route could make it easier to respond consistently.`;
    default:
      return undefined;
  }
}
