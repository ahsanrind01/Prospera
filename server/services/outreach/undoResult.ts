import { wasContactedAt } from '../../../lib/leadEngine/leadStateMachine';
import { emitTrace } from '../../../orchestrator/telemetryEvents';
import { statusLabel } from '../../../src/lib/labels';
import type { LeadRecord, OutreachAttempt, ResultUndo, SalesOutcome } from '../../../src/types';
import { db } from '../../db/database';
import { FROM_THEM, MARKED_AS_SPAM, UNSUBSCRIBED } from './outcomes';
import { blockKeysOf, forgetBlocks } from './suppressionAndOutcomeStore';

/** What the user records by hand. Everything else was worked out by the app or came from the business. */
const BY_THE_USER = ['sales_outcome', 'outreach_send'];
/** An answer is saved together with the step that it causes. */
const SAME_MOMENT_MS = 60_000;

const wentOut = (attempt: OutreachAttempt) => attempt.status !== 'failed';
const sentByApp = (attempt: OutreachAttempt) => Boolean(attempt.providerMessageId) || attempt.status === 'sending';

async function lastResult(lead: LeadRecord) {
  const [steps, attempts, block] = await Promise.all([
    db.listStepsOfLead(lead.id), db.listOutreachAttemptsForLead(lead.id), db.getOutreachControl(`id:${lead.id.toLowerCase()}`),
  ]);
  const last = steps.at(-1);
  const known = last?.toStatus === lead.status ? last : null;
  if (known ? ![...BY_THE_USER, FROM_THEM].includes(known.source) : !wasContactedAt(lead.status)) return null;

  // Older versions kept no steps, so the lead goes to where the user decides again.
  const back = known ? known.fromStatus : attempts.some((attempt) => wentOut(attempt) && sentByApp(attempt)) ? 'sent' : lead.draft ? 'awaiting_approval' : 'nurture';
  if (back === lead.status) return null;
  const earlier = known ? steps.slice(0, -1) : [];
  const forgetsContact = wasContactedAt(lead.status) && !wasContactedAt(back) && !earlier.some((step) => wasContactedAt(step.toStatus));
  const reason: string | null = lead.status === 'not_interested' && block?.suppressed ? block.suppressionReason : null;
  const blocked = known?.source === FROM_THEM || reason === UNSUBSCRIBED || reason === MARKED_AS_SPAM
    ? `${reason || 'This came from the business itself'}. That was not you, so it stays.`
    : forgetsContact && attempts.some((attempt) => wentOut(attempt) && sentByApp(attempt)) ? 'The app sent this email, so it cannot be taken back.' : null;
  const undo: ResultUndo = { status: lead.status, back, at: known?.changedAt || lead.salesOutcome?.updatedAt || null, reason, blocked, forgetsContact };
  return { undo, known, earlier, attempts, steps };
}

/** The last thing that the user recorded about this lead, and what happens when it was a mistake. Null when there is nothing to take back. */
export async function resultToUndo(lead: LeadRecord): Promise<ResultUndo | null> {
  return (await lastResult(lead))?.undo || null;
}

/** Takes one recorded step back, with everything that it caused. Returns null when the lead has moved on or the step has to stay. */
export async function undoResult(lead: LeadRecord, status: string): Promise<LeadRecord | null> {
  const found = await lastResult(lead);
  if (!found || found.undo.blocked || lead.status !== status) return null;
  const { undo: { back, reason, forgetsContact }, known, earlier, attempts, steps } = found;

  const before = [...earlier].reverse().find((step) => step.metadata?.salesOutcome)?.metadata?.salesOutcome as SalesOutcome | undefined;
  const replies = known ? (await db.listInboundReplies()).filter((reply) => reply.leadId === lead.id && Math.abs(Date.parse(reply.createdAt) - Date.parse(known.changedAt)) < SAME_MOMENT_MS) : [];
  const emails = attempts.filter((attempt) => attempt.channel === 'email').map((attempt) => attempt.contactKey.slice('email:'.length));
  const blockKeys = reason ? await blockKeysOf(lead, emails) : [];

  const updated = await db.undoLeadStep(lead.id, lead.status, back, {
    changes: { salesOutcome: before || null, ...(forgetsContact ? { sentAt: null, deliveryStatus: 'not_sent', deliveryAttemptKey: null } : {}) } as Partial<LeadRecord>,
    stepIds: known ? [known.id] : steps.filter((step) => wasContactedAt(step.toStatus)).map((step) => step.id),
    attemptKeys: forgetsContact ? attempts.filter(wentOut).map((attempt) => attempt.idempotencyKey) : [],
    replyIds: replies.map((reply) => reply.id),
    blockKeys, blockReason: reason,
  });
  if (!updated) return null;
  forgetBlocks(blockKeys, reason);
  emitTrace({
    runId: lead.runId, leadId: lead.id, leadName: lead.raw.name, agent: 'human_gate', status: 'completed',
    message: `You took back "${statusLabel(status)}" for "${lead.raw.name}". It is "${statusLabel(back)}" again.`, data: { from: status, to: back },
  });
  return updated;
}
