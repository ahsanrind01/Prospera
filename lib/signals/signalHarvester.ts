import { db } from '../../server/db/database';
import { emitTrace } from '../../orchestrator/runOrchestrator';
import { runInAgentTelemetryContext, beginAgentTelemetry, finishAgentTelemetry } from '../agentTelemetry';
import { makeTruthClaim } from '../leadTruth';
import * as providerBudget from '../providerBudgetTracker';
import { detectAdPixels, PixelDetectionPage } from './adPixelDetection';
import { detectReviewSignals } from './reviewSignals';
import { lookupAdsForBusiness, adSignalsFromLookup } from './metaAdLibrary';
import { verifyPlaceStatus } from './placeStatus';
import { harvestSocialIntentSignals } from './socialIntentSignals';
import { evaluateGates, scoreSignals } from './moneyPainGates';
import { getBaseDealValue } from '../industryProfiles';
import { logger } from '../logger';
import { getActiveWeights } from '../calibration/weightOverrides';
import {
  CohortBenchmark, EnrichmentOutput, HarvestedSignal, LeadGenMode,
  LeadTruthClaim, LeadTruthContentTrust, LeadTruthDomain, LeadTruthSourceKind,
  RawLeadData, SignalHarvestOutput,
} from '../../src/types';
import { PlaceVerification } from './types';

/**
 * Signal harvesting orchestration and the spending order — the part that makes
 * the free tiers last a month instead of four days.
 *
 * Strict stage order with one hard rule: NO Stage 2 (metered) harvester runs
 * until the money AND pain gates already pass using Stage 0 + Stage 1 evidence.
 *
 *  - Stage 0  free, local, always runs: ad-pixel/booking/ecommerce detection,
 *             review signals, cohort benchmark, industry constants.
 *  - Stage 1  free but external and quota'd: Ad Library lookup, Places
 *             businessStatus + verified rating, PageSpeed Insights.
 *  - Stage 2  metered: social-intent scraping (+ future validation / search /
 *             domain-age), only after the gates pass.
 *
 * Every gate-driving signal is persisted as a `leadTruthClaims` row so the gate
 * decision is auditable. The whole harvest runs inside an agent telemetry
 * context and emits traces at start, per stage, and on completion.
 */

const HOMEPAGE_FETCH_TIMEOUT_MS = 8000;
const REVIEW_SIGNAL_TYPES = new Set([
  'recent_negative_trend', 'unanswered_negative_reviews', 'rating_below_threshold',
  'unanswered_phone',
  'low_review_volume_vs_cohort', 'stalled_review_velocity', 'review_velocity_positive',
]);

function nowIso(): string {
  return new Date().toISOString();
}

function hostOf(url: string | null | undefined): string | null {
  if (!url) return null;
  try {
    return new URL(url.startsWith('http') ? url : `https://${url}`).hostname.replace(/^www\./i, '').toLowerCase();
  } catch {
    return null;
  }
}

/** Free Stage-0 read of the homepage HTML for local pixel detection. */
async function fetchHomepageHtml(website: string | null): Promise<PixelDetectionPage[]> {
  if (!website) return [];
  const url = website.startsWith('http') ? website : `https://${website}`;
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), HOMEPAGE_FETCH_TIMEOUT_MS);
  try {
    const response = await fetch(url, {
      method: 'GET',
      redirect: 'follow',
      signal: controller.signal,
      headers: { 'User-Agent': 'Mozilla/5.0 (compatible; ProsperaBot/1.0; +https://prospera.local/bot)' },
    });
    if (!response.ok) return [];
    const html = await response.text();
    return html ? [{ url, html }] : [];
  } catch {
    return []; // unreachable homepage is not a signal; absence is never fabricated
  } finally {
    clearTimeout(timeout);
  }
}

// --- Truth-claim mapping (gate auditability) ----------------------------------

