import { randomUUID } from 'node:crypto';
import { db } from '../server/db/database';
import { logger } from '../lib/core/logger';
import {
  LeadRecord,
  LeadStatus,
  OrchestratorRunRequest,
  RawLeadData,
  RunRecord,
} from '../src/types';
import { aiUnavailableUntil } from '../lib/telemetry/serviceStatus';
import { activeExecutingRunIds, emitTrace, flushTraceWrites } from './telemetryEvents';
import { discoverAndQualifyCandidates } from './candidateDiscovery';
import { processCandidateWork, LeadProcessingState } from './leadProcessor';
import { DEFAULT_MODE } from '../lib/leadEngine/leadGenModes';
import { recordCellRun } from '../lib/leadEngine/cellScheduler';

/**
 * Executes a full multi-agent orchestration run.
 */
export async function runOrchestration(request: OrchestratorRunRequest): Promise<RunRecord> {
  const runId = `run_${Date.now()}_${Math.random().toString(36).substring(2, 6)}`;
  const limit = Math.min(Math.max(request.limit || 4, 1), 10);
  const processAll = limit >= 10;

  const runRecord: RunRecord = {
    id: runId,
    category: request.category,
    city: request.city,
    country: request.country,
    mode: request.mode || DEFAULT_MODE,
    limit,
    processAll,
    status: 'running',
    totalLeadsFound: 0,
    leadsProcessed: 0,
    disagreementsCount: 0,
    startedAt: new Date().toISOString(),
  };

  await db.createRun(runRecord);

  // `run_requests.run_id` is a foreign key to `runs.id`, so the run must
  // exist before the idempotency claim is inserted. If another request with
  // the same key won the race, discard this unstarted provisional run and
  // return the already-accepted run.
  if (request.idempotencyKey) {
    const claim = await db.claimRunRequest(request.idempotencyKey, runId);
    if (!claim.claimed) {
      const existing = await db.getRun(claim.runId);
      await db.deleteRun(runId);
      if (existing) return existing;
      throw new Error('Run idempotency record points to a missing run');
    }
  }

  emitTrace({
    runId,
    agent: 'finder',
    status: 'started',
    message: `Initiating multi-agent lead generation for "${request.category}" in "${request.city}" (${processAll ? 'All usable leads mode' : `Target: ${limit} leads`})`,
    data: { category: request.category, city: request.city, limit, processAll },
  });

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
        await executeRunPipeline(run, { category: run.category, city: run.city, country: run.country || '', limit: run.limit, mode: run.mode || DEFAULT_MODE });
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
        { category: run.category, city: run.city, country: run.country || '', limit: run.limit, mode: run.mode || DEFAULT_MODE },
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

    const discovery = await discoverAndQualifyCandidates(run, request, ensureActive, resumeLeads);
    if (!discovery) return;

    const {
      freshCandidates,
      skippedCount,
      uncertainDuplicateCount,
      finderResult,
      cohortBenchmark,
    } = discovery;

    const isResume = Boolean(resumeLeads && resumeLeads.length > 0);
    const resumableByPlaceId = new Map(
      (resumeLeads || []).map((lead) => [lead.placeId || lead.raw.placeId, lead])
    );
    const cooldownDays = Math.max(1, Number(process.env.LEAD_RECONTACT_COOLDOWN_DAYS || 90));
    const cooldownSince = new Date(Date.now() - cooldownDays * 86400000).toISOString();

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

    const processAllCandidates = Boolean(run.processAll || run.limit >= 10);
    const targetQualified = processAllCandidates ? Number.POSITIVE_INFINITY : run.limit;
    const requestedFloor =
      typeof request.minQualifyingScore === 'number' && Number.isFinite(request.minQualifyingScore)
        ? Math.min(100, Math.max(0, request.minQualifyingScore))
        : undefined;

    const configuredLeadConcurrency = Number(process.env.PIPELINE_LEAD_CONCURRENCY || 8);
    const requestedLeadConcurrency = Math.min(10, Math.max(1, Number.isFinite(configuredLeadConcurrency) ? Math.floor(configuredLeadConcurrency) : 8));
    const leadConcurrency = requestedLeadConcurrency;

    if (leadConcurrency > 1) {
      emitTrace({ runId, agent: 'human_gate', status: 'info', message: `Lead worker pool enabled with concurrency ${leadConcurrency}; provider rate and budget guards remain shared.` });
    }

    let nextCandidateIndex = 0;

    const processCandidate = async (raw: RawLeadData, candidateIndex: number) => {
      const claimOwner = `${runId}:${randomUUID()}`;
      const claimed = await db.claimLeadStage(raw.placeId || raw.name, 'full_pipeline', claimOwner, leaseTtlMs);
      if (!claimed) {
        state.heldCount++;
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
        await processCandidateWork(
          raw,
          candidateIndex,
          run,
          request,
          ensureActive,
          freshCandidates,
          targetQualified,
          processAllCandidates,
          requestedFloor,
          cooldownSince,
          resumableByPlaceId,
          isResume,
          cohortBenchmark,
          state
        );
      } finally {
        await db.releaseLeadStage(raw.placeId || raw.name, 'full_pipeline', claimOwner);
      }
    };

    const worker = async () => {
      while (true) {
        const candidateIndex = nextCandidateIndex++;
        if (candidateIndex >= freshCandidates.length) return;
        const aiBackAt = aiUnavailableUntil();
        if (aiBackAt) {
          // Without AI a lead would be saved half-checked. Left unsaved, the
          // next search for this market finds it again.
          const left = freshCandidates.length - candidateIndex;
          nextCandidateIndex = freshCandidates.length;
          state.heldCount += left;
          emitTrace({
            runId,
            agent: 'human_gate',
            status: 'info',
            message: `Stopped with ${left} lead(s) not checked: every AI model has reached its limit. Search again after ${aiBackAt}.`,
            data: { stage: 'ai_quota', notChecked: left, readyAt: aiBackAt },
          });
          return;
        }
        await processCandidate(freshCandidates[candidateIndex], candidateIndex);
      }
    };

    await Promise.all(Array.from({ length: leadConcurrency }, () => worker()));

    const usableCount = state.contactReadyCount + state.manualReadyCount;
    const degraded = usableCount === 0 && (freshCandidates.length > 0 || state.heldCount + state.researchOnlyCount + state.avoidedCount + state.failedCount > 0);
    await db.updateRun(runId, {
      status: degraded ? 'completed_degraded' : 'completed',
      leadsProcessed: state.leadsProcessed,
      disagreementsCount: state.disagreementsCount,
      duplicatesSkipped: skippedCount,
      uncertainDuplicates: uncertainDuplicateCount,
      contactReadyCount: state.contactReadyCount,
      manualReadyCount: state.manualReadyCount,
      researchOnlyCount: state.researchOnlyCount,
      heldCount: state.heldCount,
      avoidedCount: state.avoidedCount,
      failedCount: state.failedCount,
      providerFailureCount: finderResult.failures?.length || 0,
      completedAt: new Date().toISOString(),
    });

    try {
      await recordCellRun(
        request.category,
        freshCandidates.length,
        state.contactReadyCount,
        request.city,
        request.country
      );
    } catch (cellErr: any) {
      logger.warn({ err: cellErr?.message }, 'Failed to record discovery cell stats');
    }

    emitTrace({
      runId,
      agent: 'human_gate',
      status: 'completed',
      message:
        !processAllCandidates && usableCount < targetQualified
          ? `Orchestrator pipeline finished. Only ${usableCount}/${targetQualified} contact-ready candidates were produced after evaluating the available fresh pool of ${freshCandidates.length}${skippedCount > 0 ? ` (${skippedCount} previously evaluated leads skipped)` : ''}. Consider broadening the category or city.`
          : `Orchestrator pipeline finished. ${state.leadsProcessed} usable leads processed from the discovered pool of ${freshCandidates.length} (${state.manualAssetCount} manual outreach assets and ${Math.max(0, state.leadsProcessed - state.manualAssetCount)} structured drafts; ${state.disagreementsCount} arbitrated disagreements${skippedCount > 0 ? `, ${skippedCount} previously evaluated leads skipped` : ''}).`,
      data: {
        leadsProcessed: state.leadsProcessed,
        disagreementsCount: state.disagreementsCount,
        usableCount,
        contactReadyCount: state.contactReadyCount,
        manualReadyCount: state.manualReadyCount,
        researchOnlyCount: state.researchOnlyCount,
        heldCount: state.heldCount,
        avoidedCount: state.avoidedCount,
        failedCount: state.failedCount,
        manualAssetCount: state.manualAssetCount,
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
