import { db } from '../db/database';
import { processCandidateWork, LeadProcessingState } from '../../orchestrator/leadProcessor';
import { buildCohortBenchmark } from '../../lib/signals/cohortBenchmark';
import { DEFAULT_MODE } from '../../lib/leadEngine/leadGenModes';
import { logger } from '../../lib/core/logger';
import { LeadRecord, OrchestratorRunRequest } from '../../src/types';

function due(lead: LeadRecord, now: number): boolean {
  const value = lead.nextReviewAt || lead.recheckAfter;
  return !value || !Number.isFinite(Date.parse(value)) || Date.parse(value) <= now;
}

/** Re-run only resolvable verification gates; prompt-injection holds remain manual. */
export async function runScheduledReverification(): Promise<void> {
  const now = Date.now();
  const limit = Math.max(1, Math.min(25, Number(process.env.VERIFICATION_RECHECK_BATCH_SIZE || 10)));
  const leads = (await db.listLeads())
    .filter((lead) => lead.status === 'verification_required' && !lead.isSynthetic && due(lead, now))
    .filter((lead) => !lead.enrichment?.promptInjectionDetected && !lead.enrichment?.researchOnly && lead.deliveryStatus !== 'suppressed')
    .filter((lead) => !(lead.raw.verificationReasons || []).some((reason) => /prompt injection|instruction-like|external.*metadata/i.test(reason)))
    .slice(0, limit);

  for (const lead of leads) {
    const request: OrchestratorRunRequest = {
      category: lead.raw.category || lead.raw.requestedCategory || 'business',
      city: lead.raw.city || lead.raw.searchCityContext || '',
      country: lead.raw.country || '',
      limit: 1,
      mode: lead.mode || DEFAULT_MODE,
    };
    const run = await db.getRun(lead.runId);
    if (run?.status === 'cancelled') {
      logger.info({ leadId: lead.id, runId: lead.runId }, '[Reverification] Skipping lead from cancelled run');
      continue;
    }
    const runRecord = run || {
      id: lead.runId,
      category: request.category,
      city: request.city,
      country: request.country,
      mode: request.mode,
      limit: 1,
      processAll: true,
      status: 'running' as const,
      totalLeadsFound: 1,
      leadsProcessed: 0,
      disagreementsCount: 0,
      startedAt: new Date().toISOString(),
    };
    const state: LeadProcessingState = {
      contactReadyCount: 0,
      manualReadyCount: 0,
      leadsProcessed: 0,
      disagreementsCount: 0,
      manualAssetCount: 0,
      avoidedCount: 0,
      heldCount: 0,
      researchOnlyCount: 0,
      failedCount: 0,
    };
    const owner = `reverification:${process.pid}:${Date.now()}`;
    const claimed = await db.claimLeadStage(lead.id, 'reverification', owner, 15 * 60 * 1000);
    if (!claimed) continue;
    try {
      await processCandidateWork(
        lead.raw,
        0,
        runRecord,
        request,
        async () => {
          if (await db.isRunCancelled(lead.runId)) throw new Error('Original run was cancelled');
        },
        [lead.raw],
        Number.POSITIVE_INFINITY,
        true,
        undefined,
        new Date(Date.now() - 90 * 86400000).toISOString(),
        new Map([[lead.placeId || lead.raw.placeId, lead]]),
        true,
        buildCohortBenchmark([lead.raw], request.category, request.city),
        state,
      );

      const refreshed = await db.getLead(lead.id);
      if (refreshed?.status === 'verification_required') {
        const next = new Date(Date.now() + Math.max(6, Number(process.env.VERIFICATION_RECHECK_INTERVAL_HOURS || 24)) * 3600000).toISOString();
        await db.updateLead(lead.id, { nextReviewAt: next, recheckAfter: next });
      }
    } catch (error: any) {
      logger.warn({ leadId: lead.id, err: error?.message || String(error) }, '[Reverification] Lead retry failed');
      const next = new Date(Date.now() + Math.max(6, Number(process.env.VERIFICATION_RECHECK_INTERVAL_HOURS || 24)) * 3600000).toISOString();
      await db.updateLead(lead.id, { nextReviewAt: next, recheckAfter: next, errorMessage: `Automated verification retry failed: ${error?.message || String(error)}` });
    } finally {
      await db.releaseLeadStage(lead.id, 'reverification', owner);
    }
  }
}
