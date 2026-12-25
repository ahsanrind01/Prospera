import { emailRoute } from '../../../lib/leadEngine/contactRoutes';
import type { OutreachChannel, OutreachTouch } from '../../../src/types';
import { db } from '../../db/database';
import { checkSuppression } from './suppressionAndOutcomeStore';

export type FollowUpQueueItem = {
  leadId: string;
  runId: string;
  leadName: string;
  channel: OutreachChannel;
  touch: 2 | 3 | 4;
  delayDays: number;
  scheduledAt: string;
  status: 'due' | 'scheduled';
  subject: string | null;
  message: string;
  contact: string | null;
};

const DAY = 86_400_000;
/** Two messages never go out closer together than this, also when the first ones were late. */
const SHORTEST_PAUSE_DAYS = 2;
/** Someone who is out of the office reads nothing before this. */
const AWAY_PAUSE_DAYS = 7;
const TOUCHES = [1, 2, 3, 4] as const;

/**
 * The next message for every lead that got the first one and did not answer.
 * It only lists them: each one goes out when the user says so. An answer,
 * whatever it says, ends the follow-ups.
 */
export async function listDueManualFollowUps(now = new Date()): Promise<FollowUpQueueItem[]> {
  const [leads, attempts, replies] = await Promise.all([db.listLeads(), db.listOutreachAttempts(), db.listInboundReplies()]);
  const queue: FollowUpQueueItem[] = [];
  for (const lead of leads) {
    if (!lead.draft || !['sent', 'contacted'].includes(lead.status)) continue;
    const { channel, sequence } = lead.draft;
    const sent = attempts
      // "sending" is not sent yet: the app waits for a clear answer.
      .filter((attempt) => attempt.leadId === lead.id && attempt.channel === channel && !['failed', 'sending'].includes(attempt.status))
      // Messages from an earlier round do not count: these texts are new.
      .filter((attempt) => Date.parse(attempt.createdAt) >= (Date.parse(lead.sentAt || '') || 0))
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
    const sentAt = sent.map((attempt) => Date.parse(attempt.createdAt));
    // A sequence can skip a number: a third message is only written when there is something new to say.
    const written = TOUCHES.filter((touch) => sequence?.[`touch${touch}`]?.message);
    const touch = written[sentAt.length];
    if (!sentAt.length || !touch || touch === 1) continue;
    const next = sequence[`touch${touch}`] as OutreachTouch;
    // A follow-up belongs to the first email, so it goes where that one went.
    const contact = channel === 'email' ? sent[0].contactKey.slice('email:'.length) || emailRoute(lead.raw, lead.enrichment) : lead.raw.phone || null;
    if ((await checkSuppression({ leadId: lead.id, email: channel === 'email' ? contact : null, phone: lead.raw.phone, website: lead.raw.website })).doNotContact) continue;
    const away = replies.filter((reply) => reply.leadId === lead.id && reply.category === 'auto_reply').map((reply) => Date.parse(reply.createdAt) + AWAY_PAUSE_DAYS * DAY);
    const dueAt = Math.max(sentAt[0] + Number(next.delayDays || 0) * DAY, sentAt[sentAt.length - 1] + SHORTEST_PAUSE_DAYS * DAY, ...away);
    queue.push({
      leadId: lead.id, runId: lead.runId, leadName: lead.raw.name, channel, touch, delayDays: Number(next.delayDays || 0),
      scheduledAt: new Date(dueAt).toISOString(), status: dueAt <= now.getTime() ? 'due' : 'scheduled',
      subject: next.subject, message: next.message, contact,
    });
  }
  return queue.sort((a, b) => a.scheduledAt.localeCompare(b.scheduledAt));
}
