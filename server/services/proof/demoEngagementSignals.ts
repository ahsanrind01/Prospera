import { decideLead, decisionFields } from '../../../lib/leadEngine/leadDecision';
import { DEFAULT_MODE } from '../../../lib/leadEngine/leadGenModes';
import { wasContacted } from '../../../lib/leadEngine/leadStateMachine';
import { scoreSignals } from '../../../lib/signals/signalClusters';
import type { EngagementSignalType } from '../../../lib/signals/signalList';
import { logger } from '../../../lib/core/logger';
import { emitTrace } from '../../../orchestrator/telemetryEvents';
import type { DemoAgentRecord, EnrichmentOutput, HarvestedSignal, SignalHarvestOutput } from '../../../src/types';
import { getActiveAdjustments } from '../calibration/weightOverrides';
import { db } from '../../db/database';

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
    emitTrace({ runId: lead.runId, leadId: lead.id, agent: 'human_gate', status: 'info', message: `"${lead.raw.name}" opened your demo two days ago and did not write. Send one short follow-up.`, data: { demoAgentId: agent.id, requiresApproval: true, touch: 'additional_demo_follow_up' } });
    queued++;
  }
  return queued;
}

const INTEREST: Record<'view' | 'message' | 'booking_intent', { type: EngagementSignalType; weight: number; detail: string }> = {
  view: { type: 'demo_viewed', weight: 35, detail: 'Somebody opened the demo that you made for this business.' },
  message: { type: 'demo_engaged', weight: 50, detail: 'Somebody wrote to the demo that you made for this business.' },
  booking_intent: { type: 'demo_booking_intent', weight: 60, detail: 'Somebody tried to book in the demo that you made for this business.' },
};

/**
 * Counts what happens in a demo and puts it on the lead as interest. Interest
 * is not a problem of the business, so it does not change the problem score;
 * the decision reads it on its own.
 */
export async function recordDemoEngagement(event: DemoEngagementEvent): Promise<void> {
  const kind = event.kind === 'viewed' ? 'view' : event.kind === 'engaged' ? 'message' : event.kind;
  const agent = await db.getDemoAgentBySlug(event.slug);
  if (!agent) {
    logger.warn({ slug: event.slug }, 'Demo engagement recorded for non-existent slug');
    return;
  }
  // The business gets the link with the first message. A visit before that is the user who checks the page.
  const lead = await db.getLead(agent.leadId);
  if (!lead || !wasContacted(lead)) return;

  const now = new Date().toISOString();
  const updates: Partial<DemoAgentRecord> = { lastViewedAt: now, firstViewedAt: agent.firstViewedAt || now };
  if (kind === 'view') {
    updates.viewCount = (agent.viewCount || 0) + 1;
    if (event.visitorSessionId) updates.visitorSessionCount = (agent.visitorSessionCount || 0) + 1;
  } else {
    updates.messageCount = (agent.messageCount || 0) + 1;
    if (kind === 'booking_intent') updates.reachedBookingIntent = true;
  }
  await db.updateDemoAgent(agent.id, updates);

  const { type, weight, detail } = INTEREST[kind];
  // Once is enough: the tenth visit says the same as the first.
  if (lead.signalHarvest?.signals.some((signal) => signal.type === type)) return;

  const signal: HarvestedSignal = { kind: 'engagement', type, strength: 'strong', weight, detail, source: 'operator', corroborated: true, observedAt: now };
  const signals = [...(lead.signalHarvest?.signals || []), signal];
  const mode = lead.mode || DEFAULT_MODE;
  const harvest: SignalHarvestOutput = {
    mode, stagesCompleted: [], skipped: [], harvestedAt: now, ...lead.signalHarvest, signals, ...scoreSignals(signals, await getActiveAdjustments()),
  };
  const decision = decideLead({ raw: lead.raw, enrichment: lead.enrichment || {} as EnrichmentOutput, harvest });
  await db.updateLead(lead.id, { signalHarvest: harvest, ...decisionFields(decision) });
  await db.saveLeadSignals(lead.id, lead.runId, mode, harvest);
  if (kind !== 'view') {
    emitTrace({ runId: lead.runId, leadId: lead.id, agent: 'human_gate', status: 'info', message: `${detail} Answer them personally, today if you can.`, data: { signalType: type, requiresApproval: true } });
  }
  logger.info({ leadId: lead.id, signalType: type }, 'Demo interest recorded on the lead');
}
