import { EligibilityDecision, RawLeadData } from '../../../src/types';

export interface PursuitPolicyResult {
  allowed: boolean;
  decision: EligibilityDecision;
  reason: string;
}

/**
 * Single downstream interpretation of eligibility. Classification remains in
 * Finder/eligibility.ts; this function only translates the result into workflow.
 */
export function canPursueLead(lead: RawLeadData): PursuitPolicyResult {
  const status = String(lead.businessStatus || lead.operatingStatus || '').toUpperCase();

  if (
    lead.commercialEligibility === 'excluded' ||
    ['government_entity', 'public_institution', 'directory'].includes(lead.entityType || '')
  ) {
    return { allowed: false, decision: 'suppress', reason: 'Entity or commercial eligibility is excluded.' };
  }
  if (status === 'CLOSED_TEMPORARILY' || status === 'CLOSED' || lead.operatingStatus === 'temporarily_closed') {
    return { allowed: false, decision: 'wait', reason: 'Business is temporarily closed and should be rechecked.' };
  }
  if (status === 'CLOSED_PERMANENTLY' || lead.operatingStatus === 'permanently_closed') {
    const observedAt = (lead.sourceObservations || []).find((observation) => Boolean(observation.observedAt))?.observedAt;
    const timestamp = observedAt ? Date.parse(observedAt) : NaN;
    const fresh = Number.isFinite(timestamp) && timestamp <= Date.now() && Date.now() - timestamp <= 30 * 24 * 60 * 60 * 1000;
    return fresh
      ? { allowed: false, decision: 'suppress', reason: 'Business is marked permanently closed by fresh evidence.' }
      : { allowed: false, decision: 'review', reason: 'Permanent-closure evidence is stale or lacks a timestamp; recheck required.' };
  }
  if (lead.procurementModel === 'centralized' || lead.procurementModel === 'formal_tender') {
    if (!lead.decisionMakerResearch || (lead.decisionMakerResearch.confidence ?? 0) < 65) {
      return { allowed: false, decision: 'review', reason: 'Centralized/formal procurement requires local decision-maker evidence.' };
    }
  }
  if (lead.commercialEligibility !== 'eligible') {
    return { allowed: false, decision: 'review', reason: 'Eligibility requires manual verification before outreach.' };
  }
  if ((lead.eligibilityConfidence ?? 0) < 70 || !(lead.eligibilityEvidence || []).length) {
    return { allowed: false, decision: 'review', reason: 'Eligibility lacks sufficient confidence or evidence.' };
  }
  return { allowed: true, decision: 'pursue', reason: 'Lead passed the commercial eligibility policy.' };
}

export function operatingStatusForLead(lead: RawLeadData): 'operational' | 'temporarily_closed' | 'permanently_closed' | 'unknown' {
  if (lead.businessStatus === 'OPERATIONAL') return 'operational';
  if (lead.businessStatus === 'CLOSED_TEMPORARILY') return 'temporarily_closed';
  if (lead.businessStatus === 'CLOSED_PERMANENTLY') return 'permanently_closed';
  return 'unknown';
}
