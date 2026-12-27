import { canTransitionLead } from '../../../lib/leadEngine/leadStateMachine';
import { emitTrace } from '../../../orchestrator/telemetryEvents';
import type { LeadRecord, SalesOutcome } from '../../../src/types';
import { db } from '../../db/database';
import { suppressLead } from './suppressionAndOutcomeStore';

/** The reason on the do-not-contact list when somebody pressed the unsubscribe link. The list of sent emails looks for it. */
export const UNSUBSCRIBED = 'They unsubscribed from your emails';

/** The reason when their mail program reported the email as spam. */
export const MARKED_AS_SPAM = 'They marked your email as spam';
/** The source of a step that the business took itself. The user cannot take it back. */
export const FROM_THEM = 'from_the_business';

export type OutcomeDetails = Partial<Pick<SalesOutcome, 'lostReason' | 'notes' | 'revenueAmount' | 'revenueCurrency' | 'revenueType'>> & {
  /** Why nobody may write to this business again. */
  reason?: string;
  /** The business did it itself, for example with a message that the app received. */
  fromThem?: boolean;
};

/**
 * Writes down what happened after the contact. The lead window, the recorded
 * answers and the chats all come through here, so the board, the follow-ups
 * and the reports see the same thing. Returns null when the lead cannot take
 * this step from where it stands.
 */
export async function recordOutcome(lead: LeadRecord, status: SalesOutcome['status'], details: OutcomeDetails = {}): Promise<LeadRecord | null> {
  if (!canTransitionLead(lead.status, status)) return null;
  const now = new Date().toISOString();
  const before = lead.salesOutcome;
  const salesOutcome: SalesOutcome = {
    status,
    lostReason: details.lostReason || before?.lostReason || null,
    notes: details.notes ?? before?.notes ?? null,
    contactedAt: status === 'contacted' ? now : before?.contactedAt || lead.sentAt || null,
    repliedAt: before?.repliedAt || (['replied', 'interested', 'meeting_booked'].includes(status) ? now : null),
    meetingAt: status === 'meeting_booked' ? now : before?.meetingAt || null,
    proposalAt: status === 'proposal_sent' ? now : before?.proposalAt || null,
    closedAt: status === 'won' || status === 'lost' ? now : before?.closedAt || null,
    revenueAmount: details.revenueAmount ?? before?.revenueAmount ?? null,
    revenueCurrency: details.revenueCurrency ?? before?.revenueCurrency ?? null,
    revenueType: details.revenueType ?? before?.revenueType ?? null,
    updatedAt: now,
  };
  // The emails promise it: who says no is never contacted again. When that cannot be saved, the lead stays where it is and the user hears it.
  if (status === 'not_interested') await suppressLead(lead, details.reason || 'They are not interested');
  const { transitioned, updated } = await db.transitionLeadStatus(lead.id, lead.status, status, { salesOutcome }, details.fromThem ? FROM_THEM : 'sales_outcome');
  if (!transitioned) return null;
  emitTrace({
    runId: lead.runId, leadId: lead.id, leadName: lead.raw.name, agent: 'human_gate', status: 'completed',
    message: `"${lead.raw.name}" is now "${status.replace(/_/g, ' ')}".${details.lostReason ? ` Reason: ${details.lostReason}.` : ''}${details.notes ? ` Notes: ${details.notes}` : ''}`,
    data: { status, outcome: salesOutcome },
  });
  return updated;
}

/** They asked us to stop, or the user decided it. Blocks every way to reach them, wherever the lead stands now. */
export async function neverContactAgain(lead: LeadRecord, reason: string, fromThem = false): Promise<void> {
  if (await recordOutcome(lead, 'not_interested', { reason, fromThem })) return;
  await suppressLead(lead, reason);
  if (canTransitionLead(lead.status, 'rejected')) await db.transitionLeadStatus(lead.id, lead.status, 'rejected', { errorMessage: reason }, 'do_not_contact');
}
