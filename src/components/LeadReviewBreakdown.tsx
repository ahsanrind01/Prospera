import React from 'react';
import { AlertTriangle, MessageSquare } from 'lucide-react';
import type { LeadRecord, TemporalTrigger } from '../types';
import { nextCheckAt } from '../../lib/leadEngine/nextCheck';
import { writtenAt } from '../../lib/signals/recency';
import { formatValue, humanize } from '../lib/labels';

const DAY = 86_400_000;
const YEAR = 365 * DAY;

function ageOf(time: number | null): string {
  if (time === null) return 'Date not known';
  const days = Math.max(0, Math.floor((Date.now() - time) / DAY));
  if (days < 1) return 'today';
  const [count, unit] = days >= 365 ? [Math.floor(days / 365), 'year'] : days >= 30 ? [Math.floor(days / 30), 'month'] : days >= 7 ? [Math.floor(days / 7), 'week'] : [days, 'day'];
  return `${count} ${unit}${count === 1 ? '' : 's'} ago`;
}

const tile = 'rounded-xl bg-[#FAF8F4] dark:bg-[#21262d] p-2.5';
const muted = 'text-[#736B60] dark:text-[#8b949e]';
const text = 'text-[#58524A] dark:text-[#c9d1d9]';
const warning = 'rounded-xl border border-[#E7C98B] bg-[#FFF8E8] dark:bg-[rgba(210,153,34,0.12)] p-3 text-[12px] text-[#8A6427] dark:text-[#f2cc60]';

const SAMPLE_NOTES = {
  lowest: 'We read the lowest rated reviews, because a customer who reached nobody writes there. They say nothing about how often it happens.',
  newest: 'We read the reviews that came since the last check.',
};

