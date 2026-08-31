import { randomUUID } from 'node:crypto';
import { db } from '../../../server/db/database';
import { inspectWebsite } from '../../enrichment';
import { enrichLeadWithApifySocial } from '../../socialEnrichment';
import { createHash } from 'node:crypto';
import { LeadRecord, PublicReviewSnippet, ReviewTheme, TemporalSnapshot, TemporalTrigger } from '../../../src/types';
import { logger } from '../../../lib/core/logger';
import { analyzeReviewIntelligence, buildDigitalPainOpportunity } from '../../../server/services/reviews/reviewIntelligence';
import { runGoogleReviewsRefresh } from '../../../lib/budget/apifyClient';
import { classifyLeadDisposition } from '../../scoring/lib/leadDisposition';
import { evaluateNurtureReEntry, triggersToSignals } from '../../../lib/signals/changeSignals';
import { evaluateFourDimensionRouting } from '../../../lib/leadEngine/fourDimensionRouter';
import { decideReviewAcquisition, reviewCacheExpiry } from '../../../lib/reviews/reviewAcquisitionPolicy';
import { lookupAdsForBusiness } from '../../../lib/signals/metaAdLibrary';
import { runDraftingAgent } from '../../drafting';
import { canTransitionLead } from '../../../lib/leadEngine/leadStateMachine';
import { auditInquiryPaths } from './inquiryPathAudit';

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

function reviewTimestampMs(value?: string | null): number | null {
  if (!value) return null;
  const normalized = value.trim().replace(/^(edited|updated)\s+/i, '');
  const absolute = Date.parse(normalized);
  if (Number.isFinite(absolute)) return absolute;
  const relative = normalized.toLowerCase().match(/^(\d+|a|an)\s+(year|month|week|day|hour)s?\s+ago$/);
  if (!relative) return null;
  const amount = relative[1] === 'a' || relative[1] === 'an' ? 1 : Number(relative[1]);
  const days: Record<string, number> = { year: 365, month: 30, week: 7, day: 1, hour: 1 / 24 };
  return Date.now() - amount * days[relative[2]] * 86400000;
}

