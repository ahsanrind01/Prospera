import { EventEmitter } from 'events';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { db } from '../server/db/database';
import { containsPromptInjection } from '../lib/untrustedContent';
import { runFinderAgent, FinderLeadList } from '../agents/finder';
import { runEnrichmentAgent } from '../agents/enrichment';
import { runVisualAuditAgent } from '../agents/visualAudit';
import { extractVerifiedDecisionMaker, runBuyerIntelligenceAgent } from '../agents/buyerIntelligence';
import { buildManualOutreachAsset, runContactStrategyAgent } from '../agents/contactStrategy';
import { runScoringAgent, calculateSalesPriority, computeEvidenceTier } from '../agents/scoring';
import { runArbiterAgent } from '../agents/arbiter';
import { runDraftingAgent } from '../agents/drafting';
import { runOfferStrategyAgent } from '../agents/offerStrategy';
import { classifyLeadDisposition } from '../lib/leadDisposition';
import { runEligibilityAgent, canPursueLead } from '../agents/eligibility';
import { enrichLeadWithApifySocial } from '../agents/socialEnrichment';
import { withRetryAndReason } from './retry';
import { beginAgentTelemetry, finishAgentTelemetry, getAgentTelemetryContext, runInAgentTelemetryContext } from '../lib/agentTelemetry';
import { logger } from '../lib/logger';
import { LLMClient } from '../lib/llmClient';
import { getIndustryProfile } from '../lib/industryProfiles';
import { getBaseDealValue } from '../lib/industryProfiles';
import { buildCohortBenchmark } from '../lib/signals/cohortBenchmark';
import { harvestSignals } from '../lib/signals/signalHarvester';
import { evaluateGates } from '../lib/signals/moneyPainGates';
import { getModeDefinition } from '../lib/leadGenModes';
import { assessClaimCorroboration, buildLeadTruthClaims, hasStaleCriticalEvidence } from '../lib/leadTruth';
import { validateScoringOutput } from '../lib/hallucinationGuard';
import { assessContactVerification } from '../lib/contactVerification';
import { isGovOrEnterprise } from '../lib/scoringGuardrails';
import { researchContacts } from '../lib/contactResearch';
import { researchDecisionMaker } from '../lib/decisionMakerResearch';
import type { ContactResearchResult } from '../lib/contactResearch';
import {
  evaluateCandidateYield,
  shouldPerformDeepVisualAudit,
  canDraftLead,
} from '../lib/progressiveQualification';
import { runGoogleReviewsRefresh } from '../lib/apifyClient';
import { normalizeReview } from '../lib/temporalMonitoring';
import { buildDemoAgent } from '../lib/proof/demoAgentBuilder';
import { renderProofAsset } from '../lib/proof/proofAssetRenderer';
import { getSnippetForCategory } from '../lib/caseStudies/caseStudyLibrary';
import {
  AgentRole,
  ConversionTier,
  DraftingOutput,
  EnrichmentOutput,
  BuyerIntelligenceOutput,
  LeadRecord,
  LeadStatus,
  OrchestratorRunRequest,
  OutreachChannel,
  RawLeadData,
  RunRecord,
  ScoringBreakdown,
  ScoringOutput,
  ArbiterOutput,
  ContactStrategyOutput,
  TraceEvent,
  WebsiteQuality,
  LeadTruthClaim,
  CompetitiveContext,
  PublicReviewSnippet,
  OutreachBundle,
  LeadGenMode,
  SignalHarvestOutput,
  OfferAssessment,
} from '../src/types';

// Global event bus for broadcasting SSE events in real-time
export const orchestratorEvents = new EventEmitter();

/** Relative scheduling weights for the two additive mode agents. */
export const AGENT_WEIGHTS = { signal_harvest: 5, offer_strategy: 6 } as const;

function reviewRowMatchesLead(row: Record<string, unknown>, lead: RawLeadData): boolean {
  const placeId = String(row.placeDataId || row.placeId || row.place_id || '').trim();
  if (placeId && placeId === String(lead.placeId || '')) return true;
  const rowUrl = String(row.placeUrl || row.googleMapsUrl || row.url || '').toLowerCase();
  if (rowUrl && lead.googleMapsUrl) {
    if (rowUrl === lead.googleMapsUrl.toLowerCase()) return true;
    const rowPlaceId = rowUrl.match(/[?&](?:query_place_id|place_id)=([^&]+)/i)?.[1];
    const leadPlaceId = lead.googleMapsUrl.match(/[?&](?:query_place_id|place_id)=([^&]+)/i)?.[1];
    if (rowPlaceId && leadPlaceId && decodeURIComponent(rowPlaceId) === decodeURIComponent(leadPlaceId)) return true;
  }
  const title = String(row.placeTitle || row.businessName || row.name || '').trim().toLowerCase();
  const leadName = lead.name.trim().toLowerCase();
  const address = String(row.address || row.placeAddress || '').toLowerCase();
  if (!title || !address.includes((lead.city || '').toLowerCase())) return false;
  if (title === leadName) return true;
  const tokens = (value: string) => value.split(/[^a-z0-9\u0600-\u06ff]+/i).filter((token) => token.length >= 3);
  const leadTokens = new Set(tokens(leadName));
  const overlap = tokens(title).filter((token) => leadTokens.has(token)).length;
  return overlap >= Math.min(3, Math.max(2, leadTokens.size));
}

function invalidScoringEvidenceIds(scoring: ScoringOutput, truthClaims: LeadTruthClaim[]): string[] {
  const valid = new Set(truthClaims.map((claim) => claim.id));
  const submitted = [
    ...(Array.isArray(scoring.truthClaimIds) ? scoring.truthClaimIds : []),
    ...Object.values(scoring.breakdown || {}).flatMap((dimension) => Array.isArray(dimension.evidenceClaimIds) ? dimension.evidenceClaimIds : []),
  ].map(String);
  return Array.from(new Set(submitted.filter((id) => id && !valid.has(id))));
}

async function collectInitialReviewEvidence(
  leads: RawLeadData[],
  onProgress: (message: string, data?: Record<string, unknown>) => void,
  options?: { localRunId?: string; shouldCancel?: () => Promise<boolean> }
): Promise<RawLeadData[]> {
  if (process.env.APIFY_INITIAL_REVIEW_ENABLED === 'false') return leads;
  const minimum = Math.max(0, Number(process.env.APIFY_INITIAL_REVIEW_MIN_PREQUALIFICATION || 35));
  const maxLeads = Math.max(1, Math.min(leads.length, Number(process.env.APIFY_INITIAL_REVIEW_MAX_LEADS || 10)));
  const maxReviews = Math.max(1, Math.min(25, Number(process.env.APIFY_INITIAL_REVIEW_MAX_REVIEWS || 5)));
  const selected = leads
    .filter((lead) => (lead.prequalificationScore || 0) >= minimum && lead.googleMapsUrl)
    .sort((a, b) => (b.prequalificationScore || 0) - (a.prequalificationScore || 0))
    .slice(0, maxLeads);
  if (!selected.length) return leads;
  onProgress(`Collecting up to ${maxReviews} recent review(s) for ${selected.length} prequalified lead(s) before scoring.`, { provider: 'apify_google_reviews', purpose: 'initial_prequalification', candidates: selected.length, maxReviews });
  try {
    const refreshed = await runGoogleReviewsRefresh(selected.map((lead) => lead.googleMapsUrl!).filter(Boolean), onProgress, {
      maxReviews,
      purpose: 'initial_prequalification',
      localRunId: options?.localRunId,
      shouldCancel: options?.shouldCancel,
    });
    const collectedAt = new Date().toISOString();
    const byLead = new Map(selected.map((lead) => [lead.placeId || lead.name, [] as PublicReviewSnippet[]]));
    for (const row of refreshed.results) {
      const lead = selected.find((candidate) => reviewRowMatchesLead(row, candidate));
      if (!lead) continue;
      const review = normalizeReview(row, lead.googleMapsUrl || '', collectedAt);
      if (review) byLead.get(lead.placeId || lead.name)!.push(review);
    }
    const matchedLeadCount = Array.from(byLead.values()).filter((reviews) => reviews.length > 0).length;
    onProgress(`Review refresh returned ${refreshed.results.length} row(s); matched ${matchedLeadCount}/${selected.length} lead(s) to review text.`, { provider: 'apify_google_reviews', purpose: 'initial_prequalification', returnedRows: refreshed.results.length, matchedLeads: matchedLeadCount, unmatchedLeads: selected.length - matchedLeadCount });
    return leads.map((lead) => {
      const reviews = byLead.get(lead.placeId || lead.name) || [];
      if (!reviews.length) return lead;
      const merged = Array.from(new Map([...(lead.publicReviewSnippets || []), ...reviews].map((review) => [review.reviewId || review.textHash || review.text, review])).values()).slice(-100);
      return { ...lead, publicReviewSnippets: merged };
    });
  } catch (error: any) {
    onProgress(`Initial review collection failed; continuing without review text: ${error?.message || String(error)}`, { provider: 'apify_google_reviews', purpose: 'initial_prequalification', status: 'failed' });
    return leads;
  }
}

function attachCompetitiveContext(leads: RawLeadData[], category: string, city: string): RawLeadData[] {
  const cohort = leads.filter((lead) => (lead.category || category).toLowerCase() === category.toLowerCase() && (lead.city || city).toLowerCase() === city.toLowerCase());
  const cohortSize = cohort.length;
  const rate = (values: boolean[]) => values.length ? Math.round((values.filter(Boolean).length / values.length) * 100) : null;
  const websiteRate = rate(cohort.map((lead) => Boolean(lead.website)));
  const phoneRate = rate(cohort.map((lead) => Boolean(lead.phone)));
  const reputationRate = rate(cohort.map((lead) => Boolean((lead.userRatingsTotal || 0) >= 25 || (lead.rating || 0) >= 4)));
  const observedAt = new Date().toISOString();
  return leads.map((lead) => {
    const leadHasReputation = Boolean((lead.userRatingsTotal || 0) >= 25 || (lead.rating || 0) >= 4);
    return {
      ...lead,
      competitiveContext: {
        cohortLabel: `${category} businesses in ${city}`,
        cohortSize,
        websitePresenceRate: websiteRate,
        phonePresenceRate: phoneRate,
        reputationRate,
        leadWebsitePresence: Boolean(lead.website),
        leadPhonePresence: Boolean(lead.phone),
        leadHasMeaningfulReputation: leadHasReputation,
        comparisonEvidence: [
          `${websiteRate ?? 0}% of ${cohortSize} same-run peers had a listed website`,
          `${phoneRate ?? 0}% of same-run peers had a listed phone number`,
          `${reputationRate ?? 0}% of same-run peers had at least 25 reviews or a 4.0+ rating`,
        ],
        observedAt,
      } satisfies CompetitiveContext,
    };
  });
}
orchestratorEvents.setMaxListeners(100);

const activeExecutingRunIds = new Set<string>();
const pendingTraceWrites = new Set<Promise<void>>();

export async function flushTraceWrites(): Promise<void> {
  await Promise.all(Array.from(pendingTraceWrites));
}

export function emitTrace(event: Omit<TraceEvent, 'id' | 'timestamp'>): TraceEvent {
  const telemetry = getAgentTelemetryContext();
  const fullEvent: TraceEvent = {
    ...event,
    executionId: event.executionId || telemetry?.executionId,
    latencyMs: event.latencyMs ?? (telemetry ? Math.max(0, Date.now() - telemetry.startedMs) : undefined),
    inputTokens: event.inputTokens ?? telemetry?.inputTokens,
    outputTokens: event.outputTokens ?? telemetry?.outputTokens,
    costUsd: event.costUsd ?? telemetry?.costUsd,
    provider: event.provider ?? telemetry?.provider,
    model: event.model ?? telemetry?.model,
    id: `evt_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`,
    timestamp: new Date().toISOString(),
  };

  const write = db.addTraceEvent(fullEvent).then(() => undefined).catch((err) => {
    logger.error({ err: err.message, eventId: fullEvent.id }, 'Failed to persist trace event in database');
  });
  pendingTraceWrites.add(write);
  void write.then(() => pendingTraceWrites.delete(write));
  orchestratorEvents.emit('trace', fullEvent);
  return fullEvent;
}

// Connect rate limit notification to the live trace feed
LLMClient.setRateLimitNotifier((agentName, waitTimeMs, reason) => {
  for (const activeExecutingRunId of activeExecutingRunIds) {
    const seconds = Math.max(1, Math.ceil(waitTimeMs / 1000));
    emitTrace({
      runId: activeExecutingRunId,
      agent: (agentName as AgentRole) || 'human_gate',
      status: 'rate_limited',
      message: `Pacing LLM calls to stay within free-tier quota (${seconds}s wait · ${reason || 'RPM limiter'}). Execution will resume automatically.`,
      data: { waitTimeMs, reason },
    });
  }
});

// Configurable Tier and Qualification Constants
const REJECT_BELOW_SCORE = Number(process.env.REJECT_BELOW_SCORE ?? 45);
const TIER_S_MIN = Number(process.env.TIER_S_MIN ?? 85);
const TIER_A_MIN = Number(process.env.TIER_A_MIN ?? 70);
const TIER_B_MIN = Number(process.env.TIER_B_MIN ?? 60);
const TIER_S_MIN_EVIDENCE = Number(process.env.TIER_S_MIN_EVIDENCE ?? 60);
const LOW_CONFIDENCE_GATE = Number(process.env.LOW_CONFIDENCE_GATE ?? 45);
const MIN_SALES_VALUE_SCORE = Number(process.env.MIN_SALES_VALUE_SCORE ?? 45);

const pipelineCheckpointRank: Partial<Record<LeadStatus, number>> = {
  found: 0,
  verification_required: 0,
  enriching: 1,
  enriched: 2,
  intelligence_gathered: 3,
  scoring: 4,
  scored: 5,
  arbitrating: 6,
  arbitrated: 7,
  drafting: 8,
  drafted: 8,
  awaiting_approval: 9,
};

function checkpointRank(status?: LeadStatus): number {
  return status ? (pipelineCheckpointRank[status] ?? -1) : -1;
}

