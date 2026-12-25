import React from 'react';
import type { LeadRecord, PublicReviewSnippet } from '../../types';
import { writtenAt } from '../../../lib/signals/recency';
import { humanize, starRating } from '../../lib/labels';
import { ownerReplies } from '../../lib/leadFacts';
import { Badge, body, line, More, muted, Note, Out, Section, TEXT_TONES } from './LeadKit';

const DAY = 86_400_000;
const YEAR = 365 * DAY;
const FIRST = 3;

function ageOf(time: number | null): string {
  if (time === null) return 'Date not known';
  const days = Math.max(0, Math.floor((Date.now() - time) / DAY));
  if (days < 1) return 'today';
  const [count, unit] = days >= 365 ? [Math.floor(days / 365), 'year'] : days >= 30 ? [Math.floor(days / 30), 'month'] : days >= 7 ? [Math.floor(days / 7), 'week'] : [days, 'day'];
  return `${count} ${unit}${count === 1 ? '' : 's'} ago`;
}

interface ReadReview { review: PublicReviewSnippet; time: number | null; complaint: string | null }

const Review: React.FC<ReadReview> = ({ review, time, complaint }) => (
  <article className={`border-t pt-3 ${line}`}>
    <div className={`flex flex-wrap items-center gap-x-2 gap-y-1 text-[12px] ${muted}`}>
      <span className="font-medium">{review.rating != null ? starRating(review.rating) : 'No stars'}</span>
      <span title={time === null ? undefined : new Date(time).toLocaleDateString()} className={time !== null && Date.now() - time > YEAR ? TEXT_TONES.warn : undefined}>{ageOf(time)}</span>
      {complaint && <Badge tone="warn">{complaint}</Badge>}
      {review.sourceUrl && <Out href={review.sourceUrl}>Open</Out>}
    </div>
    <p className={`mt-1 ${body}`}>{review.text}</p>
    {review.ownerResponse && <p className={`mt-1.5 border-l-2 pl-3 ${line} ${muted}`}>The owner answered: {review.ownerResponse}</p>}
  </article>
);

/** The customer reviews that we read. What they complain about stands first. */
export const LeadReviews: React.FC<{ lead: LeadRecord }> = ({ lead }) => {
  const { raw, enrichment } = lead;
  const intel = enrichment?.reviewIntelligence;
  // Older leads did not store when a review was read, so the day when the business was found counts.
  const foundAt = raw.sourceObservations?.[0]?.observedAt;
  const complaintIn = (text: string) => intel?.themes?.find((theme) =>
    [...(theme.quotes || []).map((quote) => quote.quotedText), ...(theme.examples || [])].some((quote) => quote && text.includes(quote)))?.theme;
  const reviews: ReadReview[] = (raw.publicReviewSnippets || [])
    .map((review) => {
      const theme = complaintIn(review.text);
      return { review, time: writtenAt(review.publishedAt, review.collectedAt || foundAt), complaint: theme ? humanize(theme) : null };
    })
    .sort((a, b) => Number(Boolean(b.complaint)) - Number(Boolean(a.complaint)) || (b.time ?? 0) - (a.time ?? 0));
  if (!reviews.length) return null;

  const state = raw.reviewMonitoring;
  const readOn = state?.lastCheckedAt ? ` on ${new Date(state.lastCheckedAt).toLocaleDateString()}` : '';
  const complaints = reviews.filter((item) => item.complaint);
  const allOld = complaints.length > 0 && complaints.every(({ time }) => time !== null && Date.now() - time > YEAR);
  const replies = ownerReplies(intel);

  return (
    <Section title="Customer reviews" aside={raw.rating ? `${starRating(raw.rating)} from ${raw.userRatingsTotal ?? 'an unknown number of'} on Google` : undefined}>
      <p className={muted}>
        We read {reviews.length} {reviews.length === 1 ? 'review' : 'reviews'}{readOn}.
        {state?.sample === 'newest'
          ? ` ${state.newReviews === 0 ? 'None is' : state.newReviews === 1 ? 'One is' : `${state.newReviews} are`} new since the check before.`
          : ' We pick the lowest rated ones, because customers who reached nobody write there. So they do not show how often it happens.'}
        {replies && ` ${replies}`}
      </p>
      {(intel?.categoryMismatchCount || 0) > 0 && <Note tone="warn">{intel!.categoryMismatchCount} of these reviews seem to be about another business, so they do not count.</Note>}
      {allOld && <Note tone="warn">Every complaint here is more than a year old, so the problem may be solved by now.</Note>}
      {intel?.themes?.length ? complaints.length > 1 && (
        <div className="flex flex-wrap gap-1.5">
          {intel.themes.map((theme) => <Badge key={theme.theme} tone="warn">{humanize(theme.theme)}: {theme.count}</Badge>)}
        </div>
      ) : <p className={body}>None of them complains about reaching the business or about booking.</p>}
      {reviews.slice(0, FIRST).map((item, index) => <Review key={item.review.reviewId || index} {...item} />)}
      {reviews.length > FIRST && (
        <More label={`Show ${reviews.length - FIRST} more ${reviews.length - FIRST === 1 ? 'review' : 'reviews'}`}>
          {reviews.slice(FIRST).map((item, index) => <Review key={item.review.reviewId || index} {...item} />)}
        </More>
      )}
    </Section>
  );
};
