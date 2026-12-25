import { SIGNALS } from '../../lib/signals/signalList';
import { getServiceStatus } from '../../lib/telemetry/serviceStatus';
import { Router, Request, Response } from 'express';
import { db } from '../db/database';
import { logger } from '../../lib/core/logger';
import { calculateFunnelMetrics, calculateRevenueMetrics, isGoodLead } from '../../lib/telemetry/funnelMetrics';
import { summarizeRejectionFeedback } from '../../lib/telemetry/rejectionFeedback';
import { resultsBy } from '../../lib/telemetry/results';
import { emailSendingStatus } from '../services/outreach/emailSending';
import { listLeadPages, takeDownPages } from '../services/proof/leadPages';
import { buildEvidenceCoverageMetrics, buildHumanGateMetrics, buildLeadCoverageMetrics, buildProviderReliabilityMetrics } from '../../lib/telemetry/observabilityMetrics';
import { getSecurityPosture } from '../../lib/telemetry/securityPosture';
import { getProviderCircuitSnapshot } from '../../lib/budget/providerCircuitBreaker';
import { DEFAULT_MIN_SCORE } from '../../lib/leadEngine/leadDecision';
import { isSample } from '../../lib/leadEngine/leadStateMachine';

export const metricsRouter = Router();

const realLeads = async () => (await db.listLeads()).filter((lead) => !isSample(lead));

/**
 * GET /api/metrics/operator-overview
 *
 * Small, measured-only payload for the operator console home. This is kept
 * separate from the broad sales report so the console does not mistake
 * lifetime funnel totals for today's operational counters.
 */
metricsRouter.get('/operator-overview', async (_req: Request, res: Response): Promise<void> => {
  try {
    const now = Date.now();
    const dayStart = new Date();
    dayStart.setHours(0, 0, 0, 0);
    const [pendingReplies, attempts, pages, allLeads] = await Promise.all([
      db.listInboundReplies({ status: 'pending', requiresHumanReview: true }),
      db.listOutreachAttempts(),
      listLeadPages(),
      realLeads(),
    ]);

    const sendsToday = attempts.filter((attempt) => {
      const createdAt = Date.parse(String(attempt.createdAt || ''));
      return Number.isFinite(createdAt) && createdAt >= dayStart.getTime() && attempt.status !== 'failed';
    }).length;
    const emails = attempts.filter((attempt) => attempt.channel === 'email' && Date.parse(String(attempt.createdAt || '')) >= now - 30 * 24 * 60 * 60 * 1000);
    const byApp = emails.filter((attempt) => attempt.providerMessageId);
    res.json({
      generatedAt: new Date().toISOString(),
      repliesWaiting: pendingReplies.length,
      artifactViews48h: pages.filter((page) => Date.parse(page.lastSeenAt || '') >= now - 48 * 60 * 60 * 1000).length,
      sendsToday,
      // SendCorex reports what came back, and the user records it for emails from their own mailbox. Nobody reports a spam complaint about those, and zero would look like good news.
      bounceRate: emails.length ? emails.filter((attempt) => attempt.status === 'failed').length / emails.length : null,
      complaintRate: byApp.length ? byApp.filter((attempt) => attempt.report === 'complaint').length / byApp.length : null,
      bounceBreakerThreshold: 0.03,
      complaintBreakerThreshold: 0.001,
      funnelCapacity: {
        discovered: allLeads.length,
        good: allLeads.filter(isGoodLead).length,
        verificationRequired: allLeads.filter((lead) => lead.status === 'verification_required').length,
        nurture: allLeads.filter((lead) => lead.status === 'nurture').length,
        outreachReady: allLeads.filter((lead) => ['awaiting_approval', 'approved', 'qualified_no_contact'].includes(lead.status)).length,
        manualChannelReady: allLeads.filter((lead) => lead.status === 'qualified_no_contact').length,
        minimumScore: DEFAULT_MIN_SCORE,
      },
      dataNotes: {
        sendsToday: 'Messages since midnight that did not fail.',
        artifactViews48h: 'Businesses that opened their page or demo in the last 48 hours.',
        deliverability: 'Emails of the last 30 days that came back. Spam complaints are only known for emails that the app sent.',
      },
    });
  } catch (error: any) {
    logger.error({ err: error?.message }, 'Failed to generate operator overview');
    res.status(500).json({ error: error?.message || 'Operator overview unavailable' });
  }
});

