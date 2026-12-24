import { LeadStatus } from '../../src/types';

export interface FunnelLead {
  id: string;
  status: LeadStatus;
  raw: any;
  finalScore?: number;
  disposition?: string | null;
  priority?: string;
  scoring?: { priority?: string };
  salesOutcome?: {
    revenueAmount?: number | null;
    revenueCurrency?: string | null;
  };
}

/** A lead worth contacting: hot or warm. Leads from before these labels count from a score of 60. */
export function isGoodLead(lead: FunnelLead): boolean {
  if (lead.raw?.commercialEligibility === 'excluded' || ['rejected', 'failed', 'verification_required'].includes(lead.status)) return false;
  return lead.disposition ? ['hot', 'warm'].includes(lead.disposition) : (lead.finalScore ?? 0) >= 60;
}

export interface FunnelTransition {
  leadId: string;
  toStatus: string;
}

const FUNNEL_STAGE_STATUSES: Record<string, LeadStatus[]> = {
  enriched: ['enriched', 'intelligence_gathered', 'scoring', 'scored', 'arbitrating', 'arbitrated', 'drafting', 'drafted', 'awaiting_approval', 'qualified_no_contact', 'approved', 'sent', 'contacted', 'replied', 'interested', 'not_interested', 'meeting_booked', 'proposal_sent', 'won', 'lost', 'nurture'],
  high_priority: [],
  approved: ['approved', 'sent', 'contacted', 'replied', 'interested', 'not_interested', 'meeting_booked', 'proposal_sent', 'won', 'lost'],
  contacted: ['contacted', 'replied', 'interested', 'not_interested', 'meeting_booked', 'proposal_sent', 'won', 'lost'],
  replied: ['replied', 'interested', 'not_interested', 'meeting_booked', 'proposal_sent', 'won'],
  meeting: ['meeting_booked', 'proposal_sent', 'won'],
  proposal: ['proposal_sent', 'won'],
  won: ['won'],
};

export function calculateFunnelMetrics(
  allLeads: FunnelLead[],
  allRuns: Array<{ rawCandidatesDiscovered?: number }>,
  transitions: FunnelTransition[],
) {
  const transitionsByLead = new Map<string, Set<string>>();
  for (const transition of transitions) {
    const statuses = transitionsByLead.get(transition.leadId) || new Set<string>();
    statuses.add(transition.toStatus);
    transitionsByLead.set(transition.leadId, statuses);
  }

  const historyFor = (lead: FunnelLead) => new Set([
    ...(transitionsByLead.get(lead.id) || []),
    lead.status,
  ]);
  const reached = (lead: FunnelLead, stage: string) => {
    if (stage === 'high_priority') return lead.priority === 'P1' || lead.scoring?.priority === 'P1';
    const history = historyFor(lead);
    return FUNNEL_STAGE_STATUSES[stage].some((status) => history.has(status));
  };

  // rawCandidatesDiscovered is the pre-dedup discovery denominator. Older
  // installations may not have it, so persisted leads provide a safe floor.
  const discovered = Math.max(
    allRuns.reduce((sum, run) => sum + (run.rawCandidatesDiscovered || 0), 0),
    allLeads.length,
  );
  const qualified = allLeads.filter(isGoodLead).length;
  const eligible = allLeads.filter((lead) => lead.raw?.commercialEligibility === 'eligible').length;
  const verified = allLeads.filter((lead) => lead.raw?.verificationStatus === 'directory_verified').length;
  const enriched = allLeads.filter((lead) => reached(lead, 'enriched')).length;
  const highPriority = allLeads.filter((lead) => reached(lead, 'high_priority')).length;
  const approved = allLeads.filter((lead) => reached(lead, 'approved')).length;
  const outreachRecorded = allLeads.filter((lead) => historyFor(lead).has('sent') || reached(lead, 'contacted')).length;
  const contacted = allLeads.filter((lead) => reached(lead, 'contacted')).length;
  const replied = allLeads.filter((lead) => reached(lead, 'replied')).length;
  const meetings = allLeads.filter((lead) => reached(lead, 'meeting')).length;
  const proposals = allLeads.filter((lead) => reached(lead, 'proposal')).length;
  const won = allLeads.filter((lead) => reached(lead, 'won')).length;
  const stages = { discovered, eligible, verified, qualified, enriched, highPriority, approved, outreachRecorded, contacted, replied, meetings, proposals, won };
  const rate = (numerator: number, denominator: number): number | null => denominator > 0 ? Number(((numerator / denominator) * 100).toFixed(2)) : null;
  const conversions = {
    discoveryToQualified: rate(qualified, discovered),
    qualifiedToApproved: rate(approved, qualified),
    approvedToContacted: rate(contacted, approved),
    contactedToReply: rate(replied, contacted),
    replyToMeeting: rate(meetings, replied),
    meetingToProposal: rate(proposals, meetings),
    proposalToWon: rate(won, proposals),
  };
  return { stages, conversions };
}

export function calculateRevenueMetrics(allLeads: FunnelLead[], discovered: number) {
  const realizedByCurrency: Record<string, number> = {};
  let wonCustomers = 0;
  let wonCustomersWithRevenue = 0;
  for (const lead of allLeads) {
    if (lead.status !== 'won') continue;
    wonCustomers++;
    const amount = lead.salesOutcome?.revenueAmount;
    const currency = lead.salesOutcome?.revenueCurrency;
    if (typeof amount === 'number' && Number.isFinite(amount) && amount >= 0 && currency) {
      realizedByCurrency[currency] = (realizedByCurrency[currency] || 0) + amount;
      wonCustomersWithRevenue++;
    }
  }
  for (const currency of Object.keys(realizedByCurrency)) realizedByCurrency[currency] = Number(realizedByCurrency[currency].toFixed(2));
  const revenuePer1000DiscoveredByCurrency = Object.fromEntries(
    Object.entries(realizedByCurrency).map(([currency, amount]) => [currency, discovered > 0 ? Number(((amount / discovered) * 1000).toFixed(2)) : null]),
  );
  const completeness = wonCustomers === 0
    ? 'no_won_customers'
    : wonCustomersWithRevenue === wonCustomers ? 'complete_for_won_customers' : 'partial';
  return {
    realizedByCurrency,
    revenuePer1000DiscoveredByCurrency,
    wonCustomers,
    wonCustomersWithRevenue,
    completeness,
    note: completeness === 'complete_for_won_customers'
      ? 'Based on operator-recorded realized revenue for every won customer.'
      : 'Unknown/partial until every won customer has an operator-recorded amount and currency.',
  };
}
