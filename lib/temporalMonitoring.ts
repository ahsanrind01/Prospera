import { randomUUID } from 'node:crypto';
import { db } from '../server/db/database';
import { inspectWebsite } from '../agents/enrichment';
import { enrichLeadWithApifySocial } from '../agents/socialEnrichment';
import { createHash } from 'node:crypto';
import { LeadRecord, PublicReviewSnippet, ReviewTheme, TemporalSnapshot, TemporalTrigger } from '../src/types';
import { logger } from './logger';
import { analyzeReviewIntelligence, buildDigitalPainOpportunity } from './reviewIntelligence';
import { runGoogleReviewsRefresh } from './apifyClient';
import { classifyLeadDisposition } from './leadDisposition';

export interface TemporalMonitoringResult {
  checked: number;
  skipped: number;
  triggers: TemporalTrigger[];
  errors: string[];
  candidates: Array<{ leadId: string; name: string; status: string; priority: string | null }>;
  reviews: { attempted: number; refreshed: number; newReviews: number; skipped: number };
}

export type TemporalProgress = (message: string, data?: Record<string, unknown>) => void;

function reviewHash(review: Pick<PublicReviewSnippet, 'text' | 'rating' | 'publishedAt'>): string {
  return createHash('sha256').update(`${review.rating || ''}|${review.publishedAt || ''}|${review.text.trim().toLowerCase()}`).digest('hex').slice(0, 32);
}

export function normalizeReview(row: Record<string, unknown>, sourceUrl: string, collectedAt: string): PublicReviewSnippet | null {
  const text = String(row.text || row.textTranslated || row.reviewText || row.comment || '').trim();
  if (!text) return null;
  const ratingValue = Number(row.rating ?? row.stars ?? row.reviewRating);
  const publishedAt = row.publishedAt || row.publishAt || row.published_at || row.date || row.relativeDate;
  const normalized: PublicReviewSnippet = {
    text: text.slice(0, 2000),
    reviewId: String(row.reviewId || row.review_id || row.id || '').trim() || null,
    rating: Number.isFinite(ratingValue) ? ratingValue : undefined,
    publishedAt: publishedAt ? String(publishedAt) : null,
    ownerResponse: row.ownerResponse || row.responseFromOwnerText ? String(row.ownerResponse || row.responseFromOwnerText) : null,
    collectedAt,
    sourceUrl: String(row.placeUrl || row.url || sourceUrl),
    source: 'apify_google_maps',
  };
  normalized.textHash = reviewHash(normalized);
  return normalized;
}

function rowBelongsToLead(row: Record<string, unknown>, lead: LeadRecord): boolean {
  const rowPlaceId = String(row.placeDataId || row.placeId || row.place_id || '').trim();
  if (rowPlaceId && rowPlaceId === String(lead.raw.placeId)) return true;
  const rowUrl = String(row.placeUrl || row.googleMapsUrl || row.url || '').toLowerCase();
  if (rowUrl && lead.raw.googleMapsUrl && rowUrl === lead.raw.googleMapsUrl.toLowerCase()) return true;
  const title = String(row.placeTitle || row.businessName || row.name || '').trim().toLowerCase();
  return Boolean(title && title === lead.raw.name.trim().toLowerCase() && String(row.address || row.placeAddress || '').toLowerCase().includes((lead.raw.city || '').toLowerCase()));
}

function themeCounts(themes: ReviewTheme[] | undefined): Record<string, number> {
  return Object.fromEntries((themes || []).map((theme) => [theme.theme, theme.count]));
}

function websiteFacts(lead: LeadRecord, inspected: Awaited<ReturnType<typeof inspectWebsite>>) {
  const adSignals = (lead.signalHarvest?.signals || []).filter((signal) => ['meta_active_ads', 'meta_sustained_ads', 'boosted_social_posts'].includes(signal.type));
  return {
    website: lead.raw.website || null,
    websiteExistenceStatus: inspected.websiteExistenceStatus,
    hasWebsite: inspected.hasWebsite,
    sslStatus: inspected.sslStatus,
    statusCode: inspected.statusCode || null,
    fetchSucceeded: inspected.fetchSucceeded,
    websiteQuality: lead.enrichment?.websiteQuality || null,
    hiringSignal: inspected.hiringSignal,
    detectedSocials: inspected.detectedSocials,
    reviewCount: lead.raw.userRatingsTotal || null,
    rating: lead.raw.rating || null,
    businessStatus: lead.raw.businessStatus || null,
    address: lead.raw.address || null,
    openingHours: lead.raw.openingHours || null,
    adSignalCount: adSignals.length,
    adSignalTypes: adSignals.map((signal) => signal.type),
  };
}