function newestReviewsFirst(reviews: PublicReviewSnippet[]): PublicReviewSnippet[] {
  return [...reviews].sort((a, b) => (reviewTimestampMs(b.publishedAt) ?? 0) - (reviewTimestampMs(a.publishedAt) ?? 0));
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

function themeEvidence(themes: ReviewTheme[] | undefined): Record<string, string[]> {
  return Object.fromEntries((themes || []).map((theme) => [
    theme.theme,
    [...(theme.quotes || []).map((quote) => quote.quotedText), ...(theme.examples || [])].filter(Boolean).slice(0, 3),
  ]));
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
    inquiryOverallStatus: lead.enrichment?.inquiryPathAudit?.overallStatus || null,
    inquiryBookingStatus: lead.enrichment?.inquiryPathAudit?.bookingStatus || null,
    inquiryFormStatus: lead.enrichment?.inquiryPathAudit?.formStatus || null,
    inquiryQuoteStatus: lead.enrichment?.inquiryPathAudit?.quoteStatus || null,
    inquiryMobileStatus: lead.enrichment?.inquiryPathAudit?.mobileStatus || null,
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
    const quotes = ((current.reviewThemeEvidence || {}) as Record<string, string[]>)[theme] || [];
    if (!beforeThemes[theme] && Number(count) >= 2) add('new_review_complaint_theme', { theme, count: 0 }, { theme, count, quotes }, 0.78, [`The ${theme.replace(/_/g, ' ')} complaint theme now appears in ${count} analyzed reviews`, ...quotes.map((quote) => `Customer review evidence: "${quote}"`)]);
    else if (increase >= 2) add('review_complaint_theme_increased', { theme, count: beforeThemes[theme] || 0 }, { theme, count, quotes }, 0.74, [`The ${theme.replace(/_/g, ' ')} complaint theme increased by ${increase} analyzed reviews`, ...quotes.map((quote) => `Customer review evidence: "${quote}"`)]);
  });
  if (newReviews > 0 && !newNegativeReviews) {
    add('new_reviews_observed', Number(previous.newReviewCount || 0), newReviews, 0.7, [`${newReviews} new Google review${newReviews === 1 ? '' : 's'} collected since the previous refresh`]);
  }
  if (previous.hiringSignal === false && current.hiringSignal === true) {
    add('new_hiring_signal', false, true, 0.82, ['Hiring or careers language is newly detected on the website']);
  }
  const pathChange = (field: string, brokenType: string, recoveredType: string, label: string) => {
    const before = String(previous[field] || 'missing');
    const after = String(current[field] || 'missing');
    if (before !== after && after === 'broken') add(brokenType, before, after, 0.9, [`${label} changed from ${before} to broken.`, 'The current audit observed an HTTP or reachability failure.']);
    else if (before === 'broken' && after === 'working') add(recoveredType, before, after, 0.88, [`${label} recovered from broken to working.`, 'The current audit reached the inquiry path successfully.']);
  };
  pathChange('inquiryBookingStatus', 'booking_path_became_broken', 'booking_path_recovered', 'Booking path');
  pathChange('inquiryFormStatus', 'inquiry_form_became_broken', 'inquiry_form_recovered', 'Inquiry form');
  if (previous.inquiryMobileStatus === 'usable' && current.inquiryMobileStatus === 'degraded') {
    add('inquiry_path_mobile_degraded', previous.inquiryMobileStatus, current.inquiryMobileStatus, 0.82, ['The inquiry path changed from mobile-usable to degraded mobile behavior.']);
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
  await db.expireTemporalTriggers();
  const leads = await db.listLeadsDueForTemporalMonitoring(limit);
  const result: TemporalMonitoringResult = {
    checked: 0,
    skipped: 0,
    triggers: [],
    errors: [],
    candidates: leads.map((lead) => ({ leadId: lead.id, name: lead.raw.name, status: lead.status, priority: lead.priority || null })),
    reviews: { attempted: leads.length, refreshed: 0, newReviews: 0, skipped: 0 },
  };
  const reviewCacheByLead = new Map<string, Awaited<ReturnType<typeof db.getReviewCache>>>();
  for (const lead of leads) {
    if (lead.raw.googleMapsUrl) reviewCacheByLead.set(lead.id, await db.getReviewCache(lead.placeId || lead.raw.googleMapsUrl));
  }
  // Cheap pass first: website inspection is local and decides whether a paid
  // review corpus refresh is justified for non-imminent leads.
  const cheapWebsiteByLead = new Map<string, Awaited<ReturnType<typeof inspectWebsite>>>();
  for (const lead of leads) {
    const inspected = await inspectWebsite(lead.raw.website);
    inspected.inquiryPathAudit = await auditInquiryPaths(lead.raw.website || '', inspected, {
      phone: lead.raw.phone,
      phoneValid: lead.raw.contactVerification?.phoneValid,
      whatsappVerified: lead.raw.contactVerification?.whatsapp === 'provider_verified' || lead.raw.contactVerification?.whatsapp === 'operator_verified',
    });
    cheapWebsiteByLead.set(lead.id, inspected);
  }
  const refreshLeads = leads.filter((lead) => {
    const decision = decideReviewAcquisition(lead, reviewCacheByLead.get(lead.id) || null);
    const cheap = cheapWebsiteByLead.get(lead.id);
    const cheapFlag = Boolean(cheap && (cheap.websiteExistenceStatus === 'inaccessible' || cheap.websiteExistenceStatus === 'none' || (cheap.statusCode || 0) >= 500));
    const queuedWithinSevenDays = Boolean(lead.nextReviewAt && Date.parse(lead.nextReviewAt) - Date.now() <= 7 * 86400000);
    return decision.tier === 'deep' || (decision.tier === 'sample' && (cheapFlag || queuedWithinSevenDays || lead.status === 'awaiting_approval'));
  });
  const reviewUrls = refreshLeads.map((lead) => lead.raw.googleMapsUrl).filter((url): url is string => Boolean(url));
  const reviewRowsByLead = new Map<string, Record<string, unknown>[]>();
  const adLookupsByLead = new Map<string, Awaited<ReturnType<typeof lookupAdsForBusiness>>>();
  let reviewRefreshRunId: string | null = null;
  let reviewRefreshError: string | null = null;
  for (const lead of leads) {
    const cache = reviewCacheByLead.get(lead.id);
    if (cache?.reviews?.length) reviewRowsByLead.set(lead.id, cache.reviews as unknown as Record<string, unknown>[]);
  }
  if (reviewUrls.length > 0) {
    try {
      onProgress?.(`Starting bounded Google review refresh for ${reviewUrls.length} actionable lead(s).`, { provider: 'apify_google_reviews', priorities: ['P1', 'P2', 'awaiting_approval'] });
      const hasDeepCandidate = refreshLeads.some((candidate) => decideReviewAcquisition(candidate, reviewCacheByLead.get(candidate.id) || null).tier === 'deep');
      const configuredMax = Math.max(1, Math.min(50, Number(process.env.APIFY_REVIEW_REFRESH_MAX_REVIEWS || 25)));
      const maxReviews = hasDeepCandidate ? Math.max(configuredMax, 30) : Math.min(25, configuredMax);
      const refreshed = await runGoogleReviewsRefresh(reviewUrls, onProgress, { maxReviews, purpose: 'temporal_monitor' });
      reviewRefreshRunId = refreshed.provenance.runId;
      result.reviews.refreshed = refreshLeads.length;
      for (const lead of refreshLeads) {
        const existing = reviewRowsByLead.get(lead.id) || [];
        reviewRowsByLead.set(lead.id, [...existing, ...refreshed.results.filter((row) => rowBelongsToLead(row, lead))]);
      }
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
  // Ads are an expensive pass. Keep them for actionable leads or leads with a
  // fresh pain/change hint; Nurture leads receive the cheap website/metadata
  // pass first and only spend budget after that evidence justifies it.
  // are based on fresh observations. The lookup has its own cache, shortlist,
  // country safety, and budget circuit breakers.
  for (const lead of leads.filter((candidate) => {
    const hinted = (candidate.signalHarvest?.signals || []).some((signal) => signal.kind === 'change' || signal.kind === 'pain');
    return candidate.priority === 'P1' || candidate.priority === 'P2' || candidate.status === 'awaiting_approval' || hinted;
  })) {
    try {
      const adLookup = await lookupAdsForBusiness({
        businessName: lead.raw.name,
        city: lead.raw.city || lead.raw.searchCityContext || '',
        country: lead.raw.country || '',
        facebookPageUrl: lead.raw.socialDiscovery?.facebookPageUrl || null,
        facebookPageId: (lead.raw.socialDiscovery as any)?.facebookPageId || null,
        websiteHost: lead.raw.website || null,
        leadId: lead.id,
        leadPriority: lead.priority,
        reviewsCount: lead.raw.userRatingsTotal,
        rating: lead.raw.rating,
        hasWebsite: Boolean(lead.raw.website),
        socialPresence: Boolean(lead.raw.socialDiscovery?.instagramHandle || lead.raw.socialDiscovery?.facebookHandle || lead.raw.socialProfile),
      });
      adLookupsByLead.set(lead.id, adLookup);
    } catch (error: any) {
      logger.warn({ leadId: lead.id, err: error?.message || String(error) }, '[TemporalMonitoring] Ad refresh failed; retaining prior ad evidence');
    }
  }
  for (const lead of leads) {
    try {
      const identity = lead.placeId ? await db.getLeadIdentityByPlaceId(lead.placeId) : null;
      const identityId = identity?.id || null;
      const previous = await db.getLatestTemporalSnapshot(lead.id, identityId || undefined);
      const priorReviewCounts = await db.getTemporalReviewCounts(lead.id, 12, identityId || undefined);
      const inspected = cheapWebsiteByLead.get(lead.id) || await inspectWebsite(lead.raw.website);
      let monitoredLead = lead.raw;
      const checkedAt = new Date().toISOString();
      const adLookup = adLookupsByLead.get(lead.id);
      if (adLookup) {
        monitoredLead = {
          ...monitoredLead,
          adMonitoring: {
            status: adLookup.skipReason ? (adLookup.skipReason === 'provider_failure' ? 'failed' : 'skipped') : (adLookup.matched ? 'active' : 'no_active_ads'),
            matched: adLookup.matched,
            matchConfidence: adLookup.matchConfidence,
            activeAdCount: adLookup.activeAdCount,
            earliestActiveStart: adLookup.earliestActiveStart,
            sustainedDays: adLookup.sustainedDays,
            landingUrls: adLookup.landingUrls,
            adTexts: adLookup.adTexts,
            snapshotUrls: adLookup.snapshotUrls,
            source: adLookup.source,
            observedAt: adLookup.observedAt,
            countryQueried: adLookup.provenance?.country || null,
            skipReason: adLookup.skipReason || null,
            nextReviewAt: adLookup.nextReviewAt || null,
            bucketUsed: adLookup.bucketUsed || null,
            actualCostUsd: adLookup.actualCostUsd || null,
            providerRunId: adLookup.provenance?.runId || null,
            actorId: adLookup.provenance?.actorId || null,
          },
        };
      }
      const priorReviews = lead.raw.publicReviewSnippets || [];
      const fetchedReviews = (reviewRowsByLead.get(lead.id) || []).map((row) => normalizeReview(row, lead.raw.googleMapsUrl || '', checkedAt)).filter((review): review is PublicReviewSnippet => Boolean(review));
      const mergedReviews = newestReviewsFirst(Array.from(new Map([...priorReviews, ...fetchedReviews].map((review) => [review.reviewId || review.textHash || reviewHash(review), review])).values())).slice(0, 100);
      const priorKeys = new Set(priorReviews.map((review) => review.reviewId || review.textHash || reviewHash(review)));
      const newReviews = fetchedReviews.filter((review) => !priorKeys.has(review.reviewId || review.textHash || reviewHash(review)));
      const negativeReviews = newReviews.filter((review) => Number(review.rating || 5) <= 3 || /can't|cannot|couldn't|never|no answer|slow|wait|late|broken|outdated|hard to|difficult|rude|ignored|not working|overpriced|expensive/i.test(review.text));
      const reviewIntelligence = analyzeReviewIntelligence({ ...lead.raw, publicReviewSnippets: mergedReviews }, mergedReviews, checkedAt);
      const refreshedByApify = refreshLeads.some((candidate) => candidate.id === lead.id);
      const cache = reviewCacheByLead.get(lead.id);
      if (refreshedByApify && !reviewRefreshError && lead.raw.googleMapsUrl) {
        await db.upsertReviewCache({
          cacheKey: lead.placeId || lead.raw.googleMapsUrl,
          placeId: lead.placeId,
          placeUrl: lead.raw.googleMapsUrl,
          reviews: mergedReviews,
          rating: lead.raw.rating,
          reviewCount: lead.raw.userRatingsTotal,
          latestReviewAt: newestReviewsFirst(mergedReviews)[0]?.publishedAt || null,
          fetchedAt: checkedAt,
          expiresAt: reviewCacheExpiry(lead.priority),
          lastRunId: reviewRefreshRunId,
          provider: 'apify_google_maps',
        });
      }
      const reviewState = {
        status: (refreshedByApify && reviewRefreshError ? 'failed' : 'active') as 'failed' | 'active',
        acquisitionTier: (refreshedByApify ? (decideReviewAcquisition(lead, cache || null).tier === 'deep' ? 'deep' : 'sample') : (cache ? 'cached' : 'metadata')) as 'metadata' | 'sample' | 'deep' | 'cached',
        priority: lead.priority || null,
        provider: 'apify' as const,
        lastCheckedAt: refreshedByApify && reviewRefreshError ? null : (cache?.fetchedAt || checkedAt),
        nextCheckAt: refreshedByApify && reviewRefreshError ? null : (cache?.expiresAt || reviewCacheExpiry(lead.priority)),
        lastRunId: reviewRefreshRunId || cache?.lastRunId || null,
        reviewsAnalyzed: reviewIntelligence?.analyzedReviewCount || 0,
        newReviews: newReviews.length,
        rating: lead.raw.rating || null,
        reviewCount: lead.raw.userRatingsTotal || null,
        temporalReviewCounts: [...priorReviewCounts, reviewIntelligence?.reviewCount || lead.raw.userRatingsTotal || 0].slice(-12),
        latestReviewAt: newestReviewsFirst(mergedReviews)[0]?.publishedAt || null,
        complaintThemes: reviewIntelligence?.themes || [],
        error: refreshedByApify ? reviewRefreshError : null,
      };
      monitoredLead = { ...lead.raw, publicReviewSnippets: mergedReviews, reviewMonitoring: reviewState };
      const refreshedEnrichment = {
        ...(lead.enrichment || {}),
        inquiryPathAudit: inspected.inquiryPathAudit || lead.enrichment?.inquiryPathAudit,
        ...(reviewIntelligence && lead.enrichment ? { reviewIntelligence, digitalPainOpportunity: buildDigitalPainOpportunity(reviewIntelligence, lead.enrichment.websiteAudit, lead.enrichment.conversionOpportunities || [], checkedAt) } : {}),
      } as any;
      await db.updateLead(lead.id, { enrichment: refreshedEnrichment });
      await db.updateLead(lead.id, { raw: monitoredLead, enrichment: refreshedEnrichment });
      result.reviews.newReviews += newReviews.length;
      const highPriority = lead.priority === 'P1' || (lead.finalScore || 0) >= 80;
      if (highPriority && (lead.raw.socialProfile || lead.raw.socialDiscovery?.instagramHandle)) {
        monitoredLead = await enrichLeadWithApifySocial({ ...lead.raw, prequalificationScore: Math.max(lead.raw.prequalificationScore || 0, lead.finalScore || 0) }, { allowApifyForHighPriority: true, priority: lead.priority === 'P1' || (lead.finalScore || 0) >= 80 ? 'P1' : 'P2' });
      }
      const facts = { ...websiteFacts({ ...lead, raw: monitoredLead, enrichment: refreshedEnrichment }, inspected), socialLastPostDate: monitoredLead.socialProfile?.lastPostDate || null, socialDataSource: monitoredLead.socialProfile?.dataSource || null, reviewCheckedAt: checkedAt, newReviewCount: newReviews.length, newNegativeReviewCount: negativeReviews.length, reviewThemeCounts: themeCounts(reviewIntelligence?.themes), reviewThemeEvidence: themeEvidence(reviewIntelligence?.themes), reviewIds: mergedReviews.map((review) => review.reviewId || review.textHash || reviewHash(review)), adSignalCount: monitoredLead.adMonitoring?.activeAdCount || 0, adSignalTypes: monitoredLead.adMonitoring?.matched ? ['meta_active_ads'] : [] };
      const snapshot: TemporalSnapshot = { id: `snapshot_${randomUUID()}`, leadId: lead.id, identityId, capturedAt: new Date().toISOString(), source: 'combined_monitor', facts };
      await db.saveTemporalSnapshot(snapshot);
      const rawTriggers = detectTriggers(lead.id, (previous?.facts as Record<string, unknown>) || null, facts, snapshot.capturedAt);
      const triggers = rawTriggers.map((t) => ({ ...t, identityId }));
      for (const trigger of triggers) {
        await db.createTemporalTrigger(trigger);
        result.triggers.push(trigger);
      }
      {
        const persistedTriggers = await db.listTemporalTriggers(undefined, identityId || undefined);
        const activeTriggers = persistedTriggers.filter((trigger) => trigger.leadId === lead.id || (identityId && trigger.identityId === identityId));
        const changeSignals = triggersToSignals(activeTriggers);
        const existingSignals = lead.signalHarvest?.signals || [];
        const nonChangeSignals = existingSignals.filter((signal) => signal.kind !== 'change');
        const mergedSignals = [...nonChangeSignals, ...changeSignals];
        const changeScore = changeSignals.reduce((sum, signal) => sum + (signal.freshness || 0) * signal.weight, 0);
        const updatedHarvest = lead.signalHarvest ? {
          ...lead.signalHarvest,
          signals: mergedSignals,
          changeScore: Math.min(100, Math.round(changeScore)),
          harvestedAt: new Date().toISOString(),
        } : {
          mode: 'reviews' as const,
          signals: mergedSignals,
          moneyScore: 0,
          painScore: 0,
          changeScore: Math.min(100, Math.round(changeScore)),
          stagesCompleted: ['stage0_local' as const],
          skipped: [],
          harvestedAt: new Date().toISOString(),
        };
        const disposition = classifyLeadDisposition({ raw: monitoredLead, enrichment: refreshedEnrichment, harvest: updatedHarvest });
        const routing = evaluateFourDimensionRouting({ raw: monitoredLead, breakdown: (lead.scoring as any)?.breakdown, moneyScore: updatedHarvest.moneyScore, painScore: updatedHarvest.painScore, routes: disposition.routes });
        const reEntry = evaluateNurtureReEntry(lead, triggers);
        const nextDisposition = reEntry?.targetDisposition || routing.disposition;
        const nextPriority = reEntry?.targetDisposition === 'hot' ? 'P1' : reEntry?.targetDisposition === 'warm' ? 'P2' : routing.priority;
        const commonUpdates = {
          disposition: nextDisposition,
          priority: nextPriority,
          identityConfidence: routing.identityConfidence,
          commercialFit: routing.commercialFit,
          painEvidence: routing.painEvidence,
          contactability: routing.contactability,
          contactabilityGrade: disposition.contactabilityGrade,
          contactRoutes: disposition.routes,
          currentTrigger: triggers.map((trigger) => trigger.type).join(', '),
          nurtureReason: reEntry ? null : routing.nurtureReason,
          signalHarvest: updatedHarvest,
          changeScore: updatedHarvest.changeScore,
          nextReviewAt: reEntry ? null : routing.recheckAfter,
        } as any;
        if (reEntry) {
          if (lead.status !== 'nurture' && canTransitionLead(lead.status, 'nurture')) {
            await db.transitionLeadStatus(lead.id, lead.status, 'nurture', commonUpdates, 'temporal_monitor');
          }
          const currentStatus = lead.status === 'nurture' || canTransitionLead(lead.status, 'nurture') ? 'nurture' : lead.status;
          if (currentStatus === 'nurture') await db.transitionLeadStatus(lead.id, 'nurture', 'awaiting_approval', commonUpdates, 'temporal_monitor');
          else await db.updateLead(lead.id, commonUpdates);
          try {
            const refreshedDraft = await runDraftingAgent(
              monitoredLead,
              refreshedEnrichment || lead.enrichment || { hasWebsite: Boolean(monitoredLead.website), websiteQuality: 'none', signals: [], summary: 'Temporal recheck evidence only.' },
              lead.finalScore || 0,
              reEntry.reason,
              undefined,
              (lead.draft?.channel || lead.contactStrategy?.recommendedChannel || 'email') as any,
              lead.buyerIntelligence,
              undefined,
              lead.contactStrategy,
              undefined,
              undefined,
              undefined,
              activeTriggers,
            );
            await db.updateLead(lead.id, { draft: refreshedDraft, errorMessage: null });
          } catch (draftError: any) {
            logger.warn({ leadId: lead.id, err: draftError?.message || String(draftError) }, '[TemporalMonitoring] Re-entry draft generation failed; retaining operator review state');
          }
          onProgress?.(`Fresh change trigger re-entered "${lead.raw.name}" into operator review (${reEntry.targetDisposition}).`, { leadId: lead.id, triggerTypes: triggers.map((trigger) => trigger.type), disposition: reEntry.targetDisposition, reentry: true });
        } else {
          await db.updateLead(lead.id, commonUpdates);
        }
      }
      if (triggers.length === 0) {
        const currentDisposition = String(lead.disposition || 'nurture').toLowerCase();
        const intervalDays = currentDisposition === 'hot' || lead.priority === 'P1' ? Number(process.env.TEMPORAL_MONITOR_P1_INTERVAL_DAYS || 7) : currentDisposition === 'warm' || lead.priority === 'P2' ? Number(process.env.TEMPORAL_MONITOR_P2_INTERVAL_DAYS || 14) : Number(process.env.TEMPORAL_MONITOR_NURTURE_INTERVAL_DAYS || process.env.TEMPORAL_MONITOR_DEFAULT_INTERVAL_DAYS || 90);
        await db.updateLead(lead.id, { nextReviewAt: new Date(Date.now() + Math.max(1, intervalDays) * 86400000).toISOString() });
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
