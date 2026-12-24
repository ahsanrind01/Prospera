import { EnrichmentOutput, HarvestedSignal, RawLeadData, ReviewQuoteEvidence } from '../../src/types';
import { ageDaysFromTimestamp, freshnessForAgeDays } from './recency';

/**
 * What Google reviews show about lost inquiries and about demand. No network.
 *
 * Reviews are read worst first, so every signal here is a statement about the
 * reviews that were read. Nothing here says how often something happens, or
 * that a rating rises or falls: a worst-first sample cannot show that.
 */

/** Five-star reviews needed to reach target average. Returns null if already at/above target. */
export function reviewsNeededForTarget(count: number, avg: number, target: number): number | null {
  if (avg >= target) return null;
  if (count <= 0) return null;
  // Subtract a tiny epsilon so exact decimal cases such as 60 × (4.0 − 3.9)
  // do not become 6.000000000000005 under IEEE-754 and round up incorrectly.
  return Math.ceil((count * (target - avg)) / (5 - target) - 1e-9);
}

/** Many reviews mean many customers, and so many calls and messages. */
const REVIEW_VOLUME = [{ from: 300, weight: 40 }, { from: 100, weight: 30 }, { from: 40, weight: 15 }];

const shorten = (text: string) => (text.length > 160 ? `${text.slice(0, 160)}...` : text);

export function detectReviewSignals(enrichment: EnrichmentOutput, raw: RawLeadData): HarvestedSignal[] {
  const reviews = enrichment.reviewIntelligence;
  const rating = raw.rating ?? reviews?.rating ?? null;
  const reviewCount = raw.userRatingsTotal ?? reviews?.reviewCount ?? 0;
  const sourceUrl = raw.googleMapsUrl || raw.website || null;
  const signals: HarvestedSignal[] = [];
  const add = (signal: Pick<HarvestedSignal, 'kind' | 'type' | 'strength' | 'weight' | 'detail'> & Partial<HarvestedSignal>) =>
    signals.push({ source: 'apify_maps', sourceUrl, observedAt: new Date().toISOString(), corroborated: false, ...signal });

  // A complaint is as old as the review that states it. The newest one counts.
  const freshest = (dates: Array<string | null | undefined>): number => {
    const ages = dates.map((date) => ageDaysFromTimestamp(date)).filter((age): age is number => age !== null);
    return freshnessForAgeDays(ages.length ? Math.min(...ages) : null, { graceDays: 120, decayDays: 540 });
  };
  const newestFirst = (quotes: ReviewQuoteEvidence[] = []) =>
    [...quotes].sort((a, b) => (ageDaysFromTimestamp(a.publishedAt) ?? Infinity) - (ageDaysFromTimestamp(b.publishedAt) ?? Infinity));

  // Reviews that were matched to the wrong business prove nothing.
  if (reviews && (reviews.entityMatchConfidence ?? 100) >= 80) {
    // The best door: a customer said in public that this business lost their inquiry.
    // One explicit complaint is a fact; more of them, or fresher ones, weigh more.
    const unreachable = reviews.themes?.find((theme) => theme.theme === 'customer_reported_unreachable' || theme.theme === 'unanswered_phone');
    if (unreachable && unreachable.count > 0) {
      const quotes = newestFirst(unreachable.quotes);
      const topQuote = quotes[0]?.quotedText || unreachable.examples[0] || '';
      add({
        kind: 'pain', type: 'customer_reported_unreachable', strength: 'strong',
        weight: unreachable.count >= 3 ? 55 : unreachable.count === 2 ? 50 : 45,
        detail: `${unreachable.count === 1 ? 'A public review says' : `${unreachable.count} public reviews say`} the business could not be reached or did not reply: "${shorten(topQuote)}"`,
        value: { unreachableReviewCount: unreachable.count, quotes, topQuote, reviewId: quotes[0]?.reviewId || null, reviewUrl: quotes[0]?.reviewUrl || null, publishedAt: quotes[0]?.publishedAt || null },
        sourceUrl: quotes[0]?.reviewUrl || sourceUrl,
        // Two customers who wrote the same thing are two independent sources.
        corroborated: unreachable.count >= 2,
        freshness: freshest(quotes.map((quote) => quote.publishedAt)),
      });
    } else {
      // Trouble with booking or an outdated site, in a customer's words. Context, not a door.
      const theme = reviews.themes?.find((item) => ['booking_friction', 'outdated_website'].includes(item.theme)
        || (['customer_service', 'availability'].includes(item.theme) && item.count >= 2));
      if (theme) {
        const quotes = newestFirst(theme.quotes);
        const quote = quotes[0]?.quotedText || theme.examples[0] || '';
        add({
          kind: 'pain', type: 'directional_review_pain', strength: 'weak', weight: 15,
          detail: `A public review describes a ${theme.theme.replace(/_/g, ' ')} problem: "${shorten(quote)}"`,
          value: { theme: theme.theme, count: theme.count, topQuote: quote, quotes },
          sourceUrl: theme.evidenceUrls?.[0] || sourceUrl,
          freshness: freshest(quotes.map((item) => item.publishedAt)),
        });
      }
    }

    // Somebody who does not answer complaints in public probably misses other messages too.
    const unanswered = reviews.unansweredNegativeReviewCount ?? 0;
    if (unanswered >= 3) {
      const negativeDates = (raw.publicReviewSnippets || []).filter((review) => (review.rating ?? 5) <= 3 && !review.ownerResponse?.trim()).map((review) => review.publishedAt);
      add({
        kind: 'pain', type: 'unanswered_negative_reviews', strength: 'medium', weight: 25,
        detail: `${unanswered} bad reviews have no reply from the owner.`,
        value: { unansweredNegativeReviewCount: unanswered, reviewsRead: reviews.analyzedReviewCount },
        freshness: freshest(negativeDates),
      });
    }
  }

  if (rating !== null && rating < 4.0 && reviewCount >= 10) {
    add({ kind: 'pain', type: 'rating_below_threshold', strength: 'medium', weight: 30, detail: `The Google rating is ${rating.toFixed(1)} from ${reviewCount} reviews.`, value: { rating, reviewCount } });
  }

  const volume = REVIEW_VOLUME.find((step) => reviewCount >= step.from);
  if (volume) {
    add({ kind: 'money', type: 'high_review_volume', strength: volume.weight >= 40 ? 'strong' : 'medium', weight: volume.weight, detail: `${reviewCount} Google reviews: many customers use this business.`, value: { reviewCount } });
  }
  return signals;
}