function sourceKindForSignal(source: HarvestedSignal['source']): LeadTruthSourceKind {
  switch (source) {
    case 'local_html':
    case 'psi_api': return 'website';
    case 'apify_ad_library':
    case 'meta_ad_library_api':
    case 'cohort': return 'search';
    case 'places_api':
    case 'apify_maps': return 'directory';
    case 'apify_instagram':
    case 'apify_facebook':
    case 'instaloader': return 'social';
    case 'operator': return 'operator';
    default: return 'search';
  }
}

function contentTrustForSignal(source: HarvestedSignal['source']): LeadTruthContentTrust {
  switch (source) {
    case 'places_api':
    case 'cohort':
    case 'apify_ad_library':
    case 'meta_ad_library_api': return 'trusted_metadata';
    case 'operator': return 'operator_verified';
    default: return 'untrusted_page_content';
  }
}

function domainForSignal(signal: HarvestedSignal): LeadTruthDomain {
  if (signal.kind === 'money') {
    if (signal.type === 'meta_pixel' || signal.type === 'google_ads_pixel' || signal.type === 'tiktok_pixel' || signal.type === 'booking_saas' || signal.type === 'ecommerce_platform') return 'technology';
    return 'commercial';
  }
  switch (signal.type) {
    case 'recent_negative_trend':
    case 'unanswered_negative_reviews':
    case 'unanswered_phone':
    case 'rating_below_threshold':
    case 'low_review_volume_vs_cohort':
    case 'stalled_review_velocity': return 'business';
    case 'unanswered_price_comments':
    case 'dm_to_order_language':
    case 'wa_link_in_bio':
    case 'missing_response_badge': return 'social';
    case 'no_booking_capability':
    case 'no_website_or_dead': return 'website';
    default: return 'commercial';
  }
}

function confidenceLevelForStrength(strength: HarvestedSignal['strength']): 'low' | 'medium' | 'high' {
  return strength === 'strong' ? 'high' : strength === 'weak' ? 'low' : 'medium';
}

function buildClaimsForSignals(leadId: string, signals: HarvestedSignal[]): { claims: LeadTruthClaim[]; idsBySignal: Map<HarvestedSignal, string[]> } {
  const claims: LeadTruthClaim[] = [];
  const idsBySignal = new Map<HarvestedSignal, string[]>();
  for (const signal of signals) {
    const claim = makeTruthClaim({
      leadId,
      domain: domainForSignal(signal),
      predicate: `signal_${signal.type}`,
      value: signal.value ?? signal.detail,
      polarity: 'observed',
      sourceKind: sourceKindForSignal(signal.source),
      sourceUrl: signal.sourceUrl ?? null,
      observation: signal.detail,
      confidence: { level: confidenceLevelForStrength(signal.strength), score: null },
      detector: `signal_harvest:${signal.source}`,
      contentTrust: contentTrustForSignal(signal.source),
      observedAt: signal.observedAt,
    });
    claims.push(claim);
    idsBySignal.set(signal, [claim.id]);
  }
  return { claims, idsBySignal };
}

// --- Corroboration and dedupe -------------------------------------------------

/** Mark corroborated: true on any signal whose `type` is supported by ≥2 distinct `source` values. */
function markCorroboration(signals: HarvestedSignal[]): void {
  const sourcesByType = new Map<string, Set<string>>();
  for (const signal of signals) {
    const set = sourcesByType.get(signal.type) || new Set<string>();
    set.add(signal.source);
    sourcesByType.set(signal.type, set);
  }
  for (const signal of signals) {
    if ((sourcesByType.get(signal.type)?.size || 0) >= 2) signal.corroborated = true;
  }
}

/** Keep the highest-weight instance per type, preferring a corroborated one on ties. */
function dedupeByType(signals: HarvestedSignal[]): HarvestedSignal[] {
  const byType = new Map<string, HarvestedSignal>();
  for (const signal of signals) {
    const existing = byType.get(signal.type);
    if (!existing || signal.weight > existing.weight || (signal.weight === existing.weight && signal.corroborated && !existing.corroborated)) {
      byType.set(signal.type, signal);
    }
  }
  return [...byType.values()];
}

