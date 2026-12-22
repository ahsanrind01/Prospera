import { checkLeadSuppression } from './suppressionAndOutcomeStore';
import { db } from '../../db/database';
import { LeadRecord, OutreachChannel } from '../../../src/types';

export type FollowUpQueueItem = {
  leadId: string;
  runId: string;
  leadName: string;
  channel: OutreachChannel;
  touch: 2 | 3 | 4;
  delayDays: number;
  scheduledAt: string;
  status: 'due' | 'scheduled' | 'blocked';
  reason?: string;
  contact?: string | null;
};

const NON_EMAIL_CHANNELS = new Set<string>(['phone', 'whatsapp', 'instagram', 'facebook', 'linkedin', 'contact_form']);

/** Derives a safe operator queue; this never sends an external message. */
export async function listDueManualFollowUps(now = new Date()): Promise<FollowUpQueueItem[]> {
  const [leads, attempts, replies] = await Promise.all([db.listLeads(), db.listOutreachAttempts(), db.listInboundReplies()]);
  const answered = new Set(replies.map(reply => reply.leadId));
  const attemptsByLead = new Map<string, Array<Record<string, unknown>>>();
  for (const attempt of attempts) {
    const leadId = String(attempt.leadId || '');
    if (!leadId || ['failed', 'simulated'].includes(String(attempt.status))) continue;
    const list = attemptsByLead.get(leadId) || [];
    list.push(attempt);
    attemptsByLead.set(leadId, list);
  }

  const result: FollowUpQueueItem[] = [];
  for (const lead of leads as LeadRecord[]) {
    const channel = lead.draft?.channel as OutreachChannel | undefined;
    if (!channel || !NON_EMAIL_CHANNELS.has(channel)) continue;
    const leadAttempts = (attemptsByLead.get(lead.id) || []).filter(a => a.channel === channel).sort((a, b) => String(a.createdAt || '').localeCompare(String(b.createdAt || '')));
    if (leadAttempts.length === 0 || leadAttempts.length >= 4) continue;
    const nextTouch = Math.min(4, leadAttempts.length + 1) as 2 | 3 | 4;
    const touch = (lead.draft.sequence as any)?.[`touch${nextTouch}`];
    if (!touch?.message) continue;
    const firstAttemptAt = Date.parse(String(leadAttempts[0].createdAt || ''));
    if (!Number.isFinite(firstAttemptAt)) continue;
    const scheduledAt = new Date(firstAttemptAt + Math.max(0, Number(touch.delayDays || 0)) * 86400000);
    const blocked = answered.has(lead.id) || lead.deliveryStatus === 'suppressed' ||
      ['replied', 'interested', 'not_interested', 'nurture', 'rejected', 'meeting_booked', 'proposal_sent', 'won', 'lost'].includes(lead.status)
      || (await checkLeadSuppression(lead, 0)).isSuppressed;
    result.push({
      leadId: lead.id,
      runId: lead.runId,
      leadName: lead.raw.name,
      channel,
      touch: nextTouch,
      delayDays: Math.max(0, Number(touch.delayDays || 0)),
      scheduledAt: scheduledAt.toISOString(),
      status: blocked ? 'blocked' : scheduledAt.getTime() <= now.getTime() ? 'due' : 'scheduled',
      reason: blocked ? 'Paused by reply, outcome or suppression policy' : undefined,
      contact: blocked ? null : lead.raw.phone || lead.raw.socialProfile?.handle || lead.raw.website || null,
    });
  }
  return result.sort((a, b) => Date.parse(a.scheduledAt) - Date.parse(b.scheduledAt));
}
