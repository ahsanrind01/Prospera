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

// This graph deliberately permits legitimate retry/review paths while
// preventing sales outcomes from bypassing the qualification and contact
// stages. Same-state writes are idempotent and therefore allowed.
const transitions: Record<LeadStatus, readonly LeadStatus[]> = {
  found: ['verification_required', 'enriching', 'enriched', 'nurture', 'rejected', 'failed'],
  verification_required: ['verification_required', 'enriching', 'nurture', 'awaiting_approval', 'rejected', 'failed'],
  enriching: ['enriching', 'enriched', 'verification_required', 'nurture', 'rejected', 'failed'],
  enriched: ['intelligence_gathered', 'verification_required', 'nurture', 'rejected', 'failed'],
  intelligence_gathered: ['scoring', 'verification_required', 'nurture', 'rejected', 'failed'],
  scoring: ['scoring', 'scored', 'verification_required', 'nurture', 'rejected', 'failed'],
  scored: ['arbitrating', 'verification_required', 'nurture', 'rejected', 'failed'],
  arbitrating: ['arbitrating', 'arbitrated', 'verification_required', 'nurture', 'rejected', 'failed'],
  arbitrated: ['drafting', 'awaiting_approval', 'qualified_no_contact', 'verification_required', 'nurture', 'rejected', 'failed'],
  drafting: ['drafting', 'drafted', 'awaiting_approval', 'qualified_no_contact', 'verification_required', 'nurture', 'rejected', 'failed'],
  drafted: ['awaiting_approval', 'verification_required', 'nurture', 'rejected', 'failed'],
  awaiting_approval: ['approved', 'rejected', 'verification_required'],
  qualified_no_contact: ['verification_required', 'awaiting_approval', 'rejected'],
  approved: ['sent', 'rejected'],
  sent: ['contacted', 'replied', 'interested', 'not_interested', 'nurture', 'lost'],
  contacted: ['contacted', 'replied', 'interested', 'not_interested', 'meeting_booked', 'nurture', 'lost'],
  replied: ['replied', 'interested', 'not_interested', 'meeting_booked', 'nurture', 'lost'],
  interested: ['interested', 'not_interested', 'meeting_booked', 'nurture', 'lost'],
  not_interested: ['nurture', 'lost'],
  meeting_booked: ['meeting_booked', 'proposal_sent', 'not_interested', 'nurture', 'lost'],
  proposal_sent: ['proposal_sent', 'won', 'lost', 'nurture'],
  won: ['won'],
  lost: ['lost', 'nurture'],
  nurture: ['nurture', 'awaiting_approval', 'contacted', 'replied', 'interested', 'meeting_booked', 'lost'],
  rejected: ['rejected', 'verification_required'],
  failed: ['failed', 'verification_required', 'enriching'],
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
