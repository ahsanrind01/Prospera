import { decideLead, decisionFields } from '../../../lib/leadEngine/leadDecision';
import { DEFAULT_MODE } from '../../../lib/leadEngine/leadGenModes';
import { wasContacted } from '../../../lib/leadEngine/leadStateMachine';
import { scoreSignals } from '../../../lib/signals/signalClusters';
import type { EngagementSignalType } from '../../../lib/signals/signalList';
import { logger } from '../../../lib/core/logger';
import { emitTrace } from '../../../orchestrator/telemetryEvents';
import type { DemoAgentRecord, EnrichmentOutput, HarvestedSignal, LeadRecord, SignalHarvestOutput } from '../../../src/types';
import { getActiveAdjustments } from '../calibration/weightOverrides';
import { db } from '../../db/database';
import { listLeadPages } from './leadPages';

const DAY = 86_400_000;
const reminded = new Set<string>();

export interface DemoEngagementEvent {
  slug: string;
  kind: 'view' | 'viewed' | 'message' | 'engaged' | 'booking_intent';
  visitorSessionId?: string;
}

/** Says once in the activity log who looked two days ago and did not write. */
export async function remindAboutVisitors(now = new Date()): Promise<number> {
  const quiet = (await listLeadPages(now)).filter((page) => page.writeAgain && !reminded.has(page.leadId) && now.getTime() - Date.parse(page.lastSeenAt!) < 3 * DAY);
  for (const page of quiet) {
    reminded.add(page.leadId);
    const lead = await db.getLead(page.leadId);
    emitTrace({
      runId: lead?.runId || '', leadId: page.leadId, leadName: page.name, agent: 'human_gate', status: 'info',
      message: `"${page.name}" looked at your page two days ago and did not write. Send one short message.`, data: { requiresApproval: true, touch: 'additional_demo_follow_up' },
    });
  }
  return quiet.length;
}

const INTEREST: Record<'view' | 'message' | 'booking_intent', { type: EngagementSignalType; weight: number; detail: string }> = {
  view: { type: 'demo_viewed', weight: 35, detail: 'Somebody opened the page or the demo that you made for this business.' },
  message: { type: 'demo_engaged', weight: 50, detail: 'Somebody wrote to the demo that you made for this business.' },
  booking_intent: { type: 'demo_booking_intent', weight: 60, detail: 'Somebody tried to book in the demo that you made for this business.' },
};

/** Counts a visit to the page that the first email links to. */
export async function recordPageView(slug: string): Promise<void> {
  const page = await db.getProofAssetBySlug(slug);
  const lead = page && await visitorsBusiness(page.leadId);
  if (!page || !lead) return;
  const now = new Date().toISOString();
  await db.updateProofAsset(page.id, { viewCount: page.viewCount + 1, firstViewedAt: page.firstViewedAt || now, lastViewedAt: now });
  await showInterest(lead, 'view');
}

/** Counts what happens in a demo. */
export async function recordDemoEngagement(event: DemoEngagementEvent): Promise<void> {
  const kind = event.kind === 'viewed' ? 'view' : event.kind === 'engaged' ? 'message' : event.kind;
  const agent = await db.getDemoAgentBySlug(event.slug);
  const lead = agent && await visitorsBusiness(agent.leadId);
  if (!agent || !lead) return;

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
  await showInterest(lead, kind);
}

/** The business gets the link with the first message. A visit before that is the user who checks the page. */
async function visitorsBusiness(leadId: string): Promise<LeadRecord | null> {
  const lead = await db.getLead(leadId);
  return lead && wasContacted(lead) ? lead : null;
}

/**
 * Puts the interest on the lead. Interest is not a problem of the business, so
 * it does not change the problem score; the decision reads it on its own.
 */
async function showInterest(lead: LeadRecord, kind: keyof typeof INTEREST): Promise<void> {
  const { type, weight, detail } = INTEREST[kind];
  // Once is enough: the tenth visit says the same as the first.
  if (lead.signalHarvest?.signals.some((signal) => signal.type === type)) return;

  const now = new Date().toISOString();
  const signal: HarvestedSignal = { kind: 'engagement', type, strength: 'strong', weight, detail, source: 'operator', corroborated: true, observedAt: now };
  const signals = [...(lead.signalHarvest?.signals || []), signal];
  const mode = lead.mode || DEFAULT_MODE;
  const harvest: SignalHarvestOutput = {
    mode, stagesCompleted: [], skipped: [], harvestedAt: now, ...lead.signalHarvest, signals, ...scoreSignals(signals, await getActiveAdjustments()),
  };
  const decision = decideLead({ raw: lead.raw, enrichment: lead.enrichment || {} as EnrichmentOutput, harvest });
  await db.updateLead(lead.id, { signalHarvest: harvest, ...decisionFields(decision) });
  await db.saveLeadSignals(lead.id, lead.runId, mode, harvest);
  emitTrace({
    runId: lead.runId, leadId: lead.id, leadName: lead.raw.name, agent: 'human_gate', status: 'info',
    message: `"${lead.raw.name}": ${detail}${kind === 'view' ? '' : ' Answer them personally, today if you can.'}`, data: { signalType: type, requiresApproval: kind !== 'view' },
  });
}
