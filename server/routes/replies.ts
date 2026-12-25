import { Router, Request, Response } from 'express';
import { z } from 'zod';
import { processInboundReply } from '../../agents/replyClassifier';
import { canTransitionLead, wasContacted } from '../../lib/leadEngine/leadStateMachine';
import { replaceDeadAddress, withBusiness } from '../../orchestrator/leadProcessor';
import type { ReplyCategory } from '../../src/types';
import { db } from '../db/database';
import { neverContactAgain, recordOutcome } from '../services/outreach/outcomes';

export const repliesRouter = Router();

const CATEGORIES = [
  'interested', 'question', 'referral', 'not_now', 'wrong_person', 'not_interested', 'unsubscribe', 'hostile', 'auto_reply', 'bounce_notification',
] as const satisfies readonly ReplyCategory[];
const answerSchema = z.object({
  leadId: z.string().min(1).max(200),
  category: z.enum(CATEGORIES),
  messageText: z.string().trim().max(5000).optional(),
}).strict();

/** The last message that reached somebody, for each lead. */
async function lastContacts(): Promise<Map<string, { channel: string; contact: string; at: string }>> {
  const last = new Map<string, { channel: string; contact: string; at: string }>();
  for (const attempt of await db.listOutreachAttempts()) {
    const [leadId, at] = [String(attempt.leadId), String(attempt.createdAt)];
    if (attempt.status === 'failed' || at <= (last.get(leadId)?.at || '')) continue;
    const channel = String(attempt.channel);
    last.set(leadId, { channel, contact: String(attempt.contactKey).slice(channel.length + 1), at });
  }
  return last;
}

/** The businesses that can have answered, newest contact first. */
repliesRouter.get('/leads', async (_req: Request, res: Response): Promise<void> => {
  const [leads, contacts] = await Promise.all([db.listLeads(), lastContacts()]);
  res.json({
    leads: leads
      .filter((lead) => contacts.has(lead.id) && wasContacted(lead) && !['not_interested', 'rejected', 'won', 'lost'].includes(lead.status))
      .map((lead) => ({ leadId: lead.id, name: lead.raw.name, city: lead.raw.city, status: lead.status, ...contacts.get(lead.id)! }))
      .sort((a, b) => b.at.localeCompare(a.at)),
  });
});

/** The user writes down an answer. The app has no mailbox, so emails are answered and read outside of it. */
repliesRouter.post('/', async (req: Request, res: Response): Promise<void> => {
  const parsed = answerSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Choose the business and what they said.', code: 'VALIDATION_ERROR', fields: parsed.error.flatten().fieldErrors });
    return;
  }
  const { leadId, category, messageText = '' } = parsed.data;
  const lead = await db.getLead(leadId);
  if (!lead) {
    res.status(404).json({ error: 'Lead not found' });
    return;
  }
  const last = (await lastContacts()).get(lead.id);
  if (!last) {
    res.status(409).json({ error: 'You have not contacted this business yet.' });
    return;
  }
  if (category === 'bounce_notification') {
    if (last.channel !== 'email' || !canTransitionLead(lead.status, 'nurture')) {
      res.status(409).json({ error: 'The last message to this business was not an email that can come back.' });
      return;
    }
    if (!await withBusiness(lead.raw, () => replaceDeadAddress(lead, last.contact))) {
      res.status(409).json({ error: 'This business is being checked right now. Try again in a minute.' });
      return;
    }
  }
  const reply = await processInboundReply({ leadId: lead.id, runId: lead.runId, messageText, channel: last.channel, senderContact: last.contact, category });
  res.status(201).json({ reply, lead: await db.getLead(lead.id) });
});

/** The answers that wait for the user, the most urgent first. */
repliesRouter.get('/queue', async (_req: Request, res: Response): Promise<void> => {
  const replies = await db.listInboundReplies({ status: 'pending', requiresHumanReview: true });
  const queue = await Promise.all(replies.map(async (reply) => ({ ...reply, leadName: reply.leadId ? (await db.getLead(reply.leadId))?.raw.name || null : null })));
  res.json({ count: queue.length, queue });
});

/** The user answered. Two of the choices also say where the lead stands now. */
repliesRouter.post('/:id/resolve', async (req: Request, res: Response): Promise<void> => {
  const { handledBy, actionTaken, notes } = req.body || {};
  if (!handledBy || !actionTaken) {
    res.status(400).json({ error: 'handledBy and actionTaken are required' });
    return;
  }
  const reply = await db.getInboundReply(req.params.id);
  if (!reply) {
    res.status(404).json({ error: 'Reply not found' });
    return;
  }
  const lead = reply.leadId ? await db.getLead(reply.leadId) : null;
  if (lead && actionTaken === 'suppressed_lead') await neverContactAgain(lead, 'You decided not to contact them again');
  if (lead && actionTaken === 'booked_meeting') await recordOutcome(lead, 'meeting_booked');
  res.json({ reply: await db.resolveInboundReply(reply.id, { handledBy: String(handledBy), actionTaken: String(actionTaken), notes: notes ? String(notes) : undefined }) });
});
