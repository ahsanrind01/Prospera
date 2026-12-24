import { sanitizeUntrustedText } from '../../../agents/enrichment/lib/untrustedContent';
import { PublicReviewSnippet, ReviewIntelligence, ReviewTheme, RawLeadData } from '../../../src/types';
import { writtenAt } from '../../../lib/signals/recency';
import { findComplaints } from './complaintPatterns';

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
  // Older leads did not store when a review was read, so the day when the business was found counts.
  const foundAt = lead.sourceObservations?.[0]?.observedAt;
  const newestFirst = reviews
    .map((review) => ({ review, timestamp: writtenAt(review.publishedAt, review.collectedAt || foundAt) }))
    .sort((a, b) => (b.timestamp ?? 0) - (a.timestamp ?? 0));
  for (const { review, timestamp } of newestFirst.slice(0, 100)) {
    const safe = sanitizeUntrustedText(review.text, 700);
    if (!safe.text) continue;
    analyzedReviewCount++;
    if (reviewCategoryMismatch(lead, safe.text)) {
      categoryMismatchCount++;
      continue;
    }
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
      const existing = themes.get(theme) || { theme, count: 0, confidence: 0, examples: [], evidenceUrls: [], quotes: [] };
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
