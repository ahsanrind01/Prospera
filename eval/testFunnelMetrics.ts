import assert from 'node:assert/strict';
import { calculateFunnelMetrics, calculateRevenueMetrics } from '../lib/telemetry/funnelMetrics';

const leads = [
  { id: 'won-lead', status: 'won' as const, raw: { commercialEligibility: 'eligible', verificationStatus: 'directory_verified' }, finalScore: 90, priority: 'P1', salesOutcome: { revenueAmount: 5000, revenueCurrency: 'USD' } },
  { id: 'reply-lead', status: 'not_interested' as const, raw: { commercialEligibility: 'eligible', verificationStatus: 'directory_verified' }, finalScore: 70 },
  { id: 'lost-lead', status: 'lost' as const, raw: { commercialEligibility: 'eligible' }, finalScore: 80 },
];
const transitions = [
  ...['found', 'enriched', 'approved', 'sent', 'contacted', 'replied', 'meeting_booked', 'proposal_sent', 'won'].map((toStatus) => ({ leadId: 'won-lead', toStatus })),
  ...['found', 'enriched', 'approved', 'sent', 'contacted', 'not_interested'].map((toStatus) => ({ leadId: 'reply-lead', toStatus })),
  ...['found', 'enriched', 'approved', 'sent', 'contacted', 'lost'].map((toStatus) => ({ leadId: 'lost-lead', toStatus })),
];

const funnel = calculateFunnelMetrics(leads, [{ rawCandidatesDiscovered: 10 }], transitions);
assert.equal(funnel.stages.discovered, 10);
assert.equal(funnel.stages.enriched, 3);
assert.equal(funnel.stages.contacted, 3);
assert.equal(funnel.stages.replied, 2, 'not_interested is still a reply outcome');
assert.equal(funnel.stages.meetings, 1, 'won lead retains historical meeting attainment');
assert.equal(funnel.stages.proposals, 1);
assert.equal(funnel.stages.won, 1);
assert.equal(funnel.conversions.contactedToReply, 66.67);

const revenue = calculateRevenueMetrics(leads, funnel.stages.discovered);
assert.deepEqual(revenue.realizedByCurrency, { USD: 5000 });
assert.deepEqual(revenue.revenuePer1000DiscoveredByCurrency, { USD: 500000 });
assert.equal(revenue.completeness, 'complete_for_won_customers');

const incomplete = calculateRevenueMetrics([{ ...leads[0], salesOutcome: undefined }, ...leads.slice(1)], 10);
assert.equal(incomplete.completeness, 'partial');
assert.equal(incomplete.revenuePer1000DiscoveredByCurrency.USD, undefined);

console.log('Funnel and revenue metrics checks passed');
