import { EventEmitter } from 'events';
import { z } from 'zod';
import { db } from '../server/db/database';
import { containsPromptInjection } from '../lib/untrustedContent';
import { runFinderAgent } from '../agents/finder';
import { runEnrichmentAgent } from '../agents/enrichment';
import { runBuyerIntelligenceAgent } from '../agents/buyerIntelligence';
import { runScoringAgent } from '../agents/scoring';
import { runArbiterAgent } from '../agents/arbiter';
import { runDraftingAgent } from '../agents/drafting';
import { runEligibilityAgent } from '../agents/eligibility';
import { withRetryAndReason } from './retry';
import { beginAgentTelemetry, finishAgentTelemetry, getAgentTelemetryContext, runInAgentTelemetryContext } from '../lib/agentTelemetry';
import { logger } from '../lib/logger';
import { LLMClient } from '../lib/llmClient';
import { getIndustryProfile } from '../lib/industryProfiles';
import { assessClaimCorroboration, buildLeadTruthClaims, hasStaleCriticalEvidence } from '../lib/leadTruth';
import { validateScoringOutput } from '../lib/hallucinationGuard';
import { assessContactVerification } from '../lib/contactVerification';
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
  TraceEvent,
  WebsiteQuality,
  LeadTruthClaim,
} from '../src/types';

// Global event bus for broadcasting SSE events in real-time
export const orchestratorEvents = new EventEmitter();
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
});

const buyerIntelligenceSchema = z.object({
  likelyDecisionMakerRole: z.string().nullable().optional(),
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
});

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
});

