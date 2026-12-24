import { LeadStatus } from '../../src/types';

export class InvalidLeadTransitionError extends Error {
  readonly code = 'INVALID_LEAD_TRANSITION';
  readonly statusCode = 409;

  constructor(public readonly from: LeadStatus, public readonly to: LeadStatus) {
    super(`Invalid lead status transition: ${from} → ${to}`);
    this.name = 'InvalidLeadTransitionError';
  }
}

const terminalStatuses = new Set<LeadStatus>([
  'rejected',
  'failed',
  'won',
  'lost',
]);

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
  nurture: ['enriching', 'awaiting_approval', 'contacted', 'replied', 'interested', 'meeting_booked', 'lost'],
  rejected: ['verification_required'],
  failed: ['enriching', 'verification_required'],
};

export function canTransitionLead(from: LeadStatus, to: LeadStatus): boolean {
  return from === to || transitions[from]?.includes(to) === true;
}

export function assertLeadTransition(from: LeadStatus, to: LeadStatus): void {
  if (!canTransitionLead(from, to)) throw new InvalidLeadTransitionError(from, to);
}

export function isTerminalLeadStatus(status: LeadStatus): boolean {
  return terminalStatuses.has(status);
}

export function allowedLeadTransitions(from: LeadStatus): readonly LeadStatus[] {
  return transitions[from] || [];
}