function detectTriggers(leadId: string, previous: Record<string, unknown> | null, current: Record<string, unknown>, now: string): TemporalTrigger[] {
  if (!previous) return [];
  const triggers: TemporalTrigger[] = [];
  const expiresAt = new Date(Date.now() + 30 * 86400000).toISOString();
  const add = (type: string, before: unknown, after: unknown, confidence: number, evidence: string[]) => triggers.push({ id: `trigger_${randomUUID()}`, leadId, type, previousValue: before, currentValue: after, confidence, detectedAt: now, expiresAt, evidence, status: 'active' });

  if (previous.websiteExistenceStatus === 'exists' && ['inaccessible', 'none'].includes(String(current.websiteExistenceStatus))) {
    add('website_recently_disappeared', previous.websiteExistenceStatus, current.websiteExistenceStatus, 0.9, ['Previous trusted snapshot showed a reachable website', 'Current website monitor could not confirm a reachable website']);
  }
  if (previous.websiteExistenceStatus === 'none' && current.websiteExistenceStatus === 'exists') {
    add('website_recently_launched', previous.websiteExistenceStatus, current.websiteExistenceStatus, 0.84, ['Current website monitor confirms a website where the previous snapshot found none']);
  } else if (previous.websiteExistenceStatus === 'inaccessible' && current.websiteExistenceStatus === 'exists') {
    add('website_recently_reappeared', previous.websiteExistenceStatus, current.websiteExistenceStatus, 0.88, ['Current website monitor confirms a reachable website after a previous failure']);
  }
  if (previous.websiteQuality && current.websiteQuality && previous.websiteQuality !== current.websiteQuality) {
    const downgrade = ['excellent', 'good', 'fair', 'poor', 'none'].indexOf(String(current.websiteQuality)) > ['excellent', 'good', 'fair', 'poor', 'none'].indexOf(String(previous.websiteQuality));
    add(downgrade ? 'website_quality_declined' : 'website_quality_changed', previous.websiteQuality, current.websiteQuality, 0.72, ['Website quality differs from the previous stored snapshot']);
  }
  const beforeReviews = Number(previous.reviewCount || 0);
  const afterReviews = Number(current.reviewCount || 0);
  if (afterReviews > beforeReviews && afterReviews - beforeReviews >= 5) {
    add('review_volume_increased', beforeReviews, afterReviews, 0.8, [`Review count increased by ${afterReviews - beforeReviews} since the previous snapshot`]);
  }
  const beforeRating = Number(previous.rating || 0);
  const afterRating = Number(current.rating || 0);
  if (beforeRating > 0 && afterRating > 0 && beforeRating - afterRating >= 0.2) {
    add('rating_declined', beforeRating, afterRating, 0.84, [`Google rating declined by ${(beforeRating - afterRating).toFixed(1)} stars`]);
  }
  const newReviews = Number(current.newReviewCount || 0);
  const newNegativeReviews = Number(current.newNegativeReviewCount || 0);
  if (newNegativeReviews > 0) add('new_negative_review', Number(previous.newNegativeReviewCount || 0), newNegativeReviews, 0.76, [`${newNegativeReviews} newly collected review${newNegativeReviews === 1 ? '' : 's'} contained negative sentiment or complaint language`]);
  const beforeThemes = (previous.reviewThemeCounts || {}) as Record<string, number>;
  const afterThemes = (current.reviewThemeCounts || {}) as Record<string, number>;
  Object.entries(afterThemes).forEach(([theme, count]) => {
    const increase = Number(count || 0) - Number(beforeThemes[theme] || 0);
    if (!beforeThemes[theme] && Number(count) >= 2) add('new_review_complaint_theme', 0, count, 0.78, [`The ${theme.replace(/_/g, ' ')} complaint theme now appears in ${count} analyzed reviews`]);
    else if (increase >= 2) add('review_complaint_theme_increased', beforeThemes[theme] || 0, count, 0.74, [`The ${theme.replace(/_/g, ' ')} complaint theme increased by ${increase} analyzed reviews`]);
  });
  if (newReviews > 0 && !newNegativeReviews) {
    add('new_reviews_observed', Number(previous.newReviewCount || 0), newReviews, 0.7, [`${newReviews} new Google review${newReviews === 1 ? '' : 's'} collected since the previous refresh`]);
  }
  if (previous.hiringSignal === false && current.hiringSignal === true) {
    add('new_hiring_signal', false, true, 0.82, ['Hiring or careers language is newly detected on the website']);
  }
  const beforeAds = Number(previous.adSignalCount || 0);
  const afterAds = Number(current.adSignalCount || 0);
  if (beforeAds === 0 && afterAds > 0) add('ads_appeared', beforeAds, afterAds, 0.82, ['Advertising evidence appeared after the previous snapshot']);
  else if (afterAds > beforeAds) add('ad_activity_increased', beforeAds, afterAds, 0.78, ['Advertising evidence increased since the previous snapshot']);
  if (previous.businessStatus && current.businessStatus && previous.businessStatus !== current.businessStatus) {
    add('business_status_changed', previous.businessStatus, current.businessStatus, 0.95, ['Operating status changed between persisted snapshots']);
  }
  if (previous.address && current.address && previous.address !== current.address) {
    add('address_changed', previous.address, current.address, 0.8, ['Business address changed between persisted snapshots']);
  }
  if (JSON.stringify(previous.openingHours || null) !== JSON.stringify(current.openingHours || null)) {
    add('hours_changed', previous.openingHours || null, current.openingHours || null, 0.72, ['Published opening hours changed between persisted snapshots']);
  }
  return triggers;
}

