import { ReviewCacheRecord } from '../../src/types';
import { minimumReviewsForConclusion } from '../../server/services/reviews/reviewIntelligence';

export type ReviewAcquisitionDecision = {
  tier: 'metadata' | 'sample' | 'deep' | 'cached' | 'skipped_budget';
  maxReviews: number;
  reason: string;
};

/** Two-speed review policy from the system spec. */
export function decideReviewAcquisition(
  lead: { placeId?: string; priority?: string | null; disposition?: string | null; status?: string; finalScore?: number | null; signalHarvest?: { signals?: Array<unknown> } | null; userRatingsTotal?: number | null; raw?: { userRatingsTotal?: number | null } },
  cache: ReviewCacheRecord | null,
  now = Date.now(),
): ReviewAcquisitionDecision {
  const totalReviews = lead.userRatingsTotal ?? lead.raw?.userRatingsTotal ?? cache?.reviewCount ?? 0;
  const requiredSample = minimumReviewsForConclusion(totalReviews || 0);
  const cacheHasDecisionCoverage = Boolean(cache && cache.reviews.length >= requiredSample);
  if (cache && Date.parse(cache.expiresAt) > now && cacheHasDecisionCoverage) {
    return { tier: 'cached', maxReviews: cache.reviews.length, reason: 'fresh place-level review cache' };
  }
  const signals = lead.signalHarvest?.signals || [];
  const hasReviewHint = signals.some((signal) =>
    ['customer_reported_unreachable', 'recent_negative_reviews', 'new_review_complaint_theme', 'new_negative_review'].includes(String((signal as { signalType?: string }).signalType || (signal as { type?: string }).type))
  );
  const imminent = lead.priority === 'P1' || lead.priority === 'P2' || lead.status === 'awaiting_approval' || (lead.finalScore || 0) >= 80;
  if (imminent && (hasReviewHint || (cache?.reviews.length || 0) < requiredSample)) return { tier: 'deep', maxReviews: Math.max(30, Math.min(50, requiredSample || 30)), reason: 'actionable lead needs enough review coverage before any missed-inquiry conclusion' };
  if (imminent) return { tier: 'sample', maxReviews: Math.max(20, Math.min(30, requiredSample || 20)), reason: 'actionable lead needs a representative review sample before routing/outreach' };
  return { tier: 'metadata', maxReviews: 0, reason: 'cheap pass only; no paid review refresh justified yet' };
}

export function reviewCacheExpiry(priority?: string | null, now = Date.now()): string {
  const days = priority === 'P1' ? 7 : priority === 'P2' ? 14 : 60;
  return new Date(now + days * 86400000).toISOString();
}
