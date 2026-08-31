import { PublicReviewSnippet, ReviewIntelligence, ReviewTheme, RawLeadData, DigitalPainOpportunity, WebsiteAuditScore, ConversionOpportunity } from '../../../src/types';
import { sanitizeUntrustedText } from '../../../agents/enrichment';
import { fuzzyMatchThemes } from './fuzzyThemeMatcher';

const themeRules: Array<{ theme: ReviewTheme['theme']; pattern: RegExp; linkedOpportunityTypes: ReviewTheme['linkedOpportunityTypes'] }> = [
  { theme: 'booking_friction', pattern: /book|booking|appointment|schedule|reservation|couldn't get in|hard to schedule|termin|buch|reservier|حجز|موعد|booking nahi|appointment nahi/i, linkedOpportunityTypes: ['online_booking', 'reservation_system'] },
  { theme: 'customer_reported_unreachable', pattern: /no answer|never answer|never answers|nobody answers|didn't answer|did not answer|would not answer|won't answer|straight to voicemail|left a voicemail|left voicemail|left multiple voicemails|no callback|never called back|didn't call back|never calls back|couldn't reach|could not reach|cannot reach|can't reach|impossible to reach|hard to reach|no one picks up|nobody picks up|didn't pick up|waited days for a response|never responded to my call|unreachable|telefon.*nicht|keine antwort.*telefon|call ka jawab|phone nahi|لا يرد/i, linkedOpportunityTypes: ['online_booking', 'lead_capture'] },
  { theme: 'outdated_website', pattern: /website|web site|online information|old site|outdated|wrong information|broken link|webseite|veraltet|falsche information|موقع|معلومات قديمة|website purani/i, linkedOpportunityTypes: ['social_to_website_funnel', 'local_seo_conversion'] },
  { theme: 'online_ordering', pattern: /order online|online order|delivery|takeout|pickup|menu online|no ordering|online bestellen|lieferung|bestellung|طلب عبر الإنترنت|توصيل|online order nahi/i, linkedOpportunityTypes: ['online_ordering', 'ecommerce_enablement'] },
  { theme: 'pricing_clarity', pattern: /price|pricing|cost|料金|how much|quote|estimate|preis|teuer|kosten|سعر|غالي|mehnga|qeemat/i, linkedOpportunityTypes: ['quote_intake', 'lead_capture'] },
  { theme: 'wait_time', pattern: /wait|waiting|delay|slow|long time|warten|langsam|انتظار|بطيء|der|intezar|dair/i, linkedOpportunityTypes: [] },
  { theme: 'customer_service', pattern: /customer service|communication|response|rude|ignored|unhelpful|kundenservice|unfreundlich|keine antwort|خدمة العملاء|سيء|jawab nahi|bad service/i, linkedOpportunityTypes: ['lead_capture'] },
  { theme: 'availability', pattern: /available|availability|fully booked|couldn't get an appointment|no openings|verfügbar|keine termine|متاح|لا يوجد موعد|appointment nahi mila/i, linkedOpportunityTypes: ['online_booking', 'reservation_system'] },
];

const positiveServiceExclusions = /phone service was (?:great|excellent|good|wonderful|amazing|quick|fast|helpful)|great phone (?:manner|service|support)|answered right away|picked up immediately|quick to answer|pleasant on the phone|responsive on the phone/i;
const negativeLanguage = /can't|cannot|couldn't|could not|never|nobody|no\s+(?:one|way|online|booking|ordering|answer|information)|not\s+(?:available|working|clear|responding)|difficult|hard to|confusing|outdated|broken|slow|failed|wait(?:ed|ing)?|ignored|schlecht|schlechte|nicht|kein(?:e|en)?|nie|langsam|teuer|unfreundlich|keine antwort|لا|لم|ليس|سيء|بطيء|انتظار|غالي|ما في|nahi|nahin|kabhi nahi|jawab nahi|intezar|mehnga|kharab/i;
const supportedLanguageHint = /\b(the|and|was|were|not|very|good|bad|service|website|booking|price|der|die|das|und|nicht|schlecht|ال|من|لا|هذا|خدمة|nahi|nahin|hai|ka|ke|ki)\b/i;

export function minimumReviewsForConclusion(reviewCount: number): number {
  if (reviewCount <= 0) return 0;
  if (reviewCount <= 20) return reviewCount;
  if (reviewCount <= 100) return 20;
  if (reviewCount <= 500) return 30;
  return 50;
}

export function hasSufficientReviewEvidence(review?: Pick<ReviewIntelligence, 'analyzedReviewCount' | 'minimumReviewsForConclusion' | 'coverageStatus'>): boolean {
  return Boolean(review && (review.coverageStatus === 'sufficient' || (review.minimumReviewsForConclusion !== undefined && review.analyzedReviewCount >= review.minimumReviewsForConclusion)));
}

/**
 * A bounded exception for high-signal digital-friction evidence. A small
 * sample must not support a broad reputation conclusion, but repeated
 * complaints—or one explicit report that the business's web enquiry path is
 * abandoned—are still useful evidence for a capped missed-inquiry hypothesis.
 */
export function hasActionableDirectionalReviewEvidence(review?: ReviewIntelligence): boolean {
  if (!review || review.coverageStatus === 'sufficient' || review.analyzedReviewCount < 3) return false;
  if ((review.entityMatchConfidence ?? 0) < 80 || review.languageCoverage === 'non_english_or_unknown') return false;
  return review.themes.some((theme) => {
    if (!['booking_friction', 'customer_reported_unreachable', 'outdated_website', 'customer_service', 'availability'].includes(theme.theme)) return false;
    if (theme.count >= 2) return true;
    return theme.examples.some((example) => /(?:website|web\s*form|online).*(?:question|inquir|contact|no longer|not use|abandon)|(?:no longer|not use|abandon).*(?:website|web\s*form|online)/i.test(example));
  });
}

function reviewTimestampMs(value?: string | null): number | null {
  if (!value) return null;
  const normalized = value.trim().replace(/^(edited|updated)\s+/i, '');
  const absolute = Date.parse(normalized);
  if (Number.isFinite(absolute)) return absolute;
  const relative = normalized.toLowerCase().match(/^(\d+|a|an)\s+(year|month|week|day|hour)s?\s+ago$/);
  if (!relative) return null;
  const amount = relative[1] === 'a' || relative[1] === 'an' ? 1 : Number(relative[1]);
  const days: Record<string, number> = { year: 365, month: 30, week: 7, day: 1, hour: 1 / 24 };
  return Date.now() - amount * days[relative[2]] * 86400000;
}

function newestReviewsFirst(reviews: PublicReviewSnippet[]): PublicReviewSnippet[] {
  return [...reviews].sort((a, b) => (reviewTimestampMs(b.publishedAt) ?? 0) - (reviewTimestampMs(a.publishedAt) ?? 0));
}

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
  let recentReviewCount = 0;
  // Providers may return reviews in arbitrary order. Analyze the newest
  // evidence first so the bounded sample is useful for current decisions.
  const orderedReviews = newestReviewsFirst(reviews);
  for (const review of orderedReviews.slice(0, 100)) {
    const safe = sanitizeUntrustedText(review.text, 700);
    if (!safe.text) continue;
    analyzedReviewCount++;
    if (reviewCategoryMismatch(lead, safe.text)) {
      categoryMismatchCount++;
      continue;
    }
    const timestamp = reviewTimestampMs(review.publishedAt);
    if (timestamp !== null && Date.now() - timestamp <= 180 * 86400000) recentReviewCount++;
    if (supportedLanguageHint.test(safe.text)) englishLikeCount++;
    if (safe.injectionDetected) injectionWarnings++;
    const negative = typeof review.rating === 'number' ? review.rating <= 3 : negativeLanguage.test(safe.text);
    if (negative) {
      negativeReviewCount++;
      if (!review.ownerResponse?.trim()) unansweredNegativeReviewCount++;
    }
    const complaintLanguage = negativeLanguage.test(safe.text);
    if (!complaintLanguage) continue;
    const themesHitByRegexThisReview = new Set<ReviewTheme['theme']>();
    for (const rule of themeRules) {
      if (!rule.pattern.test(safe.text)) continue;
      // Precision safeguard: avoid false positives when user explicitly praised phone manner/speed
      if (rule.theme === 'customer_reported_unreachable' && positiveServiceExclusions.test(safe.text)) {
        continue;
      }
      themesHitByRegexThisReview.add(rule.theme);
      const existing = themes.get(rule.theme) || { theme: rule.theme, count: 0, confidence: 0, examples: [], evidenceUrls: [], quotes: [], linkedOpportunityTypes: rule.linkedOpportunityTypes, fuzzyMatchCount: 0 };
      existing.count++;
      if (existing.examples.length < 3) existing.examples.push(safe.text);
      if (review.sourceUrl && existing.evidenceUrls.length < 3 && !existing.evidenceUrls.includes(review.sourceUrl)) existing.evidenceUrls.push(review.sourceUrl);
      existing.quotes ||= [];
      if (existing.quotes.length < 5) {
        existing.quotes.push({
          reviewId: review.reviewId ?? null,
          reviewUrl: review.sourceUrl ?? null,
          quotedText: safe.text,
          observedAt,
          rating: review.rating,
        });
      }
      existing.confidence = existing.count >= 10 ? 0.92 : existing.count >= 4 ? 0.84 : existing.count >= 2 ? 0.68 : 0.45;
      themes.set(rule.theme, existing);
    }

    // R2/W2/W8 — fuzzy paraphrase fallback. Runs on the same sanitized text and
    // only ADDS themes the exact regexes missed this review, so paraphrases and
    // typos across supported languages are still captured. Fuzzy-only hits are
    // marked (fuzzyMatchCount) and kept at lower confidence — they broaden
    // recall but cannot alone clear a hard gate.
    const fuzzyMatches = fuzzyMatchThemes(safe.text);
    for (const fuzzy of fuzzyMatches) {
      if (themesHitByRegexThisReview.has(fuzzy.theme)) continue; // don't double-count an exact hit
      if (fuzzy.theme === 'customer_reported_unreachable' && positiveServiceExclusions.test(safe.text)) continue;
      const linked = themeRules.find((rule) => rule.theme === fuzzy.theme)?.linkedOpportunityTypes || [];
      const existing = themes.get(fuzzy.theme) || { theme: fuzzy.theme, count: 0, confidence: 0, examples: [], evidenceUrls: [], quotes: [], linkedOpportunityTypes: linked, fuzzyMatchCount: 0 };
      existing.count++;
      existing.fuzzyMatchCount = (existing.fuzzyMatchCount || 0) + 1;
      if (existing.examples.length < 3) existing.examples.push(safe.text);
      if (review.sourceUrl && existing.evidenceUrls.length < 3 && !existing.evidenceUrls.includes(review.sourceUrl)) existing.evidenceUrls.push(review.sourceUrl);
      existing.quotes ||= [];
      if (existing.quotes.length < 5) {
        existing.quotes.push({ reviewId: review.reviewId ?? null, reviewUrl: review.sourceUrl ?? null, quotedText: safe.text, observedAt, rating: review.rating });
      }
      // Confidence blends the fuzzy score with count, but is capped below exact-match confidence.
      const countConfidence = existing.count >= 4 ? 0.6 : existing.count >= 2 ? 0.5 : 0.4;
      existing.confidence = Math.max(existing.confidence, Math.min(0.6, Math.min(countConfidence, 0.3 + fuzzy.confidence * 0.5)));
      themes.set(fuzzy.theme, existing);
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
  const negativeReviewsWithResponse = orderedReviews.slice(0, 100).filter((review) => {
    if (reviewCategoryMismatch(lead, review.text)) return false;
    const negative = typeof review.rating === 'number' ? review.rating <= 3 : negativeLanguage.test(review.text);
    return negative && review.ownerResponse?.trim();
  }).length;
  const ownerResponseCoverage = negativeReviewCount > 0 ? negativeReviewsWithResponse / negativeReviewCount : null;
  const ownerResponseEvidence = negativeReviewCount > 0
    ? [`${negativeReviewCount} sampled negative review${negativeReviewCount === 1 ? '' : 's'} inspected`, `${negativeReviewsWithResponse} of those negative reviews had an observed owner response`, `${unansweredNegativeReviewCount} negative review${unansweredNegativeReviewCount === 1 ? '' : 's'} had no observed owner response`]
    : [];
  const entityMatchConfidence = analyzedReviewCount > 0 ? Math.max(0, Math.round((1 - categoryMismatchCount / analyzedReviewCount) * 100)) : 0;
  const reviewCount = lead.userRatingsTotal || reviews.length;
  const minimumReviews = minimumReviewsForConclusion(reviewCount);
  const coverageRate = reviewCount > 0 ? Math.min(1, analyzedReviewCount / reviewCount) : 0;
  const coverageStatus = analyzedReviewCount >= minimumReviews && recentReviewCount >= Math.min(5, minimumReviews)
    ? 'sufficient' as const
    : analyzedReviewCount >= Math.min(10, minimumReviews) ? 'directional' as const : 'thin' as const;
  const reviewEntityWarning = categoryMismatchCount > 0
    ? `${categoryMismatchCount} sampled review${categoryMismatchCount === 1 ? '' : 's'} was excluded because its language appeared inconsistent with the business category.`
    : undefined;
  return {
    rating: typeof lead.rating === 'number' ? lead.rating : null,
    reviewCount,
    analyzedReviewCount,
    themes: Array.from(themes.values()).sort((a, b) => b.count - a.count),
    injectionWarnings,
    observedAt,
    source,
    languageCoverage,
    coverageConfidence,
    coverageRate,
    minimumReviewsForConclusion: minimumReviews,
    coverageStatus,
    recentReviewCount,
    negativeReviewCount,
    ownerResponseCoverage,
    unansweredNegativeReviewCount,
    ownerResponseEvidence,
    categoryMismatchCount,
    entityMatchConfidence,
    reviewEntityWarning,
    interpretationWarning: coverageStatus !== 'sufficient'
      ? `Only ${analyzedReviewCount}/${reviewCount} reviews were analyzed; broad reputation conclusions require ${minimumReviews} current reviews, but any explicit or repeated digital-friction evidence is available as a capped directional signal.`
      : languageCoverage === 'english' ? undefined : 'Review pain absence is not conclusive: deterministic multilingual phrase coverage is partial and is not a translation or sentiment guarantee.',
  };
}

export function buildDigitalPainOpportunity(reviewIntelligence: ReviewIntelligence | undefined, websiteAudit?: WebsiteAuditScore, opportunities: ConversionOpportunity[] = [], observedAt = new Date().toISOString()): DigitalPainOpportunity | undefined {
  if (!reviewIntelligence || reviewIntelligence.themes.length === 0) return undefined;
  const sufficient = hasSufficientReviewEvidence(reviewIntelligence);
  const directional = hasActionableDirectionalReviewEvidence(reviewIntelligence);
  if (!sufficient && !directional) return undefined;
  const signals = reviewIntelligence.themes.map((theme) => {
    const highSeverity = ['booking_friction', 'unanswered_phone', 'customer_reported_unreachable', 'outdated_website', 'online_ordering', 'pricing_clarity', 'availability'].includes(theme.theme);
    return { theme: theme.theme, count: theme.count, confidence: theme.confidence, severity: highSeverity ? 'high' as const : 'medium' as const, evidence: [`${theme.count} sampled review${theme.count === 1 ? '' : 's'} matched the ${theme.theme.replace(/_/g, ' ')} complaint theme`, ...(theme.examples.slice(0, 2))], linkedOpportunityTypes: theme.linkedOpportunityTypes };
  });
  const reviewPoints = Math.min(50, signals.reduce((sum, signal) => sum + Math.min(15, signal.count * 5), 0));
  const confidencePoints = Math.round((signals.reduce((sum, signal) => sum + signal.confidence, 0) / signals.length) * 20);
  const recommendedOpportunityTypes = Array.from(new Set(signals.flatMap((signal) => signal.linkedOpportunityTypes)));
  const corroborated = Boolean(websiteAudit && opportunities.some((opportunity) => recommendedOpportunityTypes.includes(opportunity.type)));
  // Directional samples can inform prioritization, but receive a substantial
  // cap/discount until the required review coverage is available.
  const corroborationPoints = corroborated ? (sufficient ? 30 : 15) : 0;
  const rawScore = reviewPoints + confidencePoints + corroborationPoints + (signals.some((signal) => signal.severity === 'high') ? 10 : 0);
  const score = Math.min(sufficient ? 100 : 60, Math.round(rawScore * (sufficient ? 1 : 0.7)));
  return { score, max: 100, signals, corroborated, evidence: [
    ...signals.slice(0, 4).flatMap((signal) => signal.evidence),
    ...(directional && !sufficient ? ['Directional high-signal review evidence is included with a capped score; broader review coverage is still recommended.'] : []),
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
  if (!reviewIntelligence || !reviewIntelligence.themes || reviewIntelligence.themes.length === 0 || (!hasSufficientReviewEvidence(reviewIntelligence) && !hasActionableDirectionalReviewEvidence(reviewIntelligence))) {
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
    case 'customer_reported_unreachable':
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