function evidenceIdsForDimension(claims: LeadTruthClaim[], dimension: keyof ScoringBreakdown): string[] {
  const predicates: Record<keyof ScoringBreakdown, string[]> = {
    websiteOpportunity: ['website_existence', 'website_quality', 'website_audit_score', 'booking_capability', 'mobile_optimization', 'ssl_status', 'conversion_opportunities'],
    commercialValue: ['business_category', 'review_intelligence', 'customer_pain_opportunity', 'conversion_opportunities'],
    abilityToPay: ['review_intelligence', 'marketing_instrumentation', 'hiring_signal', 'business_category'],
    buyingIntentTiming: ['customer_intent_signals', 'customer_pain_opportunity', 'review_intelligence', 'detected_social_platforms'],
    reachability: ['phone_number', 'email_address', 'official_website', 'detected_social_platforms'],
    decisionMakerAccess: [],
    serviceFit: ['business_category', 'commercial_eligibility'],
  };
  return claims.filter((claim) => predicates[dimension].includes(claim.predicate)).map((claim) => claim.id);
}

function evidenceIdsForText(text: string, claims: LeadTruthClaim[]): string[] {
  const words = new Set(String(text || '').toLowerCase().match(/[a-z0-9]{4,}/g) || []);
  if (!words.size) return [];
  return claims.filter((claim) => {
    const claimWords = new Set(`${claim.predicate} ${claim.observation} ${JSON.stringify(claim.value)}`.toLowerCase().match(/[a-z0-9]{4,}/g) || []);
    let overlap = 0;
    for (const word of words) if (claimWords.has(word)) overlap++;
    return overlap >= 2;
  }).map((claim) => claim.id);
}

function attachBuyerClaimEvidence(buyer: BuyerIntelligenceOutput, claims: LeadTruthClaim[]): void {
  buyer.claimEvidenceIds = {
    commercialProblems: evidenceIdsForText(buyer.commercialProblems.join(' '), claims),
    websiteOpportunity: evidenceIdsForText(buyer.websiteOpportunity, claims),
    strongestSalesAngle: evidenceIdsForText(buyer.strongestSalesAngle, claims),
    likelyObjections: evidenceIdsForText(buyer.likelyObjections.join(' '), claims),
    objectionResponses: evidenceIdsForText(buyer.objectionResponses.join(' '), claims),
    recommendedNextAction: evidenceIdsForText(buyer.recommendedNextAction, claims),
  };
}

/**
 * Final ordering signal for the human queue. This is intentionally separate
 * from opportunity score: a large opportunity with weak evidence or no clear
 * buyer should not outrank a slightly smaller but reachable opportunity.
 */
export function computeSalesValueScore(
  finalScore: number,
  evidenceConfidence: number,
  decisionMakerConfidence: number,
  hasVerifiedContact: boolean
): number {
  const score =
    finalScore * 0.65 +
    evidenceConfidence * 0.2 +
    decisionMakerConfidence * 0.1 +
    (hasVerifiedContact ? 5 : 0);
  return Math.max(0, Math.min(100, Math.round(score)));
}

export function computeTier(
  score: number,
  evidenceConfidence: number = 50,
  minViableScore: number = REJECT_BELOW_SCORE
): ConversionTier | null {
  if (score < minViableScore) return null;
  if (score >= TIER_S_MIN) {
    return evidenceConfidence >= TIER_S_MIN_EVIDENCE ? 'S' : 'A';
  }
  if (score >= TIER_A_MIN) return 'A';
  if (score >= TIER_B_MIN) return 'B';
  return 'C';
}

export function adjustEvidenceConfidenceAfterArbitration(baseConfidence: number, arbiter: Pick<ArbiterOutput, 'agrees' | 'arithmeticMismatch' | 'flags' | 'reasoning'>): number {
  if (arbiter.agrees || arbiter.arithmeticMismatch) return Math.max(0, Math.min(100, baseConfidence));
  const arbitrationText = [...(arbiter.flags || []), arbiter.reasoning || ''].join(' ');
  const evidenceConcern = /unsupported|uncorroborated|without .*evidence|evidence (?:gap|warning|integrity)|unverified|over.?scor(?:e|ed).*evidence/i.test(arbitrationText);
  return evidenceConcern ? Math.min(Math.max(0, baseConfidence), 40) : Math.max(0, Math.min(100, baseConfidence));
}

// Zod schemas for strict agent verification during retry-with-reason
const enrichmentSchema = z.object({
  hasWebsite: z.boolean(),
  websiteQuality: z.enum(['none', 'poor', 'decent', 'good', 'excellent']),
  signals: z.array(z.string()).min(1),
  summary: z.string().min(5),
  commercialGaps: z.array(z.string()).optional(),
  conversionGaps: z.array(z.string()).optional(),
  trustGaps: z.array(z.string()).optional(),
  technicalGaps: z.array(z.string()).optional(),
  seoGaps: z.array(z.string()).optional(),
  recommendedImprovements: z.array(z.string()).optional(),
  websiteOpportunitySummary: z.string().optional(),
  promptInjectionDetected: z.boolean().optional(),
  securityWarnings: z.array(z.string()).optional(),
}).passthrough();

const buyerIntelligenceSchema = z.object({
  likelyDecisionMakerRole: z.string().nullable().optional(),
  decisionMakerName: z.string().nullable().optional(),
  decisionMakerNameConfidence: z.number().min(0).max(100).optional(),
  decisionMakerConfidence: z.number().min(0).max(100),
  decisionMakerEvidence: z.array(z.string()),
  likelyContactChannels: z.array(z.string()).min(1),
  contactChannelConfidence: z.number().min(0).max(100),
  businessMaturity: z.enum(['new', 'growing', 'established', 'unknown']),
  // A healthy, well-audited business may have no verified buying trigger.
  // Empty is safer than inventing one to satisfy validation.
  buyingTriggers: z.array(z.string()),
  commercialProblems: z.array(z.string()).min(1),
  websiteOpportunity: z.string().min(5),
  likelyServiceType: z.string().min(3),
  estimatedProjectComplexity: z.enum(['simple', 'standard', 'advanced', 'unknown']),
  estimatedCommercialPotential: z.enum(['low', 'medium', 'high', 'very_high']),
  urgency: z.enum(['low', 'medium', 'high', 'unknown']),
  likelyObjections: z.array(z.string()).min(1),
  objectionResponses: z.array(z.string()).min(1),
  strongestSalesAngle: z.string().min(5),
  recommendedNextAction: z.string().min(5),
  reasoning: z.string().min(5),
  evidence: z
    .array(
      z.object({
        claim: z.string(),
        source: z.string(),
        confidence: z.enum(['low', 'medium', 'high']),
      })
    )
    .min(1),
}).passthrough();

const scoringSchema = z.object({
  score: z.number().min(0).max(100),
  priority: z.enum(['P1', 'P2', 'P3', 'P4', 'REJECT']).optional(),
  evidenceConfidence: z.number().min(0).max(100).optional(),
  reasoning: z.string().min(5),
  websiteOpportunityScore: z.number().min(0).max(25),
  commercialValueScore: z.number().min(0).max(20),
  abilityToPayScore: z.number().min(0).max(15),
  buyingIntentTimingScore: z.number().min(0).max(15),
  directReachabilityScore: z.number().min(0).max(10),
  decisionMakerAccessScore: z.number().min(0).max(10),
  serviceFitScore: z.number().min(0).max(5),
}).passthrough();

const arbiterSchema = z.object({
  agrees: z.boolean(),
  adjustedScore: z.number().nullable().optional(),
  adjustedPriority: z.enum(['P1', 'P2', 'P3', 'P4', 'REJECT']).optional(),
  flags: z.array(z.string()).optional(),
  reasoning: z.string().min(5),
}).passthrough();

const contactStrategySchema = z.object({
  targetRole: z.string().min(1),
  targetIdentityConfidence: z.number().min(0).max(100),
  recommendedChannel: z.enum(['email', 'whatsapp', 'phone', 'instagram', 'facebook', 'linkedin', 'contact_form', 'website', 'avoid']),
  alternativeChannels: z.array(z.string()),
  channelConfidence: z.number().min(0).max(100),
  senderMode: z.enum(['personal', 'agency', 'hybrid', 'not_configured']),
  senderIdentity: z.string().min(1).optional(),
  approach: z.string().min(5),
  strongestAngle: z.string().min(1),
  reason: z.string().min(5),
  decision: z.enum(['contact', 'research_further', 'wait', 'avoid_outreach']),
  researchNeeded: z.array(z.string()),
  risks: z.array(z.string()),
  draftingChannel: z.enum(['email', 'whatsapp']).nullable().optional(),
  draftingAssetType: z.enum(['message_sequence', 'social_dm', 'contact_form_message', 'phone_script', 'research_task', 'none']).optional(),
}).passthrough();

const touchSchema = z.object({
  subject: z.string().nullable(),
  message: z.string().min(5),
  delayDays: z.number().int().min(0),
});

const draftingSchema = z.object({
  channel: z.enum(['whatsapp', 'email']),
  sequence: z
    .object({
      touch1: touchSchema,
      touch2: touchSchema,
      touch3: touchSchema,
    })
    .required(),
  subject: z.string().nullable().optional(),
  message: z.string().min(5).optional(),
  languageNotes: z.string().optional(),
});

/**
 * Executes a full multi-agent orchestration run.
 */
export async function runOrchestration(request: OrchestratorRunRequest): Promise<RunRecord> {
  const runId = `run_${Date.now()}_${Math.random().toString(36).substring(2, 6)}`;
  const limit = Math.min(Math.max(request.limit || 4, 1), 10);
  const processAll = limit >= 10;

  if (request.idempotencyKey) {
    const claim = await db.claimRunRequest(request.idempotencyKey, runId);
    if (!claim.claimed) {
      const existing = await db.getRun(claim.runId);
      if (existing) return existing;
    }
  }

  const runRecord: RunRecord = {
    id: runId,
    category: request.category,
    city: request.city,
    country: request.country,
    mode: request.mode || 'website',
    limit,
    processAll,
    status: 'running',
    totalLeadsFound: 0,
    leadsProcessed: 0,
    disagreementsCount: 0,
    startedAt: new Date().toISOString(),
  };

  await db.createRun(runRecord);

  emitTrace({
    runId,
    agent: 'finder',
    status: 'started',
    message: `Initiating multi-agent lead generation for "${request.category}" in "${request.city}" (${processAll ? 'All usable leads mode' : `Target: ${limit} leads`})`,
    data: { category: request.category, city: request.city, limit, processAll },
  });

  // Run in background without blocking initial HTTP handshake
  executeRunPipeline(runRecord, request).catch(async (err) => {
    logger.error({ err: err.message, stack: err.stack, runId }, 'Fatal run error in orchestrator');
    await db.updateRun(runId, {
      status: 'failed',
      error: err.message || 'Pipeline execution failed',
      completedAt: new Date().toISOString(),
    });
    emitTrace({
      runId,
      agent: 'finder',
      status: 'failed',
      message: `Fatal error in orchestrator: ${err.message || err}`,
    });
  });

  return runRecord;
}

/**
 * Recovers runs left in `running` state after a process restart. Only leads
 * that have not reached a terminal/human-gate state are resumed, and their
 * existing database IDs are reused so recovery cannot create duplicates.
 */
export async function resumeInterruptedRuns(): Promise<void> {
  const runs = await db.listRuns();
  const terminalStatuses = new Set<LeadStatus>([
    'awaiting_approval',
    'qualified_no_contact',
    'verification_required',
    'approved',
    'sent',
    'contacted',
    'replied',
    'interested',
    'not_interested',
    'meeting_booked',
    'proposal_sent',
    'won',
    'lost',
    'nurture',
    'rejected',
  ]);

  for (const run of runs) {
    if (run.status !== 'running' || !(await db.isRunLeaseExpired(run.id))) continue;

    const leads = await db.listLeads(run.id);
    const resumableLeads = leads.filter((lead) => !terminalStatuses.has(lead.status));
    if (leads.length === 0) {
      logger.warn({ runId: run.id }, '[Orchestrator] Resuming interrupted run from discovery because no lead checkpoint was persisted');
      try {
        await executeRunPipeline(run, { category: run.category, city: run.city, country: run.country || '', limit: run.limit, mode: run.mode || 'website' });
      } catch (err: any) {
        await db.updateRun(run.id, {
          status: 'failed',
          error: `Resume discovery failed: ${err.message || String(err)}`,
          completedAt: new Date().toISOString(),
        });
      }
      continue;
    }
    if (resumableLeads.length === 0) {
      await db.updateRun(run.id, {
        status: 'completed',
        completedAt: new Date().toISOString(),
        error: null,
      });
      continue;
    }

    logger.warn({ runId: run.id, resumableCount: resumableLeads.length }, '[Orchestrator] Resuming interrupted run from persisted lead checkpoints');
    try {
      await executeRunPipeline(
        run,
        { category: run.category, city: run.city, country: run.country || '', limit: run.limit, mode: run.mode || 'website' },
        resumableLeads
      );
    } catch (err: any) {
      await db.updateRun(run.id, {
        status: 'failed',
        error: `Resume failed: ${err.message || String(err)}`,
        completedAt: new Date().toISOString(),
      });
      logger.error({ runId: run.id, err: err.message }, '[Orchestrator] Interrupted run recovery failed');
    }
  }
}

/**
 * In-process pipeline executing Finder -> [Enrichment -> Scoring -> Arbiter -> Drafting] sequentially.
 */
