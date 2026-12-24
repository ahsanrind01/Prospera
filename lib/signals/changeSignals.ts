import { randomUUID } from 'node:crypto';
import type { EnrichmentOutput, HarvestedSignal, PublicReviewSnippet, RawLeadData, TemporalTrigger } from '../../src/types';
import { signalLabel, type ChangeSignalType } from './signalList';

/**
 * What changed about a business since the last check. A change is a reason to
 * write now, and it loses its value over 45 days.
 */
const COUNTS_FOR_DAYS = 45;
const DAY = 86_400_000;

/** What one check found out about a business. */
export interface CheckedFacts {
  raw: RawLeadData;
  enrichment: EnrichmentOutput;
}

/** The complaints that mean lost customers. Trouble with a price or a wait is no reason to write. */
const LOST_INQUIRY_THEMES = ['customer_reported_unreachable', 'booking_friction'];

const bookingTool = (site: EnrichmentOutput) => site.bookingProvider || site.siteTools?.find((tool) => tool.kind === 'booking')?.name || null;
const advertises = (site: EnrichmentOutput) => Object.values(site.adTags || {}).some(Boolean);
const words = (review: PublicReviewSnippet) => `"${review.text.replace(/\s+/g, ' ').trim().slice(0, 160)}"`;

/**
 * Compares two checks. A fact counts only when it was known both times, so a
 * page that did not load once is never reported as a change.
 */
export function findChanges(leadId: string, before: CheckedFacts & { checkedAt: string }, after: CheckedFacts, now = new Date()): TemporalTrigger[] {
  const changes: TemporalTrigger[] = [];
  const add = (type: ChangeSignalType, previousValue: unknown, currentValue: unknown, evidence: string[] = []) => changes.push({
    id: `trigger_${randomUUID()}`, leadId, type, previousValue, currentValue, confidence: 0.9, evidence, status: 'active',
    detectedAt: now.toISOString(), expiresAt: new Date(now.getTime() + COUNTS_FOR_DAYS * DAY).toISOString(),
  });

  // The website.
  const was = before.enrichment;
  const is = after.enrichment;
  const opened = was.websiteExistenceStatus === 'exists';
  const opens = is.websiteExistenceStatus === 'exists';
  if (opened && is.unreadReason === 'gone') add('website_recently_disappeared', before.raw.website, null);
  if (was.hasWebsite === false && opens) add('website_recently_launched', null, after.raw.website);
  if (opened && opens) {
    const paths = [['bookingStatus', 'booking_path_became_broken'], ['formStatus', 'inquiry_form_became_broken']] as const;
    for (const [path, type] of paths) {
      if (was.inquiryPathAudit?.[path] === 'working' && is.inquiryPathAudit?.[path] === 'broken') add(type, 'working', 'broken', is.inquiryPathAudit.failureReasons.slice(0, 2));
    }
    if (bookingTool(was) && !bookingTool(is) && is.bookingDetectionStatus === 'not_detected') add('booking_system_removed', bookingTool(was), null);
    if (was.adTags && !advertises(was) && advertises(is)) add('ads_appeared', false, true);
    if (was.hiringSignal === false && is.hiringSignal) add('new_hiring_signal', false, true);
  }

  // Google's own figures.
  const [oldRating, rating] = [before.raw.rating || 0, after.raw.rating || 0];
  if (rating > 0 && oldRating - rating >= 0.19) add('rating_declined', oldRating, rating);
  const [oldCount, count] = [before.raw.userRatingsTotal || 0, after.raw.userRatingsTotal || 0];
  if (oldCount > 0 && count - oldCount >= 5) add('review_volume_increased', oldCount, count);
  if (before.raw.businessStatus && after.raw.businessStatus && before.raw.businessStatus !== after.raw.businessStatus) {
    add('business_status_changed', before.raw.businessStatus, after.raw.businessStatus);
  }

  // What customers wrote since then. The date of the review decides: a second look can also bring up old reviews.
  const isNew = (date?: string | null) => Date.parse(date || '') > Date.parse(before.checkedAt);
  const bad = (after.raw.publicReviewSnippets || []).filter((review) => isNew(review.publishedAt) && (review.rating ?? 5) <= 3);
  if (bad.length) add('new_negative_review', 0, bad.length, bad.slice(0, 2).map(words));
  for (const { theme, count: total, quotes = [] } of is.reviewIntelligence?.themes || []) {
    const fresh = quotes.filter((quote) => isNew(quote.publishedAt));
    if (!fresh.length || !LOST_INQUIRY_THEMES.includes(theme)) continue;
    add(total > fresh.length ? 'review_complaint_theme_increased' : 'new_review_complaint_theme',
      { theme, count: total - fresh.length }, { theme, count: total, quotes: fresh.map((quote) => quote.quotedText) });
  }
  return changes;
}