export const LeadReviewBreakdown: React.FC<{ lead: LeadRecord; temporalTriggers?: TemporalTrigger[] }> = ({ lead, temporalTriggers = [] }) => {
  const state = lead.raw.reviewMonitoring;
  const intel = lead.enrichment?.reviewIntelligence;
  const audit = lead.enrichment?.inquiryPathAudit;
  // Older leads did not store when a review was read, so the day when the business was found counts.
  const foundAt = lead.raw.sourceObservations?.[0]?.observedAt;
  const reviews = (lead.raw.publicReviewSnippets || [])
    .map((review) => ({ review, time: writtenAt(review.publishedAt, review.collectedAt || foundAt) }))
    .sort((a, b) => (b.time ?? 0) - (a.time ?? 0));
  const isOld = (time: number | null) => time !== null && Date.now() - time > YEAR;
  const visible = reviews.slice(0, 6);
  const oldCount = visible.filter(({ time }) => isOld(time)).length;
  const topQuote = (intel?.themes?.find((theme) => theme.theme === 'customer_reported_unreachable') || intel?.themes?.[0])?.quotes?.[0];
  const nextCheck = nextCheckAt(lead);
  const changes = temporalTriggers.filter((trigger) => trigger.status === 'active');

  return (
    <div className="bg-white dark:bg-[#161b22] border border-[#E6E0D4] dark:border-[#30363d] rounded-2xl p-5 shadow-xs space-y-4">
      <div>
        <div className="flex items-center gap-2 text-[#2C2924] dark:text-[#f0f6fc]">
          <MessageSquare className="h-4 w-4 text-[#A8763F]" />
          <span className="font-semibold text-[13px]">Customer reviews</span>
        </div>
        <p className={`text-[12px] mt-1 ${muted}`}>{SAMPLE_NOTES[state?.sample || 'lowest']}</p>
      </div>

      <div className="grid grid-cols-2 sm:grid-cols-5 gap-2 text-[12px]">
        {[
          ['Rating', lead.raw.rating ?? '—'],
          ['Total reviews', lead.raw.userRatingsTotal ?? '—'],
          ['Reviews read', intel?.analyzedReviewCount ?? 0],
          // At the first check every review is new, which says nothing.
          ...(state && state.newReviews < reviews.length ? [['New since last check', state.newReviews]] : []),
          ['Last read', state?.lastCheckedAt ? new Date(state.lastCheckedAt).toLocaleDateString() : 'When found'],
        ].map(([label, value]) => (
          <div key={label} className={tile}><span className={`block ${muted}`}>{label}</span><strong>{value}</strong></div>
        ))}
      </div>

      <p className={`text-[12px] ${muted}`}>
        {nextCheck === null ? 'This business is not checked again.' : `Next check: ${new Date(nextCheck).toLocaleDateString()}.`}
      </p>

      {changes.length > 0 && (
        <div className={`${warning} space-y-2`}>
          <div className="flex items-center justify-between">
            <span className="font-semibold">Recent changes</span>
            <span>{changes.length} change{changes.length === 1 ? '' : 's'}</span>
          </div>
          {changes.map((change) => (
            <div key={change.id} className={`border-t border-[#E7C98B]/60 pt-2 ${text}`}>
              <div className="flex justify-between gap-2"><strong>{humanize(change.type)}</strong><span>{new Date(change.detectedAt).toLocaleDateString()}</span></div>
              <p className="mt-1">{formatValue(change.previousValue)} → {formatValue(change.currentValue)}</p>
              {change.evidence?.length > 0 && <p className={`mt-1 ${muted}`}>{change.evidence.join(' ')}</p>}
            </div>
          ))}
        </div>
      )}

      {audit && (
        <div className={`rounded-xl border border-[#D9E3EA] bg-[#F4F8FB] dark:border-[#303f4c] dark:bg-[rgba(56,139,253,0.1)] p-3 space-y-2 text-[12px] ${text}`}>
          <div className="flex items-center justify-between">
            <span className="font-semibold text-[#49677D] dark:text-[#79c0ff]">Can customers get in touch?</span>
            <span className="capitalize">{audit.overallStatus}</span>
          </div>
          <div className="grid grid-cols-2 sm:grid-cols-5 gap-1.5">
            {[['Booking', audit.bookingStatus], ['Form', audit.formStatus], ['Quote', audit.quoteStatus], ['Phone', audit.phoneStatus], ['WhatsApp', audit.whatsappStatus]].map(([label, status]) => (
              <div key={label} className="rounded-lg bg-white/70 dark:bg-[#161b22] px-2 py-1.5"><span className={`block ${muted}`}>{label}</span><strong>{humanize(status)}</strong></div>
            ))}
          </div>
          <p className={muted}>
            On a phone: <strong>{humanize(audit.mobileStatus).toLowerCase()}</strong>. We looked at the page and submitted nothing.
          </p>
          {audit.failureReasons.length > 0 && (
            <div className="text-[#8A4B3C] dark:text-[#ffaba5]">{audit.failureReasons.slice(0, 3).map((reason) => <p key={reason}>• {reason}</p>)}</div>
          )}
          {audit.formCaptureRisk?.level === 'at_risk' && (
            <div className="rounded-lg px-2.5 py-2 bg-amber-50 dark:bg-amber-950/30 text-amber-800 dark:text-amber-200">
              <span className="font-semibold text-[12px]">The contact form may lose messages</span>
              {audit.formCaptureRisk.reasons.slice(0, 3).map((reason) => <p key={reason} className="mt-0.5">• {reason}</p>)}
            </div>
          )}
        </div>
      )}

      {oldCount > 0 && (
        <div className={`${warning} flex gap-2`}>
          <AlertTriangle className="h-4 w-4 shrink-0" />
          {oldCount} of the reviews below {oldCount === 1 ? 'is' : 'are'} more than a year old, so the problem may be fixed by now.
        </div>
      )}
      {intel?.reviewEntityWarning && <div className={warning}>{intel.reviewEntityWarning}</div>}

      {intel?.themes?.length ? (
        <div>
          <span className={`font-medium text-[12px] ${text}`}>What customers complain about</span>
          <div className="flex flex-wrap gap-1.5 mt-2">
            {intel.themes.map((theme) => (
              <span key={theme.theme} className="rounded-full bg-[#FFF8E8] dark:bg-[rgba(210,153,34,0.12)] text-[#8A6427] dark:text-[#f2cc60] px-2 py-1 text-[11px]">{humanize(theme.theme)} · {theme.count}</span>
            ))}
          </div>
          {topQuote && <p className={`mt-2 text-[12px] ${text}`}>“{topQuote.quotedText}”{topQuote.publishedAt ? ` (${new Date(topQuote.publishedAt).toLocaleDateString()})` : ''}</p>}
        </div>
      ) : (
        <p className={`text-[12px] ${muted}`}>No complaint about reaching them or booking was found in the reviews we read.</p>
      )}

      {intel?.ownerResponseEvidence?.length ? (
        <div className={`rounded-xl bg-[#F4F8FB] dark:bg-[rgba(56,139,253,0.12)] p-3 text-[12px] ${text}`}>
          <span className="font-medium block mb-1">How the owner replies</span>
          {intel.ownerResponseEvidence.map((item) => <p key={item}>• {item}</p>)}
        </div>
      ) : null}

      {visible.length > 0 ? (
        <div className="space-y-2">
          <div className="flex items-center justify-between">
            <span className={`font-medium text-[12px] ${text}`}>The reviews, newest first</span>
            <span className={`text-[11px] ${muted}`}>Showing {visible.length} of {reviews.length}</span>
          </div>
          {visible.map(({ review, time }, index) => (
            <div
              key={review.reviewId || review.textHash || index}
              className={`rounded-xl border p-3 text-[12px] ${isOld(time) ? 'border-[#E7C98B] bg-[#FFF8E8]/60 dark:bg-[rgba(210,153,34,0.08)]' : 'border-[#E6E0D4] dark:border-[#30363d] bg-[#FAF8F4] dark:bg-[#21262d]'}`}
            >
              <div className={`flex justify-between gap-2 ${muted}`}>
                <span>{review.rating != null ? `${review.rating}★` : 'Rating not known'}</span>
                <span>{time !== null && `${new Date(time).toLocaleDateString()} · `}{ageOf(time)}</span>
              </div>
              <p className={`mt-1.5 leading-relaxed ${text}`}>{review.text}</p>
              {review.ownerResponse && <p className="mt-1.5 text-[#5C7690] dark:text-[#79c0ff]">Owner replied: {review.ownerResponse}</p>}
            </div>
          ))}
        </div>
      ) : (
        <p className={`text-[12px] ${muted}`}>No review text was found.</p>
      )}
    </div>
  );
};
