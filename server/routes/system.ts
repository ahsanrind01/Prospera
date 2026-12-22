import { Router, Request, Response } from 'express';
import { db } from '../db/database';
import { logger } from '../../lib/core/logger';
import { LLMClient } from '../../lib/core/llmClient';
import { getApifyAccountTokens } from '../../lib/budget/apifyClient';
import { getBrowserlessAccounts } from '../../lib/budget/browserlessClient';
import { summarizeAgentTelemetry } from '../../lib/telemetry/agentTelemetry';
import { getUnifiedBudgetSnapshot } from '../../lib/budget/budgetManager';
import { getBudgetSnapshot as getApifyBudgetSnapshot } from '../../lib/budget/apifyBudgetTracker';
import { getProviderBudgetSnapshot } from '../../lib/budget/providerBudgetTracker';
import { runTemporalMonitoring } from '../../agents/enrichment';
import { emitTrace } from '../../orchestrator/runOrchestrator';
import { requireAdminAuth } from '../middleware/auth';
import { OutreachChannel } from '../../src/types';
import { normalizePhone } from '../../lib/leadEngine/dedupe';
import { discoverAdvertisers, META_ADS_CONFIG } from '../../lib/signals/metaAdLibrary';

export const systemRouter = Router();

export let temporalMonitorRunning = false;
export let temporalMonitorState: {
  running: boolean;
  startedAt: string | null;
  completedAt: string | null;
  result: Awaited<ReturnType<typeof runTemporalMonitoring>> | null;
  error: string | null;
} = { running: false, startedAt: null, completedAt: null, result: null, error: null };

export async function runScheduledTemporalMonitor(): Promise<void> {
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
}

function normalizeOutreachContact(value: unknown, channel: OutreachChannel): string | null {
  if (typeof value !== 'string') return null;
  if (channel === 'email') {
    const email = value.trim().toLowerCase();
    return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ? email : null;
  }
  const phone = normalizePhone(value);
  return phone.length >= 7 ? phone : null;
}

systemRouter.get('/health', (req: Request, res: Response) => {
  res.json({ status: 'ok', timestamp: new Date().toISOString() });
});

systemRouter.get('/config-status', async (req: Request, res: Response) => {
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
    hasSerpApiKey: configured(process.env.SERPAPI_KEY || process.env.SERPAPI_API_KEY),
    hasFirecrawlKey: configured(process.env.FIRECRAWL_API_KEY),
    hasTavilyKey: configured(process.env.TAVILY_API_KEY),
    hasBrowserlessKey: getBrowserlessAccounts().length > 0,
    browserlessAccountCount: getBrowserlessAccounts().length,
    screenshotProvider: process.env.SCREENSHOT_PROVIDER || 'local',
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
      pilotValidationMode: process.env.PILOT_VALIDATION_MODE === 'true',
      pilotValidationNote: 'Pilot mode relaxes soft score floors for manually reviewed non-email outreach; hard eligibility and suppression rules remain active.',
    },
  });
});

systemRouter.get('/outreach/control', requireAdminAuth, async (req: Request, res: Response) => {
  const channel = req.query.channel === 'email' || req.query.channel === 'whatsapp' ? req.query.channel : null;
  const rawContact = typeof req.query.contact === 'string' ? req.query.contact : '';
  if (!channel || !rawContact) return res.status(400).json({ error: 'channel and contact are required' });
  const contact = normalizeOutreachContact(rawContact, channel);
  if (!contact) return res.status(400).json({ error: 'contact is not valid for the selected channel' });
  res.json({ control: await db.getOutreachControl(`${channel}:${contact}`) });
});

systemRouter.get('/agent-metrics', requireAdminAuth, async (req: Request, res: Response) => {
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

systemRouter.get('/provider-budgets', async (_req: Request, res: Response) => {
  res.json({ generatedAt: new Date().toISOString(), providers: getUnifiedBudgetSnapshot(), legacy: { apify: getApifyBudgetSnapshot(), providers: getProviderBudgetSnapshot() } });
});

/**
 * Bounded advertiser discovery. This endpoint deliberately returns raw
 * candidates only; entity validation and lead creation remain separate steps.
 */
systemRouter.post('/meta-ads/sweep', requireAdminAuth, async (req: Request, res: Response) => {
  const keyword = typeof req.body?.keyword === 'string' ? req.body.keyword.trim().slice(0, 160) : '';
  const city = typeof req.body?.city === 'string' ? req.body.city.trim().slice(0, 120) : '';
  const country = typeof req.body?.country === 'string' ? req.body.country.trim().slice(0, 80) : '';
  const limit = Math.min(100, Math.max(1, Number(req.body?.limit || 25)));
  if (!keyword || !city || !country) {
    return res.status(400).json({ error: 'keyword, city, and country are required' });
  }
  if (!META_ADS_CONFIG.enabled) {
    return res.status(503).json({ error: 'Meta Ads acquisition is disabled' });
  }
  try {
    const candidates = await discoverAdvertisers({ keyword, city, country, limit });
    res.json({ keyword, city, country, limit, candidates, qualifiedLeadCreation: false });
  } catch (err: any) {
    logger.error({ err: err?.message || String(err), keyword, city, country }, '[AdLibrary] Advertiser sweep failed');
    res.status(502).json({ error: 'Advertiser sweep failed', detail: err?.message || String(err) });
  }
});

systemRouter.post('/monitor/temporal', requireAdminAuth, async (req: Request, res: Response) => {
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

systemRouter.get('/monitor/temporal/status', requireAdminAuth, (_req: Request, res: Response) => {
  res.json(temporalMonitorState);
});

systemRouter.post('/data/reset', requireAdminAuth, async (req: Request, res: Response) => {
  try {
    await db.clearAllData();
    logger.info('All runs, leads, and trace events cleared from database.');
    res.json({ message: 'All pipeline data successfully cleared from database.' });
  } catch (err: any) {
    logger.error({ err: err.message }, 'Failed to clear database data');
    res.status(500).json({ error: err.message || 'Failed to clear database' });
  }
});
