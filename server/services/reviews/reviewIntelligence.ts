import { PublicReviewSnippet, ReviewIntelligence, ReviewTheme, RawLeadData, DigitalPainOpportunity, WebsiteAuditScore, ConversionOpportunity } from '../../../src/types';
import { sanitizeUntrustedText } from '../../../agents/enrichment';
import { findComplaints } from './complaintPatterns';

const LINKED_OPPORTUNITIES: Partial<Record<ReviewTheme['theme'], ReviewTheme['linkedOpportunityTypes']>> = {
  customer_reported_unreachable: ['online_booking', 'lead_capture'],
  booking_friction: ['online_booking', 'reservation_system'],
  outdated_website: ['social_to_website_funnel', 'local_seo_conversion'],
  online_ordering: ['online_ordering', 'ecommerce_enablement'],
  pricing_clarity: ['quote_intake', 'lead_capture'],
  customer_service: ['lead_capture'],
  availability: ['online_booking', 'reservation_system'],
};
const englishHint = /\b(?:the|and|was|were|not|very|good|bad|service|website|booking|price|they|with|for)\b/i;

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
 * True when customers explicitly described a lost or failed inquiry. One quoted
 * complaint is a fact on its own, so it never needs a minimum sample; only a
 * claim about how often it happens does (see hasSufficientReviewEvidence).
 */
export function hasActionableDirectionalReviewEvidence(review?: ReviewIntelligence): boolean {
  if (!review || (review.entityMatchConfidence ?? 0) < 80) return false;
  return review.themes.some((theme) => ['customer_reported_unreachable', 'booking_friction', 'outdated_website'].includes(theme.theme)
    || (['customer_service', 'availability'].includes(theme.theme) && theme.count >= 2));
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

/** A hotel review under a clinic or an agency means the reviews were matched to the wrong place. */
function reviewCategoryMismatch(lead: RawLeadData, text: string): boolean {
  const business = `${lead.category || ''} ${lead.name || ''}`;
  if (/\b(?:hotel|resort|motel|inn|lodge|spa|venue)\b/i.test(business)) return false;
  return /\b(?:dental|dentist|clinic|medical|doctor|real estate|property|realtor|realty|estate agen(?:t|cy))\b/i.test(business)
    && /\b(?:hotel|resort|holiday stay|hotel room|room service)\b/i.test(text);
}

export function analyzeReviewIntelligence(lead: RawLeadData, reviews: PublicReviewSnippet[] = lead.publicReviewSnippets || [], observedAt = new Date().toISOString()): ReviewIntelligence | undefined {
  if (!reviews.length) return undefined;
  const themes = new Map<ReviewTheme['theme'], ReviewTheme>();
  let injectionWarnings = 0;
  let analyzedReviewCount = 0;
  let englishLikeCount = 0;
  let negativeReviewCount = 0;
  let unansweredNegativeReviewCount = 0;
  let negativeReviewsWithResponse = 0;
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
    if (englishHint.test(safe.text)) englishLikeCount++;
    if (safe.injectionDetected) injectionWarnings++;
    const complaints = findComplaints(safe.text, review.rating);
    const negative = typeof review.rating === 'number' ? review.rating <= 3 : complaints.length > 0;
    if (negative) {
      negativeReviewCount++;
      if (review.ownerResponse?.trim()) negativeReviewsWithResponse++;
      else unansweredNegativeReviewCount++;
    }
    for (const { theme, sentence } of complaints) {
      const existing = themes.get(theme) || { theme, count: 0, confidence: 0, examples: [], evidenceUrls: [], quotes: [], linkedOpportunityTypes: LINKED_OPPORTUNITIES[theme] || [] };
      existing.count++;
      if (existing.examples.length < 3) existing.examples.push(sentence);
      if (review.sourceUrl && existing.evidenceUrls.length < 3 && !existing.evidenceUrls.includes(review.sourceUrl)) existing.evidenceUrls.push(review.sourceUrl);
      if (existing.quotes!.length < 5) existing.quotes!.push({ reviewId: review.reviewId ?? null, reviewUrl: review.sourceUrl ?? null, quotedText: sentence, observedAt, rating: review.rating, publishedAt: timestamp === null ? null : new Date(timestamp).toISOString() });
      existing.confidence = existing.count >= 4 ? 0.92 : existing.count >= 2 ? 0.84 : 0.68;
      themes.set(theme, existing);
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
      : languageCoverage === 'english' ? undefined : 'Only English reviews are read for complaints, so some may have been missed.',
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

  // Lost inquiries come first; other themes need two customers saying the same.
  const topTheme = reviewIntelligence.themes.find((theme) => theme.theme === 'customer_reported_unreachable')
    || reviewIntelligence.themes.find((theme) => theme.count >= 2);
  if (!topTheme) return undefined;
  const name = businessName ? businessName.trim() : 'your business';

  switch (topTheme.theme) {
    case 'booking_friction':
      return `I noticed recent customer reviews mentioning difficulty scheduling appointments by phone — a direct online booking option could make that process easier.`;
    case 'customer_reported_unreachable':
    case 'unanswered_phone':
      return `${topTheme.count === 1 ? 'A public review says' : `${topTheme.count} public reviews say`} it was hard to reach ${name} — an automatic text back or online enquiry option would catch those customers.`;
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
