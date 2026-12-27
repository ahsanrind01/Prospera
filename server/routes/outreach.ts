import { Router, Request, Response } from 'express';
import { z } from 'zod';
import { db } from '../db/database';
import { emailRoute } from '../../lib/leadEngine/contactRoutes';
import { canTransitionLead, isSample } from '../../lib/leadEngine/leadStateMachine';
import { permissionNeeded } from '../../lib/leadEngine/permission';
import { normalizeE164Phone } from '../../lib/leadEngine/phone';
import { emitTrace } from '../../orchestrator/telemetryEvents';
import { outreachLimiter } from '../middleware/auth';
import { OutreachChannel, LeadRecord } from '../../src/types';
import { normalizeOutreachContact } from '../services/outreach/contactKey';
import { followUpsToSend, listSentEmails, NotSent, sendLeadEmail, sendTestEmail } from '../services/outreach/emailSending';
import { recordOutcome } from '../services/outreach/outcomes';
import { resultToUndo, undoResult } from '../services/outreach/undoResult';
import { checkSuppression, markDoNotContact } from '../services/outreach/suppressionAndOutcomeStore';

export const outreachRouter = Router();

outreachRouter.get('/outreach/follow-ups', async (_req: Request, res: Response) => {
  try {
    res.json({ generatedAt: new Date().toISOString(), queue: await followUpsToSend() });
  } catch (err: any) {
    res.status(500).json({ error: err?.message || 'Failed to build follow-up queue' });
  }
});

/** Every email with what became of it, and today's limit. */
outreachRouter.get('/outreach/sent-emails', async (_req: Request, res: Response) => {
  res.json(await listSentEmails());
});

const outcomeSchema = z.object({
  status: z.enum(['contacted', 'replied', 'interested', 'not_interested', 'meeting_booked', 'proposal_sent', 'won', 'lost', 'nurture']),
  lostReason: z.string().trim().max(200).optional(),
  notes: z.string().trim().max(5000).optional(),
  revenueAmount: z.coerce.number().finite().min(0).max(1_000_000_000).optional(),
  revenueCurrency: z.string().trim().regex(/^[A-Za-z]{3}$/).transform((value) => value.toUpperCase()).optional(),
  revenueType: z.enum(['one_time', 'recurring', 'unknown']).optional(),
}).strict();

/** Where this lead is reached on a channel, written the way the do-not-contact list and the 30-day pause look it up. */
function contactOf(lead: LeadRecord, channel: string): string | null {
  if (channel === 'email') return emailRoute(lead.raw, lead.enrichment)?.toLowerCase() || null;
  if (channel === 'phone') return normalizeE164Phone(lead.raw.phone, lead.raw.country || lead.raw.address) || null;
  if (channel === 'whatsapp') return normalizeOutreachContact(lead.raw.phone, 'whatsapp');
  if (channel === 'contact_form') return lead.enrichment?.contactDiscovery?.contactForms?.[0] || lead.raw.website || null;
  return lead.raw.socialLinks?.find((link) => link.platform === channel)?.url || lead.raw.socialProfile?.profileUrl || lead.raw.socialProfile?.handle || null;
}

outreachRouter.post('/outreach/consent', outreachLimiter, async (req: Request, res: Response) => {
  const channel = req.body?.channel as OutreachChannel;
  const source = typeof req.body?.source === 'string' ? req.body.source.trim().slice(0, 200) : '';
  const contact = normalizeOutreachContact(req.body?.contact, channel);
  if (!contact || (channel !== 'email' && channel !== 'whatsapp') || !source) {
    return res.status(400).json({ error: 'Valid contact, channel, and consent source are required.' });
  }
  const control = await db.recordOutreachConsent(`${channel}:${contact}`, channel, source);
  res.json({ ok: true, control });
});

outreachRouter.post('/outreach/opt-out', outreachLimiter, async (req: Request, res: Response) => {
  const channel = req.body?.channel as OutreachChannel;
  const contact = normalizeOutreachContact(req.body?.contact, channel);
  if (!contact || (channel !== 'email' && channel !== 'whatsapp')) {
    return res.status(400).json({ error: 'Valid contact and channel are required.' });
  }
  const reason = typeof req.body?.reason === 'string' ? req.body.reason.slice(0, 200) : 'recipient_opt_out';
  await markDoNotContact(channel === 'email' ? { email: contact, reason } : { phone: String(req.body.contact), reason });
  const control = await db.suppressOutreachContact(`${channel}:${contact}`, channel, reason);
  res.json({ ok: true, suppressed: true, control });
});

