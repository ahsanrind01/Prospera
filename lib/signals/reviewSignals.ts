import { EnrichmentOutput, HarvestedSignal, PainSignalType, RawLeadData, ReviewQuoteEvidence, ReviewTheme } from '../../src/types';
import { ageDaysFromTimestamp, freshnessForAgeDays } from './recency';

/**
 * What Google reviews show about problems that we solve and about demand. No network.
 *
 * Reviews are read worst first, so every signal here is a statement about the
 * reviews that were read. Nothing here says how often something happens, or
 * that a rating rises or falls: a worst-first sample cannot show that.
 */

/** Theme in the reviews, the signal that it gives, its weight for one review, and what customers say. */
const THEME_SIGNALS: Array<[ReviewTheme['theme'][], PainSignalType, number, string]> = [
  [['booking_friction', 'online_ordering'], 'booking_complaint', 30, 'booking or ordering is hard'],
  [['outdated_website'], 'website_complaint', 35, 'the website does not work or is out of date'],
  [['office_mistakes'], 'office_mistakes', 35, 'the office lost or mixed up something'],
  [['wants_app'], 'customers_ask_for_app', 40, 'they want an app'],
  [['app_problem'], 'app_faults', 40, 'the app does not work well'],
];

/** A complaint that one of our services solves. */
export const canSolveTheme = (theme: ReviewTheme['theme']): boolean =>
  theme === 'customer_reported_unreachable' || THEME_SIGNALS.some(([themes]) => themes.includes(theme));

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
      // Something is wrong, but no service of ours solves it.
      const theme = reviews.themes?.find((item) => ['customer_service', 'availability'].includes(item.theme) && item.count >= 2);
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

    // Problems that customers describe and that one of our services solves.
    for (const [themes, type, weight, what] of THEME_SIGNALS) {
      const found = (reviews.themes || []).filter((theme) => themes.includes(theme.theme));
      const count = found.reduce((sum, theme) => sum + theme.count, 0);
      if (!count) continue;
      const quotes = newestFirst(found.flatMap((theme) => theme.quotes || []));
      const topQuote = quotes[0]?.quotedText || found[0].examples[0] || '';
      add({
        kind: 'pain', type, strength: count >= 2 ? 'strong' : 'medium', weight: weight + (count >= 2 ? 10 : 0),
        detail: `${count === 1 ? 'A review says' : `${count} reviews say`} that ${what}: "${shorten(topQuote)}"`,
        value: { count, quotes, topQuote, publishedAt: quotes[0]?.publishedAt || null },
        sourceUrl: quotes[0]?.reviewUrl || found[0].evidenceUrls?.[0] || sourceUrl,
        corroborated: count >= 2,
        freshness: freshest(quotes.map((quote) => quote.publishedAt)),
      });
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