export async function runTemporalMonitoring(limit = 25, onProgress?: TemporalProgress): Promise<TemporalMonitoringResult> {
  const leads = await db.listLeadsDueForTemporalMonitoring(limit);
  const result: TemporalMonitoringResult = {
    checked: 0,
    skipped: 0,
    triggers: [],
    errors: [],
    candidates: leads.map((lead) => ({ leadId: lead.id, name: lead.raw.name, status: lead.status, priority: lead.priority || null })),
    reviews: { attempted: leads.length, refreshed: 0, newReviews: 0, skipped: 0 },
  };
  const reviewUrls = leads.map((lead) => lead.raw.googleMapsUrl).filter((url): url is string => Boolean(url));
  const reviewRowsByLead = new Map<string, Record<string, unknown>[]>();
  let reviewRefreshRunId: string | null = null;
  let reviewRefreshError: string | null = null;
  if (reviewUrls.length > 0) {
    try {
      onProgress?.(`Starting Google review refresh for ${reviewUrls.length} P1/P2 lead(s).`, { provider: 'apify_google_reviews', priorities: ['P1', 'P2'] });
      const refreshed = await runGoogleReviewsRefresh(reviewUrls, onProgress);
      reviewRefreshRunId = refreshed.provenance.runId;
      result.reviews.refreshed = leads.length;
      for (const lead of leads) reviewRowsByLead.set(lead.id, refreshed.results.filter((row) => rowBelongsToLead(row, lead)));
      onProgress?.(`Google review refresh completed with ${refreshed.results.length} review row(s).`, { provider: 'apify_google_reviews', runId: reviewRefreshRunId, rows: refreshed.results.length });
    } catch (error: any) {
      result.reviews.skipped = leads.length;
      const message = error?.message || String(error);
      reviewRefreshError = message;
      result.errors.push(`Google review refresh: ${message}`);
      onProgress?.(`Google review refresh could not be completed: ${message}`, { provider: 'apify_google_reviews', status: 'failed' });
      logger.warn({ err: message }, '[TemporalMonitoring] Google review refresh failed; continuing with website checks');
    }
  }
  for (const lead of leads) {
    try {
      const previous = await db.getLatestTemporalSnapshot(lead.id);
      const priorReviewCounts = await db.getTemporalReviewCounts(lead.id);
      const inspected = await inspectWebsite(lead.raw.website);
      let monitoredLead = lead.raw;
      const checkedAt = new Date().toISOString();
      const priorReviews = lead.raw.publicReviewSnippets || [];
      const fetchedReviews = (reviewRowsByLead.get(lead.id) || []).map((row) => normalizeReview(row, lead.raw.googleMapsUrl || '', checkedAt)).filter((review): review is PublicReviewSnippet => Boolean(review));
      const mergedReviews = Array.from(new Map([...priorReviews, ...fetchedReviews].map((review) => [review.reviewId || review.textHash || reviewHash(review), review])).values()).slice(-100);
      const priorKeys = new Set(priorReviews.map((review) => review.reviewId || review.textHash || reviewHash(review)));
      const newReviews = fetchedReviews.filter((review) => !priorKeys.has(review.reviewId || review.textHash || reviewHash(review)));
      const negativeReviews = newReviews.filter((review) => Number(review.rating || 5) <= 3 || /can't|cannot|couldn't|never|no answer|slow|wait|late|broken|outdated|hard to|difficult|rude|ignored|not working|overpriced|expensive/i.test(review.text));
      const reviewIntelligence = analyzeReviewIntelligence({ ...lead.raw, publicReviewSnippets: mergedReviews }, mergedReviews, checkedAt);
      const reviewState = {
        status: reviewRefreshError ? 'failed' as const : 'active' as const,
        priority: lead.priority || null,
        provider: 'apify' as const,
        lastCheckedAt: reviewRefreshError ? null : checkedAt,
        nextCheckAt: reviewRefreshError ? null : new Date(Date.now() + (lead.priority === 'P1' ? 7 : 30) * 86400000).toISOString(),
        lastRunId: reviewRefreshRunId,
        reviewsAnalyzed: reviewIntelligence?.analyzedReviewCount || 0,
        newReviews: newReviews.length,
        rating: lead.raw.rating || null,
        reviewCount: lead.raw.userRatingsTotal || null,
        temporalReviewCounts: [...priorReviewCounts, reviewIntelligence?.reviewCount || lead.raw.userRatingsTotal || 0].slice(-12),
        latestReviewAt: mergedReviews.map((review) => review.publishedAt).filter(Boolean).sort().slice(-1)[0] || null,
        complaintThemes: reviewIntelligence?.themes || [],
        error: reviewRefreshError,
      };
      monitoredLead = { ...lead.raw, publicReviewSnippets: mergedReviews, reviewMonitoring: reviewState };
      const refreshedEnrichment = reviewIntelligence && lead.enrichment ? { ...lead.enrichment, reviewIntelligence, digitalPainOpportunity: buildDigitalPainOpportunity(reviewIntelligence, lead.enrichment.websiteAudit, lead.enrichment.conversionOpportunities || [], checkedAt) } : lead.enrichment;
      await db.updateLead(lead.id, { raw: monitoredLead, enrichment: refreshedEnrichment });
      result.reviews.newReviews += newReviews.length;
      const highPriority = lead.priority === 'P1' || (lead.finalScore || 0) >= 80;
      if (highPriority && (lead.raw.socialProfile || lead.raw.socialDiscovery?.instagramHandle)) {
        monitoredLead = await enrichLeadWithApifySocial({ ...lead.raw, prequalificationScore: Math.max(lead.raw.prequalificationScore || 0, lead.finalScore || 0) }, { allowApifyForHighPriority: true, priority: lead.priority === 'P1' || (lead.finalScore || 0) >= 80 ? 'P1' : 'P2' });
      }
      const facts = { ...websiteFacts({ ...lead, raw: monitoredLead }, inspected), socialLastPostDate: monitoredLead.socialProfile?.lastPostDate || null, socialDataSource: monitoredLead.socialProfile?.dataSource || null, reviewCheckedAt: checkedAt, newReviewCount: newReviews.length, newNegativeReviewCount: negativeReviews.length, reviewThemeCounts: themeCounts(reviewIntelligence?.themes), reviewIds: mergedReviews.map((review) => review.reviewId || review.textHash || reviewHash(review)) };
      const snapshot: TemporalSnapshot = { id: `snapshot_${randomUUID()}`, leadId: lead.id, capturedAt: new Date().toISOString(), source: 'combined_monitor', facts };
      await db.saveTemporalSnapshot(snapshot);
      const triggers = detectTriggers(lead.id, (previous?.facts as Record<string, unknown>) || null, facts, snapshot.capturedAt);
      for (const trigger of triggers) {
        await db.createTemporalTrigger(trigger);
        result.triggers.push(trigger);
      }
      if (triggers.length > 0) {
        const disposition = classifyLeadDisposition({ raw: monitoredLead, enrichment: refreshedEnrichment, harvest: lead.signalHarvest });
        await db.updateLead(lead.id, {
          disposition: disposition.disposition === 'nurture' ? 'warm' : disposition.disposition,
          contactabilityGrade: disposition.contactabilityGrade,
          contactRoutes: disposition.routes,
          currentTrigger: triggers.map((trigger) => trigger.type).join(', '),
          nextReviewAt: null,
        });
      }
      result.checked++;
      onProgress?.(`Review and website monitoring completed for "${lead.raw.name}"${newReviews.length ? `: ${newReviews.length} new review${newReviews.length === 1 ? '' : 's'}` : ''}.`, { provider: 'apify_google_reviews', leadId: lead.id, newReviews: newReviews.length, complaintThemes: reviewIntelligence?.themes.map((theme) => theme.theme) || [] });
    } catch (error: any) {
      result.errors.push(`${lead.id}: ${error.message || String(error)}`);
      logger.warn({ leadId: lead.id, err: error.message }, '[TemporalMonitoring] Lead check failed; continuing');
    }
  }
  result.skipped = Math.max(0, leads.length - result.checked);
  return result;
}