// --- PageSpeed (Stage 1) ------------------------------------------------------

async function populatePageSpeed(enrichment: EnrichmentOutput, website: string | null): Promise<boolean> {
  const apiKey = process.env.PAGESPEED_API_KEY?.trim();
  if (!website || !apiKey) return false;
  const reservation = providerBudget.tryReserve('pagespeed', 1);
  if (!reservation) {
    logger.warn('[SignalHarvest] PageSpeed budget exhausted; skipping');
    return false;
  }
  try {
    const url = new URL('https://www.googleapis.com/pagespeedonline/v5/runPagespeed');
    url.searchParams.set('url', website.startsWith('http') ? website : `https://${website}`);
    url.searchParams.set('strategy', 'mobile');
    url.searchParams.append('category', 'performance');
    url.searchParams.append('category', 'seo');
    url.searchParams.set('key', apiKey);
    const response = await fetch(url.toString());
    if (!response.ok) return false;
    const body = await response.json() as { lighthouseResult?: { categories?: Record<string, { score?: number }> } };
    const categories = body.lighthouseResult?.categories || {};
    const pct = (score?: number) => (typeof score === 'number' ? Math.round(score * 100) : undefined);
    enrichment.pageSpeed = {
      performanceScore: pct(categories.performance?.score),
      seoScore: pct(categories.seo?.score),
      accessibilityScore: pct(categories.accessibility?.score),
      bestPracticesScore: pct(categories['best-practices']?.score),
      fetchedAt: nowIso(),
    };
    return true;
  } catch (err) {
    logger.warn({ err: (err as any)?.message || String(err) }, '[SignalHarvest] PageSpeed lookup failed');
    return false;
  } finally {
    providerBudget.settleReservation(reservation, 1);
  }
}

// --- Stage 0 pain signals derived from existing enrichment --------------------

function detectStructuralPain(enrichment: EnrichmentOutput, raw: RawLeadData): HarvestedSignal[] {
  const observedAt = nowIso();
  const signals: HarvestedSignal[] = [];
  const sourceUrl = raw.website || null;

  const noWebsite = enrichment.hasWebsite === false || enrichment.websiteExistenceStatus === 'none' || enrichment.websiteExistenceStatus === 'inaccessible';
  if (noWebsite) {
    signals.push({ kind: 'pain', type: 'no_website_or_dead', strength: 'strong', weight: 30, detail: `No working website (${enrichment.websiteExistenceStatus || (enrichment.hasWebsite ? 'exists' : 'none')}).`, value: { websiteExistenceStatus: enrichment.websiteExistenceStatus ?? null, hasWebsite: enrichment.hasWebsite }, source: 'local_html', sourceUrl, observedAt, corroborated: false });
  }

  if (enrichment.bookingDetectionStatus === 'not_detected') {
    signals.push({ kind: 'pain', type: 'no_booking_capability', strength: 'medium', weight: 20, detail: 'No booking, scheduling, ordering, or payment capability detected.', value: { bookingDetectionStatus: enrichment.bookingDetectionStatus }, source: 'local_html', sourceUrl, observedAt, corroborated: false });
  }

  if (enrichment.hiringSignal) {
    signals.push({ kind: 'money', type: 'hiring_signal', strength: 'weak', weight: 15, detail: 'A hiring/recruiting signal indicates active growth spend.', value: { hiringSignal: true }, source: 'local_html', sourceUrl, observedAt, corroborated: false });
  }

  return signals;
}

function buildReviewInput(enrichment: EnrichmentOutput, raw: RawLeadData, cohort: CohortBenchmark, place: PlaceVerification | null) {
  const latestReviewAt = raw.reviewMonitoring?.latestReviewAt ?? null;
  const daysSinceLastReview = latestReviewAt && !Number.isNaN(Date.parse(latestReviewAt))
    ? Math.floor((Date.now() - Date.parse(latestReviewAt)) / 86400000)
    : null;
  return {
    enrichment,
    place,
    cohort,
    reviewSnippets: raw.publicReviewSnippets,
    temporalReviewCounts: raw.reviewMonitoring?.temporalReviewCounts,
    daysSinceLastReview,
    sourceUrl: raw.googleMapsUrl || raw.website || null,
  };
}

