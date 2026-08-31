import { db } from '../../db/database';
import { calculateSalesPriority } from '../../../agents/scoring';
import { HarvestedSignal, PainSignalType, SignalStrength } from '../../../src/types';
import { logger } from '../../../lib/core/logger';
import { emitTrace } from '../../../orchestrator/runOrchestrator';

const queuedFollowUps = new Set<string>();

export interface DemoEngagementEvent {
  slug: string;
  kind: 'view' | 'viewed' | 'message' | 'engaged' | 'booking_intent';
  visitorSessionId?: string;
}

export async function queueUnansweredDemoFollowUps(now = new Date()): Promise<number> {
  let queued = 0;
  for (const agent of await db.listDemoAgents('published')) {
    if (!agent.lastViewedAt || agent.messageCount > 0 || queuedFollowUps.has(agent.id)) continue;
    if (now.getTime() - Date.parse(agent.lastViewedAt) < 48 * 60 * 60 * 1000) continue;
    const lead = await db.getLead(agent.leadId);
    if (!lead) continue;
    queuedFollowUps.add(agent.id);
    emitTrace({ runId: lead.runId, leadId: lead.id, agent: 'human_gate', status: 'info', message: 'Queue one operator-approved follow-up: demo viewed without a prospect reply for 48 hours', data: { demoAgentId: agent.id, requiresApproval: true, touch: 'additional_demo_follow_up' } });
    queued++;
  }
  return queued;
}

/**
 * Records engagement events on a trial demo agent and feeds high-intent signals back
 * into the prospect lead's signal harvest and sales pipeline.
 */
export async function recordDemoEngagement(event: DemoEngagementEvent): Promise<void> {
  const { slug } = event;
  const kind = event.kind === 'viewed' ? 'view' : event.kind === 'engaged' ? 'message' : event.kind;
  const agent = await db.getDemoAgentBySlug(slug);
  if (!agent) {
    logger.warn({ slug }, 'Demo engagement recorded for non-existent slug');
    return;
  }

  const now = new Date().toISOString();

  // 1. Update demo agent record metrics
  const updates: Parameters<typeof db.updateDemoAgent>[1] = {
    lastViewedAt: now,
    firstViewedAt: agent.firstViewedAt || now,
  };

  if (kind === 'view') {
    updates.viewCount = (agent.viewCount || 0) + 1;
    if (event.visitorSessionId) {
      updates.visitorSessionCount = (agent.visitorSessionCount || 0) + 1;
    }
  } else if (kind === 'message') {
    updates.messageCount = (agent.messageCount || 0) + 1;
  } else if (kind === 'booking_intent') {
    updates.reachedBookingIntent = true;
    updates.messageCount = (agent.messageCount || 0) + 1;
  }

  await db.updateDemoAgent(agent.id, updates);

  const shouldCreateLeadSignal = kind === 'view'
    || (kind === 'message' && (agent.messageCount || 0) === 0)
    || (kind === 'booking_intent' && !agent.reachedBookingIntent);
  if (!shouldCreateLeadSignal) return;

  // 2. Feed engagement signal back into prospect lead
  const signalType: PainSignalType =
    kind === 'booking_intent'
      ? 'demo_booking_intent'
      : kind === 'message'
      ? 'demo_engaged'
      : 'demo_viewed';

  const strength: SignalStrength =
    'strong';

  const weight = kind === 'booking_intent' ? 60 : kind === 'message' ? 50 : 35;

  const detail =
    kind === 'booking_intent'
      ? 'Prospect actively tested demo agent and reached appointment booking intent.'
      : kind === 'message'
      ? 'Prospect had an interactive multi-turn conversation with the demo agent.'
      : 'Prospect opened and viewed the interactive trial demo agent link.';

  const harvestedSignal: HarvestedSignal = {
    kind: 'pain',
    type: signalType,
    strength,
    weight,
    detail,
    source: 'operator',
    corroborated: true,
    observedAt: now,
  };

  const lead = await db.getLead(agent.leadId);
  if (lead) {
    const existingSignals = lead.signalHarvest?.signals || [];
    const updatedSignals = [...existingSignals, harvestedSignal];
    const newPainScore = Math.min(100, (lead.painScore || 0) + weight);
    const recalculatedPriority = calculateSalesPriority(
      lead.finalScore || 0,
      lead.scoring?.evidenceConfidence || 0,
      lead.commercialEligibility === 'excluded'
    );

    await db.updateLead(lead.id, {
      painScore: newPainScore,
      priority: recalculatedPriority,
      signalHarvest: {
        ...(lead.signalHarvest || {
          mode: (lead.mode as any) || 'website',
          harvestedAt: now,
          moneyScore: 0,
          painScore: 0,
          stagesCompleted: ['stage0_local'],
          skipped: [],
        }),
        painScore: newPainScore,
        signals: updatedSignals,
      },
    });

    await db.saveLeadSignals(lead.id, lead.runId, (lead.mode as any) || 'website', {
      ...(lead.signalHarvest || { mode: (lead.mode as any) || 'website', moneyScore: 0, painScore: 0, stagesCompleted: [], skipped: [], harvestedAt: now }),
      signals: updatedSignals,
      painScore: newPainScore,
      moneyScore: lead.signalHarvest?.moneyScore || 0,
      harvestedAt: now,
    });
    if (kind === 'message' || kind === 'booking_intent') {
      emitTrace({ runId: lead.runId, leadId: lead.id, agent: 'human_gate', status: 'info', message: `Demo ${signalType} requires immediate operator follow-up`, data: { signalType, requiresApproval: true } });
    }

    logger.info({ leadId: lead.id, kind, signalType, weight }, 'Demo engagement signal fed to lead');
  }
}
