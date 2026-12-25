import { findTrade, type JobValue } from '../../lib/leadEngine/trades';
import { readOpeningHours } from '../../lib/signals/structuralInquiryLoss';
import type { RawLeadData } from '../../src/types';

const JOB_POINTS: Record<JobValue, number> = { very_high: 30, high: 24, medium: 16, low: 6 };

/**
 * The order in which found businesses are researched, from what Google shows
 * for free. Reviews and email checks cost credits, so they go to the likeliest
 * clients first: a customer is worth a lot, many people contact them, some are
 * unhappy, and we can reach the owner. It never leaves a business out.
 */
export function firstScore(raw: RawLeadData): number {
  const trade = findTrade(raw.category) || findTrade(raw.requestedCategory);
  const reviews = raw.userRatingsTotal || 0;
  let score = trade ? JOB_POINTS[trade.jobValue] : 12;
  if (trade?.demand === 'urgent') score += 10;
  if (trade?.demand === 'evening') score += readOpeningHours(raw.openingHours)?.closesEarly ? 12 : 6;
  if (trade?.crowded) score -= 15;

  score += reviews >= 100 ? 15 : reviews >= 30 ? 10 : reviews >= 10 ? 5 : 0;
  if (reviews >= 10 && raw.rating) score += raw.rating < 4.2 ? 18 : raw.rating < 4.6 ? 12 : 0;

  // An email address nearly always comes from the website. A busy business without one needs one, and Google shows that for free.
  if (raw.website || (raw.phone && reviews >= 10)) score += 12;
  if (raw.phone) score += 8;
  if (!raw.website && !raw.phone) score -= 40;

  // They have a budget. In Local Services Ads they pay even for some of the calls that they miss.
  if (raw.googleAds) score += raw.googleAds.kind === 'local_services' ? 25 : 15;
  if (raw.procurementModel === 'franchise') score -= 15;
  return score;
}
