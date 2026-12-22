import { reviewableEmail } from '../../src/lib/emailEvidence';
import { operational } from '../../lib/telemetry/operationalLead';
import { Router, Request, Response } from 'express';
import { db } from '../db/database';
import { logger } from '../../lib/core/logger';
import { calculateFunnelMetrics, calculateRevenueMetrics } from '../../lib/telemetry/funnelMetrics';
import { summarizeRejectionFeedback } from '../../lib/telemetry/rejectionFeedback';
import { buildOutcomeCalibrationReport } from '../services/calibration/outcomeCalibration';
import { buildEvidenceCoverageMetrics, buildHumanGateMetrics, buildLeadCoverageMetrics, buildProviderReliabilityMetrics, buildVerticalCalibration } from '../../lib/telemetry/observabilityMetrics';
import { getPromptPolicyContractStatus } from '../../lib/telemetry/promptPolicyContract';
import { getSecurityPosture } from '../../lib/telemetry/securityPosture';
import { getProviderCircuitSnapshot } from '../../lib/budget/providerCircuitBreaker';
import { requireAdminAuth } from '../middleware/auth';

export const metricsRouter = Router();

/**
 * GET /api/metrics/operator-overview
 *
 * Small, measured-only payload for the operator console home. This is kept
 * separate from the broad sales report so the console does not mistake
 * lifetime funnel totals for today's operational counters.
 */
metricsRouter.get('/operator-overview', requireAdminAuth, async (_req: Request, res: Response): Promise<void> => {
  try {
    const now = Date.now();
    const dayStart = new Date();
    dayStart.setHours(0, 0, 0, 0);
    const artifactCutoff = now - 48 * 60 * 60 * 1000;
    const [pendingReplies, attempts, demoAgents, records] = await Promise.all([
      db.listInboundReplies({ status: 'pending', requiresHumanReview: true }),
      db.listOutreachAttempts(),
      db.listDemoAgents('published'),
      db.listLeads(),
    ]);

    const allLeads = records.filter(operational);
    const operationalIds = new Set(allLeads.map(lead => lead.id));
    const sendsToday = attempts.filter((attempt) => {
      const createdAt = Date.parse(String(attempt.createdAt || ''));
      return Number.isFinite(createdAt) && createdAt >= dayStart.getTime() && operationalIds.has(String(attempt.leadId)) && ['manual_recorded', 'provider_accepted', 'delivered'].includes(String(attempt.status));
    }).length;
    const artifactViews48h = demoAgents
      .filter((agent) => {
        const lastViewedAt = Date.parse(agent.lastViewedAt || '');
        return Number.isFinite(lastViewedAt) && lastViewedAt >= artifactCutoff;
      })
      .reduce((total, agent) => total + Math.max(0, agent.viewCount || 0), 0);

    res.json({
      generatedAt: new Date().toISOString(),
      repliesWaiting: pendingReplies.length,
      artifactViews48h,
      sendsToday,
      // These remain null until signed delivery/bounce/complaint events are
      // persisted. Null is intentional: zero would falsely imply clean data.
      bounceRate: null,
      complaintRate: null,
      bounceBreakerThreshold: 0.03,
      complaintBreakerThreshold: 0.001,
      funnelCapacity: {
        discovered: allLeads.length,
        eligible: allLeads.filter((lead) => lead.raw.commercialEligibility === 'eligible').length,
        verificationRequired: allLeads.filter((lead) => lead.status === 'verification_required').length,
        nurture: allLeads.filter((lead) => lead.status === 'nurture').length,
        outreachReady: allLeads.filter((lead) => ['awaiting_approval', 'approved'].includes(lead.status) && reviewableEmail(lead)).length,
        manualChannelReady: allLeads.filter((lead) => Boolean(lead.manualOutreachAsset && !lead.draft && lead.deliveryStatus !== 'suppressed')).length,
        pipelineConcurrency: Math.max(1, Number(process.env.PIPELINE_LEAD_CONCURRENCY || 3)),
        minimumScore: Number(process.env.REJECT_BELOW_SCORE || 45),
        note: 'Counts are observed persisted leads, not a forecast. Email delivery is intentionally excluded from this view.',
      },
      dataNotes: {
        sendsToday: 'Manual records and provider acceptance or delivery events since local midnight.',
        artifactViews48h: 'Sum of published demo view counters for demos viewed in the last 48 hours.',
        deliverability: 'Not measured until signed delivery, bounce, and complaint events are persisted.',
      },
    });
  } catch (error: any) {
    logger.error({ err: error?.message }, 'Failed to generate operator overview');
    res.status(500).json({ error: error?.message || 'Operator overview unavailable' });
  }
});

