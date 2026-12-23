import { db } from '../../server/db/database';
import { emitTrace } from '../../orchestrator/runOrchestrator';
import { runInAgentTelemetryContext, beginAgentTelemetry, finishAgentTelemetry } from '../telemetry/agentTelemetry';
import { makeTruthClaim } from '../leadEngine/leadTruth';
import * as providerBudget from '../budget/providerBudgetTracker';
import { detectAdsToWeakLanding, detectWebsiteSignals } from './websiteSignals';
import { detectReviewSignals } from './reviewSignals';
import { detectStructuralInquiryLoss } from './structuralInquiryLoss';
import { triggersToSignals } from './changeSignals';
import { lookupAdsForBusiness, adSignalsFromLookup } from './metaAdLibrary';
import { verifyPlaceStatus } from './placeStatus';
import { fetchPageSpeed } from './pageSpeed';
import { harvestSocialIntentSignals } from './socialIntentSignals';
import { evaluateGates, scoreSignals } from './moneyPainGates';
import { painCauseOf } from './signalList';
import { getBaseDealValue } from '../leadEngine/industryProfiles';
import { logger } from '../core/logger';
import { getActiveWeights } from '../../server/services/calibration/weightOverrides';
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

const REVIEW_SIGNAL_TYPES = new Set([
  'recent_negative_trend', 'unanswered_negative_reviews', 'rating_below_threshold',
  'customer_reported_unreachable', 'directional_review_pain',
  'low_review_volume_vs_cohort', 'stalled_review_velocity', 'review_velocity_positive', 'high_review_volume',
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
    case 'customer_reported_unreachable':
    case 'rating_below_threshold':
    case 'low_review_volume_vs_cohort':
    case 'stalled_review_velocity': return 'business';
    case 'unanswered_price_comments':
    case 'dm_to_order_language':
    case 'wa_link_in_bio':
    case 'missing_response_badge': return 'social';
    case 'no_booking_capability':
    case 'booking_path_broken':
    case 'inquiry_form_broken':
    case 'inquiry_path_mobile_failure':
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

/**
 * A signal is confirmed when a second, different source says the same thing:
 * the same signal, or another signal with the same cause. Two unrelated
 * problems do not confirm each other.
 */
function markCorroboration(signals: HarvestedSignal[]): void {
  const meaning = (signal: HarvestedSignal) => signal.kind === 'pain' ? painCauseOf(signal.type) || signal.type : signal.kind;
  for (const signal of signals) {
    signal.corroborated ||= signals.some((other) => other.source !== signal.source && meaning(other) === meaning(signal));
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
    rawReviewCount: raw.userRatingsTotal,
    temporalReviewCounts: raw.reviewMonitoring?.temporalReviewCounts,
    daysSinceLastReview,
    sourceUrl: raw.googleMapsUrl || raw.website || null,
  };
}

function summarizeMoneyEvidence(signals: HarvestedSignal[]): Pick<SignalHarvestOutput, 'moneyEvidenceQuality' | 'moneyEvidenceSummary'> {
  const money = signals.filter((signal) => signal.kind === 'money');
  if (money.some((signal) => signal.type === 'meta_sustained_ads')) {
    return { moneyEvidenceQuality: 'sustained_ads', moneyEvidenceSummary: 'Sustained active Meta advertising was independently matched. This indicates ongoing demand acquisition, not a measured spend amount.' };
  }
  if (money.some((signal) => signal.type === 'meta_active_ads')) {
    return { moneyEvidenceQuality: 'active_ads', moneyEvidenceSummary: 'Active Meta advertising was independently matched. This indicates current demand acquisition, not a measured spend amount.' };
  }
  if (money.some((signal) => ['google_ads_pixel', 'meta_pixel', 'tiktok_pixel', 'call_tracking', 'field_service_software', 'booking_saas', 'ecommerce_platform', 'aggregator_listing', 'multi_branch', 'hiring_signal'].includes(signal.type))) {
    return { moneyEvidenceQuality: 'setup_observed', moneyEvidenceSummary: 'Commercial or acquisition infrastructure was observed, but current spend and budget were not measured.' };
  }
  return { moneyEvidenceQuality: 'none', moneyEvidenceSummary: 'No qualifying commercial-activity evidence was observed; this is unknown, not proof of no budget.' };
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
      signals.push(...detectWebsiteSignals(enrichment, raw));
      signals.push(...detectStructuralInquiryLoss(enrichment, raw));
      // Review signals from the free reviewIntelligence estimate (place added in Stage 1).
      signals.push(...detectReviewSignals(buildReviewInput(enrichment, raw, cohort, null)));
      // Temporal change signals from unexpired active triggers
      const activeTriggers = (raw as any).temporalMonitoring?.activeTriggers || (enrichment as any).temporalMonitoring?.activeTriggers || (raw as any).temporalTriggers || [];
      if (Array.isArray(activeTriggers) && activeTriggers.length > 0) {
        signals.push(...triggersToSignals(activeTriggers));
      }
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

      // Meta Ad Library lookup (gated by shortlist / sampling and budget buckets)
      const hasPixelOrSoftware = signals.some(
        (s) => s.kind === 'money' && ['meta_pixel', 'google_ads_pixel', 'tiktok_pixel', 'booking_saas', 'ecommerce_platform'].includes(s.type)
      );
      const adLookup = await lookupAdsForBusiness({
        businessName: raw.name,
        city: raw.city || raw.searchCityContext || '',
        country: raw.country || '',
        facebookPageUrl: raw.socialDiscovery?.facebookPageUrl ?? null,
        facebookPageId: (raw as any).socialDiscovery?.facebookPageId ?? null,
        websiteHost: hostOf(raw.website),
        leadId,
        runId,
        reviewsCount: raw.userRatingsTotal,
        rating: raw.rating,
        detectedPixelOrSoftware: hasPixelOrSoftware,
        hasWebsite: enrichment.hasWebsite,
        socialPresence: Boolean(raw.socialDiscovery?.instagramHandle || raw.socialDiscovery?.facebookHandle || raw.socialProfile),
      });
      raw.adMonitoring = {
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
      };
      if (adLookup.skipReason) {
        skipped.push({ harvester: 'meta_ad_library', reason: adLookup.skipReason });
      }
      signals.push(...adSignalsFromLookup(adLookup, enrichment));

      // Normally measured during enrichment already; this covers older leads.
      if (!enrichment.pageSpeed) {
        const pageSpeed = await fetchPageSpeed(raw.website);
        if (pageSpeed) enrichment.pageSpeed = pageSpeed;
      }
      stagesCompleted.push('stage1_free_external');
      emitTrace({ runId, leadId, agent: 'signal_harvest', status: 'info', message: `Stage 1 (free external) complete: ${signals.length} signal(s)`, data: { stage: 'stage1_free_external', count: signals.length, placeStatus: place.businessStatus } });

      // Check for ads directed to weak landing / broken inquiry (Door #10)
      const weakLandingSignal = detectAdsToWeakLanding(signals, enrichment, raw.website || null);
      if (weakLandingSignal) {
        signals.push(weakLandingSignal);
      }

      // ---- Gate check on Stage 0 + Stage 1 evidence --------------------------
      markCorroboration(signals);
      const provisionalDealValue = getBaseDealValue(raw.category);
      const stage01Deduped = dedupeByType(signals);
      const { moneyScore: preMoney, painScore: prePain, changeScore: preChange, painClusters: preClusters } = scoreSignals(signals, activeWeights);
      const provisionalHarvest: SignalHarvestOutput = {
        mode, signals: stage01Deduped, moneyScore: preMoney, painScore: prePain, changeScore: preChange, painClusters: preClusters,
        ...summarizeMoneyEvidence(stage01Deduped),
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
      const { moneyScore, painScore, changeScore, painClusters } = scoreSignals(finalSignals, activeWeights);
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
        mode, signals: finalSignals, moneyScore, painScore, changeScore, painClusters,
        ...summarizeMoneyEvidence(finalSignals),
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
