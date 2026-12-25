import { randomUUID } from 'node:crypto';
import { logger } from '../lib/core/logger';
import { DEFAULT_MODE } from '../lib/leadEngine/leadGenModes';
import { db } from '../server/db/database';
import type { LeadRecord, LeadStatus, OrchestratorRunRequest, RunRecord } from '../src/types';
import { openCell } from './foundBusinesses';
import { processLead, withBusiness, type LeadResult } from './leadProcessor';
import { activeExecutingRunIds, emitTrace, flushTraceWrites } from './telemetryEvents';

/** More good leads than this in one run would use up the free reviews of a month. */
export const MOST_LEADS = 50;
const DEFAULT_LEADS = 10;

type RunCounts = Record<'contactReadyCount' | 'manualReadyCount' | 'researchOnlyCount' | 'heldCount' | 'avoidedCount' | 'failedCount', number>;

const COUNTED_AS: Record<LeadResult, keyof RunCounts> = {
  email_ready: 'contactReadyCount', by_hand: 'manualReadyCount', question: 'researchOnlyCount',
  later: 'heldCount', rejected: 'avoidedCount', failed: 'failedCount',
};
/** Where the work on a lead can end. A restart leaves these leads alone. */
const RESULT_OF: Partial<Record<LeadStatus, LeadResult>> = {
  awaiting_approval: 'email_ready', approved: 'email_ready', sent: 'email_ready', qualified_no_contact: 'by_hand', contacted: 'by_hand',
  verification_required: 'question', nurture: 'later', rejected: 'rejected', failed: 'failed',
};

/** Starts a search and answers at once. The work goes on in the background. */
export async function runOrchestration(request: OrchestratorRunRequest): Promise<RunRecord> {
  const limit = Math.min(Math.max(request.limit || DEFAULT_LEADS, 1), MOST_LEADS);
  const run: RunRecord = {
    id: `run_${Date.now()}_${randomUUID().slice(0, 4)}`,
    category: request.category, city: request.city, country: request.country, mode: DEFAULT_MODE,
    limit, minQualifyingScore: request.minQualifyingScore ?? null, status: 'running', totalLeadsFound: 0, leadsProcessed: 0, startedAt: new Date().toISOString(),
  };
  await db.createRun(run);

  // The claim refers to the run, so the run must exist first. When another
  // request with the same key was faster, this run is dropped again.
  if (request.idempotencyKey) {
    const claim = await db.claimRunRequest(request.idempotencyKey, run.id);
    if (!claim.claimed) {
      const existing = await db.getRun(claim.runId);
      await db.deleteRun(run.id);
      if (existing) return existing;
      throw new Error('Run idempotency record points to a missing run');
    }
  }

  emitTrace({
    runId: run.id, agent: 'finder', status: 'started',
    message: `Looking for ${limit} good ${limit === 1 ? 'lead' : 'leads'}: "${request.category}" in "${request.city}".`,
    data: { category: request.category, city: request.city, limit },
  });
  void executeRun(run, request);
  return run;
}

/** Continues the searches that a restart of the app cut off. */
export async function resumeInterruptedRuns(): Promise<void> {
  for (const run of await db.listRuns()) {
    if (run.status !== 'running' || !(await db.isRunLeaseExpired(run.id))) continue;
    logger.warn({ runId: run.id }, 'Continuing a search that was cut off');
    await executeRun(run, { category: run.category, city: run.city, country: run.country || '', limit: run.limit, minQualifyingScore: run.minQualifyingScore ?? undefined });
  }
}

async function executeRun(run: RunRecord, request: OrchestratorRunRequest): Promise<void> {
  const runId = run.id;
  const owner = `worker_${process.pid}_${randomUUID().slice(0, 6)}`;
  const leaseMs = Math.max(1, Number(process.env.PIPELINE_RUN_LEASE_MINUTES || 10)) * 60_000;
  if (!await db.claimRunLease(runId, owner, leaseMs)) {
    logger.warn({ runId }, 'Run already claimed by another worker; skipping duplicate execution');
    return;
  }
  activeExecutingRunIds.add(runId);
  let leaseLost = false;
  const heartbeat = setInterval(() => {
    void db.renewRunLease(runId, owner, leaseMs).catch(() => false).then((renewed) => { leaseLost ||= !renewed; });
  }, Math.floor(leaseMs / 3));
  heartbeat.unref?.();
  const ensureActive = async () => {
    if (leaseLost) throw new Error('Another worker took over this search.');
    if (await db.isRunCancelled(runId)) throw new Error('Run cancelled by operator');
  };

  try {
    await ensureActive();
    await findLeads(run, request, ensureActive);
  } catch (error: any) {
    if (await db.isRunCancelled(runId)) {
      emitTrace({ runId, agent: 'human_gate', status: 'info', message: 'You stopped this search. Leads that were already saved stay.' });
    } else {
      logger.error({ err: error?.message, stack: error?.stack, runId }, 'The search failed');
      await db.updateRun(runId, { status: 'failed', error: error?.message || 'The search failed', completedAt: new Date().toISOString() });
      emitTrace({ runId, agent: 'human_gate', status: 'failed', message: `The search stopped because of an error: ${error?.message || error}` });
    }
  } finally {
    clearInterval(heartbeat);
    await flushTraceWrites();
    activeExecutingRunIds.delete(runId);
    await db.releaseRunLease(runId, owner);
  }
}

