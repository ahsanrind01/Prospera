import { logger } from '../../../lib/core/logger';
import { replaceDeadAddress, withBusiness } from '../../../orchestrator/leadProcessor';
import { emitTrace } from '../../../orchestrator/telemetryEvents';
import type { LeadRecord, OutreachAttempt } from '../../../src/types';
import { db } from '../../db/database';
import { recordAccepted } from './emailSending';
import { neverContactAgain } from './outcomes';
import { type Feedback, findInSendingLog, readFeedback, readSendingLog, readUnsubscribed, sendcorexKey } from './sendcorex';
import { checkSuppression, markDoNotContact } from './suppressionAndOutcomeStore';

/**
 * What became of the emails that the app sent: who said no, which address is
 * dead, which email was refused. Every look reads the last 30 days again, so
 * nothing is lost while the app is switched off, and reading twice changes
 * nothing.
 */
const DAY = 86_400_000;
const LOOK_BACK_DAYS = 30;
const OLD_AFTER_MS = 60 * 60_000;
/** An email that is not in the log after a day never went out. Before that it may still wait for its next try. */
const NOT_OUT_AFTER_MS = DAY;
/** Whoever is in a talk with the user may be tired of the emails, but the talk goes on. */
const TALKING = ['replied', 'interested', 'meeting_booked', 'proposal_sent', 'won'];
let readAt = 0;

export const forgetReportsForTesting = () => { readAt = 0; };

const addressOf = (attempt: OutreachAttempt) => attempt.contactKey.slice('email:'.length);
const say = (lead: LeadRecord, message: string) => emitTrace({ runId: lead.runId, leadId: lead.id, leadName: lead.raw.name, agent: 'human_gate', status: 'info', message });

async function sentEmails(): Promise<OutreachAttempt[]> {
  const since = new Date(Date.now() - LOOK_BACK_DAYS * DAY).toISOString();
  return (await db.listOutreachAttempts()).filter((attempt) => (attempt.providerMessageId || attempt.status === 'sending') && attempt.createdAt >= since);
}

async function stopWriting(leadId: string, email: string, reason: string): Promise<void> {
  if ((await checkSuppression({ email })).doNotContact) return;
  const lead = await db.getLead(leadId);
  if (!lead || TALKING.includes(lead.status)) await markDoNotContact({ email, reason });
  else await neverContactAgain(lead, reason);
  if (lead) say(lead, `"${lead.raw.name}" gets no more emails: ${reason.toLowerCase()}.`);
}

const NOT_READ: Partial<Record<Feedback['kind'], string>> = {
  bounce_soft: 'could not be delivered, for example because the mailbox is full. You can send it again',
  blocked: 'was refused by their mail server. Send it from your own mailbox',
  dropped: 'was stopped by SendCorex and never went out. Look into its dashboard for the reason',
};

async function apply(attempt: OutreachAttempt, { kind, at, reason }: Feedback): Promise<void> {
  const email = addressOf(attempt);
  // First what follows from it, then the note that it is done. When the app stops in between, the next look does it again.
  if (kind === 'complaint') await stopWriting(attempt.leadId, email, 'They marked your email as spam');
  await db.updateOutreachAttempt(attempt.idempotencyKey, { report: kind, reportedAt: at, ...(kind === 'complaint' ? {} : { status: 'failed' }) });
  if (!NOT_READ[kind]) return;
  const lead = await db.getLead(attempt.leadId);
  if (!lead) return;
  say(lead, `The email to ${email} ${NOT_READ[kind]}.${reason ? ` Their answer: ${reason}` : ''}`);
  // Nobody read the first email, so the lead waits for the user again.
  if (attempt.touch === 1 && lead.status === 'sent' && lead.deliveryAttemptKey === attempt.idempotencyKey) {
    await db.transitionLeadStatus(lead.id, 'sent', 'nurture', { sentAt: null, approvedAt: null, deliveryStatus: 'failed' }, 'delivery_report');
    await db.transitionLeadStatus(lead.id, 'nurture', 'awaiting_approval', {}, 'delivery_report');
  }
}