// --- Public API ---------------------------------------------------------------

export async function harvestSignals(input: {
  runId: string;
  leadId: string;
  mode: LeadGenMode;
  raw: RawLeadData;
  enrichment: EnrichmentOutput;
  cohort: CohortBenchmark;
  allowMetered?: boolean;
}): Promise<SignalHarvestOutput> {
  const activeWeights = await getActiveWeights();
  const { runId, leadId, mode, raw, enrichment, cohort } = input;
  const context = beginAgentTelemetry('signal_harvest', 1, 1, runId, leadId);

  return runInAgentTelemetryContext(context, async () => {
    const stagesCompleted: SignalHarvestOutput['stagesCompleted'] = [];
    const skipped: SignalHarvestOutput['skipped'] = [];
    const signals: HarvestedSignal[] = [];

    emitTrace({ runId, leadId, leadName: raw.name, agent: 'signal_harvest', status: 'started', message: `Harvesting money/pain signals in ${mode} mode` });

    try {
      // ---- Stage 0 — free, local, always runs --------------------------------
      const pages = await fetchHomepageHtml(raw.website);
      signals.push(...detectAdPixels(pages, enrichment));
      signals.push(...detectStructuralPain(enrichment, raw));
      // Review signals from the free reviewIntelligence estimate (place added in Stage 1).
      signals.push(...detectReviewSignals(buildReviewInput(enrichment, raw, cohort, null)));
      stagesCompleted.push('stage0_local');
      emitTrace({ runId, leadId, agent: 'signal_harvest', status: 'info', message: `Stage 0 (local) complete: ${signals.length} signal(s)`, data: { stage: 'stage0_local', count: signals.length } });

      // ---- Stage 1 — free but external and quota'd ---------------------------
      // Places verification first (drives operating_status gate + authoritative rating).
      const place = await verifyPlaceStatus(raw.placeId);
      if (place.businessStatus === 'OPERATIONAL' || place.businessStatus === 'CLOSED_TEMPORARILY' || place.businessStatus === 'CLOSED_PERMANENTLY') {
        raw.businessStatus = place.businessStatus;
      }
      if (place.available && (place.rating !== null || place.userRatingCount !== null)) {
        // Re-derive review signals with the verified place; a second independent
        // source lets identical review types corroborate at the dedupe step.
        signals.push(...detectReviewSignals(buildReviewInput(enrichment, raw, cohort, place)).filter((signal) => REVIEW_SIGNAL_TYPES.has(signal.type)));
      }

      // Meta Ad Library lookup.
      const adLookup = await lookupAdsForBusiness({
        businessName: raw.name,
        city: raw.city || raw.searchCityContext || '',
        country: raw.country || 'US',
        facebookPageUrl: raw.socialDiscovery?.facebookPageUrl ?? null,
        websiteHost: hostOf(raw.website),
      });
      signals.push(...adSignalsFromLookup(adLookup));

      // PageSpeed Insights — populates enrichment.pageSpeed; not itself a signal.
      await populatePageSpeed(enrichment, raw.website);
      stagesCompleted.push('stage1_free_external');
      emitTrace({ runId, leadId, agent: 'signal_harvest', status: 'info', message: `Stage 1 (free external) complete: ${signals.length} signal(s)`, data: { stage: 'stage1_free_external', count: signals.length, placeStatus: place.businessStatus } });

      // ---- Gate check on Stage 0 + Stage 1 evidence --------------------------
      markCorroboration(signals);
      const provisionalDealValue = getBaseDealValue(raw.category);
      const stage01Deduped = dedupeByType(signals);
      const { moneyScore: preMoney, painScore: prePain } = scoreSignals(signals, activeWeights);
      const provisionalHarvest: SignalHarvestOutput = {
        mode, signals: stage01Deduped, moneyScore: preMoney, painScore: prePain,
        stagesCompleted: [...stagesCompleted], skipped: [], harvestedAt: nowIso(),
      };
      const { gateResults } = evaluateGates({
        mode, signals, harvest: provisionalHarvest, enrichment, raw,
        estimatedDealValue: provisionalDealValue, placeBusinessStatus: place.businessStatus ?? raw.businessStatus ?? null,
      });
      const moneyGate = gateResults.find((gate) => gate.gate === 'money');
      const painGate = gateResults.find((gate) => gate.gate === 'pain');
      const gatesPassForStage2 = Boolean(moneyGate?.passed && painGate?.passed);

      // ---- Stage 2 — metered, ONLY after money + pain gates pass --------------
      if (gatesPassForStage2 && input.allowMetered !== false) {
        if (mode === 'instagram' || mode === 'facebook') {
          const handle = mode === 'instagram'
            ? (raw.socialDiscovery?.instagramHandle || enrichment.socialAudit?.handle || null)
            : (raw.socialDiscovery?.facebookHandle || null);
          const socialSignals = await harvestSocialIntentSignals({ mode, handle, enrichment, raw });
          signals.push(...socialSignals);
          emitTrace({ runId, leadId, agent: 'signal_harvest', status: 'info', message: `Stage 2 (metered) complete: +${socialSignals.length} social signal(s)`, data: { stage: 'stage2_metered', added: socialSignals.length } });
        } else {
          skipped.push({ harvester: 'social_intent', reason: `mode ${mode} has no Stage 2 social scraping` });
        }
        stagesCompleted.push('stage2_metered');
      } else {
        skipped.push({ harvester: 'stage2_all', reason: input.allowMetered === false ? 'market outreach capacity reached before metered enrichment' : 'money and pain gates did not both pass on Stage 0+1 evidence' });
        emitTrace({ runId, leadId, agent: 'signal_harvest', status: 'info', message: 'Stage 2 skipped: money+pain gates not both passed on Stage 0+1 evidence', data: { moneyGatePassed: moneyGate?.passed ?? false, painGatePassed: painGate?.passed ?? false } });
      }

      // ---- Finalize: corroboration, dedupe, scores, persistence --------------
      markCorroboration(signals);
      const finalSignals = dedupeByType(signals);
      const { moneyScore, painScore } = scoreSignals(finalSignals, activeWeights);
      const signalEmissionCounts = signals.reduce<Record<string, number>>((counts, signal) => {
        counts[signal.type] = (counts[signal.type] || 0) + 1;
        return counts;
      }, {});

      // Persist every gate-driving signal as an auditable truth claim.
      const { claims, idsBySignal } = buildClaimsForSignals(leadId, finalSignals);
      for (const signal of finalSignals) signal.truthClaimIds = idsBySignal.get(signal);
      if (claims.length) {
        try {
          await db.appendTruthClaims(claims);
        } catch (err) {
          logger.error({ err: (err as any)?.message || String(err), leadId }, '[SignalHarvest] Failed to persist signal truth claims');
        }
      }

      const output: SignalHarvestOutput = {
        mode, signals: finalSignals, moneyScore, painScore,
        stagesCompleted, skipped, signalEmissionCounts, harvestedAt: nowIso(),
      };
      emitTrace({ runId, leadId, agent: 'signal_harvest', status: 'completed', message: `Harvest complete: moneyScore ${moneyScore}, painScore ${painScore}, ${finalSignals.length} signal(s)`, data: { moneyScore, painScore, signalCount: finalSignals.length, stagesCompleted } });
      finishAgentTelemetry(context, 'success');
      return output;
    } catch (err) {
      emitTrace({ runId, leadId, agent: 'signal_harvest', status: 'failed', message: `Signal harvest failed: ${(err as any)?.message || String(err)}` });
      finishAgentTelemetry(context, 'failure', err);
      throw err;
    }
  });
}
