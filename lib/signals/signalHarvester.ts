import { db } from '../../server/db/database';
import { emitTrace } from '../../orchestrator/telemetryEvents';
import { getActiveAdjustments } from '../../server/services/calibration/weightOverrides';
import {
  EnrichmentOutput, HarvestedSignal, LeadGenMode, LeadTruthClaim, LeadTruthDomain, LeadTruthSourceKind, RawLeadData, SignalHarvestOutput, TemporalTrigger,
} from '../../src/types';
import { logger } from '../core/logger';
import { makeTruthClaim } from '../leadEngine/leadTruth';
import { withAgentTelemetry } from '../telemetry/agentTelemetry';
import { triggersToSignals } from './changeSignals';
import { detectReviewSignals } from './reviewSignals';
import { scoreSignals } from './signalClusters';
import { painCauseOf } from './signalList';
import { detectSoftwareSignals } from './softwareSignals';
import { detectStructuralInquiryLoss } from './structuralInquiryLoss';
import { detectAdsToWeakLanding, detectGoogleAds, detectWebsiteSignals } from './websiteSignals';

/**
 * Turns the facts about one business into signals and adds them up. No network:
 * the place facts, the website and the reviews were read before. What the
 * signals mean for the lead is decided in lib/leadEngine/leadDecision.ts.
 */

const SOURCE_KIND: Record<string, LeadTruthSourceKind> = {
  local_html: 'website', psi_api: 'website', places_api: 'directory', apify_maps: 'directory', google_search: 'search', app_store: 'directory', operator: 'operator',
};

/** Each signal is stored as a claim with its source, so that every sentence about a lead can be checked. */
function claimFor(leadId: string, signal: HarvestedSignal): LeadTruthClaim {
  const cause = painCauseOf(signal.type);
  const domain: LeadTruthDomain = signal.source === 'local_html' && signal.kind === 'money' ? 'technology'
    : signal.kind === 'pain' && cause !== 'unresponsive' && cause !== 'reputation_decline' && cause !== 'manual_work' && cause !== 'wants_app' ? 'website'
      : signal.kind === 'pain' ? 'business' : 'commercial';
  return makeTruthClaim({
    leadId, domain,
    predicate: `signal_${signal.type}`,
    value: signal.value ?? signal.detail,
    polarity: 'observed',
    sourceKind: SOURCE_KIND[signal.source] || 'search',
    sourceUrl: signal.sourceUrl ?? null,
    observation: signal.detail,
    confidence: { level: signal.strength === 'strong' ? 'high' : signal.strength === 'weak' ? 'low' : 'medium', score: null },
    detector: `signal_harvest:${signal.source}`,
    contentTrust: signal.source === 'places_api' ? 'trusted_metadata' : signal.source === 'operator' ? 'operator_verified' : 'untrusted_page_content',
    observedAt: signal.observedAt,
  });
}

/** Different signals that say the same thing about a business. */
const SAME_FACT: Record<string, string> = { google_ads_pixel: 'google_ads', google_ads_active: 'google_ads' };

/**
 * A signal is confirmed when a second, different source says the same thing:
 * the same signal, another problem with the same cause, or another proof of the
 * same ads. Two unrelated signals do not confirm each other.
 */
function markCorroboration(signals: HarvestedSignal[]): void {
  const meaning = (signal: HarvestedSignal) => (signal.kind === 'pain' && painCauseOf(signal.type)) || SAME_FACT[signal.type] || signal.type;
  for (const signal of signals) {
    signal.corroborated ||= signals.some((other) => other.source !== signal.source && meaning(other) === meaning(signal));
  }
}

/** One signal per type: the heaviest, and of two equal ones the confirmed one. */
function dedupeByType(signals: HarvestedSignal[]): HarvestedSignal[] {
  const byType = new Map<string, HarvestedSignal>();
  for (const signal of signals) {
    const known = byType.get(signal.type);
    if (!known || signal.weight > known.weight || (signal.weight === known.weight && signal.corroborated && !known.corroborated)) byType.set(signal.type, signal);
  }
  return [...byType.values()];
}

/** Every detector that reads the stored facts. A new one belongs in this list, or nobody ever sees what it finds. */
export function detectSignals(raw: RawLeadData, enrichment: EnrichmentOutput): HarvestedSignal[] {
  const signals = [
    ...detectWebsiteSignals(enrichment, raw),
    ...detectGoogleAds(raw),
    ...detectStructuralInquiryLoss(enrichment, raw),
    ...detectReviewSignals(enrichment, raw),
    ...detectSoftwareSignals(enrichment, raw),
  ];
  const weakLanding = detectAdsToWeakLanding(signals, enrichment, raw.website || null);
  const found = weakLanding ? [...signals, weakLanding] : signals;
  // Nobody needs a second chat on the website, so every message has to know about the first one.
  const chat = enrichment.siteTools?.find((tool) => tool.kind === 'chat')?.name;
  if (chat) for (const signal of found) if (signal.kind === 'pain') signal.value = { ...(signal.value as object | null), chat };
  return found;
}

export async function harvestSignals(input: {
  runId: string;
  leadId: string;
  mode: LeadGenMode;
  raw: RawLeadData;
  enrichment: EnrichmentOutput;
  /** Changes since an earlier check, when there was one. */
  triggers?: TemporalTrigger[];
  /** What the business did with the page or the demo that was made for it. */
  interest?: HarvestedSignal[];
}): Promise<SignalHarvestOutput> {
  const { runId, leadId, mode, raw, enrichment, triggers = [], interest = [] } = input;
  return withAgentTelemetry('signal_harvest', { runId, leadId }, async () => {
    const signals = [...detectSignals(raw, enrichment), ...triggersToSignals(triggers), ...interest];
    markCorroboration(signals);
    const found = dedupeByType(signals);
    const claims = found.map((signal) => claimFor(leadId, signal));
    found.forEach((signal, index) => { signal.truthClaimIds = [claims[index].id]; });
    await db.appendTruthClaims(claims).catch((error: any) => {
      logger.error({ err: error?.message || String(error), leadId }, '[SignalHarvest] Could not store the evidence for the signals');
    });

    const scores = scoreSignals(found, await getActiveAdjustments());
    emitTrace({
      runId, leadId, leadName: raw.name, agent: 'signal_harvest', status: 'completed',
      message: `Found ${found.length} ${found.length === 1 ? 'signal' : 'signals'}. Signs of money: ${scores.moneyScore} of 100. Problems: ${scores.painScore} of 100.`,
      data: { moneyScore: scores.moneyScore, painScore: scores.painScore, signalCount: found.length, signals: found.map((signal) => signal.type) },
    });
    return { mode, signals: found, ...scores, stagesCompleted: ['stage0_local'], skipped: [], harvestedAt: new Date().toISOString() };
  });
}
