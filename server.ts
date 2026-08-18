import express, { Request, Response, NextFunction } from 'express';
import path from 'path';
import { rateLimit } from 'express-rate-limit';
import { createServer as createViteServer } from 'vite';
import { db } from './server/db/database';
import { runOrchestration, orchestratorEvents, emitTrace } from './orchestrator/runOrchestrator';
import { runFinderAgent } from './agents/finder';
import { runEnrichmentAgent } from './agents/enrichment';
import { runBuyerIntelligenceAgent } from './agents/buyerIntelligence';
import { runScoringAgent } from './agents/scoring';
import { runArbiterAgent } from './agents/arbiter';
import { runDraftingAgent } from './agents/drafting';
import { LLMClient } from './lib/llmClient';
import { logger } from './lib/logger';
import { DraftingOutput, LeadStatus } from './src/types';

async function startServer() {
  const app = express();
  const PORT = process.env.PORT ? parseInt(process.env.PORT, 10) : 3000;

  app.use(express.json());

  // ----------------------------------------------------
  // Admin & Expensive Operation Authorization Middleware (A4 & A7)
  // ----------------------------------------------------
  const requireAdminAuth = (req: Request, res: Response, next: NextFunction) => {
    // In local development, if ADMIN_TOKEN is not configured, permit requests freely
    if (process.env.NODE_ENV !== 'production' && !process.env.ADMIN_TOKEN) {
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
      req.query.adminToken;

    if (providedToken !== expectedToken) {
      logger.warn({ ip: req.ip, path: req.path }, 'Unauthorized admin/expensive request rejected');
      return res.status(401).json({ error: 'Unauthorized: valid admin token required.' });
    }

    next;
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

  // ----------------------------------------------------
  // Health & Config Endpoints
  // ----------------------------------------------------
  app.get('/api/health', (req: Request, res: Response) => {
    res.json({ status: 'ok', timestamp: new Date().toISOString() });
  });

  app.get('/api/config-status', async (req: Request, res: Response) => {
    const hasGeminiKey = Boolean(
      process.env.GEMINI_API_KEY && process.env.GEMINI_API_KEY !== 'YOUR_GEMINI_API_KEY' && process.env.GEMINI_API_KEY !== 'MY_GEMINI_API_KEY'
    );
    const hasGeoapifyKey = Boolean(
      (process.env.GEOAPIFY_PLACES_KEY && process.env.GEOAPIFY_PLACES_KEY !== 'YOUR_GEOAPIFY_PLACES_KEY' && process.env.GEOAPIFY_PLACES_KEY !== 'MY_GEOAPIFY_API_KEY') ||
      (process.env.GEOAPIFY_API_KEY && process.env.GEOAPIFY_API_KEY !== 'YOUR_GEOAPIFY_PLACES_KEY' && process.env.GEOAPIFY_API_KEY !== 'MY_GEOAPIFY_API_KEY')
    );
    const hasPlacesKey = hasGeoapifyKey;
    const hasDatabaseUrl = Boolean(
      process.env.DATABASE_URL && process.env.DATABASE_URL !== 'YOUR_DATABASE_URL' && process.env.DATABASE_URL !== 'MY_DATABASE_URL'
    );

    const runs = await db.listRuns();
    const leads = await db.listLeads();

    res.json({
      hasGeminiKey,
      hasPlacesKey,
      placesProvider: hasGeoapifyKey ? 'Geoapify (Places + Details APIs)' : 'Places API',
      hasDatabaseUrl,
      llmProvider: LLMClient.getProvider(),
      totalRuns: runs.length,
      totalLeads: leads.length,
      awaitingApprovalCount: leads.filter((l) => l.status === 'awaiting_approval').length,
      approvedCount: leads.filter((l) => l.status === 'approved' || l.status === 'sent').length,
    });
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

    const listener = (event: any) => {
      res.write(`data: ${JSON.stringify(event)}\n\n`);
    };

    orchestratorEvents.on('trace', listener);

    // Keep-alive heartbeat every 20 seconds
    const heartbeat = setInterval(() => {
      res.write(': heartbeat\n\n');
    }, 20000);

    req.on('close', () => {
      clearInterval(heartbeat);
      orchestratorEvents.removeListener('trace', listener);
      res.end();
    });
  });

  // ----------------------------------------------------
  // Runs Endpoints
  // ----------------------------------------------------
  app.post('/api/runs', runLimiter, requireAdminAuth, async (req: Request, res: Response) => {
    try {
      const { category, city, limit, minQualifyingScore } = req.body;
      if (!category || !city) {
        return res.status(400).json({ error: 'Category and City are required.' });
      }

      // API keys are strictly read from server process.env, never from client payload
      const run = await runOrchestration({
        category: String(category).trim(),
        city: String(city).trim(),
        limit: Number(limit) || 4,
        minQualifyingScore: minQualifyingScore !== undefined && !isNaN(Number(minQualifyingScore)) ? Number(minQualifyingScore) : undefined,
      });

      res.status(201).json(run);
    } catch (err: any) {
      logger.error({ err: err.message }, 'Failed to start orchestration run');
      res.status(500).json({ error: err.message || 'Failed to start run' });
    }
  });

  app.get('/api/runs', async (req: Request, res: Response) => {
    const runs = await db.listRuns();
    res.json(runs);
  });

  app.get('/api/runs/:id', async (req: Request, res: Response) => {
    const run = await db.getRun(req.params.id);
    if (!run) return res.status(404).json({ error: 'Run not found' });
    const leads = await db.listLeads(run.id);
    const events = await db.listEvents(run.id, 500);
    res.json({ run, leads, events });
  });

  // ----------------------------------------------------
  // Leads & Human Gate Endpoints
  // ----------------------------------------------------
  app.get('/api/leads', async (req: Request, res: Response) => {
    const runId = req.query.runId as string | undefined;
    const leads = await db.listLeads(runId);
    res.json(leads);
  });

  app.get('/api/leads/:id', async (req: Request, res: Response) => {
    const lead = await db.getLead(req.params.id);
    if (!lead) return res.status(404).json({ error: 'Lead not found' });
    res.json(lead);
  });

  // Human approval: APPROVE
  app.post('/api/leads/:id/approve', async (req: Request, res: Response) => {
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

    const updated = await db.updateLeadStatus(lead.id, 'approved', {
      approvedAt: new Date().toISOString(),
    });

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
  app.post('/api/leads/:id/reject', async (req: Request, res: Response) => {
    const lead = await db.getLead(req.params.id);
    if (!lead) return res.status(404).json({ error: 'Lead not found' });

    const updated = await db.updateLeadStatus(lead.id, 'rejected', {
      rejectedAt: new Date().toISOString(),
    });

    emitTrace({
      runId: lead.runId,
      leadId: lead.id,
      leadName: lead.raw.name,
      agent: 'human_gate',
      status: 'info',
      message: `🚫 MANUAL REJECTION: User rejected lead "${lead.raw.name}". Outreach discarded.`,
      data: { leadId: lead.id, status: 'rejected' },
    });

    res.json(updated);
  });

  // Human edit draft (supports 3-touch sequence and single touch edits)
  app.post('/api/leads/:id/edit-draft', async (req: Request, res: Response) => {
    const lead = await db.getLead(req.params.id);
    if (!lead) return res.status(404).json({ error: 'Lead not found' });

    const { message, subject, channel, sequence, touchIndex } = req.body;

    let updatedSequence = sequence ? { ...sequence } : lead.draft?.sequence ? { ...lead.draft.sequence } : undefined;
    if (!updatedSequence) {
      updatedSequence = {
        touch1: { subject: subject || lead.draft?.subject || null, message: message || lead.draft?.message || '', delayDays: 0 },
        touch2: { subject: null, message: '', delayDays: 4 },
        touch3: { subject: null, message: '', delayDays: 8 },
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
  app.post('/api/leads/:id/send', async (req: Request, res: Response) => {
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

    const updated = await db.updateLeadStatus(lead.id, 'sent', {
      sentAt: new Date().toISOString(),
    });

    emitTrace({
      runId: lead.runId,
      leadId: lead.id,
      leadName: lead.raw.name,
      agent: 'human_gate',
      status: 'completed',
      message: `📨 DISPATCHED (SIMULATED): Message marked as sent for "${
        lead.raw.name
      }" via ${lead.draft?.channel.toUpperCase()}. (Simulated - no external message transmitted)`,
      data: { leadId: lead.id, sentAt: updated?.sentAt, simulated: true },
    });

    res.json(updated);
  });

  // Sales Outcome & Pipeline Stage Transition
  app.post('/api/leads/:id/outcome', async (req: Request, res: Response) => {
    const lead = await db.getLead(req.params.id);
    if (!lead) return res.status(404).json({ error: 'Lead not found' });

    const { status, lostReason, notes } = req.body;
    if (!status) return res.status(400).json({ error: 'Status is required' });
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

    const now = new Date().toISOString();
    const currentOutcome = lead.salesOutcome || {
      status: lead.status,
      updatedAt: now,
    };

    const updatedOutcome = {
      ...currentOutcome,
      status,
      lostReason: lostReason || currentOutcome.lostReason || null,
      notes: notes !== undefined ? notes : currentOutcome.notes || null,
      contactedAt: status === 'contacted' ? now : currentOutcome.contactedAt || (lead.sentAt || null),
      repliedAt: status === 'replied' || status === 'interested' ? now : currentOutcome.repliedAt || null,
      meetingAt: status === 'meeting_booked' ? now : currentOutcome.meetingAt || null,
      proposalAt: status === 'proposal_sent' ? now : currentOutcome.proposalAt || null,
      closedAt: status === 'won' || status === 'lost' ? now : currentOutcome.closedAt || null,
      updatedAt: now,
    };

    const updated = await db.updateLead(lead.id, {
      status,
      salesOutcome: updatedOutcome,
    });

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

  // Sales Intelligence Analytics & Metrics
  app.get('/api/sales/metrics', async (req: Request, res: Response) => {
    const allLeads = await db.listLeads();

    const totalLeads = allLeads.length;
    const qualifiedLeads = allLeads.filter(
      (l) =>
        (l.finalScore ?? 0) >= 60 &&
        !['rejected', 'failed', 'verification_required'].includes(l.status)
    ).length;
    const p1Leads = allLeads.filter((l) => l.priority === 'P1' || l.scoring?.priority === 'P1').length;
    
    const contacted = allLeads.filter((l) =>
      ['sent', 'contacted', 'replied', 'interested', 'not_interested', 'meeting_booked', 'proposal_sent', 'won', 'lost'].includes(
        l.status
      )
    ).length;

    const replies = allLeads.filter((l) =>
      ['replied', 'interested', 'not_interested', 'meeting_booked', 'proposal_sent', 'won'].includes(l.status)
    ).length;

    const interested = allLeads.filter((l) =>
      ['interested', 'meeting_booked', 'proposal_sent', 'won'].includes(l.status)
    ).length;

    const meetings = allLeads.filter((l) =>
      ['meeting_booked', 'proposal_sent', 'won'].includes(l.status)
    ).length;

    const proposals = allLeads.filter((l) =>
      ['proposal_sent', 'won'].includes(l.status)
    ).length;

    const won = allLeads.filter((l) => l.status === 'won').length;
    const lost = allLeads.filter((l) => l.status === 'lost').length;
    const nurture = allLeads.filter((l) => l.status === 'nurture').length;

    const scores = allLeads.map((l) => l.finalScore).filter((s): s is number => typeof s === 'number');
    const avgScore = scores.length > 0 ? Math.round(scores.reduce((a, b) => a + b, 0) / scores.length) : 0;

    const confidences = allLeads
      .map((l) => l.scoring?.evidenceConfidence)
      .filter((c): c is number => typeof c === 'number');
    const avgConfidence =
      confidences.length > 0 ? Math.round(confidences.reduce((a, b) => a + b, 0) / confidences.length) : 0;

    // Category breakdown
    const categoryMap: Record<string, { total: number; qualified: number; p1: number }> = {};
    const cityMap: Record<string, number> = {};
    const lostReasonsMap: Record<string, number> = {};

    allLeads.forEach((l) => {
      const cat = l.raw.category || 'Other';
      if (!categoryMap[cat]) categoryMap[cat] = { total: 0, qualified: 0, p1: 0 };
      categoryMap[cat].total++;
      if ((l.finalScore ?? 0) >= 60 && !['rejected', 'failed'].includes(l.status)) categoryMap[cat].qualified++;
      if (l.priority === 'P1' || l.scoring?.priority === 'P1') categoryMap[cat].p1++;

      const city = l.raw.city || 'Unknown';
      cityMap[city] = (cityMap[city] || 0) + 1;

      if (l.salesOutcome?.lostReason) {
        const r = l.salesOutcome.lostReason;
        lostReasonsMap[r] = (lostReasonsMap[r] || 0) + 1;
      }
    });

    const topIndustries = Object.entries(categoryMap)
      .map(([name, data]) => ({ name, ...data }))
      .sort((a, b) => b.total - a.total)
      .slice(0, 5);

    const topCities = Object.entries(cityMap)
      .map(([name, count]) => ({ name, count }))
      .sort((a, b) => b.count - a.count)
      .slice(0, 5);

    res.json({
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
      replyRate: contacted > 0 ? Math.round((replies / contacted) * 100) : null,
      meetingRate: replies > 0 ? Math.round((meetings / replies) * 100) : null,
      winRate: won + lost > 0 ? Math.round((won / (won + lost)) * 100) : null,
      avgScore,
      avgConfidence,
      topIndustries,
      topCities,
      lostReasons: lostReasonsMap,
    });
  });

  // Trace events endpoint
  app.get('/api/trace-events', async (req: Request, res: Response) => {
    const runId = req.query.runId as string | undefined;
    const limit = Number(req.query.limit) || 200;
    const events = await db.listEvents(runId, limit);
    res.json(events);
  });

  // ----------------------------------------------------
  // Independent Agent Test Endpoints (Build Order Step 3)
  // ----------------------------------------------------
  app.post('/api/agents/finder/test', requireAdminAuth, async (req: Request, res: Response) => {
    try {
      const { category = 'Dentist', city = 'Austin', limit = 3 } = req.body;
      const leads = await runFinderAgent({ category, city, limit });
      res.json({ agent: 'finder', count: leads.length, leads });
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

  // ----------------------------------------------------
  // Vite Integration (Development vs Production)
  // ----------------------------------------------------
  if (process.env.NODE_ENV !== 'production') {
    const vite = await createViteServer({
      server: { middlewareMode: true },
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
  });

  // Graceful shutdown handling
  const shutdown = () => {
    logger.info('Received termination signal. Closing server...');
    server.close(() => {
      logger.info('HTTP server closed. Exiting process.');
      process.exit(0);
    });
  };

  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);
}

startServer();