const arbiterSchema = z.object({
  agrees: z.boolean(),
  adjustedScore: z.number().nullable().optional(),
  adjustedPriority: z.enum(['P1', 'P2', 'P3', 'P4', 'REJECT']).optional(),
  flags: z.array(z.string()).optional(),
  reasoning: z.string().min(5),
});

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
    limit,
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
    message: `Initiating multi-agent lead generation for "${request.category}" in "${request.city}" (Target: ${limit} leads)`,
    data: { category: request.category, city: request.city, limit },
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
        await executeRunPipeline(run, { category: run.category, city: run.city, limit: run.limit });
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
        { category: run.category, city: run.city, limit: run.limit },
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

    if (!rawLeads || rawLeads.length === 0) {
      emitTrace({
        runId,
        agent: 'finder',
        status: 'failed',
        message: `No leads were found for category "${request.category}" in "${request.city}".`,
      });
      await db.updateRun(runId, {
        status: 'completed',
        totalLeadsFound: 0,
        completedAt: new Date().toISOString(),
      });
      return;
    }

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
      if (isResume) {
        freshCandidates.push(lead);
        continue;
      }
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
            lead.placeId || `unknown_${Date.now()}`,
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
          lead.placeId || `lead_${Date.now()}`,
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
          if (!lead.placeId || seenPlaceIds.has(lead.placeId) || existingIds.has(lead.placeId)) continue;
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
          if (identityMatch?.matchType === 'confident_place_id' || identityMatch?.matchType === 'confident_geo' || identityMatch?.matchType === 'confident_identity') continue;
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
        skippedCount = (rawLeads.length + expandedRaw.length) - freshCandidates.length;
      } catch (backfillErr: any) {
        logger.warn({ err: backfillErr.message }, 'Expanded finder backfill failed, proceeding with current fresh candidates');
      }
    }

    const isDemoMode = freshCandidates.some((l) => l.isSynthetic);

    await db.updateRun(runId, {
      totalLeadsFound: freshCandidates.length,
      isDemoMode,
    });

    emitTrace({
      runId,
      agent: 'finder',
      status: 'completed',
      message: `Finder registered ${freshCandidates.length} fresh business candidates${skippedCount > 0 ? ` (${skippedCount} previously evaluated leads skipped)` : ''}${isDemoMode ? ' (DEMO MODE - synthetic directory)' : ''}. Sourcing data passed to Enrichment.`,
      data: { count: freshCandidates.length, skippedCount, isDemoMode, candidates: freshCandidates.map((l) => l.name) },
    });

    let disagreementsCount = 0;
    let leadsProcessed = 0;
    let qualifiedCount = 0;
    const targetQualified = run.limit;
    const requestedFloor =
      typeof request.minQualifyingScore === 'number' && Number.isFinite(request.minQualifyingScore)
        ? Math.min(100, Math.max(0, request.minQualifyingScore))
        : undefined;

    // Process each lead sequentially through the multi-agent chain
    for (const raw of freshCandidates) {
      await ensureActive();
      if (qualifiedCount >= targetQualified) {
        emitTrace({
          runId,
          agent: 'human_gate',
          status: 'info',
          message: `Reached target of ${targetQualified} qualifying leads. Skipping remaining ${freshCandidates.length - freshCandidates.indexOf(raw)} unprocessed candidates in the pool.`,
        });
        break;
      }

      // Safety net for any source that bypasses finder filtering. Public-sector
      // and other explicitly excluded entities must never consume LLM calls.
      if ((raw.commercialEligibility as string) === 'excluded') {
        emitTrace({
          runId,
          agent: 'finder',
          status: 'info',
          message: `Excluded non-commercial candidate "${raw.name}" before agent processing.`,
          data: { eligibility: raw.commercialEligibility, reasons: raw.eligibilityReasons || [] },
        });
        continue;
      }

      const existingResumeLead = isResume
        ? resumableByPlaceId.get(raw.placeId)
        : undefined;
      const leadId = existingResumeLead?.id || `lead_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`;
      const initialLead: LeadRecord = {
        id: leadId,
        runId,
        placeId: raw.placeId,
        status: 'found',
        raw,
        isSynthetic: Boolean(raw.isSynthetic),
        possibleDuplicateUnresolved: Boolean(raw.possibleDuplicateUnresolved),
        categoryUnverified: Boolean(raw.categoryUnverified),
        verificationStatus: raw.verificationStatus,
        verificationReasons: raw.verificationReasons,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };

      if (!existingResumeLead) {
        await db.createLead(initialLead);
      } else {
        // Preserve the durable checkpoint. Recovered leads resume from their
        // last completed stage instead of being reset to `found`.
        await db.updateLead(leadId, { errorMessage: null, raw });
        if (existingResumeLead.status === 'failed') {
          await db.updateLeadStatus(leadId, 'enriching', { errorMessage: null }, 'recovery');
        }
      }
      await db.appendTruthClaims(buildLeadTruthClaims(leadId, raw));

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
        await db.updateLeadStatus(leadId, 'verification_required', {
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
        continue;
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
        await db.updateLeadStatus(leadId, 'verification_required', {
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
        continue;
      }

      // Any directory-sourced candidate whose deterministic eligibility pass
      // is inconclusive gets one lightweight eligibility pass. The previous
      // condition also required verificationStatus === 'needs_review', which
      // accidentally skipped Geoapify records marked directory_verified and
      // sent them straight to the human gate.
      const isDirectoryCandidate =
        raw.discoverySource === 'apify_google_maps' ||
        raw.discoverySource === 'geoapify_fallback' ||
        raw.socialDiscovery?.discoverySource === 'geoapify' ||
        (raw.discoverySources || []).some((source) => source === 'apify_google_maps' || source === 'geoapify_fallback');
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
          await db.updateLeadStatus(leadId, 'verification_required', {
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
          continue;
        }
        Object.assign(raw, {
          entityType: eligibility.entityType,
          commercialEligibility: eligibility.commercialEligibility,
          eligibilityConfidence: eligibility.confidence,
          eligibilityReasons: eligibility.reasons,
          eligibilityEvidence: eligibility.evidence,
        });
        await db.updateLead(leadId, { raw });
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

      if ((raw.commercialEligibility as string) === 'excluded') {
        await db.updateLeadStatus(leadId, 'rejected', {
          errorMessage: `Excluded before expensive agents: ${(raw.eligibilityReasons || []).join('; ')}`,
          rejectedAt: new Date().toISOString(),
        });
        emitTrace({
          runId,
          leadId,
          leadName: raw.name,
          agent: 'human_gate',
          status: 'info',
          message: `Excluded "${raw.name}" after eligibility review; enrichment and sales agents were skipped.`,
          data: { eligibility: raw.commercialEligibility, reasons: raw.eligibilityReasons || [] },
        });
        continue;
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

      if (gateReason) {
        await db.updateLeadStatus(leadId, 'verification_required', {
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
        continue;
      }

      try {
        // ----------------------------------------------------
        // 2. ENRICHMENT AGENT
        // ----------------------------------------------------
        // Persist the stage transition before invoking enrichment. The state
        // machine intentionally requires found -> enriching -> enriched.
        if (recoveredRank < checkpointRank('enriching')) {
          await db.updateLeadStatus(leadId, 'enriching', { errorMessage: null });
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

        const truthClaims = buildLeadTruthClaims(leadId, raw, enrichment);
        enrichment.truthClaimIds = truthClaims.map((claim) => claim.id);
        await db.appendTruthClaims(truthClaims);
        if (recoveredRank < checkpointRank('enriched')) await db.updateLeadStatus(leadId, 'enriched', { enrichment });

        emitTrace({
          runId,
          leadId,
          leadName: raw.name,
          agent: 'enrichment',
          status: 'completed',
          message: `Enrichment complete. Quality: [${enrichment.websiteQuality.toUpperCase()}]. ${enrichment.summary}`,
          data: { enrichment },
        });

        // External content that resembles instructions is an integrity
        // failure, not a sales signal. Stop before buyer intelligence,
        // scoring, or drafting can amplify it.
        if (enrichment.promptInjectionDetected) {
          await db.updateLeadStatus(leadId, 'verification_required', {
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
          continue;
        }

        // ----------------------------------------------------
        // 2b. BUYER INTELLIGENCE AGENT (Sales & Commercial Viability)
        // ----------------------------------------------------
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
        buyerIntelligence.truthClaimIds = truthClaims.map((claim) => claim.id);

        if (recoveredRank < checkpointRank('intelligence_gathered')) await db.updateLeadStatus(leadId, 'intelligence_gathered', { buyerIntelligence });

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
        if (recoveredRank < checkpointRank('scoring')) {
          await db.updateLeadStatus(leadId, 'scoring', { errorMessage: null });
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

        // Clean and clamp 7-dimension breakdown scores
        const webOpp = Math.min(Math.max(scoring.websiteOpportunityScore ?? 0, 0), 25);
        const commVal = Math.min(Math.max(scoring.commercialValueScore ?? 0, 0), 20);
        const payAbil = Math.min(Math.max(scoring.abilityToPayScore ?? 0, 0), 15);
        const buyTiming = Math.min(Math.max(scoring.buyingIntentTimingScore ?? 0, 0), 15);
        const directReach = Math.min(Math.max(scoring.directReachabilityScore ?? 0, 0), 10);
        const dmAccess = Math.min(Math.max(scoring.decisionMakerAccessScore ?? 0, 0), 10);
        const srvFit = Math.min(Math.max(scoring.serviceFitScore ?? 0, 0), 5);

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
        scoring.needScore = Math.round((webOpp / 25) * 35);
        scoring.viabilityScore = Math.min(20, payAbil + Math.round((commVal / 20) * 5));
        scoring.reachabilityScore = Math.round((directReach / 10) * 15);
        scoring.fitScore = Math.min(15, srvFit * 2 + Math.round((dmAccess / 10) * 5));
        scoring.timingScore = buyTiming;

        if (recoveredRank < checkpointRank('scored')) await db.updateLeadStatus(leadId, 'scored', {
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
          await db.updateLeadStatus(leadId, 'arbitrating', { errorMessage: null });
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
              return runArbiterAgent(raw, enrichment, scoring, feedback, buyerIntelligence);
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
        // S/A/B/C CONVERSION TIER GATING (Part 2)
        // ----------------------------------------------------
        const profile = getIndustryProfile(raw.category || '');
        const rejectFloor = requestedFloor ?? profile?.minViableScore ?? REJECT_BELOW_SCORE;
        const tier = computeTier(finalScore, scoring.evidenceConfidence ?? 50, rejectFloor);
        const finalPriority = arbiter.adjustedPriority || scoring.priority;

        if (tier === null || finalPriority === 'REJECT' || !['P1', 'P2', 'P3'].includes(finalPriority || '')) {
          await db.updateLeadStatus(leadId, 'rejected', {
            finalScore,
            tier: null,
            priority: 'REJECT',
            rejectedAt: new Date().toISOString(),
          });

          emitTrace({
            runId,
            leadId,
            leadName: raw.name,
            agent: 'arbiter',
            status: 'info',
            message: `Lead "${raw.name}" scored ${finalScore}/100 (Priority: REJECT) — below ${profile ? `${profile.categoryKeywords[0]} vertical` : 'qualifying'} floor (${rejectFloor} pts). Rejected.`,
            data: { finalScore, threshold: rejectFloor, rejected: true },
          });

          continue; // do not call Drafting; move to the next raw lead
        }

        raw.contactVerification = assessContactVerification(raw, enrichment);
        // Do not award the verified-contact bonus merely because a number is
        // present. Discovery currently proves syntax/presence only.
        const hasVerifiedContact = raw.contactVerification.hasActuallyVerifiedPath;
        raw.salesValueScore = computeSalesValueScore(
          finalScore,
          scoring.evidenceConfidence ?? 0,
          buyerIntelligence.decisionMakerConfidence ?? 0,
          hasVerifiedContact
        );

        if (hasStaleCriticalEvidence(raw)) {
          await db.updateLeadStatus(leadId, 'verification_required', {
            arbiter,
            finalScore,
            tier,
            priority: finalPriority,
            raw,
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
          continue;
        }

        if ((scoring.evidenceConfidence ?? 0) < LOW_CONFIDENCE_GATE || raw.salesValueScore < MIN_SALES_VALUE_SCORE) {
          const reason = (scoring.evidenceConfidence ?? 0) < LOW_CONFIDENCE_GATE
            ? `Evidence confidence ${scoring.evidenceConfidence ?? 0}% is below the ${LOW_CONFIDENCE_GATE}% drafting gate`
            : `Sales value ${raw.salesValueScore} is below the ${MIN_SALES_VALUE_SCORE} drafting gate`;
          await db.updateLeadStatus(leadId, 'verification_required', {
            arbiter,
            finalScore,
            tier,
            priority: finalPriority,
            raw,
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
          continue;
        }

        // Discovery quality and sales qualification are separate concerns.
        // Keep an unverified candidate visible for review, but never present it
        // as a ready-to-contact lead.
        if (raw.categoryUnverified) {
          await db.updateLeadStatus(leadId, 'verification_required', {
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
          continue;
        }

        const isCappedS = tier === 'A' && finalScore >= TIER_S_MIN;
        await db.updateLeadStatus(leadId, 'arbitrated', {
          arbiter,
          finalScore,
          tier,
          priority: finalPriority,
          raw,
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
        const hasPhone = raw.contactVerification.phone !== 'missing';
        const marketOutreachCount = await db.countRecentMarketOutreach(raw.city || raw.address, cooldownSince);
        const marketOutreachLimit = Math.max(1, Number(process.env.MARKET_MAX_RECENT_OUTREACH || 10));
        if (marketOutreachCount >= marketOutreachLimit) {
          await db.updateLeadStatus(leadId, 'qualified_no_contact', {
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
          continue;
        }
        let targetChannel: OutreachChannel;
        const hasEmail = raw.contactVerification.email !== 'missing';

        // Email delivery is intentionally out of scope. Until that channel is
        // configured, only a verified phone number can enter WhatsApp drafting.
        if (hasPhone) {
          targetChannel = 'whatsapp';
        } else if (hasEmail) {
          targetChannel = 'email';
        } else {
            await db.updateLeadStatus(leadId, 'qualified_no_contact', {
              finalScore,
              raw,
              errorMessage: 'Qualified lead has no verified contact channel; outreach preparation deferred',
            });

            emitTrace({
              runId,
              leadId,
              leadName: raw.name,
              agent: 'drafting',
              status: 'info',
              message: `Lead "${raw.name}" qualified but has no verified contact channel. Kept for review; drafting deferred.`,
              data: { contactMissing: true, reason: 'missing_contact_channel' },
            });
            qualifiedCount++;
            continue;
        }

        // ----------------------------------------------------
        // 5b. DRAFTING AGENT
        // ----------------------------------------------------
        if (recoveredRank < checkpointRank('drafting')) {
          await db.updateLeadStatus(leadId, 'drafting', { errorMessage: null });
        }
        emitTrace({
          runId,
          leadId,
          leadName: raw.name,
          agent: 'drafting',
          status: 'started',
          message: `Drafting hyper-personalized pitch for "${raw.name}" via ${targetChannel.toUpperCase()} (Final score: ${finalScore})...`,
        });

        const draft = existingResumeLead?.draft || await withRetryAndReason<DraftingOutput>(
          async (feedback) => {
            if (feedback) {
              logger.info({ agent: 'drafting', lead: raw.name, feedback }, 'Retrying with feedback');
            }
            return runDraftingAgent(
              raw,
              enrichment,
              finalScore,
              hasDisagreement ? arbiter.reasoning : scoring.reasoning,
              feedback,
              targetChannel,
              buyerIntelligence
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

        // ----------------------------------------------------
        // 6. HUMAN APPROVAL GATE (Awaiting Approval)
        // ----------------------------------------------------
        draft.truthClaimIds = truthClaims.map((claim) => claim.id);
        if (recoveredRank < checkpointRank('awaiting_approval')) await db.updateLeadStatus(leadId, 'awaiting_approval', { draft });

        emitTrace({
          runId,
          leadId,
          leadName: raw.name,
          agent: 'drafting',
          status: 'completed',
          message: `3-touch sequence drafted for [${draft.channel.toUpperCase()}] — awaiting approval.`,
          data: { draft },
        });

        emitTrace({
          runId,
          leadId,
          leadName: raw.name,
          agent: 'human_gate',
          status: 'info',
          message: `🛑 HUMAN GATE: 3-touch sequence drafted for [${draft.channel.toUpperCase()}] — awaiting approval. Autonomous sending is strictly disabled.`,
          data: { leadId, finalScore, channel: draft.channel },
        });

        leadsProcessed++;
        qualifiedCount++;
      } catch (leadError: any) {
        if (await db.isRunCancelled(runId)) throw leadError;
        logger.error({ err: leadError.message, lead: raw.name, runId }, 'Error processing lead');
        await db.updateLeadStatus(leadId, 'failed', {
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
    }

    await db.updateRun(runId, {
      status: 'completed',
      leadsProcessed,
      disagreementsCount,
      duplicatesSkipped: skippedCount,
      uncertainDuplicates: uncertainDuplicateCount,
      completedAt: new Date().toISOString(),
    });

    emitTrace({
      runId,
      agent: 'human_gate',
      status: 'completed',
      message:
        qualifiedCount < targetQualified
          ? `Orchestrator pipeline finished. Only ${qualifiedCount}/${targetQualified} candidates met the qualification floor after evaluating the available fresh pool of ${freshCandidates.length}${skippedCount > 0 ? ` (${skippedCount} previously evaluated leads skipped)` : ''}. Consider broadening the category or city.`
          : `Orchestrator pipeline finished. ${leadsProcessed} qualifying leads processed (${disagreementsCount} arbitrated disagreements${skippedCount > 0 ? `, ${skippedCount} previously evaluated leads skipped` : ''}). All drafts placed in Human Approval queue.`,
      data: {
        leadsProcessed,
        disagreementsCount,
        qualifiedCount,
        targetQualified,
        skippedCount,
        poolSize: freshCandidates.length,
      },
    });
  } catch (err: any) {
    logger.error({ err: err.message, runId }, 'Pipeline encountered unrecoverable error');
    if (!await db.isRunCancelled(runId)) {
      await db.updateRun(runId, {
        status: 'failed',
        error: err.message,
        completedAt: new Date().toISOString(),
      });
    }
    emitTrace({
      runId,
      agent: 'human_gate',
      status: 'failed',
      message: `Pipeline encountered unrecoverable error: ${err.message}`,
    });
  } finally {
    clearInterval(leaseHeartbeat);
    await flushTraceWrites();
    activeExecutingRunIds.delete(runId);
    await db.releaseRunLease(runId, owner);
  }
}