/** Who opened the page or the demo from the email. */
metricsRouter.get('/pages', async (_req: Request, res: Response) => {
  res.json({ pages: await listLeadPages() });
});

metricsRouter.post('/pages/:leadId/take-down', async (req: Request, res: Response) => {
  const count = await takeDownPages(req.params.leadId);
  res.status(count ? 200 : 404).json(count ? { takenDown: count } : { error: 'This lead has no page that is open.' });
});

metricsRouter.get('/providers/health', async (_req: Request, res: Response) => {
  try {
    const [telemetry, sending] = await Promise.all([db.listAgentTelemetry(), emailSendingStatus()]);
    const { services, warnings } = getServiceStatus();
    res.json({
      generatedAt: new Date().toISOString(), reliability: buildProviderReliabilityMetrics(telemetry), circuits: getProviderCircuitSnapshot(),
      services: [...services, sending.group], warnings: [...sending.warnings, ...warnings],
    });
  } catch (error: any) {
    res.status(500).json({ error: error?.message || 'Provider health unavailable' });
  }
});

metricsRouter.get('/security/posture', (_req: Request, res: Response) => {
  res.json(getSecurityPosture());
});

metricsRouter.get('/sales/metrics', async (req: Request, res: Response) => {
  try {
    const allLeads = await realLeads();
    const allRuns = (await db.listRuns()).filter((run) => !run.isDemoMode);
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
      const qualified = runLeads.filter(isGoodLead).length;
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
        ? 'From the costs that were recorded.'
        : 'Only costs that were recorded. Work on free plans costs nothing and is not in here.',
    };

    const scores = allLeads.map((l) => l.finalScore).filter((s): s is number => typeof s === 'number');
    const avgScore = scores.length > 0 ? Math.round(scores.reduce((a, b) => a + b, 0) / scores.length) : 0;

    const confidences = allLeads
      .map((l) => l.scoring?.evidenceConfidence)
      .filter((c): c is number => typeof c === 'number');
    const avgConfidence =
      confidences.length > 0 ? Math.round(confidences.reduce((a, b) => a + b, 0) / confidences.length) : 0;

    const categoryMap: Record<string, { total: number; qualified: number; p1: number }> = {};
    const cityMap: Record<string, number> = {};
    const lostReasonsMap: Record<string, number> = {};

    allLeads.forEach((l) => {
      const cat = l.raw.category || 'Other';
      if (!categoryMap[cat]) categoryMap[cat] = { total: 0, qualified: 0, p1: 0 };
      categoryMap[cat].total++;
      if (isGoodLead(l)) categoryMap[cat].qualified++;
      if (l.priority === 'P1' || l.scoring?.priority === 'P1') categoryMap[cat].p1++;

      const city = l.raw.city || 'Unknown';
      cityMap[city] = (cityMap[city] || 0) + 1;

      if (l.status === 'lost' && l.salesOutcome?.lostReason) {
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

    // A business that got four emails was contacted once. An email that came back reached nobody.
    const reachedBy = new Map<string, Set<string>>();
    for (const attempt of outreachAttempts) {
      if (attempt.status === 'failed') continue;
      const id = String(attempt.leadId);
      reachedBy.set(id, (reachedBy.get(id) || new Set<string>()).add(String(attempt.channel)));
    }
    const channelResults = resultsBy(allLeads, (lead) => [...(reachedBy.get(lead.id) || [])]);
    const priorityResults = resultsBy(allLeads, (lead) => [lead.priority || lead.scoring?.priority || 'none'])
      .filter((row) => /^P[1-4]$/.test(row.key)).sort((x, y) => x.key.localeCompare(y.key));
    const evidenceCoverage = buildEvidenceCoverageMetrics(allLeads);
    const dataCoverage = buildLeadCoverageMetrics(allLeads);
    const humanGateMetrics = buildHumanGateMetrics(allLeads);
    const providerReliability = buildProviderReliabilityMetrics(telemetryRecords);
    res.json({
      generatedAt: new Date().toISOString(),
      scope: 'All saved leads and searches',
      qualifiedDefinition: 'Hot and warm leads. Not counted: rejected, failed, put aside for later, or with an open question.',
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
        runMetrics,
      },
      avgScore,
      avgConfidence,
      evidenceCoverage,
      dataCoverage,
      humanGateMetrics,
      providerReliability,
      providerCircuits: getProviderCircuitSnapshot(),
      securityPosture: getSecurityPosture(),
      topIndustries,
      topCities,
      lostReasons: lostReasonsMap,
      priorityResults,
      channelResults,
    });
  } catch (err: any) {
    logger.error({ err: err?.message || String(err) }, 'Failed to calculate sales metrics');
    res.status(503).json({ error: 'Sales metrics are temporarily unavailable', code: 'METRICS_READ_FAILED' });
  }
});

metricsRouter.get('/evaluation/rejection-feedback', async (_req: Request, res: Response) => {
  const reviews = await db.listHumanReviews();
  res.json({ generatedAt: new Date().toISOString(), feedback: summarizeRejectionFeedback(reviews) });
});

const ALL_CANONICAL_SIGNALS = Object.entries(SIGNALS).map(([type, info]) => ({ type, kind: info.kind }));

/**
 * GET /api/metrics/signal-emissions
 * Per-Signal Emission Dashboard (§10.2, §20)
 * Aggregates the last 30 days of signal emissions with explicit zero-count visibility.
 */
metricsRouter.get('/signal-emissions', async (req: Request, res: Response): Promise<void> => {
  try {
    const days = Math.min(90, Math.max(1, Number(req.query.days || 30)));
    const cutoffMs = Date.now() - days * 86400000;
    const leads = await realLeads();

    // Emission telemetry is based on observation/harvest timestamps, not lead
    // creation time. A temporal refresh of an older lead must be visible here.
    const recentLeads = leads.filter((l) => {
      const harvestAt = Date.parse(l.signalHarvest?.harvestedAt || l.updatedAt || l.createdAt);
      return !Number.isNaN(harvestAt) && harvestAt >= cutoffMs;
    });

    const emissionMap = new Map<string, {
      type: string;
      kind: string;
      count: number;
      totalWeight: number;
      sources: Record<string, number>;
    }>();

    // Initialize all canonical signals to 0 count for full visibility
    for (const canonical of ALL_CANONICAL_SIGNALS) {
      emissionMap.set(canonical.type, {
        type: canonical.type,
        kind: canonical.kind,
        count: 0,
        totalWeight: 0,
        sources: {},
      });
    }

    let totalSignalsEmitted = 0;
    let leadsWithSignals = 0;

    for (const lead of recentLeads) {
      const signals = (lead.signalHarvest?.signals || []).filter((signal) => {
        const observedAt = Date.parse(signal.observedAt || lead.signalHarvest?.harvestedAt || lead.updatedAt || lead.createdAt);
        return !Number.isNaN(observedAt) && observedAt >= cutoffMs;
      });
      if (signals.length > 0) leadsWithSignals++;

      for (const s of signals) {
        totalSignalsEmitted++;
        const existing = emissionMap.get(s.type) || {
          type: s.type,
          kind: s.kind || 'pain',
          count: 0,
          totalWeight: 0,
          sources: {},
        };
        existing.count++;
        existing.totalWeight += s.weight || 0;
        const src = s.source || 'unknown';
        existing.sources[src] = (existing.sources[src] || 0) + 1;
        emissionMap.set(s.type, existing);
      }
    }

    const totalSample = recentLeads.length || 1;
    const emissions = Array.from(emissionMap.values()).map((entry) => ({
      type: entry.type,
      kind: entry.kind,
      count: entry.count,
      percentageOfLeads: Number(((entry.count / totalSample) * 100).toFixed(1)),
      avgWeight: entry.count > 0 ? Number((entry.totalWeight / entry.count).toFixed(1)) : 0,
      sources: entry.sources,
    })).sort((a, b) => b.count - a.count);

    res.json({
      generatedAt: new Date().toISOString(),
      windowDays: days,
      totalLeadsHarvested: recentLeads.length,
      leadsWithSignals,
      totalSignalsEmitted,
      emissions,
    });
  } catch (error: any) {
    logger.error({ err: error?.message }, 'Failed to generate signal emissions metric');
    res.status(500).json({ error: error?.message || 'Failed to generate signal emissions' });
  }
});