outreachRouter.post('/leads/:id/manual-outreach', outreachLimiter, async (req: Request, res: Response) => {
  const lead = await db.getLead(req.params.id);
  if (!lead) return res.status(404).json({ error: 'Lead not found' });
  if (isSample(lead)) return res.status(400).json({ error: 'This is a sample lead, so there is nobody to contact.' });
  const allowedChannels = ['email', 'phone', 'whatsapp', 'instagram', 'facebook', 'linkedin', 'contact_form'];
  const channel = String(req.body?.channel || lead.contactStrategy?.recommendedChannel || '');
  if (!allowedChannels.includes(channel)) return res.status(400).json({ error: 'Unsupported manual outreach channel.' });
  const contact = contactOf(lead, channel) || String(req.body?.contact || lead.raw.name).trim().slice(0, 500);
  const outcome = String(req.body?.outcome || 'sent_manually');
  const idempotencyKey = String(req.header('Idempotency-Key') || req.body?.idempotencyKey || `manual:${lead.id}:${channel}:${Date.now()}`);
  const result = await db.recordManualOutreachAttempt(idempotencyKey, `${channel}:${contact}`, lead.id, channel, outcome !== 'no_answer');
  if (!result.claimed) return res.status(409).json({ error: 'This manual outreach action was already recorded.', attempt: result.existing });
  // Without an answer on the phone nobody was contacted yet, so the lead stays on the list.
  if (outcome !== 'no_answer' && lead.status !== 'contacted' && lead.status !== 'sent') await recordOutcome(lead, 'contacted');
  emitTrace({
    runId: lead.runId,
    leadId: lead.id,
    leadName: lead.raw.name,
    agent: 'human_gate',
    status: 'completed',
    message: `Manual ${channel} outreach recorded for "${lead.raw.name}". No external delivery was performed by Prospera.`,
    data: { channel, contact, manual: true, outcome, notes: String(req.body?.notes || '').slice(0, 500) },
  });
  res.json({ ok: true, manual: true, attempt: result.existing, lead: await db.getLead(lead.id) });
});

async function answerSending(res: Response, work: () => Promise<unknown>): Promise<void> {
  try {
    res.json(await work());
  } catch (error) {
    if (!(error instanceof NotSent)) throw error;
    res.status(error.statusCode).json({ error: error.message, code: error.code });
  }
}

const touchSchema = z.object({ touch: z.number().int().min(1).max(4).default(1) }).strict();

/** The app sends the email that the user approved, or a follow-up that is due. One click sends one email. */
outreachRouter.post('/leads/:id/send-email', outreachLimiter, async (req: Request, res: Response) => {
  const parsed = touchSchema.safeParse(req.body || {});
  if (!parsed.success) return res.status(400).json({ error: 'Choose message 1, 2, 3 or 4.', code: 'VALIDATION_ERROR' });
  await answerSending(res, () => sendLeadEmail(req.params.id, parsed.data.touch));
});

outreachRouter.post('/outreach/test-email', outreachLimiter, async (_req: Request, res: Response) => {
  await answerSending(res, async () => ({ message: await sendTestEmail() }));
});