/** Runs the work on all of them, a few at the same time. */
async function inParallel<T>(items: T[], work: (item: T) => Promise<void>): Promise<void> {
  const queue = [...items];
  const worker = async () => {
    for (let item = queue.shift(); item !== undefined; item = queue.shift()) await work(item);
  };
  const atOnce = Math.min(10, Math.max(1, Math.floor(Number(process.env.PIPELINE_LEAD_CONCURRENCY) || 8)), queue.length);
  await Promise.all(Array.from({ length: atOnce }, worker));
}

/**
 * Works through the found businesses in rounds, best first, until there are
 * enough good leads. About every second one becomes a good lead, so a round is
 * twice as long as the number that is still missing.
 */
async function findLeads(run: RunRecord, request: OrchestratorRunRequest, ensureActive: () => Promise<void>): Promise<void> {
  const runId = run.id;
  const counts: RunCounts = { contactReadyCount: 0, manualReadyCount: 0, researchOnlyCount: 0, heldCount: 0, avoidedCount: 0, failedCount: 0 };
  const cutOff: LeadRecord[] = [];
  const earlier = await db.listLeads(runId);
  for (const lead of earlier) {
    const result = RESULT_OF[lead.status];
    if (result) counts[COUNTED_AS[result]]++;
    else cutOff.push(lead);
  }
  const count = (result: LeadResult | null) => { if (result) counts[COUNTED_AS[result]]++; };
  const goodLeads = () => counts.contactReadyCount + counts.manualReadyCount;
  const context = { runId, minScore: request.minQualifyingScore, ensureActive };

  // Leads that a restart of the app cut off come first.
  await inParallel(cutOff, async (lead) => {
    const raw = structuredClone(lead.raw);
    count(await withBusiness(raw, () => processLead(raw, context, lead)));
  });
  let workedOn = earlier.length;
  const cell = openCell(run, ensureActive);
  const soFar = () => ({
    ...counts, leadsProcessed: goodLeads(), totalLeadsFound: workedOn, rawCandidatesDiscovered: Math.max(run.rawCandidatesDiscovered || 0, cell.report.returned),
    duplicatesSkipped: cell.report.alreadyKnown, providerFailureCount: cell.report.problems.length, isDemoMode: cell.report.examples,
  });
  while (goodLeads() < run.limit) {
    const round = await cell.next(Math.min(12, Math.max(4, (run.limit - goodLeads()) * 2)));
    if (!round.length) break;
    await inParallel(round, async (raw) => count(await cell.workOn(raw, () => processLead(raw, context))));
    workedOn += round.length;
    await db.updateRun(runId, soFar());
  }

  const { problems } = cell.report;
  // Nothing was looked at because no source answered: that is no finished search.
  if (!workedOn && problems.length && !cell.report.returned) throw new Error(`${problems.join('. ')}.`);
  await db.updateRun(runId, { ...soFar(), status: problems.length ? 'completed_degraded' : 'completed', error: problems.length ? problems.join('. ') : null, completedAt: new Date().toISOString() });
  const waiting = await cell.waiting();
  emitTrace({ runId, agent: 'human_gate', status: 'completed', message: runSummary(run, counts, waiting), data: { ...counts, goodLeads: goodLeads(), workedOn, waiting, problems } });
}

function runSummary({ limit, category, city }: RunRecord, counts: RunCounts, waiting: number): string {
  const parts = ([
    [counts.contactReadyCount, 'with an email for you to approve'], [counts.manualReadyCount, 'to contact by hand'], [counts.researchOnlyCount, 'with a question for you'],
    [counts.heldCount, 'kept for later'], [counts.avoidedCount, 'rejected'], [counts.failedCount, 'not finished because of an error'],
  ] as const).filter(([count]) => count > 0).map(([count, words]) => `${count} ${words}`);
  const good = counts.contactReadyCount + counts.manualReadyCount;
  const next = waiting ? ` ${waiting} more ${waiting === 1 ? 'business is' : 'businesses are'} kept, and the next search for "${category}" in "${city}" starts with them.`
    : good < limit ? ' Nobody is left there. Try another city or another trade.' : '';
  return `Search finished. Leads: ${parts.join(', ') || 'none'}.${good < limit ? ` You asked for ${limit}, and this search gave ${good}.` : ''}${next}`;
}
