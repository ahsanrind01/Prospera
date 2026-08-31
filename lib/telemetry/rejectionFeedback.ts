import { HumanReviewRecord } from '../../src/types';

export interface RejectionFeedbackSummary {
  total: number;
  withReason: number;
  reasons: Array<{ reason: string; count: number }>;
  examples: Array<{ leadId: string; reason: string; completedAt?: string | null }>;
}

export function summarizeRejectionFeedback(reviews: HumanReviewRecord[]): RejectionFeedbackSummary {
  const rejected = reviews.filter((review) => review.action === 'rejected');
  const counts = new Map<string, number>();
  for (const review of rejected) {
    const reason = (review.reason || '').trim();
    if (reason) counts.set(reason, (counts.get(reason) || 0) + 1);
  }
  return {
    total: rejected.length,
    withReason: rejected.filter((review) => Boolean(review.reason?.trim())).length,
    reasons: Array.from(counts.entries()).sort((a, b) => b[1] - a[1]).map(([reason, count]) => ({ reason, count })),
    examples: rejected.filter((review) => Boolean(review.reason?.trim())).slice(-100).map((review) => ({ leadId: review.leadId, reason: review.reason!.trim(), completedAt: review.completedAt })),
  };
}
