import { isDuplicateLead } from '../lib/leadEngine/dedupe';
import { randomUUID } from 'node:crypto';
import { db } from '../server/db/database';
import { runFinderAgent, FinderLeadList } from '../agents/finder';
import { beginAgentTelemetry, finishAgentTelemetry, runInAgentTelemetryContext } from '../lib/telemetry/agentTelemetry';
import { logger } from '../lib/core/logger';
import { buildCohortBenchmark } from '../lib/signals/cohortBenchmark';
import { evaluateCandidateYield } from '../agents/finder';
import {
  LeadRecord,
  OrchestratorRunRequest,
  RawLeadData,
  RunRecord,
} from '../src/types';
import { emitTrace } from './telemetryEvents';
import { collectInitialReviewEvidence, attachCompetitiveContext } from './helpers';
import { checkCellEligibility } from '../lib/leadEngine/cellScheduler';
import { isNationalGeographyScope } from '../agents/finder/geography';

export function compareCandidates(a: RawLeadData, b: RawLeadData) {
  return (b.prequalificationScore || 0) - (a.prequalificationScore || 0)
    || String(a.placeId || a.name).localeCompare(String(b.placeId || b.name))
    || String(a.website || '').localeCompare(String(b.website || ''));
}

export interface CandidateDiscoveryResult {
  freshCandidates: RawLeadData[];
  skippedCount: number;
  uncertainDuplicateCount: number;
  finderResult: FinderLeadList;
  cohortBenchmark: ReturnType<typeof buildCohortBenchmark>;
  isDemoMode: boolean;
  activeCandidates: RawLeadData[];
  nearMissCandidates: RawLeadData[];
}

