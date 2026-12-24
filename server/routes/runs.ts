import { Router, Request, Response } from 'express';
import { z } from 'zod';
import { db } from '../db/database';
import { logger } from '../../lib/core/logger';
import { countryOf } from '../../lib/leadEngine/place';
import { searchedPlaces } from '../../orchestrator/foundBusinesses';
import { MOST_LEADS, runOrchestration } from '../../orchestrator/pipeline';
import { orchestratorEvents, emitTrace } from '../../orchestrator/telemetryEvents';
import { requireAdminAuth, runLimiter } from '../middleware/auth';
import { bestLeadsFirst } from '../../lib/leadEngine/leadOrder';

export const runsRouter = Router();

const runRequestSchema = z.object({
  category: z.string().trim().min(2).max(120),
  city: z.string().trim().min(2).max(120),
  country: z.string().trim().min(2).max(80),
  limit: z.coerce.number().int().min(1).max(MOST_LEADS).optional(),
  minQualifyingScore: z.coerce.number().min(0).max(100).optional(),
}).strict().superRefine((value, ctx) => {
  if (!countryOf(value.country)) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['country'], message: 'Prospera searches in the USA and in the UK only.' });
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
    const { category, city, country, limit, minQualifyingScore } = parsed.data;

    const run = await runOrchestration({
      category: String(category).trim(),
      city: String(city).trim(),
      country: String(country).trim(),
      limit,
      minQualifyingScore,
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

/** Every trade and place that was searched: what is kept there, and when a new search makes sense. */
runsRouter.get('/discovery/cells', requireAdminAuth, async (_req: Request, res: Response) => {
  try {
    res.json(await searchedPlaces());
  } catch (err: any) {
    logger.error({ err: err?.message }, 'Failed to list the searched places');
    res.status(503).json({ error: 'The searched places are temporarily unavailable' });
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
  const leads = bestLeadsFirst(await db.listLeads(run.id));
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
  if (run.status === 'cancelled') emitTrace({ runId: run.id, agent: 'human_gate', status: 'info', message: 'You asked to stop this search. It stops after the step that runs now.' });
  res.json(run);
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