metricsRouter.get('/providers/health', requireAdminAuth, async (_req: Request, res: Response) => {
  try {
    const telemetry = await db.listAgentTelemetry();
    res.json({ generatedAt: new Date().toISOString(), reliability: buildProviderReliabilityMetrics(telemetry), circuits: getProviderCircuitSnapshot(), note: 'Telemetry-backed reliability is independent from budget usage. Providers without recorded attempts are omitted.' });
  } catch (error: any) {
    res.status(500).json({ error: error?.message || 'Provider health unavailable' });
  }
});

metricsRouter.get('/security/posture', requireAdminAuth, (_req: Request, res: Response) => {
  res.json(getSecurityPosture());
});

metricsRouter.get('/sales/metrics', async (req: Request, res: Response) => {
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
    const allLeads = (await db.listLeads()).filter(operational);
    const ids = new Set(allLeads.map(lead => lead.id));
    const allRuns = (await db.listRuns()).filter(run => !run.isDemoMode);
    const allIdentities = await db.listLeadIdentities();
    const costEntries = await db.listCosts();
    const telemetryRecords = await db.listAgentTelemetry();
    const statusTransitions = (await db.listStatusTransitions()).filter(t => ids.has(t.leadId));
    const humanReviews = await db.listHumanReviews();
    const outreachAttempts = (await db.listOutreachAttempts()).filter(a => ids.has(String(a.leadId)));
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
    const outreachReady = allLeads.filter(lead => ['awaiting_approval','approved'].includes(lead.status) && reviewableEmail(lead)).length;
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
    const measuredOutreachStatuses = new Set([ 'provider_accepted', 'delivered', 'manual_recorded']);
    const channelNames = ['email', 'whatsapp', 'phone', 'instagram', 'facebook', 'linkedin', 'contact_form'];
    const channelOutcomes = channelNames.map((channel) => {
      const attempts = outreachAttempts.filter((attempt) => attempt.channel === channel);
      const measured = attempts.filter((attempt) => measuredOutreachStatuses.has(String(attempt.status)));
      const leadsForChannel = [...new Set(measured.map((attempt) => leadById.get(String(attempt.leadId))))].filter(Boolean) as typeof allLeads;
      const repliesForChannel = leadsForChannel.filter((lead) => ['replied', 'interested', 'meeting_booked', 'proposal_sent', 'won'].includes(lead.status)).length;
      const meetingsForChannel = leadsForChannel.filter((lead) => ['meeting_booked', 'proposal_sent', 'won'].includes(lead.status)).length;
      const wonForChannel = leadsForChannel.filter((lead) => lead.status === 'won').length;
      return {
        channel,
        attempts: measured.length,
        simulatedAttempts: attempts.filter((attempt) => String(attempt.status) === 'simulated').length,
        measuredAttempts: measured.length,
        replies: repliesForChannel,
        meetings: meetingsForChannel,
        won: wonForChannel,
        replyRate: leadsForChannel.length ? Math.round(repliesForChannel / leadsForChannel.length * 100) : null,
        meetingRate: leadsForChannel.length ? Math.round(meetingsForChannel / leadsForChannel.length * 100) : null,
        winRate: leadsForChannel.length ? Math.round(wonForChannel / leadsForChannel.length * 100) : null,
        note: measured.length < 5 ? 'Insufficient non-simulated attempts for a reliable channel comparison.' : undefined,
      };
    });
    const channelSelections = channelNames.map((channel) => {
      const selected = allLeads.filter((lead) => lead.contactStrategy?.recommendedChannel === channel);
      return { channel, selected: selected.length, positiveOutcomes: selected.filter((lead) => ['interested', 'meeting_booked', 'proposal_sent', 'won'].includes(lead.status)).length };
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

metricsRouter.get('/evaluation/rejection-feedback', requireAdminAuth, async (_req: Request, res: Response) => {
  const reviews = await db.listHumanReviews();
  res.json({ generatedAt: new Date().toISOString(), feedback: summarizeRejectionFeedback(reviews), note: 'Use this reviewed feedback for golden-dataset labeling and rubric calibration; it is not silently injected into prompts.' });
});

metricsRouter.get('/evaluation/outcome-calibration', requireAdminAuth, async (_req: Request, res: Response) => {
  const leads = await db.listLeads();
  res.json(buildOutcomeCalibrationReport(leads));
});

const ALL_CANONICAL_SIGNALS: Array<{ type: string; kind: 'money' | 'pain' | 'change' }> = [
  { type: 'meta_sustained_ads', kind: 'money' },
  { type: 'meta_active_ads', kind: 'money' },
  { type: 'google_ads_pixel', kind: 'money' },
  { type: 'meta_pixel', kind: 'money' },
  { type: 'tiktok_pixel', kind: 'money' },
  { type: 'booking_saas', kind: 'money' },
  { type: 'ecommerce_platform', kind: 'money' },
  { type: 'aggregator_listing', kind: 'money' },
  { type: 'multi_branch', kind: 'money' },
  { type: 'hiring_signal', kind: 'money' },
  { type: 'review_velocity_positive', kind: 'money' },
  { type: 'boosted_social_posts', kind: 'money' },
  { type: 'follower_scale', kind: 'money' },
  { type: 'analytics_only', kind: 'money' },
  { type: 'customer_reported_unreachable', kind: 'pain' },
  { type: 'unanswered_phone', kind: 'pain' },
  { type: 'unanswered_price_comments', kind: 'pain' },
  { type: 'ads_to_weak_landing', kind: 'pain' },
  { type: 'recent_negative_trend', kind: 'pain' },
  { type: 'unanswered_negative_reviews', kind: 'pain' },
  { type: 'dm_to_order_language', kind: 'pain' },
  { type: 'no_booking_capability', kind: 'pain' },
  { type: 'rating_below_threshold', kind: 'pain' },
  { type: 'low_review_volume_vs_cohort', kind: 'pain' },
  { type: 'stalled_review_velocity', kind: 'pain' },
  { type: 'wa_link_in_bio', kind: 'pain' },
  { type: 'no_website_or_dead', kind: 'pain' },
  { type: 'missing_response_badge', kind: 'pain' },
  { type: 'demo_viewed', kind: 'pain' },
  { type: 'demo_engaged', kind: 'pain' },
  { type: 'demo_booking_intent', kind: 'pain' },
  { type: 'rating_declined', kind: 'change' },
  { type: 'review_count_rose', kind: 'change' },
  { type: 'new_review_complaint_theme', kind: 'change' },
  { type: 'meta_ad_campaign_started', kind: 'change' },
  { type: 'meta_ad_campaign_stopped', kind: 'change' },
  { type: 'website_became_unreachable', kind: 'change' },
  { type: 'booking_system_removed', kind: 'change' },
  { type: 'website_redesigned', kind: 'change' },
  { type: 'temporal_change_detected', kind: 'change' },
];

/**
 * GET /api/metrics/signal-emissions
 * Per-Signal Emission Dashboard (§10.2, §20)
 * Aggregates the last 30 days of signal emissions with explicit zero-count visibility.
 */
metricsRouter.get('/signal-emissions', requireAdminAuth, async (req: Request, res: Response): Promise<void> => {
  try {
    const days = Math.min(90, Math.max(1, Number(req.query.days || 30)));
    const cutoffMs = Date.now() - days * 86400000;
    const leads = await db.listLeads();

    // Emission telemetry is based on observation/harvest timestamps, not lead
    // creation time. A temporal refresh of an older lead must be visible here.
    const recentLeads = leads.filter((l) => {
      const harvestAt = Date.parse(l.signalHarvest?.harvestedAt || l.updatedAt || l.createdAt);
      return !Number.isNaN(harvestAt) && harvestAt >= cutoffMs;
    });

    const emissionMap = new Map<string, {
      type: string;
      kind: 'money' | 'pain' | 'change';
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
          kind: (s.kind as any) || 'pain',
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