export async function discoverAndQualifyCandidates(
  run: RunRecord,
  request: OrchestratorRunRequest,
  ensureActive: () => Promise<void>,
  resumeLeads?: LeadRecord[]
): Promise<CandidateDiscoveryResult | null> {
  const runId = run.id;
  if (!resumeLeads?.length) {
    const cellEligibility = await checkCellEligibility(request.category, request.city, request.country || '');
    if (!cellEligibility.eligible) {
      const reason = cellEligibility.reason || 'cell_not_eligible';
      emitTrace({
        runId,
        agent: 'finder',
        status: 'info',
        message: `Discovery skipped before provider spend: ${reason}.`,
        data: { reason, nextEligibleAt: cellEligibility.nextEligibleAt || null },
      });
      await db.updateRun(runId, {
        status: 'completed_degraded',
        totalLeadsFound: 0,
        completedAt: new Date().toISOString(),
        error: `Discovery cell is not eligible: ${reason}`,
      });
      return null;
    }
  }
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
    rawLeads = await runInAgentTelemetryContext(finderTelemetry, async () =>
      isResume
        ? resumeLeads!.map((lead) => lead.raw)
        : runFinderAgent({
            researchOnly: run.researchOnly,
            category: request.category,
            city: request.city,
            country: request.country || request.city.split(',').at(-1)?.trim() || '',
            limit: run.limit,
            runId,
            shouldCancel: () => db.isRunCancelled(runId),
            onProgress: (message, data) => emitTrace({ runId, agent: 'finder', status: 'info', message, data }),
          })
    );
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
    return null;
  }

  const nearMisses = (finderResult.nearMisses || []).filter(
    (candidate) => !rawLeads.some((lead) => lead.placeId && lead.placeId === candidate.placeId)
  );
  if (nearMisses.length > 0) {
    rawLeads = [...rawLeads, ...nearMisses];
    emitTrace({
      runId,
      agent: 'finder',
      status: 'info',
      message: `Retained ${nearMisses.length} evidence-incomplete near-miss candidate(s) for Warm/Nurture routing.`,
    });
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

  const cooldownDays = Math.max(1, Number(process.env.LEAD_RECONTACT_COOLDOWN_DAYS || 90));
  const cooldownSince = new Date(Date.now() - cooldownDays * 86400000).toISOString();
  const protectedIds = isResume ? new Set<string>() : await db.getProtectedPlaceIds(cooldownSince);
  const freshCandidates: RawLeadData[] = [];
  let skippedCount = 0;
  let uncertainDuplicateCount = 0;

  async function addCandidates(batch: RawLeadData[]) {
    for (const lead of [...batch].sort(compareCandidates)) {
      if (isResume) {
        freshCandidates.push(lead);
        continue;
      }
      const city = lead.city || request.city;
      const handles = [lead.socialDiscovery?.instagramHandle, lead.socialProfile?.handle].filter(Boolean) as string[];
      const match = await db.findExistingLeadIdentity(lead.name, city, lead.lat, lead.lon, lead.placeId, lead.phone, lead.website, handles, lead.address);
      const aliases = [lead.placeId, ...(match?.identity.allKnownPlaceIds || []), match?.identity.firstSeenPlaceId];
      if (aliases.some(id => id && protectedIds.has(id)) ||
          freshCandidates.some(other => (other.placeId && aliases.includes(other.placeId)) || isDuplicateLead(other, lead)) ||
          (match && await db.getRecentLeadActivity(lead.name, city, cooldownSince))) {
        skippedCount++;
        continue;
      }
      if (match?.matchType === 'uncertain_name_city') {
        lead.possibleDuplicateUnresolved = true;
        uncertainDuplicateCount++;
      }
      freshCandidates.push(lead);
    }
  }
  await addCandidates(rawLeads);

  if (skippedCount > 0) {
    emitTrace({
      runId,
      agent: 'finder',
      status: 'info',
      message: `Skipped ${skippedCount} already-evaluated lead(s) from previous searches.`,
      data: { skippedCount, totalFetched: rawLeads.length, freshCount: freshCandidates.length },
    });
  }

  // Backfill is part of normal recall recovery. Operators can disable it
  // explicitly when running under a strict Apify budget.
  const allowPaidBackfill = process.env.APIFY_ALLOW_BACKFILL !== 'false';
  // "All usable leads" already performs the complete bounded discovery pass.
  // Re-running the identical Finder plan when the first pass returns fewer
  // than the UI target only repeats slow provider failures and burns credits.
  // Targeted runs may still use one bounded backfill pass.
  if (!isResume && !run.researchOnly && allowPaidBackfill && !run.processAll && freshCandidates.length < run.limit && !rawLeads.some((l) => l.isSynthetic)) {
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
        expandedRaw = await runInAgentTelemetryContext(backfillTelemetry, () =>
          runFinderAgent({
            researchOnly: run.researchOnly,
            category: request.category,
            city: request.city,
            country: request.country || request.city.split(',').at(-1)?.trim() || '',
            limit: run.limit * 8,
            runId,
            shouldCancel: () => db.isRunCancelled(runId),
            onProgress: (message, data) => emitTrace({ runId, agent: 'finder', status: 'info', message, data }),
          })
        );
        finishAgentTelemetry(backfillTelemetry, 'success');
      } catch (error) {
        finishAgentTelemetry(backfillTelemetry, 'failure', error);
        throw error;
      }

      const before = freshCandidates.length;
      await addCandidates(expandedRaw);
      await db.updateRun(runId, {rawCandidatesDiscovered: rawLeads.length + expandedRaw.length});
      const additionalCount = freshCandidates.length - before;
      if (additionalCount > 0) {
        emitTrace({
          runId,
          agent: 'finder',
          status: 'info',
          message: `Backfill discovered ${additionalCount} additional fresh candidate(s).`,
        });
      }
    } catch (backfillErr: any) {
      await ensureActive();
      logger.warn({ err: backfillErr.message }, 'Expanded finder backfill failed, proceeding with current fresh candidates');
    }
  }

  // Do not write identities until both discovery passes have read history.
  if (!isResume) {
    for (const lead of freshCandidates) {
      await db.upsertLeadIdentity(lead.name, lead.city || request.city, lead.placeId || `unknown_${randomUUID()}`,
        lead.category || request.category, lead.lat, lead.lon, Boolean(lead.possibleDuplicateUnresolved),
        lead.phone, lead.website, [lead.socialDiscovery?.instagramHandle, lead.socialProfile?.handle].filter(Boolean) as string[], lead.address);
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

  const evaluatedCandidates: RawLeadData[] = [];
  const suppressedCandidates: RawLeadData[] = [];
  for (const lead of candidatesWithContext) {
    lead.geographyScope = isNationalGeographyScope() ? 'national' : 'local';
    const yieldAssessment = evaluateCandidateYield(lead, { category: request.category, city: request.city });
    lead.yieldAssessment = yieldAssessment;
    if (!isResume && yieldAssessment.yieldBand === 'unviable') {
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

  const activeCandidates = evaluatedCandidates
    .filter((c) => c.yieldAssessment?.yieldBand === 'high' || c.yieldAssessment?.yieldBand === 'medium')
    .sort((a, b) => (b.yieldAssessment?.priorityRank || 0) - (a.yieldAssessment?.priorityRank || 0) || compareCandidates(a, b));

  const nearMissCandidates = evaluatedCandidates
    .filter((c) => c.yieldAssessment?.yieldBand === 'near_miss')
    .sort((a, b) => (b.yieldAssessment?.priorityRank || 0) - (a.yieldAssessment?.priorityRank || 0) || compareCandidates(a, b));

  const candidateProcessingList = isResume ? [...freshCandidates] : [...activeCandidates, ...nearMissCandidates];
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

  return {
    freshCandidates,
    skippedCount,
    uncertainDuplicateCount,
    finderResult,
    cohortBenchmark,
    isDemoMode,
    activeCandidates,
    nearMissCandidates,
  };
}
