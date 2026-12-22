import React, { useMemo } from 'react';
import { AlertTriangle, MessageSquare } from 'lucide-react';
import { LeadRecord, TemporalTrigger } from '../types';
import { formatValue, humanize } from '../lib/labels';

const relativeDateMs = (value?: string | null): number | null => {
  if (!value) return null;
  const normalized = value.trim().replace(/^(edited|updated)\s+/i, '');
  const parsed = Date.parse(normalized);
  if (Number.isFinite(parsed)) return parsed;
  const match = normalized.toLowerCase().match(/^(\d+|a|an)\s+(year|month|week|day|hour)s?\s+ago$/);
  if (!match) return null;
  const amount = match[1] === 'a' || match[1] === 'an' ? 1 : Number(match[1]);
  const units: Record<string, number> = { year: 365, month: 30, week: 7, day: 1, hour: 1 / 24 };
  return Date.now() - amount * units[match[2]] * 86400000;
};

const formatAge = (publishedAt?: string | null, collectedAt?: string | null): string => {
  const timestamp = relativeDateMs(publishedAt);
  if (timestamp == null) return 'Age unknown';
  const days = Math.max(0, Math.floor((Date.now() - timestamp) / 86400000));
  if (days >= 365) return `${Math.floor(days / 365)} years old`;
  if (days >= 30) return `${Math.floor(days / 30)} months old`;
  if (days >= 7) return `${Math.floor(days / 7)} weeks old`;
  return `${days} days old`;
};

