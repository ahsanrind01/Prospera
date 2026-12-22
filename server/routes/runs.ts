import { getApifyAccountTokens } from '../../lib/budget/apifyClient';
import { Router, Request, Response } from 'express';
import { z } from 'zod';
import { db } from '../db/database';
import { logger } from '../../lib/core/logger';
import { runOrchestration, orchestratorEvents, emitTrace } from '../../orchestrator/runOrchestrator';
import { LEAD_GEN_MODES, DEFAULT_MODE } from '../../lib/leadEngine/leadGenModes';
import { cancelApifyRuns } from '../../lib/budget/apifyClient';
import { normalizeName } from '../../lib/leadEngine/dedupe';
import { requireAdminAuth, runLimiter } from '../middleware/auth';
import { LeadStatus } from '../../src/types';
import { sortLeadsByPriorityAndFreshness } from '../../lib/signals/changeSignals';

export const runsRouter = Router();

function sortLeadsForSalesValue<T extends { raw: any; finalScore?: number; status: LeadStatus }>(leads: T[]): T[] {
  return [...leads].sort((a, b) => {
    const aScore = a.raw?.salesValueScore ?? a.finalScore ?? a.raw?.prequalificationScore ?? 0;
    const bScore = b.raw?.salesValueScore ?? b.finalScore ?? b.raw?.prequalificationScore ?? 0;
    return bScore - aScore;
  });
}

const maxRunLimit = Math.max(1, Math.min(100, Number(process.env.MAX_RUN_LIMIT || 60)));
const runRequestSchema = z.object({
  category: z.string().trim().min(2).max(120),
  city: z.string().trim().min(2).max(120),
  country: z.string().trim().min(2).max(80),
  limit: z.coerce.number().int().min(1).max(maxRunLimit).optional(),
  researchOnly: z.boolean().optional(),
  minQualifyingScore: z.coerce.number().min(0).max(100).optional(),
  mode: z.enum(['website', 'ai_agent', 'instagram', 'facebook', 'reviews']).default(DEFAULT_MODE),
}).strict().superRefine((value, ctx) => {
  const country = value.country.trim().toLowerCase();
  const allowedMarkets = new Set(['us', 'usa', 'united states', 'uk', 'gb', 'united kingdom', 'england', 'scotland', 'wales', 'northern ireland']);
  if (!allowedMarkets.has(country)) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['country'], message: 'Prospera acquisition runs are locked to the USA and UK market.' });
});

runsRouter.get('/orchestrator/stream', (req: Request, res: Response) => {
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.flushHeaders();

  res.write(`data: ${JSON.stringify({ type: 'connected', message: 'SSE Stream Active' })}\n\n`);

  const sentIds = new Set<string>();
  const sendEvent = (event: any) => {
    if (event?.id && sentIds.has(event.id)) return;
    if (event?.id) {
      sentIds.add(event.id);
      if (sentIds.size > 500) sentIds.delete(sentIds.values().next().value as string);
    }
    res.write(`data: ${JSON.stringify(event)}\n\n`);
  };
  void db.listEvents(undefined, 200).then((events) => {
    for (const event of events) if (event.id) sentIds.add(event.id);
  }).catch(() => undefined);

  const persistedPollMs = Math.max(5000, Number(process.env.ORCHESTRATOR_EVENT_FALLBACK_POLL_MS || 10000));
  const persistedPoll = setInterval(() => {
    void db.listEvents(undefined, 100).then((events) => events.forEach(sendEvent)).catch(() => undefined);
  }, persistedPollMs);

  const listener = (event: any) => sendEvent(event);
  orchestratorEvents.on('trace', listener);

  const heartbeat = setInterval(() => {
    res.write(': heartbeat\n\n');
  }, 20000);

  req.on('close', () => {
    clearInterval(heartbeat);
    clearInterval(persistedPoll);
    orchestratorEvents.removeListener('trace', listener);
    res.end();
  });
});

runsRouter.post('/runs', runLimiter, requireAdminAuth, async (req: Request, res: Response) => {
  const requestId = (req as any).requestId || 'unknown';
  try {
    logger.info({ requestId, body: req.body }, '[API] Start search request received');
    const parsed = runRequestSchema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: 'Invalid run request', code: 'VALIDATION_ERROR', fields: parsed.error.flatten().fieldErrors });
    const { category, city, country, limit, minQualifyingScore, mode } = parsed.data;

    if (parsed.data.researchOnly && !getApifyAccountTokens().length) {
      return res.status(503).json({ error: 'Callback research needs Maps access. Configure APIFY_NAME1_API_TOKEN or uncheck Callback research for other sources.' });
    }
    const run = await runOrchestration({
      category: String(category).trim(),
      city: String(city).trim(),
      country: String(country).trim(),
      limit: limit || 4,
      researchOnly: parsed.data.researchOnly,
      minQualifyingScore,
      mode,
      idempotencyKey: String(req.header('Idempotency-Key') || '').trim() || undefined,
    });

    logger.info({ requestId, runId: run.id, category, city, limit: run.limit }, '[API] Search run accepted');
    res.status(201).json(run);
  } catch (err: any) {
    const message = err?.message || String(err) || 'Failed to start run';
    logger.error({ requestId, err: message, stack: err?.stack }, 'Failed to start orchestration run');
    res.status(500).json({ error: message, requestId });
  }
});