export function calculateTriggerFreshness(detectedAt: string): number {
  const parsed = Date.parse(detectedAt);
  if (Number.isNaN(parsed)) return 1.0;
  const freshness = 1 - Math.max(0, Date.now() - parsed) / DAY / COUNTS_FOR_DAYS;
  // Freshness floor of 0.2, max 1.0
  return Number(Math.max(0.2, Math.min(1.0, freshness)).toFixed(4));
}

export function isTriggerActiveAndUnexpired(trigger: TemporalTrigger): boolean {
  if (trigger.status !== 'active') return false;
  if (trigger.expiresAt) {
    const expiresParsed = Date.parse(trigger.expiresAt);
    if (!Number.isNaN(expiresParsed) && Date.now() > expiresParsed) {
      return false;
    }
  }
  return true;
}

interface Change {
  weight: number;
  /** The change in words. Without it, the name of the signal says enough. */
  tell?: (before: any, after: any) => string;
}
const complaint = (_: unknown, after: any) => {
  const quote = after?.quotes?.[0];
  const what = after?.theme === 'booking_friction' ? 'booking is hard' : 'nobody answers';
  return `A new review says that ${what}${quote ? `: "${String(quote).slice(0, 160)}"` : '.'}`;
};

/** How much a change matters as a reason to write now. A change that is not listed says little about lost inquiries. */
const CHANGES: Record<string, Change> = {
  website_recently_disappeared: { weight: 45, tell: () => 'The website worked at the last check and does not open now.' },
  new_review_complaint_theme: { weight: 45, tell: complaint },
  review_complaint_theme_increased: { weight: 40, tell: complaint },
  new_negative_review: { weight: 40, tell: (_, after) => `${after} new bad ${Number(after) === 1 ? 'review' : 'reviews'} since the last check.` },
  rating_declined: { weight: 35, tell: (before, after) => `The Google rating fell from ${before} to ${after}.` },
  booking_system_removed: { weight: 35 },
  booking_path_became_broken: { weight: 35, tell: () => 'The booking link worked at the last check and fails now.' },
  inquiry_form_became_broken: { weight: 35, tell: () => 'The contact page worked at the last check and fails now.' },
  ads_appeared: { weight: 30 },
  review_volume_increased: { weight: 30, tell: (before, after) => `Google reviews rose from ${before} to ${after}.` },
  new_hiring_signal: { weight: 20 },
  website_recently_launched: { weight: 20 },
};

/** Turns the active changes of a lead into signals, one for each. The score applies their age, so the weight here is the full weight. */
export function triggersToSignals(triggers: TemporalTrigger[] = []): HarvestedSignal[] {
  const unique = new Map(triggers.filter((trigger) => trigger?.id && isTriggerActiveAndUnexpired(trigger)).map((trigger) => [trigger.id, trigger]));
  return [...unique.values()].map((trigger) => {
    const { type, previousValue, currentValue } = trigger;
    const change: Change = CHANGES[type] || { weight: 10 };
    const freshness = calculateTriggerFreshness(trigger.detectedAt);
    return {
      kind: 'change',
      type,
      strength: freshness >= 0.7 ? 'strong' : freshness >= 0.4 ? 'medium' : 'weak',
      weight: change.weight,
      detail: change.tell?.(previousValue, currentValue) || `${signalLabel(type) || type.replace(/_/g, ' ')}.`,
      value: { triggerId: trigger.id, previousValue, currentValue, evidence: trigger.evidence },
      triggerId: trigger.id,
      previousValue,
      currentValue,
      expiresAt: trigger.expiresAt,
      freshness,
      source: 'temporal_change',
      sourceUrl: null,
      observedAt: trigger.detectedAt || new Date().toISOString(),
      corroborated: trigger.confidence >= 0.8,
    };
  });
}