export const LeadReviewBreakdown: React.FC<{ lead: LeadRecord; temporalTriggers?: TemporalTrigger[] }> = ({ lead, temporalTriggers = [] }) => {
  const reviewState = lead.raw.reviewMonitoring;
  const reviewIntel = lead.enrichment?.reviewIntelligence;
  const reviews = useMemo(() => [...(lead.raw.publicReviewSnippets || [])].sort((a, b) => {
    const aDate = relativeDateMs(a.publishedAt) ?? 0;
    const bDate = relativeDateMs(b.publishedAt) ?? 0;
    return bDate - aDate;
  }), [lead.raw.publicReviewSnippets]);
  const visibleReviews = reviews.slice(0, 6);
  const staleVisibleCount = visibleReviews.filter((review) => {
    const timestamp = relativeDateMs(review.publishedAt);
    return timestamp != null && Date.now() - timestamp > 365 * 86400000;
  }).length;
  const reviewCount = lead.raw.userRatingsTotal ?? reviewState?.reviewCount ?? null;
  const requiredReviewSample = reviewIntel?.minimumReviewsForConclusion ?? (reviewCount != null ? Math.min(reviewCount, 20) : 0);
  const sampleIsThin = reviewCount != null && reviews.length < requiredReviewSample;
  const reviewCoverageLabel = reviewIntel?.coverageStatus || (sampleIsThin ? 'thin' : 'directional');
  const monitorable = Boolean(lead.raw.googleMapsUrl || lead.raw.website || lead.raw.socialProfile || lead.raw.socialDiscovery);
  const monitoringLabel = !monitorable
    ? 'Not re-checked'
    : lead.disposition === 'hot' || lead.priority === 'P1'
    ? 'Re-checked weekly'
    : lead.disposition === 'warm' || lead.priority === 'P2'
    ? 'Re-checked every 14 days'
    : 'Re-checked every 60 days';

  return (
    <div className="bg-white dark:bg-[#161b22] border border-[#E6E0D4] dark:border-[#30363d] rounded-2xl p-5 shadow-xs space-y-4">
      <div className="flex items-center justify-between gap-3">
        <div>
          <div className="flex items-center gap-2 text-[#2C2924] dark:text-[#f0f6fc]">
            <MessageSquare className="h-4 w-4 text-[#A8763F]" />
            <span className="font-semibold text-[13px]">Customer reviews</span>
          </div>
          <p className="text-[12px] text-[#736B60] dark:text-[#8b949e] mt-1">Newest first. Reviews older than a year count less.</p>
        </div>
      </div>

      <div className="grid grid-cols-2 sm:grid-cols-5 gap-2 text-[12px]">
        <div className="rounded-xl bg-[#FAF8F4] dark:bg-[#21262d] p-2.5"><span className="text-[#736B60] block">Rating</span><strong>{lead.raw.rating ?? '—'}</strong></div>
        <div className="rounded-xl bg-[#FAF8F4] dark:bg-[#21262d] p-2.5"><span className="text-[#736B60] block">Total reviews</span><strong>{lead.raw.userRatingsTotal ?? '—'}</strong></div>
        <div className="rounded-xl bg-[#FAF8F4] dark:bg-[#21262d] p-2.5"><span className="text-[#736B60] block">Reviews read</span><strong>{reviewState?.reviewsAnalyzed ?? reviewIntel?.analyzedReviewCount ?? 0}</strong><p className="text-[#736B60] mt-1">{reviewCoverageLabel === 'sufficient' ? 'Enough to judge' : reviewCoverageLabel === 'thin' ? 'Too few to judge' : 'A first impression'}</p></div>
        <div className="rounded-xl bg-[#FAF8F4] dark:bg-[#21262d] p-2.5"><span className="text-[#736B60] block">New since last check</span><strong>{reviewState?.newReviews ?? 0}</strong></div>
        <div className="rounded-xl bg-[#FAF8F4] dark:bg-[#21262d] p-2.5"><span className="text-[#736B60] block">Last read</span><strong>{reviewState?.lastCheckedAt ? new Date(reviewState.lastCheckedAt).toLocaleDateString() : 'When found'}</strong></div>
      </div>

      <p className="text-[12px] text-[#736B60] dark:text-[#8b949e]">
        {monitoringLabel}
        {lead.nextReviewAt || reviewState?.nextCheckAt ? `, next on ${new Date((lead.nextReviewAt || reviewState?.nextCheckAt) as string).toLocaleDateString()}` : ''}.
      </p>
      {temporalTriggers.length > 0 && <div className="rounded-xl border border-[#E7C98B] bg-[#FFF8E8] dark:bg-[rgba(210,153,34,0.12)] p-3 space-y-2 text-[12px] text-[#58524A] dark:text-[#c9d1d9]"><div className="flex items-center justify-between"><span className="font-semibold text-[#8A6427] dark:text-[#f2cc60]">Recent changes</span><span className="text-[#8A6427] dark:text-[#f2cc60]">{temporalTriggers.length} change{temporalTriggers.length === 1 ? '' : 's'}</span></div>{temporalTriggers.filter((trigger) => trigger.status === 'active').map((trigger) => <div key={trigger.id} className="border-t border-[#E7C98B]/60 pt-2"><div className="flex justify-between gap-2"><strong>{humanize(trigger.type)}</strong><span>{new Date(trigger.detectedAt).toLocaleDateString()}</span></div><p className="mt-1">{formatValue(trigger.previousValue)} → {formatValue(trigger.currentValue)}</p>{trigger.evidence?.length > 0 && <p className="mt-1 text-[#736B60] dark:text-[#8b949e]">{trigger.evidence.join(' ')}</p>}</div>)}</div>}
      {lead.enrichment?.inquiryPathAudit && <div className="rounded-xl border border-[#D9E3EA] bg-[#F4F8FB] dark:border-[#303f4c] dark:bg-[rgba(56,139,253,0.1)] p-3 space-y-2 text-[12px] text-[#58524A] dark:text-[#c9d1d9]"><div className="flex items-center justify-between"><span className="font-semibold text-[#49677D] dark:text-[#79c0ff]">Can customers get in touch?</span><span className="capitalize">{lead.enrichment.inquiryPathAudit.overallStatus}</span></div><div className="grid grid-cols-2 sm:grid-cols-5 gap-1.5">{[['Booking', lead.enrichment.inquiryPathAudit.bookingStatus], ['Form', lead.enrichment.inquiryPathAudit.formStatus], ['Quote', lead.enrichment.inquiryPathAudit.quoteStatus], ['Phone', lead.enrichment.inquiryPathAudit.phoneStatus], ['WhatsApp', lead.enrichment.inquiryPathAudit.whatsappStatus]].map(([label, status]) => <div key={String(label)} className="rounded-lg bg-white/70 dark:bg-[#161b22] px-2 py-1.5"><span className="block text-[#736B60]">{label}</span><strong>{humanize(String(status))}</strong></div>)}</div><p className="text-[#736B60] dark:text-[#8b949e]">Mobile: <strong className="capitalize">{lead.enrichment.inquiryPathAudit.mobileStatus}</strong> · {lead.enrichment.inquiryPathAudit.checksAttempted} check{lead.enrichment.inquiryPathAudit.checksAttempted === 1 ? '' : 's'} made. No form or booking was submitted.</p>{lead.enrichment.inquiryPathAudit.failureReasons.length > 0 && <div className="text-[#8A4B3C] dark:text-[#ffaba5]">{lead.enrichment.inquiryPathAudit.failureReasons.slice(0, 3).map((reason, index) => <p key={index}>• {reason}</p>)}</div>}{lead.enrichment.inquiryPathAudit.formCaptureRisk && lead.enrichment.inquiryPathAudit.formCaptureRisk.level !== 'none' && <div className={`rounded-lg px-2.5 py-2 ${lead.enrichment.inquiryPathAudit.formCaptureRisk.level === 'broken' ? 'bg-rose-50 dark:bg-rose-950/30 text-rose-800 dark:text-rose-200' : 'bg-amber-50 dark:bg-amber-950/30 text-amber-800 dark:text-amber-200'}`}><span className="font-semibold text-[12px]">{lead.enrichment.inquiryPathAudit.formCaptureRisk.level === 'broken' ? 'The contact form looks broken' : 'The contact form may lose messages'}</span>{lead.enrichment.inquiryPathAudit.formCaptureRisk.reasons.slice(0, 3).map((reason, index) => <p key={index} className="mt-0.5">• {reason}</p>)}{lead.enrichment.inquiryPathAudit.formCaptureRisk.endpointFindings.length > 0 && <div className="mt-1 space-y-0.5">{lead.enrichment.inquiryPathAudit.formCaptureRisk.endpointFindings.slice(0, 3).map((finding, index) => <p key={index} className="font-mono text-[11px] opacity-80">{finding.actionKind} · {finding.verdict}{finding.action ? ` · ${finding.action.slice(0, 48)}` : ''}</p>)}</div>}</div>}{lead.enrichment.inquiryPathAudit.mobileFormAudit && lead.enrichment.inquiryPathAudit.mobileFormAudit.status === 'degraded' && <div className="rounded-lg px-2.5 py-2 bg-orange-50 dark:bg-orange-950/30 text-orange-800 dark:text-orange-200"><span className="font-semibold text-[12px]">📱 Form broken on mobile</span>{(lead.enrichment.inquiryPathAudit.mobileFormAudit.evidence || []).slice(0, 2).map((ev, index) => <p key={index} className="mt-0.5">• {ev}</p>)}<p className="mt-0.5 opacity-80">Live 390px mobile render: {lead.enrichment.inquiryPathAudit.mobileFormAudit.horizontalOverflow ? 'horizontal overflow' : 'no overflow'}, submit {lead.enrichment.inquiryPathAudit.mobileFormAudit.submitReachable ? 'reachable' : 'clipped/unreachable'}.</p></div>}</div>}
      {staleVisibleCount > 0 && <div className="rounded-xl border border-[#E7C98B] bg-[#FFF8E8] dark:bg-[rgba(210,153,34,0.12)] p-3 text-[12px] text-[#8A6427] dark:text-[#f2cc60] flex gap-2"><AlertTriangle className="h-4 w-4 shrink-0" />{staleVisibleCount} of the reviews below {staleVisibleCount === 1 ? 'is' : 'are'} more than a year old, so the problem may be fixed by now.</div>}
      {sampleIsThin && <div className="rounded-xl border border-[#E7C98B] bg-[#FFF8E8] dark:bg-[rgba(210,153,34,0.12)] p-3 text-[12px] text-[#8A6427] dark:text-[#f2cc60]">Only {reviews.length} of {reviewCount} reviews were read. At least {requiredReviewSample} are needed before we can say that a complaint is a pattern.</div>}
      {reviewIntel?.reviewEntityWarning && <div className="rounded-xl border border-[#E7C98B] bg-[#FFF8E8] dark:bg-[rgba(210,153,34,0.12)] p-3 text-[12px] text-[#8A6427] dark:text-[#f2cc60]">{reviewIntel.reviewEntityWarning}</div>}
      {(reviewIntel?.themes?.length || reviewState?.complaintThemes?.length) ? <div><span className="font-medium text-[#58524A] dark:text-[#c9d1d9] text-[12px]">{reviewCoverageLabel === 'sufficient' ? 'What customers complain about' : 'Possible complaints (not enough reviews to be sure)'}</span><div className="flex flex-wrap gap-1.5 mt-2">{(reviewIntel?.themes || reviewState?.complaintThemes || []).map((theme) => { const fuzzy = (theme as { fuzzyMatchCount?: number }).fuzzyMatchCount ?? 0; const fuzzyOnly = fuzzy > 0 && fuzzy >= (theme.count ?? 0); return <span key={String(theme.theme)} className="rounded-full bg-[#FFF8E8] dark:bg-[rgba(210,153,34,0.12)] text-[#8A6427] dark:text-[#f2cc60] px-2 py-1 text-[11px] inline-flex items-center gap-1" title={fuzzy > 0 ? `${fuzzy} of ${theme.count ?? 0} are close matches, not exact words` : undefined}>{humanize(String(theme.theme || 'unknown'))} · {theme.count ?? 0}{fuzzy > 0 && <span className={`px-1 rounded-full text-[11px] ${fuzzyOnly ? 'bg-amber-200 text-amber-900 dark:bg-amber-900/50 dark:text-amber-200' : 'bg-emerald-200/70 text-emerald-900 dark:bg-emerald-900/40 dark:text-emerald-200'}`}>{fuzzyOnly ? 'close match' : `${fuzzy} close`}</span>}</span>; })}</div></div> : <p className="text-[12px] text-[#736B60] dark:text-[#8b949e]">No repeated complaint was found in the reviews we read.</p>}
      {lead.enrichment?.digitalPainOpportunity && <div className="rounded-xl border border-[#E7C98B] bg-[#FFF8E8] dark:bg-[rgba(210,153,34,0.12)] p-3 text-[12px]"><div className="flex items-center justify-between"><span className="font-medium text-[#8A6427] dark:text-[#f2cc60]">Online problems you could solve</span><strong>{lead.enrichment.digitalPainOpportunity.score}/100</strong></div><p className="mt-1 text-[#8A6427] dark:text-[#f2cc60]">{lead.enrichment.digitalPainOpportunity.corroborated ? 'Their website shows the same problem.' : 'Seen in reviews only. The website does not confirm it.'}</p></div>}
      {reviewIntel?.ownerResponseEvidence?.length ? <div className="rounded-xl bg-[#F4F8FB] dark:bg-[rgba(56,139,253,0.12)] p-3 text-[12px] text-[#58524A] dark:text-[#c9d1d9]"><span className="font-medium block mb-1">How the owner replies</span>{reviewIntel.ownerResponseEvidence.map((item, index) => <p key={index}>• {item}</p>)}</div> : null}
      {visibleReviews.length > 0 ? <div className="space-y-2"><div className="flex items-center justify-between"><span className="font-medium text-[#58524A] dark:text-[#c9d1d9] text-[12px]">Latest reviews</span><span className="text-[11px] text-[#736B60]">Showing {visibleReviews.length} of {reviews.length}</span></div>{visibleReviews.map((review, index) => { const age = formatAge(review.publishedAt, review.collectedAt); const timestamp = relativeDateMs(review.publishedAt); const stale = timestamp != null && Date.now() - timestamp > 365 * 86400000; return <div key={review.reviewId || review.textHash || index} className={`rounded-xl border p-3 text-[12px] ${stale ? 'border-[#E7C98B] bg-[#FFF8E8]/60 dark:bg-[rgba(210,153,34,0.08)]' : 'border-[#E6E0D4] dark:border-[#30363d] bg-[#FAF8F4] dark:bg-[#21262d]'}`}><div className="flex justify-between gap-2 text-[#736B60] dark:text-[#8b949e]"><span>{review.rating != null ? `${review.rating}★` : 'Rating unknown'}</span><span>{review.publishedAt || 'Date unknown'} · {age}{stale ? ' · old' : ''}</span></div><p className="mt-1.5 text-[#58524A] dark:text-[#c9d1d9] leading-relaxed">{review.text}</p>{review.ownerResponse && <p className="mt-1.5 text-[#5C7690] dark:text-[#79c0ff]">Owner replied: {review.ownerResponse}</p>}</div>; })}</div> : <p className="text-[12px] text-[#736B60] dark:text-[#8b949e]">No review text was found.</p>}
    </div>
  );
};
