import express, { Request, Response, NextFunction } from 'express';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import path from 'path';
import fs from 'node:fs';
import { rateLimit } from 'express-rate-limit';
import { createServer as createViteServer } from 'vite';
import { db } from './server/db/database';
import { runOrchestration, orchestratorEvents, emitTrace, resumeInterruptedRuns } from './orchestrator/runOrchestrator';
import { runFinderAgent } from './agents/finder';
import { runEnrichmentAgent } from './agents/enrichment';
import { runBuyerIntelligenceAgent } from './agents/buyerIntelligence';
import { runContactStrategyAgent } from './agents/contactStrategy';
import { runScoringAgent } from './agents/scoring';
import { runArbiterAgent } from './agents/arbiter';
import { runDraftingAgent } from './agents/drafting';
import { LLMClient } from './lib/llmClient';
import { logger } from './lib/logger';
import { DraftingOutput, EnrichmentOutput, LeadRecord, LeadStatus, OutreachChannel, SalesOutcome, LeadGenMode, SignalHarvestOutput, BuyerIntelligenceOutput, ScoringOutput } from './src/types';
import { normalizeName, normalizePhone } from './lib/dedupe';
import { summarizeAgentTelemetry } from './lib/agentTelemetry';
import { canTransitionLead } from './lib/leadStateMachine';
import { timingSafeEqual } from 'node:crypto';
import { calculateFunnelMetrics, calculateRevenueMetrics } from './lib/funnelMetrics';
import { runTemporalMonitoring } from './lib/temporalMonitoring';
import { summarizeRejectionFeedback } from './lib/rejectionFeedback';
import { buildOutcomeCalibrationReport } from './lib/outcomeCalibration';
import { cancelApifyRuns, getApifyAccountTokens } from './lib/apifyClient';
import { assessClaimCorroboration } from './lib/leadTruth';
import { getProviderBudgetSnapshot } from './lib/providerBudgetTracker';
import { getBudgetSnapshot as getApifyBudgetSnapshot } from './lib/apifyBudgetTracker';
import { getUnifiedBudgetSnapshot } from './lib/budgetManager';
import { getProviderCircuitSnapshot } from './lib/providerCircuitBreaker';
import { buildEvidenceCoverageMetrics, buildHumanGateMetrics, buildLeadCoverageMetrics, buildProviderReliabilityMetrics, buildVerticalCalibration } from './lib/observabilityMetrics';
import { getPromptPolicyContractStatus } from './lib/promptPolicyContract';
import { getSecurityPosture } from './lib/securityPosture';
import { analyzeReviewIntelligence } from './lib/reviewIntelligence';
import { LEAD_GEN_MODES, DEFAULT_MODE } from './lib/leadGenModes';
import { buildReputationScorecard } from './lib/reputationScorecard';
import { buildCohortBenchmark } from './lib/signals/cohortBenchmark';
import { harvestSignals } from './lib/signals/signalHarvester';
import { runOfferStrategyAgent } from './agents/offerStrategy';
import { verifyPlaceStatus } from './lib/signals/placeStatus';
import { webhooksRouter } from './server/routes/webhooks';
import { assertSecretBoxConfiguration } from './lib/crypto/secretBox';
import { clientsRouter } from './server/routes/clients';
import { conversationsRouter } from './server/routes/conversations';
import { demoRouter } from './server/routes/demo';
import { proofRouter } from './server/routes/proof';
import { reviewsRouter } from './server/routes/reviews';
import { campaignsRouter } from './server/routes/campaigns';
import { calibrationRouter } from './server/routes/calibration';
import { dispatchPendingReviewRequests } from './lib/reviews/reviewRequestEngine';
import { startBookingSweeper, stopBookingSweeper } from './lib/booking/sweeper';
import { startInboundQueueWorker, stopInboundQueueWorker } from './lib/conversation/inboundQueueProcessor';
import { expireDemoAgents } from './lib/proof/demoAgentBuilder';
import { expireProofAssets } from './lib/proof/proofAssetRenderer';
import { queueUnansweredDemoFollowUps } from './lib/proof/demoEngagementSignals';
import { recomputeCalibration } from './lib/calibration/recomputeCalibration';

// Older leads may contain the sampled review snippets but predate persisted
// reviewIntelligence. Reconstruct the deterministic analysis at the API
// boundary so the UI never reports "0 analyzed" when review evidence exists.
function ensureReviewIntelligence(lead: LeadRecord): LeadRecord {
  if (lead?.enrichment?.reviewIntelligence || !lead?.raw?.publicReviewSnippets?.length) return lead;
  const reviewIntelligence = analyzeReviewIntelligence(lead.raw);
  return reviewIntelligence
    ? { ...lead, enrichment: { ...(lead.enrichment as EnrichmentOutput), reviewIntelligence } }
    : lead;
}

let temporalMonitorRunning = false;
let temporalMonitorState: {
  running: boolean;
  startedAt: string | null;
  completedAt: string | null;
  result: Awaited<ReturnType<typeof runTemporalMonitoring>> | null;
  error: string | null;
} = { running: false, startedAt: null, completedAt: null, result: null, error: null };

function sortLeadsForSalesValue<T extends { raw: any; finalScore?: number; status: LeadStatus }>(leads: T[]): T[] {
  return [...leads].sort((a, b) => {
    const aScore = a.raw?.salesValueScore ?? a.finalScore ?? a.raw?.prequalificationScore ?? 0;
    const bScore = b.raw?.salesValueScore ?? b.finalScore ?? b.raw?.prequalificationScore ?? 0;
    return bScore - aScore;
  });
}

function isConfiguredSecret(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  const normalized = value.trim().toLowerCase();
  return Boolean(normalized) && ![
    'your_application_access_token_here',
    'your_admin_token_here',
    'your_admin_secret_token_here',
    'your_database_url_here',
    'your_application_token_here',
    'change_me',
    'changeme',
  ].includes(normalized) && !normalized.startsWith('your_') && !normalized.startsWith('my_');
}