async function executeRunPipeline(run: RunRecord, request: OrchestratorRunRequest, resumeLeads?: LeadRecord[]) {
  const runId = run.id;
  const owner = `worker_${process.pid}_${Math.random().toString(36).slice(2, 8)}`;
  const leaseMinutes = Number(process.env.PIPELINE_RUN_LEASE_MINUTES || 10);
  const leaseTtlMs = Math.max(1, leaseMinutes) * 60 * 1000;
  if (!await db.claimRunLease(runId, owner, leaseTtlMs)) {
    logger.warn({ runId }, 'Run already claimed by another worker; skipping duplicate execution');
    return;
  }
  activeExecutingRunIds.add(runId);
  let leaseLost = false;
  const leaseHeartbeat = setInterval(() => {
    void db.renewRunLease(runId, owner, leaseTtlMs).then((renewed) => {
      if (!renewed) {
        leaseLost = true;
        logger.error({ runId, owner }, 'Run lease renewal failed; stopping pipeline before another worker can recover it');
      }
    }).catch((err: any) => {
      leaseLost = true;
      logger.error({ runId, owner, err: err.message }, 'Run lease heartbeat errored');
    });
  }, Math.max(1000, Math.floor(leaseTtlMs / 3)));
  leaseHeartbeat.unref?.();
  const ensureActive = async () => {
    if (leaseLost) throw new Error('Run lease was lost; pipeline stopped to prevent concurrent recovery');
    if (await db.isRunCancelled(runId)) throw new Error('Run cancelled by operator');
  };

  try {
    await ensureActive();
    // 1. Finder Agent (Reads API key strictly from server environment)
    emitTrace({
      runId,
      agent: 'finder',
      status: 'started',
      message: `Querying business listings for "${request.category}" in ${request.city}...`,
    });

    const isResume = Boolean(resumeLeads && resumeLeads.length > 0);
    const finderTelemetry = beginAgentTelemetry('finder', 1, 1, runId);
    let rawLeads: RawLeadData[];
    try {
      rawLeads = await runInAgentTelemetryContext(finderTelemetry, async () => isResume
        ? resumeLeads!.map((lead) => lead.raw)
        : runFinderAgent({
          category: request.category,
          city: request.city,
          country: request.country || request.city.split(',').at(-1)?.trim() || '',
          limit: run.limit,
          runId,
          shouldCancel: () => db.isRunCancelled(runId),
          onProgress: (message, data) => emitTrace({ runId, agent: 'finder', status: 'info', message, data }),
          }));
      finishAgentTelemetry(finderTelemetry, 'success');
    } catch (error) {
      finishAgentTelemetry(finderTelemetry, 'failure', error);
      throw error;
    }

    const finderResult = rawLeads as FinderLeadList;
    if (!rawLeads || rawLeads.length === 0) {
      emitTrace({
        runId,
        agent: 'finder',
        status: 'failed',
        message: finderResult.failures?.length
          ? `Finder completed with provider failures; no leads were returned for category "${request.category}" in "${request.city}".`
          : `No leads were found for category "${request.category}" in "${request.city}".`,
        data: { failures: finderResult.failures || [] },
      });
      await db.updateRun(runId, {
        status: finderResult.failures?.length ? 'completed_degraded' : 'completed',
        totalLeadsFound: 0,
        providerFailureCount: finderResult.failures?.length || 0,
        completedAt: new Date().toISOString(),
      });
      return;
    }

    // Near-misses are evidence-incomplete, not invalid businesses. Keep them
    // in the durable pipeline so disposition logic can route them to Warm or
    // Nurture instead of silently deleting them at the discovery threshold.
    const nearMisses = (finderResult.nearMisses || []).filter((candidate) => !rawLeads.some((lead) => lead.placeId && lead.placeId === candidate.placeId));
    if (nearMisses.length > 0) {
      rawLeads = [...rawLeads, ...nearMisses];
      emitTrace({ runId, agent: 'finder', status: 'info', message: `Retained ${nearMisses.length} evidence-incomplete near-miss candidate(s) for Warm/Nurture routing.` });
    }

    emitTrace({
      runId,
      agent: 'finder',
      status: 'info',
      message: `Finder preserved ${finderResult.nearMisses?.length || 0} near-miss candidate(s) for review.`,
      data: {
        nearMisses: finderResult.nearMisses || [],
        failures: finderResult.failures || [],
      },
    });

    await db.updateRun(runId, { rawCandidatesDiscovered: rawLeads.length });

    // ----------------------------------------------------
    // Cross-Run Deduplication & Lead Identity Resolution
    // ----------------------------------------------------
    const seenPlaceIds = isResume ? new Set<string>() : await db.getSeenPlaceIds();
    const candidateList = isResume ? rawLeads : rawLeads.filter((lead) => !lead.placeId || !seenPlaceIds.has(lead.placeId));
    let skippedCount = rawLeads.length - candidateList.length;
    let uncertainDuplicateCount = 0;

    const freshCandidates: RawLeadData[] = [];
    const cooldownDays = Math.max(1, Number(process.env.LEAD_RECONTACT_COOLDOWN_DAYS || 90));
    const cooldownSince = new Date(Date.now() - cooldownDays * 86400000).toISOString();
    const resumableByPlaceId = new Map(
      (resumeLeads || []).map((lead) => [lead.placeId || lead.raw.placeId, lead])
    );
    for (const lead of candidateList) {
      const match = await db.findExistingLeadIdentity(
        lead.name,
        lead.city || request.city,
        lead.lat,
        lead.lon,
        lead.placeId,
        lead.phone,
        lead.website,
        [lead.socialDiscovery?.instagramHandle, lead.socialProfile?.handle].filter(Boolean) as string[],
        lead.address
      );

      // A resumed checkpoint is allowed to continue when the match is its own
      // persisted identity, but it still performs the reconciliation lookup so
      // newly-created duplicates are not silently missed during recovery.
      if (isResume && match && lead.placeId && match.identity.firstSeenPlaceId === lead.placeId) {
        freshCandidates.push(lead);
        continue;
      }

      if (match) {
        if (match.matchType === 'uncertain_name_city') {
          const recentActivity = await db.getRecentLeadActivity(lead.name, lead.city || request.city, cooldownSince);
          if (recentActivity) {
            skippedCount++;
            logger.info({ name: lead.name, city: lead.city || request.city, status: recentActivity.status, cooldownDays }, '[Finder] Suppressed recently contacted or rejected uncertain duplicate');
            continue;
          }
        }
        if (match.matchType === 'confident_place_id' || match.matchType === 'confident_geo' || match.matchType === 'confident_identity') {
          // Confident match: skip lead (already seen) and record new placeId
          skippedCount++;
          await db.upsertLeadIdentity(
            lead.name,
            lead.city || request.city,
            lead.placeId || match.identity.firstSeenPlaceId,
            lead.category || request.category,
            lead.lat,
            lead.lon,
            false,
            lead.phone,
            lead.website,
            [lead.socialDiscovery?.instagramHandle, lead.socialProfile?.handle].filter(Boolean) as string[],
            lead.address
          );
          continue;
        } else {
          // Uncertain match (name + city match without lat/lon): do NOT auto-merge silently
          lead.possibleDuplicateUnresolved = true;
          uncertainDuplicateCount++;
          await db.upsertLeadIdentity(
            lead.name,
            lead.city || request.city,
            lead.placeId || `unknown_${randomUUID()}`,
            lead.category || request.category,
            lead.lat,
            lead.lon,
            true,
            lead.phone,
            lead.website,
            [lead.socialDiscovery?.instagramHandle, lead.socialProfile?.handle].filter(Boolean) as string[],
            lead.address
          );
          freshCandidates.push(lead);
        }
      } else {
        // Brand new lead identity
        await db.upsertLeadIdentity(
          lead.name,
          lead.city || request.city,
          lead.placeId || `lead_${randomUUID()}`,
          lead.category || request.category,
          lead.lat,
          lead.lon,
          false,
          lead.phone,
          lead.website,
          [lead.socialDiscovery?.instagramHandle, lead.socialProfile?.handle].filter(Boolean) as string[],
          lead.address
        );
        freshCandidates.push(lead);
      }
    }

    if (skippedCount > 0) {
      emitTrace({
        runId,
        agent: 'finder',
        status: 'info',
        message: `Skipped ${skippedCount} already-evaluated lead(s) from previous searches.`,
        data: { skippedCount, totalFetched: rawLeads.length, freshCount: freshCandidates.length },
      });
    }

    // Backfill if too many candidates were filtered out as already-seen (less than 2x limit)
    const allowPaidBackfill = process.env.APIFY_ALLOW_BACKFILL === 'true';
    if (allowPaidBackfill && freshCandidates.length < run.limit * 2 && !rawLeads.some((l) => l.isSynthetic)) {
      emitTrace({
        runId,
        agent: 'finder',
        status: 'info',
        message: `Fresh candidate pool (${freshCandidates.length}) is below target buffer. Querying expanded directory radius for "${request.category}" in ${request.city}...`,
      });

      try {
        const backfillTelemetry = beginAgentTelemetry('finder', 1, 1, runId);
        let expandedRaw: RawLeadData[];
        try {
          expandedRaw = await runInAgentTelemetryContext(backfillTelemetry, () => runFinderAgent({
            category: request.category,
            city: request.city,
            country: request.country || request.city.split(',').at(-1)?.trim() || '',
            limit: run.limit * 8, // expanded search limit to pull a larger candidate pool
            runId,
            onProgress: (message, data) => emitTrace({ runId, agent: 'finder', status: 'info', message, data }),
          }));
          finishAgentTelemetry(backfillTelemetry, 'success');
        } catch (error) {
          finishAgentTelemetry(backfillTelemetry, 'failure', error);
          throw error;
        }

        const existingIds = new Set(freshCandidates.map((l) => l.placeId).filter(Boolean));
        let additionalCount = 0;

        for (const lead of expandedRaw) {
          if (!lead.placeId || seenPlaceIds.has(lead.placeId) || existingIds.has(lead.placeId)) {
            skippedCount++;
            continue;
          }
          const identityMatch = await db.findExistingLeadIdentity(
            lead.name,
            lead.city || request.city,
            lead.lat,
            lead.lon,
            lead.placeId,
            lead.phone,
            lead.website,
            [lead.socialDiscovery?.instagramHandle, lead.socialProfile?.handle].filter(Boolean) as string[],
            lead.address
          );
          if (identityMatch?.matchType === 'confident_place_id' || identityMatch?.matchType === 'confident_geo' || identityMatch?.matchType === 'confident_identity') {
            skippedCount++;
            continue;
          }
          if (identityMatch?.matchType === 'uncertain_name_city') {
            lead.possibleDuplicateUnresolved = true;
            uncertainDuplicateCount++;
          }
          await db.upsertLeadIdentity(
            lead.name,
            lead.city || request.city,
            lead.placeId,
            lead.category || request.category,
            lead.lat,
            lead.lon,
            Boolean(lead.possibleDuplicateUnresolved),
            lead.phone,
            lead.website,
            [lead.socialDiscovery?.instagramHandle, lead.socialProfile?.handle].filter(Boolean) as string[],
            lead.address
          );
          freshCandidates.push(lead);
          existingIds.add(lead.placeId);
          additionalCount++;
        }

        if (additionalCount > 0) {
          emitTrace({
            runId,
            agent: 'finder',
            status: 'info',
            message: `Backfill discovered ${additionalCount} additional fresh candidate(s).`,
          });
        }

      } catch (backfillErr: any) {
        logger.warn({ err: backfillErr.message }, 'Expanded finder backfill failed, proceeding with current fresh candidates');
      }
    }

    const candidatesWithReviews = isResume
      ? freshCandidates
      : await collectInitialReviewEvidence(
        freshCandidates,
        (message, data) => emitTrace({ runId, agent: 'finder', status: 'info', message, data }),
        { localRunId: runId, shouldCancel: async () => { await ensureActive(); return false; } }
      );
    await ensureActive();
    const candidatesWithContext = attachCompetitiveContext(candidatesWithReviews, request.category, request.city);

    // ----------------------------------------------------
    // Progressive Lead Qualification & Yield-Based Scheduling
    // ----------------------------------------------------
    const evaluatedCandidates: RawLeadData[] = [];
    const suppressedCandidates: RawLeadData[] = [];
    for (const lead of candidatesWithContext) {
      const yieldAssessment = evaluateCandidateYield(lead, { category: request.category, city: request.city });
      lead.yieldAssessment = yieldAssessment;
      if (yieldAssessment.yieldBand === 'unviable') {
        suppressedCandidates.push(lead);
      } else {
        evaluatedCandidates.push(lead);
      }
    }

    if (suppressedCandidates.length > 0) {
      emitTrace({
        runId,
        agent: 'finder',
        status: 'info',
        message: `Progressive qualification filtered ${suppressedCandidates.length} unviable/out-of-area candidate(s) before agent processing.`,
        data: {
          suppressedCount: suppressedCandidates.length,
          reasons: suppressedCandidates.map((c) => ({ name: c.name, reason: c.yieldAssessment?.disqualificationReason || 'unviable' })),
        },
      });
    }

    // Partition into active queue (high + medium yield) and near-miss queue
    const activeCandidates = evaluatedCandidates
      .filter((c) => c.yieldAssessment?.yieldBand === 'high' || c.yieldAssessment?.yieldBand === 'medium')
      .sort((a, b) => (b.yieldAssessment?.priorityRank || 0) - (a.yieldAssessment?.priorityRank || 0));

    const nearMissCandidates = evaluatedCandidates
      .filter((c) => c.yieldAssessment?.yieldBand === 'near_miss')
      .sort((a, b) => (b.yieldAssessment?.priorityRank || 0) - (a.yieldAssessment?.priorityRank || 0));

    // High and medium yield candidates run first; near-miss candidates are processed only if target is not met
    const candidateProcessingList = [...activeCandidates, ...nearMissCandidates];
    freshCandidates.splice(0, freshCandidates.length, ...candidateProcessingList);
    const isDemoMode = freshCandidates.some((l) => l.isSynthetic);
    const cohortBenchmark = buildCohortBenchmark(freshCandidates, request.category, request.city);

    await db.updateRun(runId, {
      totalLeadsFound: freshCandidates.length,
      isDemoMode,
    });

    emitTrace({
      runId,
      agent: 'finder',
      status: 'completed',
      message: `Finder registered ${freshCandidates.length} fresh business candidates (${activeCandidates.length} high/medium-yield prioritized, ${nearMissCandidates.length} near-miss buffered)${skippedCount > 0 ? ` (${skippedCount} previously evaluated leads skipped)` : ''}${isDemoMode ? ' (DEMO MODE - synthetic directory)' : ''}. Sourcing data passed to Enrichment.`,
      data: {
        count: freshCandidates.length,
        activeCount: activeCandidates.length,
        nearMissCount: nearMissCandidates.length,
        skippedCount,
        isDemoMode,
        candidates: freshCandidates.map((l) => l.name),
        topYieldScores: activeCandidates.slice(0, 5).map((c) => ({ name: c.name, yield: c.yieldAssessment?.yieldScore, band: c.yieldAssessment?.yieldBand })),
      },
    });

    let disagreementsCount = 0;
    let leadsProcessed = 0;
    let contactReadyCount = 0;
    let manualReadyCount = 0;
    let researchOnlyCount = 0;
    let heldCount = 0;
    let avoidedCount = 0;
    let failedCount = 0;
    let manualAssetCount = 0;
    const processAllCandidates = Boolean(run.processAll || run.limit >= 10);
    const targetQualified = processAllCandidates ? Number.POSITIVE_INFINITY : run.limit;
    const requestedFloor =
      typeof request.minQualifyingScore === 'number' && Number.isFinite(request.minQualifyingScore)
        ? Math.min(100, Math.max(0, request.minQualifyingScore))
        : undefined;

    // The default remains sequential because qualification targets and durable
    // checkpoints are shared run state. Operators may opt into a small bounded
    // worker pool; all provider budgets, rate limiters, leases, and DB claims
    // remain shared guards, so this never creates an unbounded fan-out.
    const configuredLeadConcurrency = Number(process.env.PIPELINE_LEAD_CONCURRENCY || 1);
    const requestedLeadConcurrency = Math.min(4, Math.max(1, Number.isFinite(configuredLeadConcurrency) ? Math.floor(configuredLeadConcurrency) : 1));
    // Do not parallelize a run whose requested target is smaller than the
    // candidate pool: several leads could pass the shared target check before
    // The first worker increments contactReadyCount/manualReadyCount. This keeps the target exact.
    const leadConcurrency = requestedLeadConcurrency > 1 && targetQualified >= freshCandidates.length ? requestedLeadConcurrency : 1;
    if (requestedLeadConcurrency > 1 && leadConcurrency === 1) {
      emitTrace({ runId, agent: 'human_gate', status: 'info', message: 'Keeping lead processing sequential because the qualification target is smaller than the candidate pool; this prevents parallel workers from overshooting the target.' });
    } else if (leadConcurrency > 1) {
      emitTrace({ runId, agent: 'human_gate', status: 'info', message: `Lead worker pool enabled with concurrency ${leadConcurrency}; provider rate and budget guards remain shared.` });
    }
    let nextCandidateIndex = 0;
    const updateLeadStatusChecked = async (leadId: string, status: LeadStatus, extra?: Partial<LeadRecord>, source = 'system') => {
      const updated = await db.updateLeadStatus(leadId, status, extra, source);
      if (!updated) throw new Error(`Lead status write did not persist for ${leadId} -> ${status}`);
      return updated;
    };
    const updateLeadChecked = async (leadId: string, updates: Partial<LeadRecord>) => {
      const updated = await db.updateLead(leadId, updates);
      if (!updated) throw new Error(`Lead update did not persist for ${leadId}`);
      return updated;
    };
    const processCandidateWork = async (raw: RawLeadData, candidateIndex: number) => {
      await ensureActive();
      if (!processAllCandidates && contactReadyCount + manualReadyCount >= targetQualified) {
        emitTrace({
          runId,
          agent: 'human_gate',
          status: 'info',
          message: `Reached target of ${targetQualified} qualifying leads. Skipping remaining ${freshCandidates.length - candidateIndex} unprocessed candidates in the pool.`,
        });
        return;
      }

      // Safety net for any source that bypasses finder filtering. Public-sector
      // and other explicitly excluded entities must never consume LLM calls.
      const initialPursuit = canPursueLead(raw);
      if (initialPursuit.decision === 'suppress') {
        emitTrace({
          runId,
          agent: 'finder',
          status: 'info',
          message: `Excluded non-commercial candidate "${raw.name}" before agent processing: ${initialPursuit.reason}`,
          data: { eligibility: raw.commercialEligibility, reasons: raw.eligibilityReasons || [] },
        });
        return;
      }

      const existingResumeLead = isResume
        ? resumableByPlaceId.get(raw.placeId)
        : undefined;
      const leadId = existingResumeLead?.id || `lead_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`;
      const initialLead: LeadRecord = {
        id: leadId,
        runId,
        mode: run.mode || request.mode || 'website',
        placeId: raw.placeId,
        status: 'found',
        raw,
        yieldScore: raw.yieldAssessment?.yieldScore,
        yieldBand: raw.yieldAssessment?.yieldBand,
        isSynthetic: Boolean(raw.isSynthetic),
        possibleDuplicateUnresolved: Boolean(raw.possibleDuplicateUnresolved),
        categoryUnverified: Boolean(raw.categoryUnverified),
        verificationStatus: raw.verificationStatus,
        verificationReasons: raw.verificationReasons,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };

      if (!existingResumeLead) {
        const created = await db.createLead(initialLead);
        if (!created) throw new Error(`Lead creation did not persist for ${leadId}`);
      } else {
        // Preserve the durable checkpoint. Recovered leads resume from their
        // last completed stage instead of being reset to `found`.
        await updateLeadChecked(leadId, { errorMessage: null, raw });
        if (existingResumeLead.status === 'failed') {
        await updateLeadStatusChecked(leadId, 'enriching', { errorMessage: null }, 'recovery');
        }
      }
      await db.appendTruthClaims(buildLeadTruthClaims(leadId, raw));

      // An explicitly outside-area candidate is a hard stop. An unverified
      // location is not a negative finding: enrichment can verify it from the
      // official site, social profile, map link, phone country, or other
      // observed evidence, so it must reach that cheap verification stage.
      if (raw.geographyStatus === 'outside_requested_area') {
        const reason = raw.geographyStatus === 'outside_requested_area'
          ? 'Candidate is outside the requested geographic area'
          : 'Candidate geography could not be verified from the discovery evidence';
        await updateLeadStatusChecked(leadId, 'verification_required', {
          verificationStatus: 'needs_review',
          verificationReasons: [...(raw.verificationReasons || []), reason],
          errorMessage: reason,
        });
        emitTrace({
          runId,
          leadId,
          leadName: raw.name,
          agent: 'human_gate',
          status: 'info',
          message: `Review required for "${raw.name}" before enrichment: ${reason}.`,
          data: { gateReason: 'geography_verification', geographyStatus: raw.geographyStatus },
        });
        return;
      }

      const recoveredRank = checkpointRank(existingResumeLead?.status === 'failed' ? 'enriching' : existingResumeLead?.status);

      const externalLeadText = [
        raw.name,
        raw.category,
        raw.address,
        raw.website,
        ...(raw.discoveryEvidence || []),
        ...(raw.eligibilityReasons || []),
        ...(raw.socialProfile ? [raw.socialProfile.bio, raw.socialProfile.linkedWebsiteOrContact] : []),
      ];
      if (externalLeadText.some((value) => containsPromptInjection(value))) {
        const reason = 'Instruction-like text detected in external lead metadata; manual verification required';
        await updateLeadStatusChecked(leadId, 'verification_required', {
          verificationStatus: 'needs_review',
          verificationReasons: [...(raw.verificationReasons || []), reason],
          errorMessage: reason,
        });
        emitTrace({
          runId,
          leadId,
          leadName: raw.name,
          agent: 'human_gate',
          status: 'info',
          message: 'Instruction-like external lead metadata detected. Expensive agents skipped pending manual verification.',
          data: { securityWarning: reason },
        });
        return;
      }

      emitTrace({
        runId,
        leadId,
        leadName: raw.name,
        agent: 'finder',
        status: 'completed',
        message: `Candidate registered: "${raw.name}" (${raw.address})`,
        data: { lead: raw },
      });

      if (raw.possibleDuplicateUnresolved) {
        emitTrace({
          runId,
          leadId,
          leadName: raw.name,
          agent: 'finder',
          status: 'info',
          message: `Possible duplicate of an existing lead — flagged for review, not auto-merged`,
          data: { candidate: raw.name, city: raw.city },
        });
      }

      // An uncertain identity is not safe for automated enrichment or
      // outreach. Preserve it for a human decision and stop this lead here.
      if (raw.possibleDuplicateUnresolved) {
        await updateLeadStatusChecked(leadId, 'verification_required', {
          errorMessage: 'Possible duplicate identity requires human resolution before agent processing',
        });
        emitTrace({
          runId,
          leadId,
          leadName: raw.name,
          agent: 'human_gate',
          status: 'info',
          message: `Possible duplicate "${raw.name}" held for human identity resolution; expensive agents were skipped.`,
          data: { possibleDuplicateUnresolved: true },
        });
        return;
      }

      // Any directory-sourced candidate whose deterministic eligibility pass
      // is inconclusive gets one lightweight eligibility pass.
      const isDirectoryCandidate =
        raw.discoverySource === 'apify_google_maps' ||
        raw.discoverySource === 'directory' ||
        raw.discoverySource === 'google_maps' ||
        (raw.discoverySources || []).some((source) => source === 'apify_google_maps' || source === 'google_maps' || source === 'directory');
      const isAmbiguousDirectoryCandidate =
        raw.commercialEligibility === 'needs_review' &&
        isDirectoryCandidate;

      if (isAmbiguousDirectoryCandidate) {
        emitTrace({
          runId,
          leadId,
          leadName: raw.name,
          agent: 'finder',
          status: 'started',
          message: `Resolving commercial eligibility for ambiguous directory candidate "${raw.name}"...`,
        });
        const eligibilityTelemetry = beginAgentTelemetry('eligibility', 1, 1, runId, leadId);
        let eligibility;
        try {
          eligibility = await runInAgentTelemetryContext(eligibilityTelemetry, () => runEligibilityAgent(raw));
          finishAgentTelemetry(eligibilityTelemetry, 'success');
        } catch (error) {
          finishAgentTelemetry(eligibilityTelemetry, 'failure', error);
          const reason = 'Commercial eligibility verification failed; manual review is required before expensive agents can run';
          await updateLeadStatusChecked(leadId, 'verification_required', {
            errorMessage: reason,
            verificationStatus: 'needs_review',
            verificationReasons: [...(raw.verificationReasons || []), reason],
          });
          emitTrace({
            runId,
            leadId,
            leadName: raw.name,
            agent: 'human_gate',
            status: 'info',
            message: `Review required for "${raw.name}" because commercial eligibility could not be resolved.`,
            data: { gateReason: 'eligibility_resolution_failed', error: error instanceof Error ? error.message : String(error) },
          });
          return;
        }
        Object.assign(raw, {
          entityType: eligibility.entityType,
          commercialEligibility: eligibility.commercialEligibility,
          eligibilityConfidence: eligibility.confidence,
          eligibilityReasons: eligibility.reasons,
          eligibilityEvidence: eligibility.evidence,
          eligibilityDecision: eligibility.decision,
          operatingStatus: eligibility.operatingStatus,
          procurementModel: eligibility.procurementModel,
          eligibilityReasonCodes: eligibility.reasonCodes,
          eligibilityStructuredEvidence: eligibility.structuredEvidence,
          eligibilityMissingEvidence: eligibility.missingEvidence,
          eligibilityConflicts: eligibility.conflicts,
          eligibilityRecheckAfter: eligibility.recheckAfter,
        });
        await updateLeadChecked(leadId, { raw });
        await db.appendTruthClaims(buildLeadTruthClaims(leadId, raw));
        emitTrace({
          runId,
          leadId,
          leadName: raw.name,
          agent: 'finder',
          status: 'completed',
          message: `Eligibility resolved as [${raw.commercialEligibility}] for "${raw.name}" (${eligibility.confidence}% confidence).`,
          data: { eligibility },
        });
      }

      const postPursuit = canPursueLead(raw);
      if (postPursuit.decision === 'suppress') {
        await updateLeadStatusChecked(leadId, 'rejected', {
          errorMessage: `Excluded before expensive agents: ${postPursuit.reason}`,
          rejectedAt: new Date().toISOString(),
        });
        emitTrace({
          runId,
          leadId,
          leadName: raw.name,
          agent: 'human_gate',
          status: 'info',
          message: `Excluded "${raw.name}" after eligibility review; enrichment and sales agents were skipped (${postPursuit.reason}).`,
          data: { eligibility: raw.commercialEligibility, reasons: raw.eligibilityReasons || [] },
        });
        return;
      }

      if (postPursuit.decision === 'wait') {
        await updateLeadStatusChecked(leadId, 'verification_required', {
          errorMessage: postPursuit.reason,
        });
        emitTrace({
          runId,
          leadId,
          leadName: raw.name,
          agent: 'human_gate',
          status: 'info',
          message: `Outreach paused for "${raw.name}" (${postPursuit.reason}).`,
          data: { gateReason: 'temporarily_closed', eligibility: raw.commercialEligibility },
        });
        return;
      }

      // Remaining ambiguous candidates are surfaced for human verification,
      // but do not proceed through enrichment, buyer intelligence, scoring, or drafting.
      const eligibilityEvidenceInsufficient =
        raw.commercialEligibility === 'eligible' &&
        (raw.entityType === 'unknown' || (raw.eligibilityConfidence ?? 0) < 70 || !(raw.eligibilityEvidence || []).length);
      let gateReason:
        | 'commercial_eligibility_unresolved'
        | 'eligibility_evidence_insufficient'
        | 'category_unverified'
        | 'web_identity_unverified'
        | 'social_identity_unverified'
        | undefined;
      if (raw.commercialEligibility === 'needs_review') gateReason = 'commercial_eligibility_unresolved';
      else if (eligibilityEvidenceInsufficient) gateReason = 'eligibility_evidence_insufficient';
      else if (raw.categoryUnverified) gateReason = 'category_unverified';
      else if (raw.verificationStatus === 'web_unverified') gateReason = 'web_identity_unverified';
      else if (raw.verificationStatus === 'social_unverified') gateReason = 'social_identity_unverified';

      const canBeResolvedByEnrichment = gateReason === 'category_unverified' || gateReason === 'web_identity_unverified' || gateReason === 'social_identity_unverified';
      if (gateReason && !canBeResolvedByEnrichment) {
        await updateLeadStatusChecked(leadId, 'verification_required', {
          errorMessage: eligibilityEvidenceInsufficient
            ? 'Commercial eligibility lacks sufficient confidence or evidence for pipeline entry'
            : 'Commercial eligibility or source identity requires manual verification before agent processing',
        });
        emitTrace({
          runId,
          leadId,
          leadName: raw.name,
          agent: 'human_gate',
          status: 'info',
          message: `Review required for "${raw.name}". Expensive agents were skipped until commercial eligibility is confirmed.`,
          data: {
            gateReason,
            eligibility: raw.commercialEligibility,
            entityType: raw.entityType,
            reasons: raw.eligibilityReasons || raw.verificationReasons || [],
            evidence: raw.eligibilityEvidence || [],
          },
        });
        return;
      }
      if (canBeResolvedByEnrichment) {
        emitTrace({
          runId,
          leadId,
          leadName: raw.name,
          agent: 'enrichment',
          status: 'info',
          message: `Continuing enrichment for "${raw.name}" so website/social/category uncertainty can be resolved before final gating.`,
          data: { gateReason },
        });
      }

      try {
        // ----------------------------------------------------
        // 2. ENRICHMENT AGENT
        // ----------------------------------------------------
        // Persist the stage transition before invoking enrichment. The state
        // machine intentionally requires found -> enriching -> enriched.
        if (recoveredRank < checkpointRank('enriching')) {
          await updateLeadStatusChecked(leadId, 'enriching', { errorMessage: null });
        }
        emitTrace({
          runId,
          leadId,
          leadName: raw.name,
          agent: 'enrichment',
          status: 'started',
          message: `Inspecting digital presence and technical signals for "${raw.name}"...`,
        });

        const enrichment = existingResumeLead?.enrichment || await withRetryAndReason<EnrichmentOutput>(
          async (feedback) => {
            if (feedback) {
              logger.info({ agent: 'enrichment', lead: raw.name, feedback }, 'Retrying with feedback');
            }
            return runEnrichmentAgent(raw, feedback, (message, data) => emitTrace({
              runId,
              leadId,
              leadName: raw.name,
              agent: 'enrichment',
              status: 'info',
              message,
              data,
            }));
          },
          {
            agentName: 'enrichment',
            schema: enrichmentSchema as any,
            onRetry: (attempt, reason) => {
              emitTrace({
                runId,
                leadId,
                leadName: raw.name,
                agent: 'enrichment',
                status: 'retrying',
                message: `Enrichment retry attempt ${attempt}: ${reason}`,
              });
            },
          }
        );
        await ensureActive();

        // Standalone visual pass: selectively triggered for high-potential or ambiguous websites
        let visualAudit = raw.visualAudit;
        if (!visualAudit) {
          if (shouldPerformDeepVisualAudit(raw, enrichment)) {
            visualAudit = await runVisualAuditAgent(raw, enrichment);
          } else {
            visualAudit = {
              status: 'skipped',
              analyzedAt: new Date().toISOString(),
              websiteUrl: raw.website || 'none',
              screenshotPaths: {},
              visualQuality: 'unknown',
              visualQualityReason: 'Deep visual inspection skipped (unambiguous crawl or low-yield candidate)',
              maintenanceStatus: 'unknown',
              maintenanceReason: 'Visual audit skipped to conserve resources',
              layoutUsabilityIssues: [],
              mobileSpecificProblems: [],
              textBakedIntoImages: [],
              photographyType: 'unknown',
              photographyReason: 'Visual audit skipped',
              brandingConsistency: 'unknown',
              brandingReason: 'Visual audit skipped',
              visualTrustBadges: [],
              visualDeficiencies: [],
              evidenceSummary: 'Visual audit skipped to conserve browser and vision LLM resources.',
            };
          }
        }
        raw.visualAudit = visualAudit;
        await updateLeadChecked(leadId, { raw, enrichment, visualAudit });
        emitTrace({
          runId,
          leadId,
          leadName: raw.name,
          agent: 'enrichment',
          status: 'info',
          message: `Visual website audit ${visualAudit.status} for "${raw.name}".`,
          data: { visualAudit },
        });

        let truthClaims = buildLeadTruthClaims(leadId, raw, enrichment);
        enrichment.truthClaimIds = truthClaims.map((claim) => claim.id);
        await db.appendTruthClaims(truthClaims);
        if (recoveredRank < checkpointRank('enriched')) await updateLeadStatusChecked(leadId, 'enriched', { enrichment });

        emitTrace({
          runId,
          leadId,
          leadName: raw.name,
          agent: 'enrichment',
          status: 'completed',
          message: `Enrichment complete. Quality: [${enrichment.websiteQuality.toUpperCase()}]. ${enrichment.summary}`,
          data: { enrichment },
        });

        const reviewIntel = enrichment.reviewIntelligence;
        if (reviewIntel) {
          const themeSummary = reviewIntel.themes.length
            ? reviewIntel.themes.slice(0, 3).map((theme) => `${theme.theme} (${theme.count})`).join(', ')
            : 'no complaint themes detected';
          emitTrace({
            runId,
            leadId,
            leadName: raw.name,
            agent: 'enrichment',
            status: 'info',
            message: `Google Reviews analyzed: ${reviewIntel.analyzedReviewCount} sampled review(s); ${themeSummary}. ${reviewIntel.unansweredNegativeReviewCount} negative review(s) had no observed owner response.`,
            data: {
              reviewIntelligence: reviewIntel,
              digitalPainOpportunity: enrichment.digitalPainOpportunity || null,
            },
          });
        }

        // External content that resembles instructions is an integrity
        // failure, not a sales signal. Stop before buyer intelligence,
        // scoring, or drafting can amplify it.
        if (enrichment.promptInjectionDetected) {
          await updateLeadStatusChecked(leadId, 'verification_required', {
            enrichment,
            verificationStatus: 'needs_review',
            verificationReasons: [
              ...(raw.verificationReasons || []),
              ...(enrichment.securityWarnings || ['Instruction-like external content detected during crawl']),
            ],
          });
          emitTrace({
            runId,
            leadId,
            leadName: raw.name,
            agent: 'human_gate',
            status: 'info',
            message: 'External content contained instruction-like text. Lead held for manual verification; downstream agents skipped.',
            data: { securityWarnings: enrichment.securityWarnings || [] },
          });
          return;
        }

        // Website-linked socials are discovered during enrichment, after the
        // Finder social pass has already run. Promote those links onto the raw
        // lead before the selected social scraper is invoked.
        const websiteSocialLinks = (enrichment.detectedSocialUrls || []).map((url) => {
          const lower = url.toLowerCase();
          const platform = lower.includes('facebook.com') ? 'facebook'
            : lower.includes('instagram.com') ? 'instagram'
            : lower.includes('linkedin.com') ? 'linkedin'
            : lower.includes('youtube.com') ? 'youtube'
            : lower.includes('tiktok.com') ? 'tiktok'
            : (lower.includes('twitter.com') || lower.includes('x.com')) ? 'x'
            : null;
          return platform ? { platform, url, source: 'website' as const } : null;
        }).filter(Boolean) as NonNullable<RawLeadData['socialLinks']>;
        if (websiteSocialLinks.length > 0) {
          raw.socialLinks = Array.from(new Map([...(raw.socialLinks || []), ...websiteSocialLinks].map((link) => [`${link.platform}:${link.url}`, link])).values());
          const socialUpdated = await enrichLeadWithApifySocial(raw, { priority: (raw.prequalificationScore || 0) >= 75 ? 'P1' : 'P2' });
          Object.assign(raw, socialUpdated);
          await updateLeadChecked(leadId, { raw });
          emitTrace({
            runId,
            leadId,
            leadName: raw.name,
            agent: 'enrichment',
            status: 'info',
            message: `Website-linked social profile(s) found for "${raw.name}"; selected social enrichment was applied.`,
            data: { provider: 'website_links', socialLinks: raw.socialLinks.map((link) => ({ platform: link.platform, url: link.url })) },
          });
        }

        const unresolvedIdentityOrCategory = raw.categoryUnverified ||
          raw.verificationStatus === 'web_unverified' ||
          raw.verificationStatus === 'social_unverified';
        if (unresolvedIdentityOrCategory) {
          const reason = raw.categoryUnverified
            ? 'Business category remains unverified after enrichment'
            : 'Business identity remains unverified after enrichment';
          await updateLeadStatusChecked(leadId, 'verification_required', {
            verificationStatus: 'needs_review',
            verificationReasons: [...(raw.verificationReasons || []), reason],
            errorMessage: reason,
            raw,
            enrichment,
          });
          emitTrace({
            runId,
            leadId,
            leadName: raw.name,
            agent: 'human_gate',
            status: 'info',
            message: `Review required for "${raw.name}" after enrichment: ${reason}.`,
            data: { gateReason: raw.categoryUnverified ? 'category_unverified' : 'identity_unverified' },
          });
          return;
        }

        // ----------------------------------------------------
        // 2b. CONTACT & DECISION-MAKER RESEARCH (Prior to Buyer Intel & Scoring)
        // ----------------------------------------------------
        await ensureActive();
        if (!raw.decisionMakerResearch) {
          try {
            const researchedDecisionMaker = await researchDecisionMaker(raw);
            if (researchedDecisionMaker) {
              raw.decisionMakerResearch = researchedDecisionMaker;
              await updateLeadChecked(leadId, { raw });
            }
          } catch (error) {
            logger.warn({ lead: raw.name, err: error instanceof Error ? error.message : String(error) }, '[BuyerIntel] Decision-maker research failed gracefully');
          }
        }

        raw.contactVerification = assessContactVerification(raw, enrichment);
        emitTrace({
          runId,
          leadId,
          leadName: raw.name,
          agent: 'contact_strategy',
          status: 'info',
          message: `Researching contact routes for "${raw.name}" (official-site evidence first, paid fallbacks only when eligible).`,
          data: { provider: 'contact_research', score: raw.prequalificationScore || 50, minimumScore: Number(process.env.CONTACT_RESEARCH_MIN_SCORE || 55) },
        });
        await ensureActive();
        const persistedContactResearch = existingResumeLead?.enrichment?.contactResearch;
        const reusablePersistedResearch = persistedContactResearch?.some((record) => record.status === 'completed' || Boolean(record.email) || typeof record.phoneValid === 'boolean');
        const contactResearch: ContactResearchResult = reusablePersistedResearch
          ? {
              records: persistedContactResearch!,
              email: enrichment.detectedEmail || null,
              emailStatus: persistedContactResearch.find((record) => record.email === enrichment.detectedEmail)?.emailStatus || null,
              phoneLineType: raw.contactVerification.phoneLineType || null,
              phoneValid: raw.contactVerification.phoneValid ?? null,
              phoneNormalized: raw.contactVerification.phoneNormalized || null,
            }
          : await researchContacts(raw, enrichment, raw.prequalificationScore || 50);
        await ensureActive();
        emitTrace({
          runId,
          leadId,
          leadName: raw.name,
          agent: 'contact_strategy',
          status: 'info',
          message: contactResearch.records.length
            ? `${reusablePersistedResearch ? 'Reused persisted' : 'Contact research completed'} for "${raw.name}": ${contactResearch.records.map((record) => `${record.provider} ${record.status}`).join(', ')}.`
            : `No additional contact provider was used for "${raw.name}".`,
          data: { provider: 'contact_research', reusedFromCheckpoint: Boolean(reusablePersistedResearch), records: contactResearch.records.map((record) => ({ provider: record.provider, status: record.status, emailStatus: record.emailStatus, phoneValid: record.phoneValid, phoneLineType: record.phoneLineType })) },
        });
        if (contactResearch.records.length) {
          enrichment.contactResearch = reusablePersistedResearch
            ? persistedContactResearch!
            : [...(enrichment.contactResearch || []), ...contactResearch.records];
          if (contactResearch.email && !enrichment.detectedEmail) {
            enrichment.detectedEmail = contactResearch.email;
            const emailProvider = contactResearch.records.find((record) => record.email === contactResearch.email)?.provider || 'contact research provider';
            enrichment.emailEvidence = [...(enrichment.emailEvidence || []), `Email discovered by ${emailProvider} for the confirmed business domain; validation status: ${contactResearch.emailStatus || 'unknown'}.`];
            enrichment.contactDiscovery = enrichment.contactDiscovery || { emails: [], phones: [], contactPages: [], contactForms: [], whatsappLinks: [], researchedAt: new Date().toISOString() };
            enrichment.contactDiscovery.emails.push({ value: contactResearch.email, kind: 'email', sourceUrl: raw.website || '', source: 'search', observedAt: new Date().toISOString(), match: 'official_domain' });
          }
          const providerEmail = contactResearch.emailStatus === 'valid';
          if (providerEmail) raw.contactVerification.email = 'provider_verified';
          if (contactResearch.emailStatus === 'invalid' || contactResearch.emailStatus === 'disposable') raw.contactVerification.email = 'invalid';
          if (contactResearch.email) raw.contactVerification.hasUsablePath = true;
          if (contactResearch.phoneLineType) raw.contactVerification.phoneLineType = contactResearch.phoneLineType;
          if (contactResearch.phoneNormalized) raw.contactVerification.phoneNormalized = contactResearch.phoneNormalized;
          if (typeof contactResearch.phoneValid === 'boolean') {
            raw.contactVerification.phoneValid = contactResearch.phoneValid;
            raw.contactVerification.phone = contactResearch.phoneValid ? 'provider_verified' : 'invalid';
            raw.contactVerification.phoneReachability = contactResearch.phoneValid ? 'likely_valid' : 'unknown';
            if (contactResearch.phoneValid) raw.contactVerification.hasUsablePath = true;
          }
          const providerVerifiedEmail = contactResearch.emailStatus === 'valid' || contactResearch.records.some((record) => record.email === enrichment.detectedEmail && record.emailStatus === 'valid');
          const providerVerifiedPhone = contactResearch.phoneValid === true;
          raw.contactVerification.hasActuallyVerifiedPath = raw.contactVerification.hasActuallyVerifiedPath || providerVerifiedEmail || providerVerifiedPhone;
          const refreshedClaims = buildLeadTruthClaims(leadId, raw, enrichment).filter((claim) => !truthClaims.some((existing) => existing.id === claim.id));
          if (refreshedClaims.length) {
            truthClaims = [...truthClaims, ...refreshedClaims];
            await db.appendTruthClaims(refreshedClaims);
          }
          enrichment.truthClaimIds = truthClaims.map((claim) => claim.id);
        }
        await updateLeadChecked(leadId, { raw, enrichment });

        // ----------------------------------------------------
        // 2. SIGNAL HARVEST + MONEY/PAIN GATES (before expensive LLM agents)
        // ----------------------------------------------------
        const mode = (run.mode || request.mode || 'website') as LeadGenMode;
        const preStage2OutreachCount = await db.countRecentMarketOutreach(raw.city || request.city, cooldownSince, raw.category || request.category);
        const preStage2OutreachLimit = Math.max(1, Number(process.env.MARKET_MAX_RECENT_OUTREACH || 75));
        const harvest = await harvestSignals({ runId, leadId, mode, raw, enrichment, cohort: cohortBenchmark, allowMetered: preStage2OutreachCount !== null && preStage2OutreachCount < preStage2OutreachLimit });
        await db.saveLeadSignals(leadId, runId, mode, harvest);
        const harvestedDisposition = classifyLeadDisposition({ raw, enrichment, harvest });
        await updateLeadChecked(leadId, {
          raw,
          enrichment,
          mode,
          moneyScore: harvest.moneyScore,
          painScore: harvest.painScore,
          signalHarvest: harvest,
          disposition: harvestedDisposition.disposition,
          contactabilityGrade: harvestedDisposition.contactabilityGrade,
          contactRoutes: harvestedDisposition.routes,
          nextReviewAt: harvestedDisposition.nextReviewAt,
          currentTrigger: harvestedDisposition.reason,
        });
        const gateEvaluation = evaluateGates({
          mode,
          signals: harvest.signals,
          harvest,
          enrichment,
          raw,
          estimatedDealValue: Number.MAX_SAFE_INTEGER,
          placeBusinessStatus: raw.businessStatus || null,
        });
        if (!gateEvaluation.allPassed) {
          const definition = getModeDefinition(mode);
          const failingGate = gateEvaluation.gateResults.find((gate) => !gate.passed);
          const assessment: OfferAssessment = {
            mode,
            verdict: 'deprioritize',
            offerTier: null,
            primaryOffer: definition.primaryOfferFamily,
            pitchAngle: '',
            proofAssetSpec: null,
            estimatedDealValue: getBaseDealValue(raw.category),
            monthlyFeeTarget: definition.monthlyFeeTarget,
            moneyScore: harvest.moneyScore,
            painScore: harvest.painScore,
            gateResults: gateEvaluation.gateResults,
            confidence: 0,
            reasoning: `Deprioritized at the ${failingGate?.gate || 'qualification'} gate: ${failingGate?.reason || 'gate failed'}`,
            evidenceUsed: failingGate?.evidence || [],
            assessedAt: new Date().toISOString(),
          };
          await db.saveOfferAssessment(leadId, runId, assessment);
          const disposition = classifyLeadDisposition({ raw, enrichment, harvest });
          const retainedStatus: LeadStatus = disposition.disposition === 'nurture' ? 'nurture' : 'verification_required';
          if (disposition.disposition === 'reject') {
            await updateLeadStatusChecked(leadId, 'rejected', { mode, offerAssessment: assessment, disposition: 'reject', contactabilityGrade: disposition.contactabilityGrade, contactRoutes: disposition.routes, rejectedAt: new Date().toISOString(), errorMessage: assessment.reasoning }, 'disposition');
          } else {
            await updateLeadStatusChecked(leadId, retainedStatus, {
              mode,
              offerAssessment: assessment,
              disposition: disposition.disposition,
              contactabilityGrade: disposition.contactabilityGrade,
              contactRoutes: disposition.routes,
              nextReviewAt: disposition.nextReviewAt,
              currentTrigger: disposition.reason,
              errorMessage: assessment.reasoning,
            }, 'disposition');
          }
          avoidedCount++;
          emitTrace({ runId, leadId, leadName: raw.name, agent: 'signal_harvest', status: 'info', message: `Qualification routed "${raw.name}" to ${disposition.disposition} rather than deleting it.`, data: { gateResults: gateEvaluation.gateResults, disposition } });
          return;
        }

        emitTrace({
          runId,
          leadId,
          leadName: raw.name,
          agent: 'buyer_intelligence',
          status: 'started',
          message: `Analyzing commercial buying triggers, decision-maker pathways & sales angle for "${raw.name}"...`,
        });

        const buyerIntelligence = existingResumeLead?.buyerIntelligence || await withRetryAndReason<BuyerIntelligenceOutput>(
          async (feedback) => {
            if (feedback) {
              logger.info({ agent: 'buyer_intelligence', lead: raw.name, feedback }, 'Retrying with feedback');
            }
            return runBuyerIntelligenceAgent(raw, enrichment, feedback);
          },
          {
            agentName: 'buyer_intelligence',
            schema: buyerIntelligenceSchema as any,
            onRetry: (attempt, reason) => {
              emitTrace({
                runId,
                leadId,
                leadName: raw.name,
                agent: 'buyer_intelligence',
                status: 'retrying',
                message: `Buyer Intelligence retry attempt ${attempt}: ${reason}`,
              });
            },
          }
        );
        await ensureActive();
        const verifiedDecisionMaker = extractVerifiedDecisionMaker(raw);
        if (verifiedDecisionMaker) {
          buyerIntelligence.decisionMakerName = verifiedDecisionMaker.name;
          buyerIntelligence.decisionMakerNameConfidence = verifiedDecisionMaker.confidence;
          buyerIntelligence.likelyDecisionMakerRole = verifiedDecisionMaker.role;
          buyerIntelligence.decisionMakerConfidence = Math.max(buyerIntelligence.decisionMakerConfidence || 0, verifiedDecisionMaker.confidence);
          buyerIntelligence.decisionMakerEvidence = Array.from(new Set([...(buyerIntelligence.decisionMakerEvidence || []), verifiedDecisionMaker.evidence]));
        }
        buyerIntelligence.truthClaimIds = truthClaims.map((claim) => claim.id);
        attachBuyerClaimEvidence(buyerIntelligence, truthClaims);

        if (recoveredRank < checkpointRank('intelligence_gathered')) await updateLeadStatusChecked(leadId, 'intelligence_gathered', { buyerIntelligence });

        emitTrace({
          runId,
          leadId,
          leadName: raw.name,
          agent: 'buyer_intelligence',
          status: 'completed',
          message: `Buyer Intelligence gathered. Maturity: [${buyerIntelligence.businessMaturity.toUpperCase()}], Potential: [${buyerIntelligence.estimatedCommercialPotential.toUpperCase()}], Decision Maker: [${buyerIntelligence.likelyDecisionMakerRole || 'Owner/Manager'} (${buyerIntelligence.decisionMakerConfidence}% conf)]. Angle: "${buyerIntelligence.strongestSalesAngle}"`,
          data: { buyerIntelligence },
        });

        // ----------------------------------------------------
        // 3. SCORING AGENT (Optimistic / Opportunity-focused)
        // ----------------------------------------------------
        await ensureActive();
        if (recoveredRank < checkpointRank('scoring')) {
          await updateLeadStatusChecked(leadId, 'scoring', { errorMessage: null });
        }
        emitTrace({
          runId,
          leadId,
          leadName: raw.name,
          agent: 'scoring',
          status: 'started',
          message: `Scoring agent evaluating commercial conversion opportunity for "${raw.name}"...`,
        });

        const scoring = existingResumeLead?.scoring || await withRetryAndReason<ScoringOutput>(
          async (feedback) => {
            if (feedback) {
              logger.info({ agent: 'scoring', lead: raw.name, feedback }, 'Retrying with feedback');
            }
            return runScoringAgent(raw, enrichment, buyerIntelligence, feedback);
          },
          {
            agentName: 'scoring',
            schema: scoringSchema as any,
            onRetry: (attempt, reason) => {
              emitTrace({
                runId,
                leadId,
                leadName: raw.name,
                agent: 'scoring',
                status: 'retrying',
                message: `Scoring retry attempt ${attempt}: ${reason}`,
              });
            },
          }
        );
        await ensureActive();

        // Clean and clamp 7-dimension breakdown scores
        const webOpp = Math.min(Math.max(scoring.websiteOpportunityScore ?? 0, 0), 25);
        const commVal = Math.min(Math.max(scoring.commercialValueScore ?? 0, 0), 20);
        const payAbil = Math.min(Math.max(scoring.abilityToPayScore ?? 0, 0), 15);
        const buyTiming = Math.min(Math.max(scoring.buyingIntentTimingScore ?? 0, 0), 15);
        const directReach = Math.min(Math.max(scoring.directReachabilityScore ?? 0, 0), 10);
        const dmAccess = Math.min(Math.max(scoring.decisionMakerAccessScore ?? 0, 0), 10);
        const srvFit = Math.min(Math.max(scoring.serviceFitScore ?? 0, 0), 5);

        const invalidModelEvidenceIds = invalidScoringEvidenceIds(scoring, truthClaims);
        scoring.websiteOpportunityScore = webOpp;
        scoring.commercialValueScore = commVal;
        scoring.abilityToPayScore = payAbil;
        scoring.buyingIntentTimingScore = buyTiming;
        scoring.directReachabilityScore = directReach;
        scoring.decisionMakerAccessScore = dmAccess;
        scoring.serviceFitScore = srvFit;
        scoring.truthClaimIds = truthClaims.map((claim) => claim.id);

        // Link each score dimension to the observations that can support it.
        // A shared “all claims” list is not sufficient provenance: it allows a
        // later agent to appear grounded while citing unrelated evidence.
        if (scoring.breakdown) {
          (Object.keys(scoring.breakdown) as Array<keyof ScoringBreakdown>).forEach((dimension) => {
            scoring.breakdown![dimension].evidenceClaimIds = evidenceIdsForDimension(truthClaims, dimension);
          });
        }

        const evidenceChecks = validateScoringOutput(raw, enrichment, scoring);
        const corroborationWarnings = truthClaims
          .filter((claim) => ['phone_number', 'official_website', 'business_name'].includes(claim.predicate))
          .map((claim) => ({ claim, result: assessClaimCorroboration(claim, truthClaims) }))
          .filter(({ result }) => result.required && !result.corroborated)
          .map(({ claim }) => `${claim.predicate} is supported by only one independent source`);
        const unsupportedDimensions = scoring.breakdown
          ? (Object.entries(scoring.breakdown) as Array<[keyof ScoringBreakdown, ScoringBreakdown[keyof ScoringBreakdown]]>)
            // Decision-maker access is intentionally an inferred archetype in
            // this product; without paid firmographic sources it must remain
            // a low-confidence hypothesis, not make every lead unprocessable.
            .filter(([dimension, value]) => dimension !== 'decisionMakerAccess' && value.score >= Math.ceil((value.max * 3) / 4) && !value.evidenceClaimIds?.length)
            .map(([dimension]) => dimension)
          : [];
        const evidenceWarnings = [
          ...evidenceChecks.map((check) => check.claim),
          ...corroborationWarnings,
          ...(invalidModelEvidenceIds.length
            ? [`Model supplied evidence IDs that do not exist for this lead: ${invalidModelEvidenceIds.join(', ')}`]
            : []),
          ...(unsupportedDimensions.length ? [`High-impact dimensions lack linked observations: ${unsupportedDimensions.join(', ')}`] : []),
        ];
        if (evidenceWarnings.length) {
          scoring.evidenceWarnings = evidenceWarnings;
          // Do not silently reject a candidate, but prevent unsupported model
          // confidence from reaching drafting. The existing verification gate
          // then routes it to a human instead of spending drafting tokens.
          if (evidenceChecks.some((check) => check.severity === 'critical') || unsupportedDimensions.length) {
            scoring.evidenceConfidence = Math.min(scoring.evidenceConfidence ?? 0, 40);
          }
        }

        // Legacy mappings for backward compatibility
        const scoringFloor = requestedFloor ?? getIndustryProfile(raw.category || '')?.minViableScore ?? REJECT_BELOW_SCORE;
        scoring.priority = calculateSalesPriority(scoring.score, scoring.evidenceConfidence, isGovOrEnterprise(raw), scoringFloor);
        scoring.needScore = Math.round((webOpp / 25) * 35);
        scoring.viabilityScore = Math.min(20, payAbil + Math.round((commVal / 20) * 5));
        scoring.reachabilityScore = Math.round((directReach / 10) * 15);
        scoring.fitScore = Math.min(15, srvFit * 2 + Math.round((dmAccess / 10) * 5));
        scoring.timingScore = buyTiming;

        if (recoveredRank < checkpointRank('scored')) await updateLeadStatusChecked(leadId, 'scored', {
          scoring,
          finalScore: scoring.score,
          priority: scoring.priority,
        });

        emitTrace({
          runId,
          leadId,
          leadName: raw.name,
          agent: 'scoring',
          status: 'completed',
          message: `Scoring agent assigned ${scoring.score}/100 [Priority: ${scoring.priority || 'P3'}, Opp: ${scoring.websiteOpportunityScore ?? scoring.needScore}/25, Comm: ${scoring.commercialValueScore ?? 10}/20, Pay: ${scoring.abilityToPayScore ?? scoring.viabilityScore}/15, Timing: ${scoring.buyingIntentTimingScore ?? scoring.timingScore}/15, Reach: ${scoring.directReachabilityScore ?? 8}/10, DM: ${scoring.decisionMakerAccessScore ?? 8}/10, Fit: ${scoring.serviceFitScore ?? 5}/5] · Evidence Confidence: ${scoring.evidenceConfidence ?? 50}%. Reasoning: "${scoring.reasoning}"`,
          data: { scoring },
        });

        // ----------------------------------------------------
        // 4. ARBITER AGENT (Selective skeptical / risk-focused pass)
        // ----------------------------------------------------
        if (recoveredRank < checkpointRank('arbitrating')) {
          await updateLeadStatusChecked(leadId, 'arbitrating', { errorMessage: null });
        }
        const profileForArbitration = getIndustryProfile(raw.category || '');
        const arbitrationFloor = requestedFloor ?? profileForArbitration?.minViableScore ?? REJECT_BELOW_SCORE;
        const shouldArbitrate =
          scoring.score >= Math.max(0, arbitrationFloor - 10) ||
          scoring.score >= 75 ||
          (scoring.evidenceConfidence ?? 0) < 60;

        let arbiter: ArbiterOutput;
        if (existingResumeLead?.arbiter) {
          arbiter = existingResumeLead.arbiter;
        } else if (!shouldArbitrate) {
          arbiter = {
            agrees: true,
            adjustedScore: null,
            flags: ['Selective arbitration skipped: score is clearly below the qualification band'],
            reasoning: 'Deterministic triage identified a clearly low-opportunity eligible candidate; independent LLM arbitration was not required.',
          };
          emitTrace({
            runId,
            leadId,
            leadName: raw.name,
            agent: 'arbiter',
            status: 'info',
            message: `Arbiter skipped for clearly low score (${scoring.score}/100); deterministic triage will reject or retain for review.`,
            data: { skipped: true, score: scoring.score, threshold: arbitrationFloor },
          });
        } else {
          emitTrace({
            runId,
            leadId,
            leadName: raw.name,
            agent: 'arbiter',
            status: 'started',
            message: `Arbiter independently auditing score (${scoring.score}/100, Priority: ${scoring.priority || 'P3'}) and checking risk constraints for "${raw.name}"...`,
          });

          arbiter = await withRetryAndReason<ArbiterOutput>(
            async (feedback) => {
              if (feedback) {
                logger.info({ agent: 'arbiter', lead: raw.name, feedback }, 'Retrying with feedback');
              }
              return runArbiterAgent(raw, enrichment, scoring, feedback, buyerIntelligence, arbitrationFloor);
            },
            {
              agentName: 'arbiter',
              schema: arbiterSchema as any,
              onRetry: (attempt, reason) => {
                emitTrace({
                  runId,
                  leadId,
                  leadName: raw.name,
                  agent: 'arbiter',
                  status: 'retrying',
                  message: `Arbiter retry attempt ${attempt}: ${reason}`,
                });
              },
            }
          );
        }

        await ensureActive();
        const hasDisagreement = !arbiter.agrees;
        arbiter.truthClaimIds = truthClaims.map((claim) => claim.id);
        let finalScore = scoring.score;

        if (hasDisagreement) {
          finalScore =
            arbiter.adjustedScore !== null && arbiter.adjustedScore !== undefined
              ? arbiter.adjustedScore
              : scoring.score;
        }

        if (hasDisagreement) {
          disagreementsCount++;
          emitTrace({
            runId,
            leadId,
            leadName: raw.name,
            agent: 'arbiter',
            status: 'completed',
            message: `⚠️ ARBITRATION DISAGREEMENT: Arbiter OVERTURNED score from ${scoring.score} to ${finalScore}! Reason: "${arbiter.reasoning}"`,
            data: {
              scoringScore: scoring.score,
              arbitratedScore: finalScore,
              reasoning: arbiter.reasoning,
              disagreement: true,
              flags: arbiter.flags,
            },
          });
        } else {
          emitTrace({
            runId,
            leadId,
            leadName: raw.name,
            agent: 'arbiter',
            status: 'completed',
            message: `Arbiter validated score of ${scoring.score}/100. Reason: "${arbiter.reasoning}"`,
            data: {
              scoringScore: scoring.score,
              arbitratedScore: finalScore,
              reasoning: arbiter.reasoning,
              disagreement: false,
            },
          });
        }

        // ----------------------------------------------------
        // Arithmetic or opportunity-score corrections do not change evidence
        // strength. Evidence-related arbitration findings do: cap confidence
        // before final priority/tier assignment so a corrected score cannot
        // carry an unjustifiably strong evidence label.
        const adjustedEvidenceConfidence = adjustEvidenceConfidenceAfterArbitration(scoring.evidenceConfidence ?? 0, arbiter);
        if (adjustedEvidenceConfidence < (scoring.evidenceConfidence ?? 0)) {
          scoring.evidenceConfidence = adjustedEvidenceConfidence;
          scoring.evidenceWarnings = Array.from(new Set([...(scoring.evidenceWarnings || []), 'Arbiter identified an evidence-support problem; confidence capped pending manual verification.']));
        }
        scoring.evidenceTier = computeEvidenceTier(scoring.evidenceConfidence ?? 0);

        // ----------------------------------------------------
        // OFFER STRATEGY DECIDER (deterministic gates/tier/value, LLM angle last)
        // ----------------------------------------------------
        const offerMode = (run.mode || request.mode || 'website') as LeadGenMode;
        let offerAssessment = existingResumeLead?.offerAssessment;
        if (!offerAssessment) {
          const offerTelemetry = beginAgentTelemetry('offer_strategy', 1, 2, runId, leadId);
          try {
            const persistedLead = await db.getLead(leadId);
            offerAssessment = await runInAgentTelemetryContext(offerTelemetry, () => runOfferStrategyAgent(persistedLead || initialLead, enrichment, buyerIntelligence, scoring, harvest, cohortBenchmark, offerMode));
            finishAgentTelemetry(offerTelemetry, 'success');
          } catch (error) {
            finishAgentTelemetry(offerTelemetry, 'failure', error);
            throw error;
          }
        }
        await db.saveOfferAssessment(leadId, runId, offerAssessment);
        await updateLeadChecked(leadId, { mode: offerMode, offerAssessment, moneyScore: offerAssessment.moneyScore, painScore: offerAssessment.painScore });
        emitTrace({ runId, leadId, leadName: raw.name, agent: 'offer_strategy', status: 'completed', message: `Offer strategy assessed ${offerAssessment.verdict} with Tier ${offerAssessment.offerTier || '—'} at ${offerAssessment.confidence}% confidence.`, data: { offerAssessment } });

        // S/A/B/C CONVERSION TIER GATING (Part 2)
        // ----------------------------------------------------
        const profile = getIndustryProfile(raw.category || '');
        const rejectFloor = requestedFloor ?? profile?.minViableScore ?? REJECT_BELOW_SCORE;
        const tier = computeTier(finalScore, scoring.evidenceConfidence ?? 50, rejectFloor);
        const finalPriority = calculateSalesPriority(finalScore, scoring.evidenceConfidence ?? 50, isGovOrEnterprise(raw), rejectFloor);
        scoring.priority = finalPriority;
        scoring.evidenceTier = computeEvidenceTier(scoring.evidenceConfidence ?? 0);
        if (arbiter.adjustedScore !== null && arbiter.adjustedScore !== undefined) {
          arbiter.adjustedPriority = calculateSalesPriority(arbiter.adjustedScore, scoring.evidenceConfidence ?? 0, isGovOrEnterprise(raw), rejectFloor);
        }
        // Persist the post-arbitration confidence/tier, not only the pre-Arbiter
        // scoring checkpoint written earlier in the pipeline.
        await updateLeadChecked(leadId, { scoring, arbiter });

        // The industry-aware floor is the single survival gate. P4 remains a
        // legacy enum value, but new runs cannot produce it below this gate.
        if (tier === null || finalPriority === 'REJECT') {
          const rejectionReason = isGovOrEnterprise(raw)
            ? 'government/enterprise disqualification policy'
            : `below the industry qualifying floor (${rejectFloor} pts)`;
          await updateLeadStatusChecked(leadId, 'rejected', {
            finalScore,
            tier: null,
            priority: 'REJECT',
            rejectedAt: new Date().toISOString(),
            rejectionReason,
          });

          emitTrace({
            runId,
            leadId,
            leadName: raw.name,
            agent: 'arbiter',
            status: 'info',
            message: `Lead "${raw.name}" scored ${finalScore}/100 (Priority: REJECT) — ${rejectionReason}. Rejected.`,
            data: { finalScore, threshold: rejectFloor, rejected: true, rejectionReason },
          });

          return; // do not call Drafting; move to the next raw lead
        }

        // Compute final salesValueScore with post-arbitration score and empirical contact verification
        raw.salesValueScore = computeSalesValueScore(
          finalScore,
          scoring.evidenceConfidence ?? 0,
          buyerIntelligence.decisionMakerConfidence ?? 0,
          raw.contactVerification.hasActuallyVerifiedPath
        );
        await updateLeadChecked(leadId, { raw, enrichment });

        // ----------------------------------------------------
        // CONTACT STRATEGY AGENT
        // ----------------------------------------------------
        await ensureActive();
        emitTrace({
          runId,
          leadId,
          leadName: raw.name,
          agent: 'contact_strategy',
          status: 'started',
          message: `Choosing the best person, channel, sender, and opening angle for "${raw.name}"...`,
        });
        const contactStrategy: ContactStrategyOutput = existingResumeLead?.contactStrategy || await withRetryAndReason<ContactStrategyOutput>(
          async () => runContactStrategyAgent(raw, enrichment, buyerIntelligence, scoring, truthClaims),
          {
            agentName: 'contact_strategy',
            schema: contactStrategySchema as any,
            onRetry: (attempt, reason) => emitTrace({
              runId,
              leadId,
              leadName: raw.name,
              agent: 'contact_strategy',
              status: 'retrying',
              message: `Contact strategy retry attempt ${attempt}: ${reason}`,
            }),
          }
        );
        await ensureActive();
        contactStrategy.evidenceClaimIds = truthClaims.map((claim) => claim.id);
        const disposition = classifyLeadDisposition({ raw, enrichment, harvest });
        await updateLeadChecked(leadId, {
          disposition: disposition.disposition,
          contactabilityGrade: disposition.contactabilityGrade,
          contactRoutes: disposition.routes,
          nextReviewAt: disposition.nextReviewAt,
          currentTrigger: disposition.reason,
        });
        if (recoveredRank < checkpointRank('arbitrated')) await updateLeadStatusChecked(leadId, 'arbitrated', { contactStrategy, raw });
        emitTrace({
          runId,
          leadId,
          leadName: raw.name,
          agent: 'contact_strategy',
          status: 'completed',
          message: `Contact strategy: ${contactStrategy.decision} via ${contactStrategy.recommendedChannel} as ${contactStrategy.senderMode} (${contactStrategy.channelConfidence}% channel confidence).`,
          data: { contactStrategy },
        });

        if (contactStrategy.decision === 'avoid_outreach') {
          await updateLeadStatusChecked(leadId, 'qualified_no_contact', { contactStrategy, raw, finalScore, tier, priority: finalPriority, errorMessage: 'Contact strategy marked this lead as do-not-contact' });
          emitTrace({ runId, leadId, leadName: raw.name, agent: 'human_gate', status: 'info', message: `Lead "${raw.name}" qualified but outreach was avoided by Contact Strategy.`, data: { contactStrategy } });
          avoidedCount++;
        return;
        }
        if (contactStrategy.decision === 'research_further' || contactStrategy.decision === 'wait') {
          await updateLeadStatusChecked(leadId, contactStrategy.decision === 'research_further' ? 'verification_required' : 'qualified_no_contact', { contactStrategy, raw, finalScore, tier, priority: finalPriority, errorMessage: contactStrategy.researchNeeded.join('; ') || 'Contact strategy requires further research before drafting' });
          emitTrace({ runId, leadId, leadName: raw.name, agent: 'human_gate', status: 'info', message: `Lead "${raw.name}" requires ${contactStrategy.decision === 'research_further' ? 'more contact research' : 'a later follow-up'} before drafting.`, data: { contactStrategy } });
          if (contactStrategy.decision === 'wait') heldCount++;
          else researchOnlyCount++;
        return;
        }

        if (getModeDefinition(offerMode).manualSendOnly) {
          const manualOutreachAsset = buildManualOutreachAsset(raw, enrichment, contactStrategy, truthClaims);
          await updateLeadStatusChecked(leadId, manualOutreachAsset ? 'awaiting_approval' : 'qualified_no_contact', {
            finalScore, raw, contactStrategy, manualOutreachAsset,
            outreachBundle: {
              recommendedChannel: contactStrategy.recommendedChannel,
              channelConfidence: contactStrategy.channelConfidence,
              targetRole: contactStrategy.targetRole,
              strategy: contactStrategy,
              manualAsset: manualOutreachAsset,
              evidenceClaimIds: manualOutreachAsset?.evidenceClaimIds || contactStrategy.evidenceClaimIds || [],
              createdAt: new Date().toISOString(),
            } satisfies OutreachBundle,
            errorMessage: manualOutreachAsset ? 'Manual mode asset prepared; operator action required' : 'Manual mode has no supported outreach asset',
          });
          if (manualOutreachAsset) { leadsProcessed++; manualAssetCount++; manualReadyCount++; }
          else researchOnlyCount++;
          emitTrace({ runId, leadId, leadName: raw.name, agent: 'drafting', status: 'info', message: `Manual-send-only ${offerMode} mode asset prepared for "${raw.name}".`, data: { manualOutreachAsset } });
          return;
        }

        if (hasStaleCriticalEvidence(raw)) {
          await updateLeadStatusChecked(leadId, 'verification_required', {
            arbiter,
            finalScore,
            tier,
            priority: finalPriority,
            raw,
            contactStrategy,
            errorMessage: 'Critical source evidence is older than 90 days; refresh contact and identity data before drafting',
          });
          emitTrace({
            runId,
            leadId,
            leadName: raw.name,
            agent: 'human_gate',
            status: 'info',
            message: `Lead "${raw.name}" requires fresh source verification before drafting because critical evidence is stale.`,
            data: { verificationRequired: true, staleEvidence: true, maxAgeDays: 90 },
          });
        return;
        }

        if ((scoring.evidenceConfidence ?? 0) < LOW_CONFIDENCE_GATE || raw.salesValueScore < MIN_SALES_VALUE_SCORE) {
          const reason = (scoring.evidenceConfidence ?? 0) < LOW_CONFIDENCE_GATE
            ? `Evidence confidence ${scoring.evidenceConfidence ?? 0}% is below the ${LOW_CONFIDENCE_GATE}% drafting gate`
            : `Sales value ${raw.salesValueScore} is below the ${MIN_SALES_VALUE_SCORE} drafting gate`;
          await updateLeadStatusChecked(leadId, 'verification_required', {
            arbiter,
            finalScore,
            tier,
            priority: finalPriority,
            raw,
            contactStrategy,
            errorMessage: reason,
          });
          emitTrace({
            runId,
            leadId,
            leadName: raw.name,
            agent: 'human_gate',
            status: 'info',
            message: `Lead "${raw.name}" requires verification before drafting: ${reason}.`,
            data: { verificationRequired: true, evidenceConfidence: scoring.evidenceConfidence, salesValueScore: raw.salesValueScore },
          });
        return;
        }

        // Discovery quality and sales qualification are separate concerns.
        // Keep an unverified candidate visible for review, but never present it
        // as a ready-to-contact lead.
        if (raw.categoryUnverified) {
          await updateLeadStatusChecked(leadId, 'verification_required', {
            arbiter,
            finalScore,
            tier,
            priority: finalPriority,
            raw,
            errorMessage: 'Business identity or category requires manual verification before outreach preparation',
          });
          emitTrace({
            runId,
            leadId,
            leadName: raw.name,
            agent: 'human_gate',
            status: 'info',
            message: `Lead "${raw.name}" qualified at ${finalScore}/100 but requires identity/category verification before drafting.`,
            data: { verificationRequired: true, reasons: raw.verificationReasons || [] },
          });
        return;
        }

        const isCappedS = tier === 'A' && finalScore >= TIER_S_MIN;
        await updateLeadStatusChecked(leadId, 'arbitrated', {
          arbiter,
          finalScore,
          tier,
          priority: finalPriority,
          raw,
          contactStrategy,
        });

        emitTrace({
          runId,
          leadId,
          leadName: raw.name,
          agent: 'arbiter',
          status: 'info',
          message: `Lead "${raw.name}" scored ${finalScore}/100 → Tier ${tier} (Priority: ${finalPriority})${isCappedS ? ' [S-range score, capped at Tier A due to evidence confidence]' : ''}.`,
          data: { finalScore, tier, priority: finalPriority, evidenceConfidence: scoring.evidenceConfidence },
        });

        // ----------------------------------------------------
        // 5. CONTACT-VERIFIED CHANNEL SELECTION (B5)
        // ----------------------------------------------------
        const hasPhone = ['provider_verified', 'operator_verified'].includes(raw.contactVerification.phone);
        const marketOutreachCount = await db.countRecentMarketOutreach(raw.city || request.city, cooldownSince, raw.category || request.category);
        const marketOutreachLimit = Math.max(1, Number(process.env.MARKET_MAX_RECENT_OUTREACH || 75));
        if (marketOutreachCount === null) {
          const reason = 'Market outreach history could not be verified because persistence is unavailable';
          await updateLeadStatusChecked(leadId, 'verification_required', {
            finalScore,
            raw,
            errorMessage: reason,
          });
          emitTrace({ runId, leadId, leadName: raw.name, agent: 'human_gate', status: 'info', message: `${reason}; drafting was blocked.`, data: { marketOutreachUnavailable: true } });
          heldCount++;
          return;
        }
        if (marketOutreachCount >= marketOutreachLimit) {
          await updateLeadStatusChecked(leadId, 'qualified_no_contact', {
            finalScore,
            raw,
            errorMessage: `Market outreach cooldown active: ${marketOutreachCount} recent contacts in this city within ${cooldownDays} days`,
          });
          emitTrace({
            runId,
            leadId,
            leadName: raw.name,
            agent: 'human_gate',
            status: 'info',
            message: `Lead "${raw.name}" qualified but drafting was paused because this local market has reached its recent outreach limit.`,
            data: { marketOutreachCount, marketOutreachLimit, cooldownDays },
          });
        return;
        }
        // Independent deterministic canDraft gate before automated drafting
        const draftCheck = canDraftLead(raw, enrichment, contactStrategy, scoring);
        if (!draftCheck.allowed) {
          const manualOutreachAsset = buildManualOutreachAsset(raw, enrichment, contactStrategy, truthClaims);
          await updateLeadStatusChecked(leadId, manualOutreachAsset ? 'awaiting_approval' : 'qualified_no_contact', {
            finalScore,
            raw,
            contactStrategy,
            manualOutreachAsset,
            outreachBundle: {
              recommendedChannel: contactStrategy.recommendedChannel,
              channelConfidence: contactStrategy.channelConfidence,
              targetRole: contactStrategy.targetRole,
              strategy: contactStrategy,
              manualAsset: manualOutreachAsset,
              evidenceClaimIds: manualOutreachAsset?.evidenceClaimIds || contactStrategy.evidenceClaimIds || [],
              createdAt: new Date().toISOString(),
            } satisfies OutreachBundle,
            errorMessage: draftCheck.reason || (manualOutreachAsset ? 'Manual outreach asset prepared; operator action required' : 'Qualified lead not ready for automated drafting'),
          });

          emitTrace({
            runId,
            leadId,
            leadName: raw.name,
            agent: 'drafting',
            status: 'info',
            message: manualOutreachAsset
              ? `Automated drafting skipped (${draftCheck.reason}). Prepared a ${manualOutreachAsset.title.toLowerCase()} for manual review.`
              : `Automated drafting skipped (${draftCheck.reason}). Kept for research.`,
            data: { reason: draftCheck.reason, manualOutreachAsset, contactStrategy },
          });
          if (manualOutreachAsset) {
            leadsProcessed++;
            manualAssetCount++;
            manualReadyCount++;
          } else {
            researchOnlyCount++;
          }
          return;
        }

        let targetChannel: OutreachChannel;
        const hasEmail = ['provider_verified', 'operator_verified'].includes(raw.contactVerification.email);

        // Email and WhatsApp use the structured sequence generator. Other
        // evidence-backed routes receive a channel-specific manual asset so a
        // qualified lead is never silently discarded.
        if (contactStrategy.draftingChannel === 'email' && hasEmail) {
          targetChannel = 'email';
        } else if (contactStrategy.draftingChannel === 'whatsapp' && hasPhone) {
          targetChannel = 'whatsapp';
        } else {
            const manualOutreachAsset = buildManualOutreachAsset(raw, enrichment, contactStrategy, truthClaims);
            await updateLeadStatusChecked(leadId, manualOutreachAsset ? 'awaiting_approval' : 'qualified_no_contact', {
              finalScore,
              raw,
              contactStrategy,
              manualOutreachAsset,
              outreachBundle: {
                recommendedChannel: contactStrategy.recommendedChannel,
                channelConfidence: contactStrategy.channelConfidence,
                targetRole: contactStrategy.targetRole,
                strategy: contactStrategy,
                manualAsset: manualOutreachAsset,
                evidenceClaimIds: manualOutreachAsset?.evidenceClaimIds || contactStrategy.evidenceClaimIds || [],
                createdAt: new Date().toISOString(),
              } satisfies OutreachBundle,
              errorMessage: manualOutreachAsset ? 'Manual outreach asset prepared; operator action required' : 'Qualified lead has no supported outreach asset; research required',
            });

            emitTrace({
              runId,
              leadId,
              leadName: raw.name,
              agent: 'drafting',
              status: 'info',
              message: manualOutreachAsset
                ? `Lead "${raw.name}" qualified. Prepared a ${manualOutreachAsset.title.toLowerCase()} for manual operator review.`
                : `Lead "${raw.name}" qualified but has no supported outreach asset. Kept for research.`,
              data: { contactMissing: !manualOutreachAsset, reason: manualOutreachAsset ? 'manual_channel_asset_ready' : 'channel_requires_manual_outreach', contactStrategy, manualOutreachAsset },
            });
            if (manualOutreachAsset) {
              leadsProcessed++;
              manualAssetCount++;
              manualReadyCount++;
            } else {
              researchOnlyCount++;
            }
            return;
        }

        // ----------------------------------------------------
        // 5b. DRAFTING AGENT
        // ----------------------------------------------------
        await ensureActive();
        if (recoveredRank < checkpointRank('drafting')) {
          await updateLeadStatusChecked(leadId, 'drafting', { errorMessage: null, contactStrategy });
        }
        emitTrace({
          runId,
          leadId,
          leadName: raw.name,
          agent: 'drafting',
          status: 'started',
          message: `Drafting hyper-personalized pitch for "${raw.name}" via ${targetChannel.toUpperCase()} (Final score: ${finalScore})...`,
        });

        let proofAssetUrl: string | undefined;
        let demoAgentUrl: string | undefined;
        let caseStudySnippet: string | undefined;
        const publicBaseUrl = process.env.PUBLIC_BASE_URL || 'http://localhost:3000';
        if (offerAssessment?.proofAssetSpec?.assetType === 'demo_agent_transcript') {
          try {
            const demoAgent = await buildDemoAgent({ leadId });
            demoAgentUrl = `${publicBaseUrl}/demo/${demoAgent.slug}`;
          } catch (error: any) {
            logger.warn({ leadId, err: error.message }, 'Demo proof generation failed; drafting without demo link');
          }
        } else if (offerAssessment?.proofAssetSpec?.assetType) {
          try {
            const proofAsset = await renderProofAsset({ leadId, assetType: offerAssessment.proofAssetSpec.assetType });
            proofAssetUrl = `${publicBaseUrl}/proof/${proofAsset.slug}`;
          } catch (error: any) {
            logger.warn({ leadId, err: error.message }, 'Proof asset generation failed; drafting without proof link');
          }
        }
        const snippet = await getSnippetForCategory(raw.category || '', raw.city || '');
        caseStudySnippet = snippet?.metricSentence || undefined;

        const draft = existingResumeLead?.draft || await withRetryAndReason<DraftingOutput>(
          async (feedback) => {
            if (feedback) {
              logger.info({ agent: 'drafting', lead: raw.name, feedback }, 'Retrying with feedback');
            }
            return runDraftingAgent(
              raw,
              enrichment,
              finalScore,
              [hasDisagreement ? arbiter.reasoning : scoring.reasoning, offerAssessment ? `Offer family: ${offerAssessment.primaryOffer}. Evidence-bound pitch angle: ${offerAssessment.pitchAngle}. Proof asset: ${offerAssessment.proofAssetSpec?.assetType || 'none'}.` : ''].filter(Boolean).join(' '),
              feedback,
              targetChannel,
              buyerIntelligence,
              undefined,
              contactStrategy,
              proofAssetUrl,
              demoAgentUrl,
              caseStudySnippet
            );
          },
          {
            agentName: 'drafting',
            schema: draftingSchema as any,
            onRetry: (attempt, reason) => {
              emitTrace({
                runId,
                leadId,
                leadName: raw.name,
                agent: 'drafting',
                status: 'retrying',
                message: `Drafting retry attempt ${attempt}: ${reason}`,
              });
            },
          }
        );
        await ensureActive();

        // ----------------------------------------------------
        // 6. HUMAN APPROVAL GATE (Awaiting Approval)
        // ----------------------------------------------------
        draft.truthClaimIds = truthClaims.map((claim) => claim.id);
        draft.evidenceClaimIds = truthClaims
          .filter((claim) => evidenceIdsForText(`${draft.sequence.touch1.message} ${draft.sequence.touch2.message} ${draft.sequence.touch3.message}`, [claim]).length > 0)
          .map((claim) => claim.id);
        if (recoveredRank < checkpointRank('awaiting_approval')) await updateLeadStatusChecked(leadId, 'awaiting_approval', {
          draft,
          contactStrategy,
          outreachBundle: {
            recommendedChannel: contactStrategy.recommendedChannel,
            channelConfidence: contactStrategy.channelConfidence,
            targetRole: contactStrategy.targetRole,
            strategy: contactStrategy,
            draft,
            evidenceClaimIds: draft.evidenceClaimIds || [],
            createdAt: new Date().toISOString(),
          } satisfies OutreachBundle,
        });

        emitTrace({
          runId,
          leadId,
          leadName: raw.name,
          agent: 'drafting',
          status: 'completed',
          message: `4-touch sequence drafted for [${draft.channel.toUpperCase()}] — awaiting approval.`,
          data: { draft },
        });

        emitTrace({
          runId,
          leadId,
          leadName: raw.name,
          agent: 'human_gate',
          status: 'info',
          message: `🛑 HUMAN GATE: 4-touch sequence drafted for [${draft.channel.toUpperCase()}] — awaiting approval. Autonomous sending is strictly disabled.`,
          data: { leadId, finalScore, channel: draft.channel },
        });

        leadsProcessed++;
        contactReadyCount++;
      } catch (leadError: any) {
        if (await db.isRunCancelled(runId)) throw leadError;
        logger.error({ err: leadError.message, lead: raw.name, runId }, 'Error processing lead');
        failedCount++;
        await updateLeadStatusChecked(leadId, 'failed', {
          errorMessage: leadError.message || 'Agent pipeline failed on this lead',
        });
        emitTrace({
          runId,
          leadId,
          leadName: raw.name,
          agent: 'human_gate',
          status: 'failed',
          message: `Lead pipeline failed: ${leadError.message || leadError}`,
        });
      }
    };

    const processCandidate = async (raw: RawLeadData, candidateIndex: number) => {
      const claimOwner = `${runId}:${randomUUID()}`;
      const claimed = await db.claimLeadStage(raw.placeId || raw.name, 'full_pipeline', claimOwner, leaseTtlMs);
      if (!claimed) {
        heldCount++;
        emitTrace({
          runId,
          leadName: raw.name,
          agent: 'human_gate',
          status: 'info',
          message: `Skipped "${raw.name}" because another worker owns its pipeline stage claim.`,
          data: { stage: 'full_pipeline', claimConflict: true },
        });
        return;
      }
      try {
        await processCandidateWork(raw, candidateIndex);
      } finally {
        await db.releaseLeadStage(raw.placeId || raw.name, 'full_pipeline', claimOwner);
      }
    };

    const worker = async () => {
      while (true) {
        const candidateIndex = nextCandidateIndex++;
        if (candidateIndex >= freshCandidates.length) return;
        await processCandidate(freshCandidates[candidateIndex], candidateIndex);
      }
    };
    await Promise.all(Array.from({ length: leadConcurrency }, () => worker()));

    const usableCount = contactReadyCount + manualReadyCount;
    const degraded = usableCount === 0 && (freshCandidates.length > 0 || heldCount + researchOnlyCount + avoidedCount + failedCount > 0);
    await db.updateRun(runId, {
      status: degraded ? 'completed_degraded' : 'completed',
      leadsProcessed,
      disagreementsCount,
      duplicatesSkipped: skippedCount,
      uncertainDuplicates: uncertainDuplicateCount,
      contactReadyCount,
      manualReadyCount,
      researchOnlyCount,
      heldCount,
      avoidedCount,
      failedCount,
      providerFailureCount: finderResult.failures?.length || 0,
      completedAt: new Date().toISOString(),
    });

    emitTrace({
      runId,
      agent: 'human_gate',
      status: 'completed',
      message:
        !processAllCandidates && usableCount < targetQualified
          ? `Orchestrator pipeline finished. Only ${usableCount}/${targetQualified} contact-ready candidates were produced after evaluating the available fresh pool of ${freshCandidates.length}${skippedCount > 0 ? ` (${skippedCount} previously evaluated leads skipped)` : ''}. Consider broadening the category or city.`
          : `Orchestrator pipeline finished. ${leadsProcessed} usable leads processed from the discovered pool of ${freshCandidates.length} (${manualAssetCount} manual outreach assets and ${Math.max(0, leadsProcessed - manualAssetCount)} structured drafts; ${disagreementsCount} arbitrated disagreements${skippedCount > 0 ? `, ${skippedCount} previously evaluated leads skipped` : ''}).`,
      data: {
        leadsProcessed,
        disagreementsCount,
        usableCount,
        contactReadyCount,
        manualReadyCount,
        researchOnlyCount,
        heldCount,
        avoidedCount,
        failedCount,
        manualAssetCount,
        targetQualified: processAllCandidates ? null : targetQualified,
        processAll: processAllCandidates,
        skippedCount,
        poolSize: freshCandidates.length,
      },
    });
  } catch (err: any) {
    const cancelled = await db.isRunCancelled(runId);
    if (cancelled || /run cancelled by operator/i.test(err.message || '')) {
      logger.info({ runId, err: err.message }, 'Pipeline stopped after operator cancellation');
      emitTrace({
        runId,
        agent: 'human_gate',
        status: 'info',
        message: 'Pipeline stopped after operator cancellation; no further agent stages will run.',
      });
    } else {
      logger.error({ err: err.message, runId }, 'Pipeline encountered unrecoverable error');
      await db.updateRun(runId, {
        status: 'failed',
        error: err.message,
        completedAt: new Date().toISOString(),
      });
      emitTrace({
        runId,
        agent: 'human_gate',
        status: 'failed',
        message: `Pipeline encountered unrecoverable error: ${err.message}`,
      });
    }
  } finally {
    clearInterval(leaseHeartbeat);
    await flushTraceWrites();
    activeExecutingRunIds.delete(runId);
    await db.releaseRunLease(runId, owner);
  }
}