runsRouter.get('/modes', requireAdminAuth, (_req: Request, res: Response) => {
  res.json(LEAD_GEN_MODES);
});

runsRouter.get('/discovery/cells', requireAdminAuth, async (_req: Request, res: Response) => {
  try {
    res.json(await db.listDiscoveryCells());
  } catch (err: any) {
    logger.error({ err: err?.message }, 'Failed to list discovery cells');
    res.status(503).json({ error: 'Discovery cells are temporarily unavailable' });
  }
});

runsRouter.get('/runs', async (req: Request, res: Response) => {
  try {
    const runs = await db.listRuns();
    const paginated = req.query.page !== undefined || req.query.pageSize !== undefined;
    if (!paginated) return res.json(runs);
    const page = Math.max(1, Number(req.query.page) || 1);
    const pageSize = Math.min(100, Math.max(1, Number(req.query.pageSize) || 50));
    const items = runs.slice((page - 1) * pageSize, page * pageSize);
    res.json({ items, page, pageSize, total: runs.length, hasMore: page * pageSize < runs.length });
  } catch (err: any) {
    logger.error({ err: err?.message || String(err) }, 'Failed to list runs');
    res.status(503).json({ error: 'Runs are temporarily unavailable', code: 'PERSISTENCE_READ_FAILED' });
  }
});

runsRouter.get('/runs/:id', async (req: Request, res: Response) => {
  const run = await db.getRun(req.params.id);
  if (!run) return res.status(404).json({ error: 'Run not found' });
  const leads = sortLeadsByPriorityAndFreshness(await db.listLeads(run.id));
  // Live clients poll this endpoint while a run is active. Keep that payload
  // bounded; the full history remains available through /trace-events when
  // the Logs view is opened.
  const eventsLimit = Math.min(1000, Math.max(50, Number(req.query.eventsLimit) || 500));
  const events = await db.listEvents(run.id, eventsLimit);
  res.json({ run, leads, events });
});

runsRouter.post('/runs/:id/cancel', requireAdminAuth, async (req: Request, res: Response) => {
  const run = await db.cancelRun(req.params.id);
  if (!run) return res.status(404).json({ error: 'Run not found' });
  const apifyRunsAborted = run.status === 'cancelled' ? await cancelApifyRuns(run.id) : 0;
  emitTrace({ runId: run.id, agent: 'human_gate', status: 'info', message: 'Run cancellation requested by operator.' });
  emitTrace({ runId: run.id, agent: 'finder', status: 'info', message: apifyRunsAborted > 0 ? `Stopped ${apifyRunsAborted} Apify search run${apifyRunsAborted === 1 ? '' : 's'}.` : 'No active Apify search run was found; the pipeline will stop at its next checkpoint.', data: { apifyRunsAborted } });
  res.json({ ...run, apifyRunsAborted });
});

runsRouter.post('/discovery/benchmark', requireAdminAuth, async (req: Request, res: Response) => {
  const { runId, referenceBusinesses } = req.body || {};
  if (typeof runId !== 'string' || runId.length > 200 || !Array.isArray(referenceBusinesses) || referenceBusinesses.length > 500) {
    return res.status(400).json({ error: 'runId and referenceBusinesses[] are required' });
  }
  const leads = await db.listLeads(String(runId));
  const reference = referenceBusinesses
    .map((item: any) => ({ name: String(item?.name || item || '').trim(), city: String(item?.city || '').trim().toLowerCase() }))
    .filter((item: { name: string; city: string }) => item.name.length > 1 && item.name.length <= 200 && item.city.length <= 120);
  const found = reference.filter((item: { name: string; city: string }) =>
    leads.some((lead) => normalizeName(lead.raw.name) === normalizeName(item.name) && (!item.city || (lead.raw.city || '').toLowerCase().includes(item.city)))
  );
  const referenceNames = new Set(reference.map((item: { name: string }) => normalizeName(item.name)));
  const relevantFound = leads.filter((lead) => referenceNames.has(normalizeName(lead.raw.name)));
  const precisionDenominator = leads.filter((lead) => !['rejected', 'failed'].includes(lead.status));
  res.json({
    runId,
    referenceCount: reference.length,
    foundCount: found.length,
    missedBusinesses: reference.filter((item: { name: string; city: string }) => !found.some((match: { name: string }) => normalizeName(match.name) === normalizeName(item.name))).map((item: { name: string }) => item.name),
    recall: reference.length > 0 ? Math.round((found.length / reference.length) * 100) : null,
    relevantFoundCount: relevantFound.length,
    discoveredCount: precisionDenominator.length,
    precisionAgainstReference: precisionDenominator.length > 0 ? Math.round((relevantFound.length / precisionDenominator.length) * 100) : null,
    note: 'Recall is only meaningful when referenceBusinesses is an independent, sufficiently complete market list.',
  });
});

runsRouter.get('/trace-events', async (req: Request, res: Response) => {
  try {
    const runId = req.query.runId as string | undefined;
    const limit = Math.min(5000, Math.max(1, Number(req.query.limit) || 200));
    const events = await db.listEvents(runId, limit);
    res.json(events);
  } catch (err: any) {
    logger.error({ err: err?.message || String(err) }, 'Failed to list trace events');
    res.status(503).json({ error: 'Activity is temporarily unavailable', code: 'PERSISTENCE_READ_FAILED' });
  }
});