async function readReports(): Promise<void> {
  const emails = await sentEmails();
  const oldest = emails.map((attempt) => attempt.createdAt).sort()[0] || new Date(Date.now() - DAY).toISOString();
  const [feedback, unsubscribed] = await Promise.all([readFeedback(oldest), readUnsubscribed()]);
  for (const attempt of emails) {
    const report = feedback.get(attempt.providerMessageId || '');
    if (report && report.kind !== attempt.report) await apply(attempt, report);
    if (unsubscribed.includes(addressOf(attempt))) await stopWriting(attempt.leadId, addressOf(attempt), 'They unsubscribed from your emails');
  }
  readAt = Date.now();
}

/** Throws when SendCorex does not answer. Then nothing may go out, because nobody knows who said no. */
export async function readReportsWhenOld(): Promise<void> {
  if (Date.now() - readAt > OLD_AFTER_MS) await readReports();
}

/** An address that does not exist: the lead gets an email to another one, or words for a call. */
async function replaceDeadAddresses(emails: OutreachAttempt[]): Promise<void> {
  for (const attempt of emails.filter((item) => item.report === 'bounce_hard')) {
    const lead = await db.getLead(attempt.leadId);
    const email = addressOf(attempt);
    if (!lead || !['sent', 'contacted'].includes(lead.status) || lead.raw.bouncedEmails?.includes(email)) continue;
    // When a check has the business right now, the next look comes back to it.
    await withBusiness(lead.raw, () => replaceDeadAddress(lead, email));
  }
}

/** Emails without a clear answer from SendCorex, and leads whose step was lost when the app stopped. */
async function settleOpenEmails(emails: OutreachAttempt[]): Promise<void> {
  for (const attempt of emails) {
    const age = Date.now() - Date.parse(attempt.createdAt);
    if (attempt.status === 'sending' && age > 10 * 60_000) {
      const entry = await findInSendingLog(addressOf(attempt), attempt.createdAt);
      if (entry && !entry.test) await recordAccepted(attempt, entry.id, entry.messageId);
      else if (entry || age > NOT_OUT_AFTER_MS) await db.releaseEmail(attempt.idempotencyKey);
    } else if (attempt.status !== 'failed' && attempt.providerMessageId && attempt.touch === 1 && age > 60_000) {
      const lead = await db.getLead(attempt.leadId);
      if (lead?.status === 'approved' && attempt.createdAt > (lead.approvedAt || '')) await recordAccepted(attempt, attempt.providerMessageId, attempt.messageId || null);
    }
  }
}

async function markDelivered(emails: OutreachAttempt[]): Promise<void> {
  const waiting = emails.filter((attempt) => attempt.status === 'accepted');
  for (let start = 0; start < waiting.length; start += 50) {
    const batch = waiting.slice(start, start + 50);
    for (const entry of await readSendingLog(batch.map((attempt) => attempt.providerMessageId!))) {
      const attempt = batch.find((item) => item.providerMessageId === entry.id);
      if (attempt && entry.status === 'delivered') await db.updateOutreachAttempt(attempt.idempotencyKey, { status: 'delivered', ...(entry.messageId ? { messageId: entry.messageId } : {}) });
    }
  }
}

let busy = false;

/** Runs every 15 minutes. Without emails from the app there is nothing to ask. */
export async function followSentEmails(): Promise<void> {
  if (busy || !sendcorexKey() || !(await sentEmails()).length) return;
  busy = true;
  // One part that fails does not keep the others from their work.
  const parts: Array<() => Promise<void>> = [
    async () => settleOpenEmails(await sentEmails()), readReports, async () => replaceDeadAddresses(await sentEmails()), async () => markDelivered(await sentEmails()),
  ];
  try {
    for (const part of parts) {
      await part().catch((error: any) => logger.warn({ err: error?.message }, '[SendCorex] What became of the emails could not be read completely'));
    }
  } finally {
    busy = false;
  }
}
