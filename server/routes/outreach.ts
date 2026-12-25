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
import { listDueManualFollowUps } from '../services/outreach/followUpScheduler';
import { recordOutcome } from '../services/outreach/outcomes';
import { checkSuppression, markDoNotContact } from '../services/outreach/suppressionAndOutcomeStore';

export const outreachRouter = Router();

outreachRouter.get('/outreach/follow-ups', async (_req: Request, res: Response) => {
  try {
    res.json({ generatedAt: new Date().toISOString(), automatedSending: false, queue: await listDueManualFollowUps() });
  } catch (err: any) {
    res.status(500).json({ error: err?.message || 'Failed to build follow-up queue' });
  }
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

outreachRouter.post('/leads/:id/send', outreachLimiter, async (req: Request, res: Response) => {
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

  if (process.env.PRODUCTION_SENDING_ENABLED === 'true') {
    return res.status(503).json({ error: 'Live sending is not enabled until a channel adapter with delivery/complaint webhooks is configured.', code: 'LIVE_SENDER_NOT_CONFIGURED' });
  }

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

  const recentSince = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString();
  if (await db.hasRecentOutreach(contactKey, recentSince)) {
    return res.status(409).json({ error: 'This contact already has a recent outreach attempt.' });
  }

  // The number tells a second email, after something new happened, from the same click sent twice.
  const idempotencyKey = `send:${lead.id}:${(await db.listOutreachAttemptsForLead(lead.id)).length}`;
  const deliveryExtra = {
    sentAt: new Date().toISOString(),
    deliveryStatus: 'simulated' as const,
    deliveryAttemptKey: idempotencyKey,
  };
  const send = await db.claimAndMarkOutreachSent(idempotencyKey, contactKey, lead.id, channel, deliveryExtra);
  if (!send.claimed) {
    if (send.blocked === 'suppressed') {
      return res.status(403).json({ error: 'Recipient is suppressed at send time.', code: 'contact_suppressed' });
    }
    if (send.blocked === 'cooldown') {
      return res.status(409).json({ error: 'This contact already has a recent outreach attempt.', code: 'contact_cooldown' });
    }
    return res.status(409).json({ error: send.existing ? 'This outreach attempt was already recorded.' : 'Lead send state changed concurrently', code: send.existing ? 'IDEMPOTENCY_CONFLICT' : 'STATE_CONFLICT', attempt: send.existing });
  }
  if (!send.transitioned) return res.status(409).json({ error: 'Lead send state changed concurrently', code: 'STATE_CONFLICT' });
  const updated = send.updated;

  emitTrace({
    runId: lead.runId,
    leadId: lead.id,
    leadName: lead.raw.name,
    agent: 'human_gate',
    status: 'completed',
    message: `📨 DISPATCHED (SIMULATED): Message marked as sent for "${
      lead.raw.name
    }" via ${lead.draft?.channel.toUpperCase()}. (No external message transmitted)`,
    data: { leadId: lead.id, sentAt: updated?.sentAt, simulated: true, deliveryStatus: 'simulated', contactKey },
  });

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
