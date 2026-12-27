import type { LeadRecord, LeadStatus } from '../../src/types';

export class InvalidLeadTransitionError extends Error {
  readonly code = 'INVALID_LEAD_TRANSITION';
  readonly statusCode = 409;

  constructor(public readonly from: LeadStatus, public readonly to: LeadStatus) {
    super(`Invalid lead status transition: ${from} → ${to}`);
    this.name = 'InvalidLeadTransitionError';
  }
}

/** Where a lead can go after any step of the work on it. */
const outcomes = ['awaiting_approval', 'qualified_no_contact', 'verification_required', 'nurture', 'rejected', 'failed'] as const satisfies readonly LeadStatus[];
/** The steps in order. A lead whose work was cut off starts again at the first one: what it needs is cached. */
const unfinished = ['enriching', ...outcomes] as const satisfies readonly LeadStatus[];

// This graph deliberately permits legitimate retry/review paths while
// preventing sales outcomes from bypassing the qualification and contact
// stages. Same-state writes are idempotent and therefore allowed.
const transitions: Record<LeadStatus, readonly LeadStatus[]> = {
  found: ['enriching', 'verification_required', 'nurture', 'rejected', 'failed'],
  enriching: ['enriched', ...unfinished],
  enriched: ['scored', ...unfinished],
  scored: ['drafting', ...unfinished],
  drafting: unfinished,
  // Steps of older versions. Leads saved in one of them can only start again.
  intelligence_gathered: unfinished,
  scoring: unfinished,
  arbitrating: unfinished,
  arbitrated: unfinished,
  drafted: unfinished,
  verification_required: ['enriching', 'awaiting_approval', 'nurture', 'rejected', 'failed'],
  awaiting_approval: ['approved', 'enriching', 'rejected', 'verification_required'],
  qualified_no_contact: ['enriching', 'verification_required', 'awaiting_approval', 'contacted', 'rejected'],
  approved: ['sent', 'enriching', 'rejected'],
  sent: ['contacted', 'replied', 'interested', 'not_interested', 'nurture', 'lost'],
  contacted: ['replied', 'interested', 'not_interested', 'meeting_booked', 'nurture', 'lost'],
  replied: ['interested', 'not_interested', 'meeting_booked', 'nurture', 'lost'],
  interested: ['not_interested', 'meeting_booked', 'nurture', 'lost'],
  not_interested: ['nurture', 'lost'],
  meeting_booked: ['proposal_sent', 'not_interested', 'nurture', 'lost'],
  proposal_sent: ['won', 'lost', 'nurture'],
  won: [],
  lost: ['nurture'],
  nurture: ['enriching', 'awaiting_approval', 'contacted', 'replied', 'interested', 'not_interested', 'meeting_booked', 'lost'],
  rejected: ['verification_required'],
  failed: ['enriching', 'verification_required'],
};

export function canTransitionLead(from: LeadStatus, to: LeadStatus): boolean {
  return from === to || transitions[from]?.includes(to) === true;
}

const CONTACTED: readonly LeadStatus[] = ['sent', 'contacted', 'replied', 'interested', 'not_interested', 'meeting_booked', 'proposal_sent', 'won', 'lost'];
const ANSWERED_WELL: readonly LeadStatus[] = ['replied', 'interested', 'meeting_booked', 'proposal_sent', 'won'];

/** An invented business that shows how the app looks. No report counts it. */
export const isSample = (lead: Pick<LeadRecord, 'isSynthetic' | 'raw'>): boolean => Boolean(lead.isSynthetic || lead.raw?.isSynthetic);

/** A lead only stands in one of these stages after the first contact. */
export const wasContactedAt = (status: string): boolean => (CONTACTED as readonly string[]).includes(status);

/** The business got a message or a call from us. Every report counts it the same way. */
export function wasContacted(lead: Pick<LeadRecord, 'status' | 'sentAt' | 'salesOutcome'>): boolean {
  return CONTACTED.includes(lead.status) || Boolean(lead.sentAt || lead.salesOutcome?.contactedAt);
}

/** It answered, and the answer was not a no. It stays true when the business was lost later. */
export function answeredWell(lead: Pick<LeadRecord, 'status' | 'salesOutcome'>): boolean {
  const { repliedAt, meetingAt, proposalAt } = lead.salesOutcome || {};
  return ANSWERED_WELL.includes(lead.status) || Boolean(repliedAt || meetingAt || proposalAt);
}

/** Any answer from a person, also a no. */
export function answered(lead: Pick<LeadRecord, 'status' | 'salesOutcome'>): boolean {
  return answeredWell(lead) || lead.status === 'not_interested';
}

export function assertLeadTransition(from: LeadStatus, to: LeadStatus): void {
  if (!canTransitionLead(from, to)) throw new InvalidLeadTransitionError(from, to);
}