/** The user sent the first message from their own mailbox. */
outreachRouter.post('/leads/:id/mark-sent', outreachLimiter, async (req: Request, res: Response) => {
  const lead = await db.getLead(req.params.id);
  if (!lead) return res.status(404).json({ error: 'Lead not found' });
  if (isSample(lead)) return res.status(400).json({ error: 'This is a sample lead, so there is nobody to write to.' });
  if (lead.status !== 'approved') return res.status(400).json({ error: 'Read and approve the message first.' });

  const channel = lead.draft?.channel;
  const contact = channel === 'email' || channel === 'whatsapp' ? contactOf(lead, channel) : null;
  if (!channel || !contact) return res.status(409).json({ error: 'No valid destination exists for the drafted channel.' });

  const contactKey = `${channel}:${contact}`;
  const control = await db.getOutreachControl(contactKey);
  const refusal = await checkSuppression({ leadId: lead.id, phone: lead.raw.phone, email: channel === 'email' ? contact : null, website: lead.raw.website });
  if (control?.suppressed || refusal.doNotContact) {
    return res.status(403).json({ error: 'This business is on the do-not-contact list.', code: 'contact_suppressed' });
  }
  const needed = permissionNeeded(lead.raw, lead.enrichment, channel);
  if (needed && control?.consentStatus !== 'opted_in') {
    return res.status(403).json({ error: `${needed} Record their permission first.`, code: 'consent_required' });
  }

  // The number tells a second email, after something new happened, from the same click sent twice.
  const idempotencyKey = `send:${lead.id}:${(await db.listOutreachAttemptsForLead(lead.id)).length}`;
  const deliveryExtra = {
    sentAt: new Date().toISOString(),
    deliveryStatus: 'simulated' as const,
    deliveryAttemptKey: idempotencyKey,
  };
  const marked = await db.claimAndMarkOutreachSent(idempotencyKey, contactKey, lead.id, channel, deliveryExtra);
  if (marked.blocked === 'suppressed') return res.status(403).json({ error: 'This business is on the do-not-contact list.', code: 'contact_suppressed' });
  if (marked.blocked === 'cooldown') return res.status(409).json({ error: 'This business was already contacted in the last 30 days.', code: 'contact_cooldown' });
  if (!marked.claimed || !marked.transitioned) {
    return res.status(409).json({ error: marked.existing ? 'This message was already marked as sent.' : 'This lead changed a moment ago. Open it again.', code: marked.existing ? 'IDEMPOTENCY_CONFLICT' : 'STATE_CONFLICT' });
  }

  emitTrace({
    runId: lead.runId, leadId: lead.id, leadName: lead.raw.name, agent: 'human_gate', status: 'completed',
    message: `You sent the first message to "${lead.raw.name}" yourself.`,
    data: { sentAt: marked.updated?.sentAt, byHand: true, contactKey },
  });
  res.json(marked.updated);
});

/** Was the last result a mistake? This says what it was and what taking it back does. */
outreachRouter.get('/leads/:id/undo-result', async (req: Request, res: Response) => {
  const lead = await db.getLead(req.params.id);
  if (!lead) return res.status(404).json({ error: 'Lead not found' });
  res.json({ undo: await resultToUndo(lead) });
});

outreachRouter.post('/leads/:id/undo-result', async (req: Request, res: Response) => {
  const lead = await db.getLead(req.params.id);
  if (!lead) return res.status(404).json({ error: 'Lead not found' });
  const updated = await undoResult(lead, String(req.body?.status || ''));
  if (!updated) return res.status(409).json({ error: (await resultToUndo(lead))?.blocked || 'This lead changed a moment ago. Open it again.', code: 'STATE_CONFLICT' });
  res.json(updated);
});

outreachRouter.post('/leads/:id/outcome', async (req: Request, res: Response) => {
  const lead = await db.getLead(req.params.id);
  if (!lead) return res.status(404).json({ error: 'Lead not found' });

  const parsedOutcome = outcomeSchema.safeParse(req.body);
  if (!parsedOutcome.success) return res.status(400).json({ error: 'Invalid outcome request', code: 'VALIDATION_ERROR', fields: parsedOutcome.error.flatten().fieldErrors });
  const { status, lostReason, notes, revenueAmount, revenueCurrency, revenueType } = parsedOutcome.data;
  if ((revenueAmount !== undefined || revenueCurrency !== undefined || revenueType !== undefined) && status !== 'won') {
    return res.status(400).json({ error: 'Revenue fields may only be recorded when the outcome status is won.', code: 'REVENUE_STATUS_REQUIRED' });
  }
  if (status === 'won' && revenueAmount !== undefined && revenueAmount > 0 && !revenueCurrency) {
    return res.status(400).json({ error: 'revenueCurrency is required when recording positive won revenue.', code: 'REVENUE_CURRENCY_REQUIRED' });
  }
  if (!canTransitionLead(lead.status, status)) {
    return res.status(409).json({
      error: `Invalid lead status transition: ${lead.status} → ${status}`,
      code: 'INVALID_LEAD_TRANSITION',
      currentStatus: lead.status,
      requestedStatus: status,
    });
  }

  const updated = await recordOutcome(lead, status, { lostReason, notes, revenueAmount, revenueCurrency, revenueType });
  if (!updated) return res.status(409).json({ error: 'Lead state changed concurrently; retry with the latest status', code: 'STATE_CONFLICT' });
  res.json(updated);
});