async function startServer() {
  assertSecretBoxConfiguration();
  LLMClient.assertEmbeddingConfiguration();
  if (process.env.NODE_ENV === 'production') {
    const missing = ['ADMIN_TOKEN', 'APP_ACCESS_TOKEN', 'DATABASE_URL'].filter((key) => !isConfiguredSecret(process.env[key]));
    if (missing.length) throw new Error(`Production configuration missing: ${missing.join(', ')}`);
  }
  const app = express();
  app.disable('x-powered-by');
  const PORT = process.env.PORT ? parseInt(process.env.PORT, 10) : 3000;

  app.use((req: Request, res: Response, next: NextFunction) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
    if (process.env.NODE_ENV === 'production') {
      res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
      res.setHeader('Content-Security-Policy', "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: https:; font-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'");
    }
    next();
  });

  // Meta signs the exact request bytes. Mount webhook routes before express.json.
  app.use('/webhooks/meta', express.raw({ type: 'application/json', limit: '512kb' }), webhooksRouter);
  app.use('/api/webhooks', express.raw({ type: 'application/json', limit: '512kb' }), webhooksRouter);

  app.use(
    express.json({
      limit: '512kb',
      strict: true,
      verify: (req: any, _res, buf) => {
        req.rawBody = buf;
      },
    })
  );
  app.use((req: Request, res: Response, next: NextFunction) => {
    const requestId = String(req.header('x-request-id') || randomUUID());
    (req as any).requestId = requestId;
    res.setHeader('x-request-id', requestId);
    next();
  });

  const maxRunLimit = Math.max(1, Math.min(100, Number(process.env.MAX_RUN_LIMIT || 60)));
  const runRequestSchema = z.object({
    category: z.string().trim().min(2).max(120),
    city: z.string().trim().min(2).max(120),
    country: z.string().trim().min(2).max(80),
    limit: z.coerce.number().int().min(1).max(maxRunLimit).optional(),
    minQualifyingScore: z.coerce.number().min(0).max(100).optional(),
    mode: z.enum(['website', 'ai_agent', 'instagram', 'facebook', 'reviews']).default(DEFAULT_MODE),
  }).strict().superRefine((value, ctx) => {
    const country = value.country.trim().toLowerCase();
    const allowedMarkets = new Set(['us', 'usa', 'united states', 'uk', 'gb', 'united kingdom', 'england', 'scotland', 'wales', 'northern ireland']);
    if (!allowedMarkets.has(country)) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['country'], message: 'Prospera acquisition runs are locked to the USA and UK market.' });
  });
  const outcomeSchema = z.object({
    status: z.enum(['contacted', 'replied', 'interested', 'not_interested', 'meeting_booked', 'proposal_sent', 'won', 'lost', 'nurture']),
    lostReason: z.string().trim().max(200).optional(),
    notes: z.string().trim().max(5000).optional(),
    revenueAmount: z.coerce.number().finite().min(0).max(1_000_000_000).optional(),
    revenueCurrency: z.string().trim().regex(/^[A-Za-z]{3}$/).transform((value) => value.toUpperCase()).optional(),
    revenueType: z.enum(['one_time', 'recurring', 'unknown']).optional(),
  }).strict();

  const parseCookie = (header: string | undefined, name: string): string | null => {
    const value = header?.split(';').map((part) => part.trim()).find((part) => part.startsWith(`${name}=`));
    return value ? decodeURIComponent(value.slice(name.length + 1)) : null;
  };
  const safeTokenMatch = (provided: string | null, expected: string | undefined): boolean => {
    if (!provided || !expected) return false;
    const left = Buffer.from(provided); const right = Buffer.from(expected);
    return left.length === right.length && timingSafeEqual(left, right);
  };
  const sessionCookie = (name: string, token: string) => `${name}=${encodeURIComponent(token)}; HttpOnly; Path=/; SameSite=Lax; Max-Age=28800${process.env.NODE_ENV === 'production' ? '; Secure' : ''}`;

  // ----------------------------------------------------
  // Admin & Expensive Operation Authorization Middleware (A4 & A7)
  // ----------------------------------------------------
  const requireAdminAuth = (req: Request, res: Response, next: NextFunction) => {
    // Local development uses the browser directly. Do not require a secret
    // header here because EventSource cannot attach custom headers; production
    // deployments must use the admin token or a proper session gateway.
    if (process.env.NODE_ENV !== 'production') {
      return next();
    }

    const expectedToken = process.env.ADMIN_TOKEN;
    if (!expectedToken) {
      if (process.env.NODE_ENV === 'production') {
        logger.error('ADMIN_TOKEN is not configured in production. Blocking admin request.');
        return res.status(403).json({ error: 'Server authentication unconfigured. Set ADMIN_TOKEN in production.' });
      }
      return next();
    }

    const authHeader = req.headers.authorization;
    const providedToken =
      req.headers['x-admin-token'] ||
      (authHeader && authHeader.startsWith('Bearer ') ? authHeader.slice(7) : null) ||
      parseCookie(req.headers.cookie, 'prospera_admin_session');

    const provided = typeof providedToken === 'string' ? Buffer.from(providedToken) : null;
    const expected = Buffer.from(expectedToken);
    if (!provided || provided.length !== expected.length || !timingSafeEqual(provided, expected)) {
      logger.warn({ ip: req.ip, path: req.path }, 'Unauthorized admin/expensive request rejected');
      return res.status(401).json({ error: 'Unauthorized: valid admin token required.' });
    }

    next;
    return next();
  };

  const requireAppAccess = (req: Request, res: Response, next: NextFunction) => {
    // Local development is intentionally open so browser fetches and SSE work
    // without exposing an access token in frontend JavaScript.
    if (process.env.NODE_ENV !== 'production') return next();
    const expectedToken = process.env.APP_ACCESS_TOKEN;
    if (!expectedToken) return res.status(503).json({ error: 'Application access authentication is not configured.' });
    const authHeader = req.headers.authorization;
    const supplied = req.headers['x-app-access-token'] || (authHeader?.startsWith('Bearer ') ? authHeader.slice(7) : null) || parseCookie(req.headers.cookie, 'prospera_app_session');
    const provided = typeof supplied === 'string' ? Buffer.from(supplied) : null;
    const expected = Buffer.from(expectedToken);
    if (!provided || provided.length !== expected.length || !timingSafeEqual(provided, expected)) {
      return res.status(401).json({ error: 'Application access token required.' });
    }
    return next();
  };

  // ----------------------------------------------------
  // Rate Limiting / Abuse Protection
  // ----------------------------------------------------
  const runLimiter = rateLimit({
    windowMs: 60 * 1000, // 1 minute
    max: 5, // Limit each IP to 5 run requests per minute
    message: { error: 'Too many run requests created from this IP, please try again after a minute.' },
    standardHeaders: true,
    legacyHeaders: false,
  });

  const outreachLimiter = rateLimit({
    windowMs: 60 * 60 * 1000,
    max: 30,
    message: { error: 'Outreach action limit reached. Try again later.' },
    standardHeaders: true,
    legacyHeaders: false,
  });
  const apiLimiter = rateLimit({
    windowMs: 60 * 1000,
    max: 120,
    standardHeaders: true,
    legacyHeaders: false,
    message: { error: 'Too many API requests. Please try again shortly.' },
  });

  app.post('/api/auth/session', async (req: Request, res: Response) => {
    if (process.env.NODE_ENV !== 'production') return res.json({ authenticated: true });
    const body = z.object({ appToken: z.string().min(1), adminToken: z.string().optional() }).safeParse(req.body);
    if (!body.success || !safeTokenMatch(body.data.appToken, process.env.APP_ACCESS_TOKEN)) return res.status(401).json({ error: 'Invalid application credentials.' });
    if (process.env.ADMIN_TOKEN && !safeTokenMatch(body.data.adminToken || body.data.appToken, process.env.ADMIN_TOKEN)) return res.status(401).json({ error: 'Invalid admin credentials.' });
    res.setHeader('Set-Cookie', [sessionCookie('prospera_app_session', body.data.appToken), sessionCookie('prospera_admin_session', body.data.adminToken || body.data.appToken)]);
    return res.json({ authenticated: true });
  });
  app.get('/api/auth/session', (req: Request, res: Response) => {
    const ok = process.env.NODE_ENV !== 'production' || safeTokenMatch(parseCookie(req.headers.cookie, 'prospera_app_session'), process.env.APP_ACCESS_TOKEN);
    return ok ? res.json({ authenticated: true }) : res.status(401).json({ authenticated: false });
  });

  // Public interactive demo agents and verifiable proof assets
  app.use(demoRouter);
  app.use(proofRouter);
  app.get('/robots.txt', (_req: Request, res: Response) => {
    res.type('text/plain').send('User-agent: *\nDisallow: /demo\nDisallow: /proof\n');
  });

  app.use('/api', apiLimiter, (req, res, next) => {
    if (
      req.path.startsWith('/auth/session') ||
      req.path.startsWith('/webhooks') ||
      req.path.startsWith('/demo') ||
      req.path.startsWith('/proof')
    ) {
      return next();
    }
    return requireAppAccess(req, res, next);
  });

  // Multi-Tenant Client Layer, Channel Webhooks, Reviews, Campaigns, & Calibration Routes
  app.use('/api/webhooks', webhooksRouter);
  app.use('/api/clients', requireAdminAuth, clientsRouter);
  app.use('/api/conversations', requireAdminAuth, conversationsRouter);
  app.use(requireAdminAuth, reviewsRouter);
  app.use(requireAdminAuth, campaignsRouter);
  app.use(requireAdminAuth, calibrationRouter);

  const normalizeOutreachContact = (value: unknown, channel: OutreachChannel): string | null => {
    if (typeof value !== 'string') return null;
    if (channel === 'email') {
      const email = value.trim().toLowerCase();
      return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ? email : null;
    }
    const phone = normalizePhone(value);
    return phone.length >= 7 ? phone : null;
  };

  const getLeadOutreachContact = (lead: any): { channel: OutreachChannel; contact: string } | null => {
    const channel = lead.draft?.channel as OutreachChannel;
    if (channel !== 'email' && channel !== 'whatsapp') return null;
    if (channel === 'email' && !['provider_verified', 'operator_verified'].includes(lead.raw?.contactVerification?.email)) return null;
    const rawContact = channel === 'email' ? lead.enrichment?.detectedEmail : lead.raw?.phone;
    const contact = normalizeOutreachContact(rawContact, channel);
    return contact ? { channel, contact } : null;
  };

  // ----------------------------------------------------
  // Health & Config Endpoints
  // ----------------------------------------------------
  app.get('/api/health', (req: Request, res: Response) => {
    res.json({ status: 'ok', timestamp: new Date().toISOString() });
  });

  app.get('/api/config-status', async (req: Request, res: Response) => {
    const configured = (value?: string) => Boolean(value && !value.startsWith('YOUR_') && !value.startsWith('MY_'));
    const hasGeminiKey = Boolean(
      process.env.GEMINI_API_KEY && process.env.GEMINI_API_KEY !== 'YOUR_GEMINI_API_KEY' && process.env.GEMINI_API_KEY !== 'MY_GEMINI_API_KEY'
    );
    const hasApifyKey = getApifyAccountTokens().length > 0;
    const hasPlacesKey = hasApifyKey;
    const hasDatabaseUrl = Boolean(
      process.env.DATABASE_URL && process.env.DATABASE_URL !== 'YOUR_DATABASE_URL' && process.env.DATABASE_URL !== 'MY_DATABASE_URL'
    );

    let runs;
    let leads;
    try {
      [runs, leads] = await Promise.all([db.listRuns(), db.listLeads()]);
    } catch (err: any) {
      logger.error({ err: err?.message || String(err) }, 'Config status could not read workspace data');
      return res.status(503).json({ error: 'Workspace data is temporarily unavailable', persistenceMode: db.getPersistenceMode() });
    }

    res.json({
      hasGeminiKey,
      hasPlacesKey,
      placesProvider: hasApifyKey ? 'Apify (Google Maps Scraper)' : 'Web Search / Social Discovery',
      hasDatabaseUrl,
      persistenceMode: db.getPersistenceMode(),
      hasApifyKey,
      apifyAccountCount: getApifyAccountTokens().length,
      hasSerpApiKey: configured(process.env.SERPAPI_KEY),
      hasFirecrawlKey: configured(process.env.FIRECRAWL_API_KEY),
      hasTavilyKey: configured(process.env.TAVILY_API_KEY),
      instaloaderEnabled: process.env.INSTALOADER_ENABLED === 'true',
      apifySocialEnrichmentEnabled: process.env.APIFY_SOCIAL_ENRICHMENT_ENABLED === 'true',
      llmProvider: LLMClient.getProvider(),
      totalRuns: runs.length,
      totalLeads: leads.length,
      awaitingApprovalCount: leads.filter((l) => l.status === 'awaiting_approval').length,
      approvedCount: leads.filter((l) => l.status === 'approved' || l.status === 'sent').length,
      qualityPolicy: {
        outreachCooldownDays: Number(process.env.OUTREACH_COOLDOWN_DAYS || 30),
        routeStalenessDays: Number(process.env.ROUTE_STALENESS_DAYS || 90),
        visualAuditEnabled: process.env.VISUAL_AUDIT_ENABLED !== 'false',
        visualAuditMaxPerRun: Number(process.env.VISUAL_AUDIT_MAX_PER_RUN || 10),
        initialReviewEnabled: process.env.APIFY_INITIAL_REVIEW_ENABLED !== 'false',
        productionSendingEnabled: process.env.PRODUCTION_SENDING_ENABLED === 'true',
      },
    });
  });

  app.get('/api/outreach/control', requireAdminAuth, async (req: Request, res: Response) => {
    const channel = req.query.channel === 'email' || req.query.channel === 'whatsapp' ? req.query.channel : null;
    const rawContact = typeof req.query.contact === 'string' ? req.query.contact : '';
    if (!channel || !rawContact) return res.status(400).json({ error: 'channel and contact are required' });
    const contact = normalizeOutreachContact(rawContact, channel);
    if (!contact) return res.status(400).json({ error: 'contact is not valid for the selected channel' });
    res.json({ control: await db.getOutreachControl(`${channel}:${contact}`) });
  });

  // Read-only operational health for every agent. Cost is null until the
  // provider returns token/usage metadata; this endpoint never fabricates it.
  app.get('/api/agent-metrics', requireAdminAuth, async (req: Request, res: Response) => {
    const agent = typeof req.query.agent === 'string' ? req.query.agent : undefined;
    const records = await db.listAgentTelemetry(agent);
    res.json({
      generatedAt: new Date().toISOString(),
      coverage: {
        records: records.length,
        costRecords: records.filter((record) => typeof record.costUsd === 'number').length,
        tokenRecords: records.filter((record) => typeof record.inputTokens === 'number' || typeof record.outputTokens === 'number').length,
      },
      agents: summarizeAgentTelemetry(records),
    });
  });

  app.get('/api/provider-budgets', async (_req: Request, res: Response) => {
    res.json({ generatedAt: new Date().toISOString(), providers: getUnifiedBudgetSnapshot(), legacy: { apify: getApifyBudgetSnapshot(), providers: getProviderBudgetSnapshot() } });
  });

  // ----------------------------------------------------
  // SSE Streaming for Real-Time Orchestrator Trace Feed
  // ----------------------------------------------------
  app.get('/api/orchestrator/stream', (req: Request, res: Response) => {
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders();

    // Send initial connection packet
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

    // Poll persisted events as well as listening to the local emitter. This
    // allows an instance with no worker process to receive events produced by
    // another instance without requiring a broker yet.
    const persistedPoll = setInterval(() => {
      void db.listEvents(undefined, 100).then((events) => events.forEach(sendEvent)).catch(() => undefined);
    }, 2000);

    const listener = (event: any) => sendEvent(event);
    orchestratorEvents.on('trace', listener);

    // Keep-alive heartbeat every 20 seconds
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

  // ----------------------------------------------------
  // Runs Endpoints
  // ----------------------------------------------------
  app.post('/api/runs', runLimiter, requireAdminAuth, async (req: Request, res: Response) => {
    const requestId = (req as any).requestId || 'unknown';
    try {
      logger.info({ requestId, body: req.body }, '[API] Start search request received');
      const parsed = runRequestSchema.safeParse(req.body);
      if (!parsed.success) return res.status(400).json({ error: 'Invalid run request', code: 'VALIDATION_ERROR', fields: parsed.error.flatten().fieldErrors });
      const { category, city, country, limit, minQualifyingScore, mode } = parsed.data;

      // API keys are strictly read from server process.env, never from client payload
      const run = await runOrchestration({
        category: String(category).trim(),
        city: String(city).trim(),
        country: String(country).trim(),
        limit: limit || 4,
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

  app.get('/api/modes', requireAdminAuth, (_req: Request, res: Response) => {
    res.json(LEAD_GEN_MODES);
  });

  app.get('/api/runs', async (req: Request, res: Response) => {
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

  app.get('/api/runs/:id', async (req: Request, res: Response) => {
    const run = await db.getRun(req.params.id);
    if (!run) return res.status(404).json({ error: 'Run not found' });
    const leads = sortLeadsForSalesValue(await db.listLeads(run.id));
    const events = await db.listEvents(run.id, 500);
    res.json({ run, leads, events });
  });

  app.post('/api/runs/:id/cancel', requireAdminAuth, async (req: Request, res: Response) => {
    const run = await db.cancelRun(req.params.id);
    if (!run) return res.status(404).json({ error: 'Run not found' });
    const apifyRunsAborted = run.status === 'cancelled' ? await cancelApifyRuns(run.id) : 0;
    emitTrace({ runId: run.id, agent: 'human_gate', status: 'info', message: 'Run cancellation requested by operator.' });
    emitTrace({ runId: run.id, agent: 'finder', status: 'info', message: apifyRunsAborted > 0 ? `Stopped ${apifyRunsAborted} Apify search run${apifyRunsAborted === 1 ? '' : 's'}.` : 'No active Apify search run was found; the pipeline will stop at its next checkpoint.', data: { apifyRunsAborted } });
    res.json({ ...run, apifyRunsAborted });
  });

  // Read-only discovery benchmark. Supply an independent reference list
  // (registry export, manually checked Maps sample, or market list) to measure
  // recall and precision for a run without mutating pipeline data.
  app.post('/api/discovery/benchmark', requireAdminAuth, async (req: Request, res: Response) => {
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

  app.post('/api/lead-identities/:id/resolve', requireAdminAuth, async (req: Request, res: Response) => {
    const { resolution, reason } = req.body || {};
    if (!['confirmed_duplicate', 'confirmed_distinct'].includes(resolution)) {
      return res.status(400).json({ error: 'resolution must be confirmed_duplicate or confirmed_distinct' });
    }
    const identity = await db.resolveLeadIdentity(req.params.id, resolution, typeof reason === 'string' ? reason.slice(0, 500) : undefined);
    if (!identity) return res.status(404).json({ error: 'Lead identity not found' });
    res.json(identity);
  });

  // ----------------------------------------------------
  // Leads & Human Gate Endpoints
  // ----------------------------------------------------
  app.get('/api/leads', async (req: Request, res: Response) => {
    try {
    const runId = req.query.runId as string | undefined;
    const page = Math.max(1, Number(req.query.page) || 1);
    const pageSize = Math.min(100, Math.max(1, Number(req.query.pageSize || req.query.limit) || 50));
    const status = typeof req.query.status === 'string' ? req.query.status : undefined;
    const priority = typeof req.query.priority === 'string' ? req.query.priority : undefined;
    const category = typeof req.query.category === 'string' ? req.query.category.toLowerCase() : undefined;
    const minScore = req.query.minScore !== undefined ? Number(req.query.minScore) : undefined;
    const sort = req.query.sort === 'createdAt' ? 'createdAt' : 'salesValue';
    const direction = req.query.direction === 'asc' ? 1 : -1;
    let leads = (await db.listLeads(runId)).filter((lead) =>
      (!status || lead.status === status) &&
      (!priority || lead.priority === priority || lead.scoring?.priority === priority) &&
      (!category || (lead.raw.category || '').toLowerCase().includes(category)) &&
      (minScore === undefined || (lead.finalScore ?? 0) >= minScore)
    );
    leads = sort === 'createdAt'
      ? [...leads].sort((a, b) => direction * (new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime()))
      : sortLeadsForSalesValue(leads).map((lead, index, all) => direction === -1 ? lead : all[all.length - index - 1]);
    const total = leads.length;
    const paginated = req.query.page !== undefined || req.query.pageSize !== undefined || req.query.limit !== undefined;
    const items = leads.slice((page - 1) * pageSize, page * pageSize).map(ensureReviewIntelligence);
    res.setHeader('x-total-count', String(total));
    res.json(paginated ? { items, page, pageSize, total, hasMore: page * pageSize < total } : items);
    } catch (err: any) {
      logger.error({ err: err?.message || String(err) }, 'Failed to list leads');
      res.status(503).json({ error: 'Leads are temporarily unavailable', code: 'PERSISTENCE_READ_FAILED' });
    }
  });

  app.get('/api/leads/:id', async (req: Request, res: Response) => {
    const lead = await db.getLead(req.params.id);
    if (!lead) return res.status(404).json({ error: 'Lead not found' });
    res.json(ensureReviewIntelligence(lead));
  });

  app.get('/api/leads/:id/scorecard', requireAdminAuth, async (req: Request, res: Response) => {
    const lead = await db.getLead(req.params.id);
    if (!lead) return res.status(404).json({ error: 'Lead not found' });
    const run = await db.getRun(lead.runId);
    const candidates = run ? await db.getRunCandidatesForCohort(run.id) : [];
    const cohort = run ? buildCohortBenchmark(candidates, run.category, run.city) : {
      available: false, category: lead.raw.category || 'unknown', city: lead.raw.city || 'unknown', cohortSize: 0,
      medianRating: null, medianReviewCount: null, topThreeMedianRating: null, topThreeMedianReviewCount: null,
    };
    const verifiedPlace = await verifyPlaceStatus(lead.raw.placeId);
    res.json(buildReputationScorecard({
      enrichment: ensureReviewIntelligence(lead).enrichment || {} as EnrichmentOutput,
      place: verifiedPlace.available ? verifiedPlace : null,
      cohort,
      reviewSnippets: lead.raw.publicReviewSnippets,
    }));
  });

  app.get('/api/leads/:id/truth', async (req: Request, res: Response) => {
    const storedLead = await db.getLead(req.params.id);
    const lead = storedLead ? ensureReviewIntelligence(storedLead) : null;
    if (!lead) return res.status(404).json({ error: 'Lead not found' });
    const claims = await db.listTruthClaims(req.params.id);
    const activeOnly = req.query.activeOnly !== 'false';
    const now = Date.now();
    const filtered = activeOnly
      ? claims.filter((claim) => claim.status === 'active' && (!claim.expiresAt || Date.parse(claim.expiresAt) >= now))
      : claims;
    res.json({ leadId: req.params.id, claims: filtered, total: filtered.length, activeOnly });
  });

  // Serve only the screenshot artifacts referenced by this lead's visual
  // audit. The path is resolved and constrained to the local screenshot
  // cache; arbitrary filesystem paths are never accepted from the request.
  app.get('/api/leads/:id/visual-screenshot/:viewport', requireAdminAuth, async (req: Request, res: Response) => {
    const lead = await db.getLead(req.params.id);
    if (!lead) return res.status(404).json({ error: 'Lead not found' });
    const viewport = req.params.viewport === 'mobile' ? 'mobile' : req.params.viewport === 'desktop' ? 'desktop' : null;
    const referenced = viewport ? (lead.raw.visualAudit?.screenshotPaths?.[viewport] || (lead as any).visualAudit?.screenshotPaths?.[viewport]) : null;
    if (!referenced) return res.status(404).json({ error: 'Screenshot unavailable' });
    const screenshotRoots = [path.resolve(process.cwd(), 'data', 'visual-audits'), path.resolve(process.cwd(), '.cache', 'screenshots')];
    const resolved = path.resolve(String(referenced));
    if (!screenshotRoots.some((root) => resolved.startsWith(`${root}${path.sep}`)) || !fs.existsSync(resolved)) return res.status(404).json({ error: 'Screenshot unavailable' });
    res.setHeader('Cache-Control', 'private, no-cache, must-revalidate');
    res.setHeader('X-Screenshot-Storage', 'local_artifact_storage');
    res.sendFile(resolved);
  });

  app.get('/api/leads/:id/visual-screenshot-meta/:viewport', requireAdminAuth, async (req: Request, res: Response) => {
    const lead = await db.getLead(req.params.id);
    if (!lead) return res.status(404).json({ error: 'Lead not found' });
    const viewport = req.params.viewport === 'mobile' ? 'mobile' : req.params.viewport === 'desktop' ? 'desktop' : null;
    if (!viewport) return res.status(400).json({ error: 'Invalid viewport parameter' });
    const visual = lead.raw.visualAudit || (lead as any).visualAudit;
    const meta = visual?.screenshotMetadata?.[viewport];
    if (meta) return res.json(meta);
    const referenced = visual?.screenshotPaths?.[viewport];
    if (!referenced) return res.status(404).json({ error: 'Screenshot unavailable' });
    const resolved = path.resolve(String(referenced));
    const screenshotRoots = [path.resolve(process.cwd(), 'data', 'visual-audits'), path.resolve(process.cwd(), '.cache', 'screenshots')];
    if (!screenshotRoots.some((root) => resolved.startsWith(`${root}${path.sep}`)) || !fs.existsSync(resolved)) return res.status(404).json({ error: 'Screenshot unavailable' });
    const stat = fs.statSync(resolved);
    return res.json({
      leadId: lead.id,
      viewport,
      filePath: referenced,
      fileSizeBytes: stat.size,
      storageBackend: 'local_artifact_storage',
      visualAuditVersion: '1.0.0',
    });
  });

  // Complete operator review packet. This keeps the modal from reconstructing
  // an incomplete lead view from several unrelated endpoints.
  app.get('/api/leads/:id/review-packet', requireAdminAuth, async (req: Request, res: Response) => {
    const storedLead = await db.getLead(req.params.id);
    const lead = storedLead ? ensureReviewIntelligence(storedLead) : null;
    if (!lead) return res.status(404).json({ error: 'Lead not found' });

    const [truthClaims, statusTransitions, humanReviews, traceEvents, outreachAttempts, latestSnapshot, temporalTriggers, identities, leadCosts] = await Promise.all([
      db.listTruthClaims(lead.id),
      db.listStatusTransitions(),
      db.listHumanReviews(),
      db.listEventsForLead(lead.id, 250),
      db.listOutreachAttemptsForLead(lead.id),
      db.getLatestTemporalSnapshot(lead.id),
      db.listTemporalTriggers(lead.id),
      db.listLeadIdentities(),
      db.listCosts(),
    ]);

    const normalizedName = normalizeName(lead.raw.name);
    const normalizedCity = (lead.raw.city || '').trim().toLowerCase();
    const placeId = lead.raw.placeId || lead.placeId;
    const identityCandidates = identities.filter((identity) =>
      (placeId && (identity.firstSeenPlaceId === placeId || identity.allKnownPlaceIds.includes(placeId))) ||
      (identity.normalizedName === normalizedName && identity.city.trim().toLowerCase() === normalizedCity)
    );
    const phone = normalizeOutreachContact(lead.raw.phone, 'whatsapp');
    const email = normalizeOutreachContact(lead.enrichment?.detectedEmail, 'email');
    const [whatsappControl, emailControl] = await Promise.all([
      phone ? db.getOutreachControl(`whatsapp:${phone}`) : null,
      email ? db.getOutreachControl(`email:${email}`) : null,
    ]);

    const now = Date.now();
    const claimSummary = {
      total: truthClaims.length,
      active: truthClaims.filter((claim) => claim.status === 'active' && (!claim.expiresAt || Date.parse(claim.expiresAt) >= now)).length,
      expired: truthClaims.filter((claim) => Boolean(claim.expiresAt && Date.parse(claim.expiresAt) < now)).length,
      superseded: truthClaims.filter((claim) => claim.status === 'superseded').length,
      conflicted: truthClaims.filter((claim) => claim.polarity === 'contradicted').length,
    };
    const claimValidation = truthClaims.map((claim) => {
      const assessment = assessClaimCorroboration(claim, truthClaims);
      const expired = Boolean(claim.expiresAt && Date.parse(claim.expiresAt) < now);
      return {
        claimId: claim.id,
        predicate: claim.predicate,
        sourceKind: claim.source.kind,
        sourceUrl: claim.source.url || null,
        status: expired ? 'stale' : claim.polarity === 'contradicted' ? 'conflicted' : assessment.required && !assessment.corroborated ? 'single_source' : 'corroborated',
        requiredIndependentSources: assessment.required ? 2 : 1,
        independentSourceKinds: [claim.source.kind, ...assessment.supportingClaims.map((supporting) => supporting.source.kind)].filter((value, index, values) => values.indexOf(value) === index),
        supportingClaimIds: assessment.supportingClaims.map((supporting) => supporting.id),
        confidence: assessment.confidence,
        expired,
      };
    });

    res.json({
      leadId: lead.id,
      generatedAt: new Date().toISOString(),
      lead,
      sourceObservations: lead.raw.sourceObservations || [],
      truthClaims,
      claimValidation,
      claimSummary,
      identityCandidates,
      statusTransitions: statusTransitions.filter((transition) => transition.leadId === lead.id),
      humanReviews: humanReviews.filter((review) => review.leadId === lead.id),
      traceEvents,
      outreachAttempts,
      costs: {
        totalUsd: Number(leadCosts.filter((entry) => entry.leadId === lead.id).reduce((sum, entry) => sum + entry.amountUsd, 0).toFixed(6)),
        entries: leadCosts.filter((entry) => entry.leadId === lead.id),
      },
      outreachControls: { whatsapp: whatsappControl, email: emailControl },
      temporal: { latestSnapshot, triggers: temporalTriggers },
      reviewChecks: {
        identity: lead.raw.identityReconciliation || null,
        geography: lead.raw.geographyStatus || 'unknown',
        category: lead.raw.categoryMatchStatus || 'unknown',
        eligibility: {
          status: lead.raw.commercialEligibility || 'unknown',
          confidence: lead.raw.eligibilityConfidence ?? null,
          reasons: lead.raw.eligibilityReasons || [],
          evidence: lead.raw.eligibilityEvidence || [],
        },
        contact: {
          phoneObserved: Boolean(lead.raw.phone),
          phoneNormalized: lead.raw.contactVerification?.phoneNormalized || phone,
          phoneProviderValid: lead.raw.contactVerification?.phoneValid ?? null,
          phoneReachability: lead.raw.contactVerification?.phoneReachability || 'unknown',
          phoneLineType: lead.raw.contactVerification?.phoneLineType || 'unknown',
          emailObserved: Boolean(lead.enrichment?.detectedEmail),
          emailNormalized: email,
          phoneVerification: lead.raw.contactVerification?.phone || 'missing',
          emailVerification: lead.raw.contactVerification?.email || 'missing',
          whatsappVerification: lead.raw.contactVerification?.whatsapp || 'missing',
          whatsappConfirmed: false,
        },
        website: {
          listedUrl: lead.raw.website || null,
          existence: lead.enrichment?.websiteExistenceStatus || (lead.enrichment?.hasWebsite ? 'exists' : 'none'),
          quality: lead.enrichment?.websiteQuality || 'unknown',
          auditScore: lead.enrichment?.websiteAudit?.score ?? null,
          auditCoverage: lead.enrichment?.websiteAudit?.coverage ?? null,
          booking: lead.enrichment?.bookingDetectionStatus || 'unknown',
          mobile: lead.enrichment?.mobileDetectionStatus || 'unknown',
          ssl: lead.enrichment?.sslStatus || 'unknown',
          crawlerWarnings: lead.enrichment?.securityWarnings || [],
        },
      },
    });
  });

  // Monitoring is deliberately separate from discovery: it checks stored
  // leads that are due without rerunning the Apify Maps finder.
  app.post('/api/monitor/temporal', requireAdminAuth, async (req: Request, res: Response) => {
    const limit = Math.min(Math.max(Number(req.body?.limit || 10), 1), 10);
    if (temporalMonitorRunning) {
      return res.status(409).json({ error: 'An evidence refresh is already running', code: 'TEMPORAL_MONITOR_BUSY' });
    }

    temporalMonitorRunning = true;
    temporalMonitorState = { running: true, startedAt: new Date().toISOString(), completedAt: null, result: null, error: null };
    void runTemporalMonitoring(limit, (message, data) => emitTrace({ runId: 'temporal-monitor', agent: 'enrichment', status: data?.status === 'failed' ? 'failed' : 'info', message, data }))
      .then((result) => {
        temporalMonitorState = { ...temporalMonitorState, running: false, completedAt: new Date().toISOString(), result };
        logger.info({ checked: result.checked, skipped: result.skipped, triggers: result.triggers.length, errors: result.errors.length }, '[TemporalMonitoring] Manual check completed');
      })
      .catch((error: any) => {
        temporalMonitorState = { ...temporalMonitorState, running: false, completedAt: new Date().toISOString(), error: error?.message || String(error) };
        logger.error({ err: error?.message || String(error) }, '[TemporalMonitoring] Manual check failed');
      })
      .finally(() => {
        temporalMonitorRunning = false;
      });

    res.status(202).json({ accepted: true, limit, message: `Evidence refresh started for up to ${limit} leads.` });
  });

  app.get('/api/monitor/temporal/status', requireAdminAuth, (_req: Request, res: Response) => {
    res.json(temporalMonitorState);
  });

  app.post('/api/leads/:id/review/start', requireAdminAuth, async (req: Request, res: Response) => {
    const lead = await db.getLead(req.params.id);
    if (!lead) return res.status(404).json({ error: 'Lead not found' });
    const review = await db.startHumanReview(lead.id, lead.runId, String(req.header('x-reviewer-id') || 'operator'));
    res.json(review);
  });

  app.post('/api/leads/:id/review/finish', requireAdminAuth, async (req: Request, res: Response) => {
    const action = req.body?.action;
    if (!['approved', 'rejected', 'score_overridden', 'draft_edited', 'closed'].includes(action)) {
      return res.status(400).json({ error: 'Invalid review action', code: 'VALIDATION_ERROR' });
    }
    const reviewId = String(req.body?.reviewId || '').slice(0, 200);
    const reason = typeof req.body?.reason === 'string' ? req.body.reason.slice(0, 500) : undefined;
    const review = await db.finishHumanReview(reviewId, action, reason, req.body?.beforeState, req.body?.afterState);
    if (!review) return res.status(404).json({ error: 'Review session not found' });
    res.json(review);
  });

  // Human approval: APPROVE
  app.post('/api/leads/:id/approve', requireAdminAuth, async (req: Request, res: Response) => {
    const lead = await db.getLead(req.params.id);
    if (!lead) return res.status(404).json({ error: 'Lead not found' });

    if (lead.raw?.isSynthetic || lead.isSynthetic) {
      return res
        .status(400)
        .json({ error: 'Cannot approve or send outreach to a synthetic demo lead' });
    }

    if (lead.status !== 'awaiting_approval') {
      return res.status(400).json({ error: 'Only leads awaiting approval can be approved.' });
    }

    const transition = await db.transitionLeadStatus(lead.id, 'awaiting_approval', 'approved', {
      approvedAt: new Date().toISOString(),
    }, 'human_gate');
    if (!transition.transitioned) return res.status(409).json({ error: 'Lead approval state changed concurrently', code: 'STATE_CONFLICT' });
    const updated = transition.updated;
    await db.finishHumanReview(String(req.body?.reviewId || ''), 'approved', undefined, { status: lead.status }, { status: 'approved' });

    emitTrace({
      runId: lead.runId,
      leadId: lead.id,
      leadName: lead.raw.name,
      agent: 'human_gate',
      status: 'completed',
      message: `👤 MANUAL APPROVAL: User approved draft for "${lead.raw.name}". Ready to send via ${
        lead.draft?.channel.toUpperCase() || 'email'
      }.`,
      data: { leadId: lead.id, status: 'approved' },
    });

    res.json(updated);
  });

  // Human approval: REJECT
  app.post('/api/leads/:id/reject', requireAdminAuth, async (req: Request, res: Response) => {
    const lead = await db.getLead(req.params.id);
    if (!lead) return res.status(404).json({ error: 'Lead not found' });

    if (!canTransitionLead(lead.status, 'rejected')) {
      return res.status(409).json({
        error: `Lead cannot be rejected from status ${lead.status}`,
        code: 'INVALID_LEAD_TRANSITION',
        currentStatus: lead.status,
        requestedStatus: 'rejected',
      });
    }

    const rejectionReason = typeof req.body?.reason === 'string' ? req.body.reason.trim().slice(0, 500) : '';
    const transition = await db.transitionLeadStatus(lead.id, lead.status, 'rejected', {
      rejectedAt: new Date().toISOString(),
      errorMessage: rejectionReason || 'Rejected by human reviewer',
    }, 'human_gate');
    if (!transition.transitioned) return res.status(409).json({ error: 'Lead rejection state changed concurrently', code: 'STATE_CONFLICT' });
    const updated = transition.updated;

    emitTrace({
      runId: lead.runId,
      leadId: lead.id,
      leadName: lead.raw.name,
      agent: 'human_gate',
      status: 'info',
      message: `🚫 MANUAL REJECTION: User rejected lead "${lead.raw.name}". Outreach discarded.`,
      data: { leadId: lead.id, status: 'rejected', reason: rejectionReason || null },
    });
    await db.finishHumanReview(String(req.body?.reviewId || ''), 'rejected', rejectionReason, { status: lead.status }, { status: 'rejected', reason: rejectionReason || null });

    res.json(updated);
  });

  app.post('/api/leads/:id/override-score', requireAdminAuth, async (req: Request, res: Response) => {
    const lead = await db.getLead(req.params.id);
    if (!lead) return res.status(404).json({ error: 'Lead not found' });
    if (!['awaiting_approval', 'approved'].includes(lead.status)) {
      return res.status(409).json({ error: 'Scores can only be overridden before outreach is sent', code: 'REVIEW_STATE_REQUIRED' });
    }
    const score = Number(req.body?.score);
    if (!Number.isFinite(score) || score < 0 || score > 100) return res.status(400).json({ error: 'score must be between 0 and 100', code: 'VALIDATION_ERROR' });
    const before = { finalScore: lead.finalScore ?? null, priority: lead.priority || lead.scoring?.priority || null };
    const updatedScoring = lead.scoring ? { ...lead.scoring, score: Math.round(score), reasoning: `${lead.scoring.reasoning} [Human score override]` } : undefined;
    const updated = await db.updateLead(lead.id, { finalScore: Math.round(score), scoring: updatedScoring, priority: req.body?.priority || lead.priority });
    if (!updated) return res.status(404).json({ error: 'Lead not found' });
    const after = { finalScore: updated.finalScore ?? null, priority: updated.priority || updated.scoring?.priority || null };
    emitTrace({ runId: lead.runId, leadId: lead.id, leadName: lead.raw.name, agent: 'human_gate', status: 'info', message: `✏️ HUMAN SCORE OVERRIDE: ${before.finalScore ?? '—'} → ${after.finalScore}`, data: { before, after, reason: req.body?.reason || null } });
    await db.finishHumanReview(String(req.body?.reviewId || ''), 'score_overridden', req.body?.reason, before, after);
    res.json(updated);
  });

  // Human edit draft (supports 4-touch sequence and single touch edits)
  app.post('/api/leads/:id/edit-draft', requireAdminAuth, async (req: Request, res: Response) => {
    const lead = await db.getLead(req.params.id);
    if (!lead) return res.status(404).json({ error: 'Lead not found' });

    const { message, subject, channel, sequence, touchIndex } = req.body;
    if (sequence !== undefined && (typeof sequence !== 'object' || sequence === null || Array.isArray(sequence) || JSON.stringify(sequence).length > 50000)) {
      return res.status(400).json({ error: 'sequence must be a plain object under 50KB', code: 'VALIDATION_ERROR' });
    }
    if (channel !== undefined && !['email', 'whatsapp'].includes(channel)) {
      return res.status(400).json({ error: 'channel must be email or whatsapp', code: 'VALIDATION_ERROR' });
    }
    if (touchIndex !== undefined && (!Number.isInteger(Number(touchIndex)) || Number(touchIndex) < 1 || Number(touchIndex) > 4)) {
      return res.status(400).json({ error: 'touchIndex must be 1, 2, 3, or 4', code: 'VALIDATION_ERROR' });
    }
    if (message !== undefined && (typeof message !== 'string' || message.length > 10000)) {
      return res.status(400).json({ error: 'message must be a string under 10000 characters', code: 'VALIDATION_ERROR' });
    }

    let updatedSequence = sequence ? { ...sequence } : lead.draft?.sequence ? { ...lead.draft.sequence } : undefined;
    if (!updatedSequence) {
      updatedSequence = {
        touch1: { subject: subject || lead.draft?.subject || null, message: message || lead.draft?.message || '', delayDays: 0 },
        touch2: { subject: null, message: '', delayDays: 3 },
        touch3: { subject: null, message: '', delayDays: 8 },
        touch4: { subject: null, message: '', delayDays: 15 },
      };
    }

    if (touchIndex && message) {
      const key = `touch${touchIndex}` as 'touch1' | 'touch2' | 'touch3';
      if (updatedSequence[key]) {
        updatedSequence[key] = {
          ...updatedSequence[key],
          message: String(message),
          subject: subject !== undefined ? subject : updatedSequence[key].subject,
        };
      }
    }

    const updatedDraft: DraftingOutput = {
      channel: channel || lead.draft?.channel || 'email',
      sequence: updatedSequence,
      languageNotes: lead.draft?.languageNotes || 'Edited by user.',
      subject: updatedSequence?.touch1?.subject ?? subject ?? null,
      message: updatedSequence?.touch1?.message ?? message ?? '',
    };

    const updated = await db.updateLead(lead.id, {
      draft: updatedDraft,
    });

    emitTrace({
      runId: lead.runId,
      leadId: lead.id,
      leadName: lead.raw.name,
      agent: 'human_gate',
      status: 'info',
      message: `✏️ MANUAL EDIT: User modified outreach sequence for "${lead.raw.name}".`,
      data: { leadId: lead.id, draft: updatedDraft },
    });

    res.json(updated);
  });

  // Record explicit recipient consent. This is intentionally operator/admin
  // controlled until a provider webhook or compliant consent form is added.
  app.post('/api/outreach/consent', requireAdminAuth, outreachLimiter, async (req: Request, res: Response) => {
    const channel = req.body?.channel as OutreachChannel;
    const source = typeof req.body?.source === 'string' ? req.body.source.trim().slice(0, 200) : '';
    const contact = normalizeOutreachContact(req.body?.contact, channel);
    if (!contact || (channel !== 'email' && channel !== 'whatsapp') || !source) {
      return res.status(400).json({ error: 'Valid contact, channel, and consent source are required.' });
    }
    const control = await db.recordOutreachConsent(`${channel}:${contact}`, channel, source);
    res.json({ ok: true, control });
  });

  // Public-safe suppression endpoint for recipient/provider integrations.
  // Suppression is irreversible through this endpoint and therefore fails
  // closed even if a sender later tries to re-approve the lead.
  app.post('/api/outreach/opt-out', outreachLimiter, async (req: Request, res: Response) => {
    const channel = req.body?.channel as OutreachChannel;
    const contact = normalizeOutreachContact(req.body?.contact, channel);
    if (!contact || (channel !== 'email' && channel !== 'whatsapp')) {
      return res.status(400).json({ error: 'Valid contact and channel are required.' });
    }
    const reason = typeof req.body?.reason === 'string' ? req.body.reason.slice(0, 200) : 'recipient_opt_out';
    const control = await db.suppressOutreachContact(`${channel}:${contact}`, channel, reason);
    res.json({ ok: true, suppressed: true, control });
  });

  // Manual channels are intentionally operator-driven. This records the
  // action for calibration without pretending that Prospera delivered a DM,
  // phone call, or WhatsApp message through an external provider.
  app.post('/api/leads/:id/manual-outreach', requireAdminAuth, outreachLimiter, async (req: Request, res: Response) => {
    const lead = await db.getLead(req.params.id);
    if (!lead) return res.status(404).json({ error: 'Lead not found' });
    const allowedChannels = ['email', 'phone', 'whatsapp', 'instagram', 'facebook', 'linkedin', 'contact_form'];
    const channel = String(req.body?.channel || lead.contactStrategy?.recommendedChannel || '');
    if (!allowedChannels.includes(channel)) return res.status(400).json({ error: 'Unsupported manual outreach channel.' });
    const contact = String(req.body?.contact || lead.raw.phone || lead.raw.website || lead.raw.socialProfile?.linkedWebsiteOrContact || lead.raw.socialProfile?.handle || lead.raw.name).trim().slice(0, 500);
    if (!contact) return res.status(400).json({ error: 'A contact or profile reference is required.' });
    const idempotencyKey = String(req.header('Idempotency-Key') || req.body?.idempotencyKey || `manual:${lead.id}:${channel}:${Date.now()}`);
    const result = await db.recordManualOutreachAttempt(idempotencyKey, `${channel}:${contact}`, lead.id, channel);
    if (!result.claimed) return res.status(409).json({ error: 'This manual outreach action was already recorded.', attempt: result.existing });
    emitTrace({
      runId: lead.runId,
      leadId: lead.id,
      leadName: lead.raw.name,
      agent: 'human_gate',
      status: 'completed',
      message: `Manual ${channel} outreach recorded for "${lead.raw.name}". No external delivery was performed by Prospera.`,
      data: { channel, contact, manual: true, outcome: String(req.body?.outcome || 'sent_manually'), notes: String(req.body?.notes || '').slice(0, 500) },
    });
    res.json({ ok: true, manual: true, attempt: result.existing });
  });

  /**
   * Send simulation after approval.
   *
   * // TODO(production): real send integration — requires account setup, see PRODUCTION_NOTES.md
   *
   * SCOPE GAP DOCUMENTATION:
   * This endpoint currently performs a simulated dispatch (updating DB status to 'sent' and logging a trace event).
   * No actual email or WhatsApp message is transmitted to external recipients yet.
   *
   * Real outbound transmission requires:
   * - WhatsApp Business API credentials & webhooks (for channel: 'whatsapp')
   * - SMTP or an email delivery provider like Resend / SendGrid / Postmark (for channel: 'email')
   * See PRODUCTION_NOTES.md for architecture and legal compliance notes.
   */
  app.post('/api/leads/:id/send', requireAdminAuth, outreachLimiter, async (req: Request, res: Response) => {
    const lead = await db.getLead(req.params.id);
    if (!lead) return res.status(404).json({ error: 'Lead not found' });

    if (lead.raw?.isSynthetic || lead.isSynthetic) {
      return res
        .status(400)
        .json({ error: 'Cannot approve or send outreach to a synthetic demo lead' });
    }

    if (lead.status !== 'approved') {
      return res.status(400).json({
        error:
          'Lead must be explicitly approved before sending. Autonomous sending is strictly disabled.',
      });
    }

    // The current endpoint records a simulated dispatch only. Never let an
    // operator mistake that bookkeeping path for a live sender when the
    // production flag is enabled without a real channel adapter.
    if (process.env.PRODUCTION_SENDING_ENABLED === 'true') {
      return res.status(503).json({ error: 'Live sending is not enabled until a channel adapter with delivery/complaint webhooks is configured.', code: 'LIVE_SENDER_NOT_CONFIGURED' });
    }

    const destination = getLeadOutreachContact(lead);
    if (!destination) {
      return res.status(409).json({ error: 'No valid destination exists for the drafted channel.' });
    }

    const contactKey = `${destination.channel}:${destination.contact}`;
    const control = await db.getOutreachControl(contactKey);
    if (!control || control.consentStatus !== 'opted_in' || control.suppressed) {
      return res.status(403).json({
        error: 'Recipient consent is required and the contact must not be suppressed before sending.',
        code: control?.suppressed ? 'contact_suppressed' : 'consent_required',
      });
    }

    const recentSince = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString();
    if (await db.hasRecentOutreach(contactKey, recentSince)) {
      return res.status(409).json({ error: 'This contact already has a recent outreach attempt.' });
    }

    const idempotencyKey = String(req.header('Idempotency-Key') || req.body?.idempotencyKey || `lead:${lead.id}:sequence`);
    const deliveryExtra = {
      sentAt: new Date().toISOString(),
      deliveryStatus: 'simulated' as const,
      deliveryAttemptKey: idempotencyKey,
    };
    const send = await db.claimAndMarkOutreachSent(idempotencyKey, contactKey, lead.id, destination.channel, deliveryExtra);
    if (!send.claimed) {
      if (send.blocked === 'suppressed') {
        return res.status(403).json({ error: 'Recipient is suppressed at send time.', code: 'contact_suppressed' });
      }
      if (send.blocked === 'cooldown') {
        return res.status(409).json({ error: 'This contact already has a recent outreach attempt.', code: 'contact_cooldown' });
      }
      return res.status(409).json({ error: send.existing ? 'This outreach attempt was already recorded.' : 'Lead send state changed concurrently', code: send.existing ? 'IDEMPOTENCY_CONFLICT' : 'STATE_CONFLICT', attempt: send.existing });
    }
    if (!send.transitioned) return res.status(409).json({ error: 'Lead send state changed concurrently', code: 'STATE_CONFLICT' });
    const updated = send.updated;

    emitTrace({
      runId: lead.runId,
      leadId: lead.id,
      leadName: lead.raw.name,
      agent: 'human_gate',
      status: 'completed',
      message: `📨 DISPATCHED (SIMULATED): Message marked as sent for "${
        lead.raw.name
      }" via ${lead.draft?.channel.toUpperCase()}. (No external message transmitted)`,
      data: { leadId: lead.id, sentAt: updated?.sentAt, simulated: true, deliveryStatus: 'simulated', contactKey },
    });

    res.json(updated);
  });

  // Sales Outcome & Pipeline Stage Transition
  app.post('/api/leads/:id/outcome', requireAdminAuth, async (req: Request, res: Response) => {
    const lead = await db.getLead(req.params.id);
    if (!lead) return res.status(404).json({ error: 'Lead not found' });

    const parsedOutcome = outcomeSchema.safeParse(req.body);
    if (!parsedOutcome.success) return res.status(400).json({ error: 'Invalid outcome request', code: 'VALIDATION_ERROR', fields: parsedOutcome.error.flatten().fieldErrors });
    const { status, lostReason, notes, revenueAmount, revenueCurrency, revenueType } = parsedOutcome.data;
    if ((revenueAmount !== undefined || revenueCurrency !== undefined || revenueType !== undefined) && status !== 'won') {
      return res.status(400).json({ error: 'Revenue fields may only be recorded when the outcome status is won.', code: 'REVENUE_STATUS_REQUIRED' });
    }
    if (status === 'won' && revenueAmount !== undefined && revenueAmount > 0 && !revenueCurrency) {
      return res.status(400).json({ error: 'revenueCurrency is required when recording positive won revenue.', code: 'REVENUE_CURRENCY_REQUIRED' });
    }
    const allowedOutcomeStatuses: LeadStatus[] = [
      'contacted',
      'replied',
      'interested',
      'not_interested',
      'meeting_booked',
      'proposal_sent',
      'won',
      'lost',
      'nurture',
    ];
    if (!allowedOutcomeStatuses.includes(status)) {
      return res.status(400).json({ error: 'Invalid sales outcome status' });
    }
    if (!canTransitionLead(lead.status, status)) {
      return res.status(409).json({
        error: `Invalid lead status transition: ${lead.status} → ${status}`,
        code: 'INVALID_LEAD_TRANSITION',
        currentStatus: lead.status,
        requestedStatus: status,
      });
    }

    const now = new Date().toISOString();
    const currentOutcome: SalesOutcome = lead.salesOutcome || {
      status: status as SalesOutcome['status'],
      updatedAt: now,
    };

    const updatedOutcome: SalesOutcome = {
      ...currentOutcome,
      status,
      lostReason: lostReason || currentOutcome.lostReason || null,
      notes: notes !== undefined ? notes : currentOutcome.notes || null,
      contactedAt: status === 'contacted' ? now : currentOutcome.contactedAt || (lead.sentAt || null),
      repliedAt: status === 'replied' || status === 'interested' ? now : currentOutcome.repliedAt || null,
      meetingAt: status === 'meeting_booked' ? now : currentOutcome.meetingAt || null,
      proposalAt: status === 'proposal_sent' ? now : currentOutcome.proposalAt || null,
      closedAt: status === 'won' || status === 'lost' ? now : currentOutcome.closedAt || null,
      revenueAmount: revenueAmount !== undefined ? revenueAmount : currentOutcome.revenueAmount ?? null,
      revenueCurrency: revenueCurrency !== undefined ? revenueCurrency : currentOutcome.revenueCurrency ?? null,
      revenueType: revenueType !== undefined ? revenueType : currentOutcome.revenueType ?? null,
      updatedAt: now,
    };

    const transition = await db.transitionLeadStatus(
      lead.id,
      lead.status,
      status,
      { salesOutcome: updatedOutcome },
      'sales_outcome'
    );
    if (!transition.transitioned) {
      return res.status(409).json({ error: 'Lead state changed concurrently; retry with the latest status', code: 'STATE_CONFLICT' });
    }
    const updated = transition.updated;

    emitTrace({
      runId: lead.runId,
      leadId: lead.id,
      leadName: lead.raw.name,
      agent: 'human_gate',
      status: 'completed',
      message: `📊 SALES OUTCOME: "${lead.raw.name}" moved to [${status.toUpperCase()}]${
        lostReason ? ` · Reason: ${lostReason}` : ''
      }${notes ? ` · Notes: "${notes}"` : ''}`,
      data: { leadId: lead.id, status, outcome: updatedOutcome },
    });

    res.json(updated);
  });

  app.get('/api/providers/health', requireAdminAuth, async (_req: Request, res: Response) => {
    try {
      const telemetry = await db.listAgentTelemetry();
      res.json({ generatedAt: new Date().toISOString(), reliability: buildProviderReliabilityMetrics(telemetry), circuits: getProviderCircuitSnapshot(), note: 'Telemetry-backed reliability is independent from budget usage. Providers without recorded attempts are omitted.' });
    } catch (error: any) {
      res.status(500).json({ error: error?.message || 'Provider health unavailable' });
    }
  });

  app.get('/api/security/posture', requireAdminAuth, (_req: Request, res: Response) => {
    res.json(getSecurityPosture());
  });

  // Sales Intelligence Analytics & Metrics
  app.get('/api/sales/metrics', async (req: Request, res: Response) => {
    try {
    if (req.query.groupBy === 'mode') {
      const modeRows = await db.getModeMetrics();
      const knownCost = (await db.listCosts()).reduce((sum, entry) => sum + entry.amountUsd, 0);
      return res.json({
        generatedAt: new Date().toISOString(),
        groupBy: 'mode',
        modes: modeRows.map((row) => ({
          ...row,
          replyRate: row.contacted > 0 ? Math.round(row.replied / row.contacted * 100) : null,
          costPerBookedCall: row.booked > 0 ? Number((knownCost / row.booked).toFixed(4)) : null,
        })),
      });
    }
    const allLeads = await db.listLeads();
    const allRuns = await db.listRuns();
    const allIdentities = await db.listLeadIdentities();
    const costEntries = await db.listCosts();
    const telemetryRecords = await db.listAgentTelemetry();
    const statusTransitions = await db.listStatusTransitions();
    const humanReviews = await db.listHumanReviews();
    const outreachAttempts = await db.listOutreachAttempts();
    const funnel = calculateFunnelMetrics(allLeads, allRuns, statusTransitions);

    const requestedWindowHours = Number(req.query.windowHours || 24);
    const windowHours = Number.isFinite(requestedWindowHours) ? Math.min(720, Math.max(1, requestedWindowHours)) : 24;
    const windowStart = Date.now() - windowHours * 60 * 60 * 1000;
    const recentRuns = allRuns.filter((run) => new Date(run.startedAt).getTime() >= windowStart);
    const runMetrics = allRuns.map((run) => {
      const runLeads = allLeads.filter((lead) => lead.runId === run.id);
      const qualified = runLeads.filter((lead) => (lead.finalScore ?? 0) >= 60 && !['rejected', 'failed', 'verification_required'].includes(lead.status)).length;
      return { runId: run.id, startedAt: run.startedAt, status: run.status, leads: runLeads.length, qualifiedLeads: qualified };
    });
    const humanRejections = statusTransitions.filter((transition) => transition.source === 'human_gate' && transition.toStatus === 'rejected').length;
    const humanApprovalTransitions = statusTransitions.filter((transition) => transition.source === 'human_gate' && transition.toStatus === 'approved').length;
    const tokens = {
      input: telemetryRecords.reduce((sum, record) => sum + (record.inputTokens || 0), 0),
      output: telemetryRecords.reduce((sum, record) => sum + (record.outputTokens || 0), 0),
    };
    const llmCostUsd = telemetryRecords.reduce((sum, record) => sum + (typeof record.costUsd === 'number' ? record.costUsd : 0), 0);
    const apiCostByProvider = Object.fromEntries(
      Object.entries(costEntries.reduce((groups, entry) => {
        groups[entry.provider] = (groups[entry.provider] || 0) + entry.amountUsd;
        return groups;
      }, {} as Record<string, number>)).map(([provider, amount]) => [provider, Number(amount.toFixed(6))])
    );
    const reviewDurations = humanReviews.map((review) => review.durationMs).filter((duration): duration is number => typeof duration === 'number' && duration >= 0).sort((a, b) => a - b);
    const reviewPercentile = (p: number): number | null => reviewDurations.length ? reviewDurations[Math.min(reviewDurations.length - 1, Math.ceil(reviewDurations.length * p) - 1)] : null;

    const totalLeads = allLeads.length;
    const qualifiedLeads = funnel.stages.qualified;
    const p1Leads = funnel.stages.highPriority;
    
    const contacted = funnel.stages.contacted;

    const replies = funnel.stages.replied;

    const interested = allLeads.filter((l) =>
      ['interested', 'meeting_booked', 'proposal_sent', 'won'].includes(l.status)
    ).length;

    const meetings = funnel.stages.meetings;

    const proposals = funnel.stages.proposals;

    const won = funnel.stages.won;
    const lost = allLeads.filter((l) => l.status === 'lost').length;
    const nurture = allLeads.filter((l) => l.status === 'nurture').length;
    const rejected = allLeads.filter((l) => l.status === 'rejected').length;
    const failed = allLeads.filter((l) => l.status === 'failed').length;
    const verificationRequired = allLeads.filter((l) => l.status === 'verification_required').length;
    const scoredLeads = allLeads.filter((l) => typeof l.finalScore === 'number').length;
    const revenue = calculateRevenueMetrics(allLeads, funnel.stages.discovered);
    const discoveredCandidates = allRuns.reduce((sum, run) => sum + (run.rawCandidatesDiscovered || 0), 0);
    const duplicatesSkipped = allRuns.reduce((sum, run) => sum + (run.duplicatesSkipped || 0), 0);
    const uncertainDuplicates = allRuns.reduce((sum, run) => sum + (run.uncertainDuplicates || 0), 0);
    const resolvedDuplicateCases = allIdentities.filter((identity) => identity.duplicateResolution === 'confirmed_duplicate').length;
    const resolvedDistinctCases = allIdentities.filter((identity) => identity.duplicateResolution === 'confirmed_distinct').length;

    const knownCostUsd = costEntries.reduce((sum, entry) => sum + entry.amountUsd, 0);
    const pricedTelemetry = telemetryRecords.filter((record) => typeof record.costUsd === 'number');
    const costCompleteness = telemetryRecords.length === 0
      ? (costEntries.length > 0 ? 'partial' : 'unknown')
      : (pricedTelemetry.length === telemetryRecords.length ? 'complete_for_recorded_work' : 'partial');
    const enriched = funnel.stages.enriched;
    const highPriority = funnel.stages.highPriority;
    const outreachReady = allLeads.filter((lead) => ['awaiting_approval', 'approved', 'sent', 'contacted', 'replied', 'interested', 'not_interested', 'meeting_booked', 'proposal_sent', 'won', 'lost'].includes(lead.status)).length;
    const discovered = allRuns.reduce((sum, run) => sum + (run.rawCandidatesDiscovered || 0), 0);
    const costPer = (denominator: number): number | null => denominator > 0 && costEntries.length > 0 ? Number((knownCostUsd / denominator).toFixed(4)) : null;
    const unitEconomics = {
      knownCostUsd: Number(knownCostUsd.toFixed(6)),
      costCompleteness,
      costPerDiscoveredLead: costPer(discovered),
      costPerQualifiedLead: costPer(qualifiedLeads),
      costPerEnrichedLead: costPer(enriched),
      costPerHighPriorityLead: costPer(highPriority),
      costPerOutreachReadyLead: costPer(outreachReady),
      costPerMeeting: costPer(meetings),
      costPerCustomer: costPer(won),
      costPerReply: costPer(replies),
      costPerWonDeal: costPer(won),
      costPerQualifiedSalesOpportunity: costPer(qualifiedLeads),
      note: costCompleteness === 'complete_for_recorded_work'
        ? 'Calculated from recorded ledger and priced agent work.'
        : 'Partial/unknown: unpriced provider work is excluded; do not treat these values as complete acquisition cost.',
    };

    const scores = allLeads.map((l) => l.finalScore).filter((s): s is number => typeof s === 'number');
    const avgScore = scores.length > 0 ? Math.round(scores.reduce((a, b) => a + b, 0) / scores.length) : 0;

    const confidences = allLeads
      .map((l) => l.scoring?.evidenceConfidence)
      .filter((c): c is number => typeof c === 'number');
    const avgConfidence =
      confidences.length > 0 ? Math.round(confidences.reduce((a, b) => a + b, 0) / confidences.length) : 0;

    const arbiterEvaluated = allLeads.filter((lead) => Boolean(lead.arbiter)).length;
    const arbiterDisagreements = allLeads.filter((lead) => lead.arbiter?.agrees === false).length;
    const arithmeticCorrections = allLeads.filter((lead) => lead.arbiter?.arithmeticMismatch === true).length;
    const scoreCorrections = allLeads.filter((lead) => lead.arbiter?.agrees === false && typeof lead.arbiter?.adjustedScore === 'number').length;

    // Category breakdown
    const categoryMap: Record<string, { total: number; qualified: number; p1: number }> = {};
    const cityMap: Record<string, number> = {};
    const lostReasonsMap: Record<string, number> = {};
    const sourceBreakdown: Record<string, { total: number; verifiedGeography: number; categoryMatched: number; multiSource: number }> = {};
    const discoveryQueries: Record<string, number> = {};

    allLeads.forEach((l) => {
      const cat = l.raw.category || 'Other';
      if (!categoryMap[cat]) categoryMap[cat] = { total: 0, qualified: 0, p1: 0 };
      categoryMap[cat].total++;
      if ((l.finalScore ?? 0) >= 60 && !['rejected', 'failed', 'verification_required'].includes(l.status)) categoryMap[cat].qualified++;
      if (l.priority === 'P1' || l.scoring?.priority === 'P1') categoryMap[cat].p1++;

      const city = l.raw.city || 'Unknown';
      cityMap[city] = (cityMap[city] || 0) + 1;

      if (l.status === 'lost' && l.salesOutcome?.lostReason) {
        const r = l.salesOutcome.lostReason;
        lostReasonsMap[r] = (lostReasonsMap[r] || 0) + 1;
      }

      const sources = l.raw.discoverySources || (l.raw.discoverySource ? [l.raw.discoverySource] : ['unknown']);
      for (const source of sources) {
        if (!sourceBreakdown[source]) sourceBreakdown[source] = { total: 0, verifiedGeography: 0, categoryMatched: 0, multiSource: 0 };
        sourceBreakdown[source].total++;
        if (l.raw.geographyStatus === 'verified') sourceBreakdown[source].verifiedGeography++;
        if (l.raw.categoryMatchStatus === 'matched') sourceBreakdown[source].categoryMatched++;
        if ((l.raw.sourceOverlapCount || sources.length) > 1) sourceBreakdown[source].multiSource++;
      }
      if (l.raw.discoveryQuery) discoveryQueries[l.raw.discoveryQuery] = (discoveryQueries[l.raw.discoveryQuery] || 0) + 1;
    });

    const topIndustries = Object.entries(categoryMap)
      .map(([name, data]) => ({ name, ...data }))
      .sort((a, b) => b.total - a.total)
      .slice(0, 5);

    const topCities = Object.entries(cityMap)
      .map(([name, count]) => ({ name, count }))
      .sort((a, b) => b.count - a.count)
      .slice(0, 5);

    // Score calibration cohorts: these make it possible to verify whether
    // P1/P2/P3 and score bands actually predict sales outcomes over time.
    const cohortStats = (cohortLeads: typeof allLeads) => {
      const cohortContacted = cohortLeads.filter((l) => l.salesOutcome?.contactedAt || ['sent', 'contacted', 'replied', 'interested', 'not_interested', 'meeting_booked', 'proposal_sent', 'won', 'lost'].includes(l.status)).length;
      const cohortReplies = cohortLeads.filter((l) => ['replied', 'interested', 'meeting_booked', 'proposal_sent', 'won'].includes(l.status)).length;
      const cohortMeetings = cohortLeads.filter((l) => ['meeting_booked', 'proposal_sent', 'won'].includes(l.status)).length;
      const cohortProposals = cohortLeads.filter((l) => ['proposal_sent', 'won'].includes(l.status)).length;
      const cohortWon = cohortLeads.filter((l) => l.status === 'won').length;
      return {
        total: cohortLeads.length,
        contacted: cohortContacted,
        replies: cohortReplies,
        meetings: cohortMeetings,
        proposals: cohortProposals,
        won: cohortWon,
        replyRate: cohortContacted > 0 ? Math.round((cohortReplies / cohortContacted) * 100) : null,
        meetingRate: cohortContacted > 0 ? Math.round((cohortMeetings / cohortContacted) * 100) : null,
        proposalRate: cohortMeetings > 0 ? Math.round((cohortProposals / cohortMeetings) * 100) : null,
        winRate: cohortProposals > 0 ? Math.round((cohortWon / cohortProposals) * 100) : null,
      };
    };

    const priorityCohorts = Object.fromEntries(
      ['P1', 'P2', 'P3', 'P4', 'REJECT'].map((priority) => [
        priority,
        cohortStats(allLeads.filter((l) => (l.priority || l.scoring?.priority || 'UNKNOWN') === priority)),
      ])
    );
    const scoreBands = Object.fromEntries(
      [
        ['80-100', (l: any) => (l.finalScore ?? 0) >= 80],
        ['60-79', (l: any) => (l.finalScore ?? 0) >= 60 && (l.finalScore ?? 0) < 80],
        ['45-59', (l: any) => (l.finalScore ?? 0) >= 45 && (l.finalScore ?? 0) < 60],
        ['0-44', (l: any) => (l.finalScore ?? 0) < 45],
      ].map(([band, predicate]) => [band, cohortStats(allLeads.filter(predicate as any))])
    );
    const evidenceCoverage = buildEvidenceCoverageMetrics(allLeads);
    const dataCoverage = buildLeadCoverageMetrics(allLeads);
    const humanGateMetrics = buildHumanGateMetrics(allLeads);
    const providerReliability = buildProviderReliabilityMetrics(telemetryRecords);
    const verticalCalibration = buildVerticalCalibration(allLeads);
    const leadById = new Map(allLeads.map((lead) => [lead.id, lead]));
    const measuredOutreachStatuses = new Set(['queued', 'provider_accepted', 'delivered', 'manual_recorded']);
    const channelNames = ['email', 'whatsapp', 'phone', 'instagram', 'facebook', 'linkedin', 'contact_form'];
    const channelOutcomes = channelNames.map((channel) => {
      const attempts = outreachAttempts.filter((attempt) => attempt.channel === channel);
      const measured = attempts.filter((attempt) => measuredOutreachStatuses.has(String(attempt.status)));
      const leadsForChannel = measured.map((attempt) => leadById.get(String(attempt.leadId))).filter(Boolean) as typeof allLeads;
      const repliesForChannel = leadsForChannel.filter((lead) => ['replied', 'interested', 'meeting_booked', 'proposal_sent', 'won'].includes(lead.status)).length;
      const meetingsForChannel = leadsForChannel.filter((lead) => ['meeting_booked', 'proposal_sent', 'won'].includes(lead.status)).length;
      const wonForChannel = leadsForChannel.filter((lead) => lead.status === 'won').length;
      return {
        channel,
        attempts: attempts.length,
        simulatedAttempts: attempts.filter((attempt) => String(attempt.status) === 'simulated').length,
        measuredAttempts: measured.length,
        replies: repliesForChannel,
        meetings: meetingsForChannel,
        won: wonForChannel,
        replyRate: measured.length ? Math.round(repliesForChannel / measured.length * 100) : null,
        meetingRate: measured.length ? Math.round(meetingsForChannel / measured.length * 100) : null,
        winRate: measured.length ? Math.round(wonForChannel / measured.length * 100) : null,
        note: measured.length < 5 ? 'Insufficient non-simulated attempts for a reliable channel comparison.' : undefined,
      };
    });
    const channelSelections = channelNames.map((channel) => {
      const selected = allLeads.filter((lead) => lead.contactStrategy?.recommendedChannel === channel);
      return { channel, selected: selected.length, positiveOutcomes: selected.filter((lead) => ['replied', 'interested', 'meeting_booked', 'proposal_sent', 'won'].includes(lead.status)).length };
    });
    const arbiterTrend = allRuns.map((run) => {
      const runLeads = allLeads.filter((lead) => lead.runId === run.id);
      const evaluated = runLeads.filter((lead) => Boolean(lead.arbiter)).length;
      const disagreements = runLeads.filter((lead) => lead.arbiter?.agrees === false).length;
      return { runId: run.id, startedAt: run.startedAt, evaluated, disagreements, disagreementRate: evaluated > 0 ? Number((disagreements / evaluated * 100).toFixed(2)) : null };
    }).filter((item) => item.evaluated > 0);

    res.json({
      generatedAt: new Date().toISOString(),
      scope: 'All persisted leads and runs',
      qualifiedDefinition: 'Final score ≥ 60, not excluded, rejected, failed, or awaiting verification.',
      totalLeads,
      qualifiedLeads,
      p1Leads,
      contacted,
      replies,
      interested,
      meetings,
      proposals,
      won,
      lost,
      nurture,
      rejected,
      failed,
      verificationRequired,
      scoredLeads,
      funnel,
      revenue,
      replyRate: contacted > 0 ? Math.round((replies / contacted) * 100) : null,
      meetingRate: replies > 0 ? Math.round((meetings / replies) * 100) : null,
      winRate: won + lost > 0 ? Math.round((won / (won + lost)) * 100) : null,
      unitEconomics,
      operationalMetrics: {
        windowHours,
        runsPerHour: recentRuns.length / windowHours,
        runsInWindow: recentRuns.length,
        leadsPerRun: allRuns.length ? totalLeads / allRuns.length : null,
        qualifiedLeadsPerRun: allRuns.length ? qualifiedLeads / allRuns.length : null,
        agentSuccessRate: telemetryRecords.length ? telemetryRecords.filter((record) => record.outcome === 'success').length / telemetryRecords.length : null,
        llmTokens: tokens,
        llmCostUsd: Number(llmCostUsd.toFixed(6)),
        apiCostByProvider,
        humanRejections,
        humanApprovals: humanApprovalTransitions,
        humanRejectionRate: humanRejections + humanApprovalTransitions > 0
          ? humanRejections / (humanRejections + humanApprovalTransitions)
          : null,
        humanReviewTimeMs: {
          completedReviews: reviewDurations.length,
          average: reviewDurations.length ? reviewDurations.reduce((sum, duration) => sum + duration, 0) / reviewDurations.length : null,
          median: reviewPercentile(0.5),
          p95: reviewPercentile(0.95),
          perQualifiedLead: qualifiedLeads > 0 && reviewDurations.length ? reviewDurations.reduce((sum, duration) => sum + duration, 0) / qualifiedLeads : null,
        },
        arbiterDisagreementRate: arbiterEvaluated > 0 ? arbiterDisagreements / arbiterEvaluated : null,
        runMetrics,
        channelOutcomes,
        channelSelections,
        note: 'Token and cost values are recorded usage only; null or absent provider usage is not estimated.',
      },
      avgScore,
      avgConfidence,
      arbiterMetrics: {
        evaluated: arbiterEvaluated,
        disagreements: arbiterDisagreements,
        disagreementRate: arbiterEvaluated > 0 ? Math.round((arbiterDisagreements / arbiterEvaluated) * 100) : null,
        arithmeticCorrections,
        scoreCorrections,
        note: 'Correction accuracy and bias reduction require human-labeled scores or downstream sales outcomes; use the offline ablation harness for those metrics.',
      },
      evidenceCoverage,
      dataCoverage,
      humanGateMetrics,
      providerReliability,
      providerCircuits: getProviderCircuitSnapshot(),
      arbiterTrend,
      verticalCalibration,
      promptPolicyContract: getPromptPolicyContractStatus(),
      securityPosture: getSecurityPosture(),
      topIndustries,
      topCities,
      lostReasons: lostReasonsMap,
      duplicateMetrics: {
        discoveredCandidates,
        duplicatesSkipped,
        uncertainDuplicates,
        duplicateRate: discoveredCandidates > 0 ? Math.round((duplicatesSkipped / discoveredCandidates) * 100) : null,
        resolvedDuplicateCases,
        resolvedDistinctCases,
        falseMergeRate: null,
        adjudicatedDistinctRate: resolvedDuplicateCases + resolvedDistinctCases > 0
          ? Math.round((resolvedDistinctCases / (resolvedDuplicateCases + resolvedDistinctCases)) * 100)
          : null,
        note: 'False-merge rate requires linking an adjudicated confirmed_distinct case to a prior automatic merge. New uncertain cases are no longer auto-merged.',
      },
      priorityCohorts,
      scoreBands,
      sourceBreakdown,
      discoveryQueries,
    });
    } catch (err: any) {
      logger.error({ err: err?.message || String(err) }, 'Failed to calculate sales metrics');
      res.status(503).json({ error: 'Sales metrics are temporarily unavailable', code: 'METRICS_READ_FAILED' });
    }
  });

  app.get('/api/evaluation/rejection-feedback', requireAdminAuth, async (_req: Request, res: Response) => {
    const reviews = await db.listHumanReviews();
    res.json({ generatedAt: new Date().toISOString(), feedback: summarizeRejectionFeedback(reviews), note: 'Use this reviewed feedback for golden-dataset labeling and rubric calibration; it is not silently injected into prompts.' });
  });

  app.get('/api/evaluation/outcome-calibration', requireAdminAuth, async (_req: Request, res: Response) => {
    const leads = await db.listLeads();
    res.json(buildOutcomeCalibrationReport(leads));
  });

  // Trace events endpoint
  app.get('/api/trace-events', async (req: Request, res: Response) => {
    try {
      const runId = req.query.runId as string | undefined;
      const limit = Math.min(500, Math.max(1, Number(req.query.limit) || 200));
      const events = await db.listEvents(runId, limit);
      res.json(events);
    } catch (err: any) {
      logger.error({ err: err?.message || String(err) }, 'Failed to list trace events');
      res.status(503).json({ error: 'Activity is temporarily unavailable', code: 'PERSISTENCE_READ_FAILED' });
    }
  });

  // ----------------------------------------------------
  // Independent Agent Test Endpoints (Build Order Step 3)
  // ----------------------------------------------------
  app.post('/api/agents/finder/test', requireAdminAuth, async (req: Request, res: Response) => {
    try {
      const { category = 'Dentist', city = 'Austin', country = 'United States', limit = 3 } = req.body;
      if (typeof category !== 'string' || category.length < 2 || category.length > 120 || typeof city !== 'string' || city.length < 2 || city.length > 120 || !Number.isInteger(Number(limit)) || Number(limit) < 1 || Number(limit) > 10) {
        return res.status(400).json({ error: 'Invalid finder test input', code: 'VALIDATION_ERROR' });
      }
      const leads = await runFinderAgent({ category, city, country, limit });
      res.json({ agent: 'finder', count: leads.length, leads, nearMisses: leads.nearMisses || [], failures: leads.failures || [] });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  app.post('/api/agents/enrichment/test', requireAdminAuth, async (req: Request, res: Response) => {
    try {
      const { lead } = req.body;
      if (!lead) return res.status(400).json({ error: 'Lead payload required' });
      const enrichment = await runEnrichmentAgent(lead);
      res.json({ agent: 'enrichment', enrichment });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  app.post('/api/agents/buyer-intelligence/test', requireAdminAuth, async (req: Request, res: Response) => {
    try {
      const { lead, enrichment } = req.body;
      if (!lead || !enrichment)
        return res.status(400).json({ error: 'lead and enrichment required' });
      const buyerIntelligence = await runBuyerIntelligenceAgent(lead, enrichment);
      res.json({ agent: 'buyer_intelligence', buyerIntelligence });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  app.post('/api/agents/contact-strategy/test', requireAdminAuth, async (req: Request, res: Response) => {
    try {
      const { lead, enrichment, buyerIntelligence, scoring, truthClaims = [] } = req.body;
      if (!lead || !enrichment || !buyerIntelligence) return res.status(400).json({ error: 'lead, enrichment, and buyerIntelligence required' });
      const contactStrategy = await runContactStrategyAgent(lead, enrichment, buyerIntelligence, scoring, truthClaims);
      res.json({ agent: 'contact_strategy', contactStrategy });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  app.post('/api/agents/scoring/test', requireAdminAuth, async (req: Request, res: Response) => {
    try {
      const { lead, enrichment } = req.body;
      if (!lead || !enrichment)
        return res.status(400).json({ error: 'lead and enrichment required' });
      const scoring = await runScoringAgent(lead, enrichment);
      res.json({ agent: 'scoring', scoring });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  app.post('/api/agents/arbiter/test', requireAdminAuth, async (req: Request, res: Response) => {
    try {
      const { lead, enrichment, scoring } = req.body;
      if (!lead || !enrichment || !scoring)
        return res.status(400).json({ error: 'lead, enrichment, and scoring required' });
      const arbiter = await runArbiterAgent(lead, enrichment, scoring);
      res.json({ agent: 'arbiter', arbiter });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  app.post('/api/agents/drafting/test', requireAdminAuth, async (req: Request, res: Response) => {
    try {
      const {
        lead,
        enrichment,
        finalScore = 85,
        scoreReasoning = 'High potential lead needing modern website',
      } = req.body;
      if (!lead || !enrichment)
        return res.status(400).json({ error: 'lead and enrichment required' });
      const draft = await runDraftingAgent(lead, enrichment, finalScore, scoreReasoning);
      res.json({ agent: 'drafting', draft });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  app.post('/api/agents/signals/test', requireAdminAuth, async (req: Request, res: Response) => {
    try {
      const { raw, enrichment, mode = DEFAULT_MODE, cohort } = req.body || {};
      if (!raw || !enrichment) return res.status(400).json({ error: 'raw and enrichment required' });
      const harvest = await harvestSignals({ runId: 'test_run', leadId: 'test_lead', mode: mode as LeadGenMode, raw, enrichment, cohort: cohort || buildCohortBenchmark([raw], raw.category || '', raw.city || '') });
      res.json({ agent: 'signal_harvest', harvest });
    } catch (err: any) { res.status(500).json({ error: err.message }); }
  });

  app.post('/api/agents/offer-strategy/test', requireAdminAuth, async (req: Request, res: Response) => {
    try {
      const { lead, enrichment, buyerIntelligence, scoring, harvest, cohort, mode = DEFAULT_MODE } = req.body || {};
      if (!lead || !enrichment || !buyerIntelligence || !scoring || !harvest) return res.status(400).json({ error: 'lead, enrichment, buyerIntelligence, scoring, and harvest required' });
      const assessment = await runOfferStrategyAgent(lead as LeadRecord, enrichment as EnrichmentOutput, buyerIntelligence as BuyerIntelligenceOutput, scoring as ScoringOutput, harvest as SignalHarvestOutput, cohort || buildCohortBenchmark([], lead.raw?.category || '', lead.raw?.city || ''), mode as LeadGenMode);
      res.json({ agent: 'offer_strategy', assessment });
    } catch (err: any) { res.status(500).json({ error: err.message }); }
  });

  // ----------------------------------------------------
  // Admin Data Management
  // ----------------------------------------------------
  app.post('/api/data/reset', requireAdminAuth, async (req: Request, res: Response) => {
    try {
      await db.clearAllData();
      logger.info('All runs, leads, and trace events cleared from database.');
      res.json({ message: 'All pipeline data successfully cleared from database.' });
    } catch (err: any) {
      logger.error({ err: err.message }, 'Failed to clear database data');
      res.status(500).json({ error: err.message || 'Failed to clear database' });
    }
  });

  // Central API error boundary. Route-local handlers may still return domain
  // errors, but unexpected failures get one safe, traceable response shape.
  app.use((err: any, req: Request, res: Response, _next: NextFunction) => {
    const requestId = (req as any).requestId || randomUUID();
    logger.error({ requestId, path: req.path, method: req.method, err: err?.message, stack: err?.stack }, 'Unhandled API error');
    if (res.headersSent) return;
    const status = Number.isInteger(err?.statusCode) && err.statusCode >= 400 && err.statusCode < 600 ? err.statusCode : 500;
    res.status(status).json({ error: status === 500 ? 'Internal server error' : (err?.message || 'Request failed'), code: err?.code || (status === 500 ? 'INTERNAL_ERROR' : 'REQUEST_ERROR'), requestId });
  });

  // ----------------------------------------------------
  // Vite Integration (Development vs Production)
  // ----------------------------------------------------
  if (process.env.NODE_ENV !== 'production') {
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        // Provider budgets and runtime ledgers are written during searches.
        // They are backend state, not frontend source; watching them causes
        // Vite to reload the entire app and close the live activity drawer.
        watch: { ignored: ['**/data/**'] },
      },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.join(process.cwd(), 'dist');
    app.use(express.static(distPath, { maxAge: '1d' }));
    app.get('*', (req: Request, res: Response) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  const server = app.listen(PORT, '0.0.0.0', () => {
    logger.info(`[Prospera Engine] Server running in ${process.env.NODE_ENV || 'development'} mode on http://0.0.0.0:${PORT}`);
    void resumeInterruptedRuns().catch((err: any) => {
      logger.error({ err: err.message }, '[Orchestrator] Startup recovery check failed');
    });
    void db.pruneOperationalData().catch((err: any) => {
      logger.error({ err: err.message }, '[Database] Operational retention failed');
    });

    // Start multi-tenant conversation engine background workers
    startBookingSweeper();
    startInboundQueueWorker();

    // Background review request dispatcher (every 15 minutes)
    const reviewDispatcherTimer = setInterval(() => {
      void dispatchPendingReviewRequests().catch((err: any) => {
        logger.error({ err: err.message }, '[ReviewsEngine] Scheduled review dispatch failed');
      });
    }, 15 * 60 * 1000);
    reviewDispatcherTimer.unref?.();

    // Operational sweepers never publish proof, send cold outreach, or apply
    // calibration weights automatically.
    const proofAndDemoExpiryTimer = setInterval(() => {
      void Promise.all([expireDemoAgents(), expireProofAssets(), queueUnansweredDemoFollowUps()]).catch((err: any) => {
        logger.error({ err: err.message }, '[ProofEngine] Expiry sweep failed');
      });
    }, 15 * 60 * 1000);
    proofAndDemoExpiryTimer.unref?.();

    const nightlyCalibrationTimer = setInterval(() => {
      void recomputeCalibration({ windowDays: 60 }).catch((err: any) => {
        logger.error({ err: err.message }, '[Calibration] Nightly proposal generation failed');
      });
    }, 24 * 60 * 60 * 1000);
    nightlyCalibrationTimer.unref?.();

    const monitorIntervalHours = Math.max(1, Number(process.env.TEMPORAL_MONITOR_INTERVAL_HOURS || 6));
    const runScheduledTemporalMonitor = async () => {
      if (temporalMonitorRunning) return;
      temporalMonitorRunning = true;
      try {
        const result = await runTemporalMonitoring(Math.max(1, Number(process.env.TEMPORAL_MONITOR_BATCH_SIZE || 25)), (message, data) => emitTrace({ runId: 'temporal-monitor', agent: 'enrichment', status: data?.status === 'failed' ? 'failed' : 'info', message, data }));
        logger.info({ checked: result.checked, triggers: result.triggers.length, errors: result.errors.length }, '[TemporalMonitoring] Scheduled check completed');
      } catch (err: any) {
        logger.error({ err: err.message }, '[TemporalMonitoring] Scheduled check failed');
      } finally {
        temporalMonitorRunning = false;
      }
    };
    const temporalMonitorTimer = setInterval(() => { void runScheduledTemporalMonitor(); }, monitorIntervalHours * 60 * 60 * 1000);
    temporalMonitorTimer.unref?.();
  });

  // Graceful shutdown handling. Signal delivery is not guaranteed to be
  // singular (Ctrl-C can arrive repeatedly while close waits on a socket),
  // so make shutdown idempotent. Calling server.close() repeatedly registers
  // repeated close listeners and caused the MaxListeners warning seen in dev.
  let shuttingDown = false;
  let shutdownTimer: NodeJS.Timeout | undefined;
  const shutdown = (signal: string) => {
    if (shuttingDown) {
      logger.warn({ signal }, 'Shutdown already in progress; ignoring repeated termination signal');
      return;
    }
    shuttingDown = true;
    logger.info({ signal }, 'Received termination signal. Closing server...');

    // Stop background workers
    stopBookingSweeper();
    stopInboundQueueWorker();

    // Stop accepting new connections immediately. Existing keep-alive
    // sockets get a short grace period, then the process exits safely.
    server.close(() => {
      if (shutdownTimer) clearTimeout(shutdownTimer);
      logger.info('HTTP server closed. Exiting process.');
      process.exit(0);
    });
    shutdownTimer = setTimeout(() => {
      logger.warn('Graceful shutdown timed out; forcing process exit');
      process.exit(1);
    }, 5000);
    shutdownTimer.unref();
  };

  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);
}

startServer();
