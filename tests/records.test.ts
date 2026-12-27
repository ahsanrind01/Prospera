import assert from 'node:assert/strict';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { canTransitionLead } from '../lib/leadEngine/leadStateMachine';
import { activeTruthClaims, buildLeadTruthClaims } from '../lib/leadEngine/leadTruth';
import { findTrade, TRADES } from '../lib/leadEngine/trades';
import { calculateFunnelMetrics, calculateRevenueMetrics } from '../lib/telemetry/funnelMetrics';
import { apiClient, combineSignals, leadSchema } from '../src/lib/apiClient';
import { approvalBlocker, emailSource, openQuestionOf, problemOf } from '../src/lib/labels';
import { ResultsTable } from '../src/components/ResultsTable';
import type { LeadRecord } from '../src/types';

/** What the screens and the reports say about a lead must be what was stored, and why. */
export async function testRecords() {
  // 1. A sale can only follow the steps before it.
  const steps: Array<[from: any, to: any, allowed: boolean]> = [
    ['found', 'won', false], ['found', 'proposal_sent', false], ['sent', 'contacted', true], ['contacted', 'replied', true],
    ['proposal_sent', 'won', true], ['won', 'contacted', false], ['rejected', 'verification_required', true],
  ];
  for (const [from, to, allowed] of steps) assert.equal(canTransitionLead(from, to), allowed, `${from} → ${to}`);

  // 1b. Older leads hold short codes. The screens show the same plain words as for a new lead.
  const problem = (door?: string) => problemOf({ decisionSummary: door && { door } } as unknown as LeadRecord);
  assert.equal(problem('customer_reported_unreachable'), 'Customers say nobody answers');
  assert.equal(problem('Only a hint: website_not_maintained'), 'Only a hint: nobody looks after the website');
  assert.equal(problem('Customers say nobody answers'), 'Customers say nobody answers');
  assert.deepEqual([problem('No clear problem found'), problem()], [null, null]);
  // The card shows the question itself, and always something that the user can answer.
  const question = (fields: Partial<LeadRecord>) => openQuestionOf({ status: 'verification_required', ...fields } as LeadRecord);
  assert.equal(question({ errorMessage: 'This may be the same business as another lead.' }), 'This may be the same business as another lead.');
  assert.equal(question({ verificationReasons: ['first', 'phone_not_confirmed'] }), 'Phone not confirmed');
  assert.match(question({})!, /right business\?/);
  assert.equal(question({ status: 'nurture', errorMessage: 'x' }), null);

  // 1c. A percentage from two businesses is luck, so it only shows up from 30 on. The counts always do.
  const tableFor = (contacted: number) => renderToStaticMarkup(createElement(ResultsTable, { label: 'Trade', rows: [{ key: 'Law firm', leads: contacted, contacted, answered: 1, good: 1, meetings: 0, won: 0 }] })).split('<tbody')[1];
  assert.match(tableFor(29), />29</);
  assert.doesNotMatch(tableFor(29), /%/);
  assert.match(tableFor(30), />3\.3%</);

  // 2. The funnel counts what each lead has reached, also after it moved on. "No thanks" is an answer.
  const leads = [
    { id: 'won', status: 'won' as const, raw: {}, finalScore: 90, disposition: 'hot', priority: 'P1', salesOutcome: { revenueAmount: 5000, revenueCurrency: 'USD' } },
    { id: 'no', status: 'not_interested' as const, raw: {}, finalScore: 70, disposition: 'warm' },
    { id: 'lost', status: 'lost' as const, raw: {}, finalScore: 40, disposition: 'nurture' },
  ];
  const went = (leadId: string, ...statuses: string[]) => statuses.map((toStatus) => ({ leadId, toStatus }));
  const { stages, conversions } = calculateFunnelMetrics(leads, [{ rawCandidatesDiscovered: 10 }], [
    ...went('won', 'found', 'enriched', 'approved', 'sent', 'contacted', 'replied', 'meeting_booked', 'proposal_sent', 'won'),
    ...went('no', 'found', 'enriched', 'approved', 'sent', 'contacted', 'not_interested'),
    ...went('lost', 'found', 'enriched', 'approved', 'sent', 'contacted', 'lost'),
  ]);
  assert.deepEqual(
    [stages.discovered, stages.qualified, stages.enriched, stages.contacted, stages.replied, stages.meetings, stages.proposals, stages.won, conversions.contactedToReply],
    [10, 2, 3, 3, 2, 1, 1, 1, 66.67],
  );
  // "I sent it" gives a lead the status "sent". It was contacted then, and one answer from four is not 100%.
  const sent = ['a', 'b', 'c'].map((id) => ({ id, status: 'sent' as const, raw: {}, disposition: 'hot' }));
  const reached = calculateFunnelMetrics([...sent, { id: 'd', status: 'interested' as const, raw: {}, disposition: 'hot' }], [], []);
  assert.deepEqual([reached.stages.contacted, reached.stages.replied, reached.conversions.contactedToReply], [4, 1, 25]);
  const revenue = calculateRevenueMetrics(leads, 10);
  assert.deepEqual([revenue.realizedByCurrency, revenue.revenuePer1000DiscoveredByCurrency, revenue.completeness], [{ USD: 5000 }, { USD: 500000 }, 'complete_for_won_customers']);
  assert.equal(calculateRevenueMetrics([{ ...leads[0], salesOutcome: undefined }], 10).completeness, 'partial');

  // 3. "Not found on the page" is stored as not observed, with its source and its date.
  const at = '2026-12-01T00:00:00.000Z';
  const claims = buildLeadTruthClaims('lead_truth', { placeId: 'p', name: 'Truth Dental', address: '1 Main Street, Austin, TX', phone: '+15125550101', website: 'https://truth.example' },
    { hasWebsite: true, websiteQuality: 'poor', hasBookingOrPayment: false, bookingDetectionStatus: 'not_detected', signals: [], summary: 'Read.' }, at);
  const booking = claims.find((claim) => claim.predicate === 'booking_capability')!;
  assert.deepEqual([booking.polarity, booking.value, booking.source.url, booking.source.observedAt], ['not_observed', 'not_detected', 'https://truth.example', at]);
  assert.equal(activeTruthClaims(claims, new Date(at)).length, claims.length);
  assert.ok(activeTruthClaims(claims, new Date('2028-01-01')).length < claims.length, 'old facts run out');

  // 4. The search form sends these names, so each one must be understood as its own trade.
  for (const trade of TRADES) for (const name of [trade.name, trade.ukName]) if (name) assert.equal(findTrade(name)?.name, trade.name, name);

  // 5. A draft is only ready when it can really be sent.
  const lead = (extra: object = {}) => ({
    id: 'l', status: 'awaiting_approval', raw: { name: 'Oak Plumbing', website: 'https://oakplumbing.example', phone: '', address: '', placeId: 'p' },
    enrichment: { detectedEmail: 'dave@oakplumbing.example', contactDiscovery: { emails: [{ value: 'dave@oakplumbing.example', source: 'official_site' }] } },
    draft: { channel: 'email', message: 'Hi', sequence: { touch1: { message: 'Hi' } } }, ...extra,
  }) as unknown as LeadRecord;
  assert.equal(approvalBlocker(lead()), null);
  assert.match(approvalBlocker(lead({ draft: null }))!, /no draft/);
  assert.match(approvalBlocker(lead({ isSynthetic: true }))!, /sample/);
  assert.match(approvalBlocker(lead({ enrichment: {} }))!, /no email address/);
  assert.equal(emailSource(lead())!.label, 'From their website');
  assert.equal(emailSource(lead({ raw: { ...lead().raw, contactVerification: { email: 'invalid' } } }))!.tone, 'bad');

  // 6. The screen repeats the reason of the server in the server's own words.
  const fetchBefore = globalThis.fetch;
  const answer = (status: number, body: unknown) => { globalThis.fetch = (async () => Response.json(body, { status })) as any; };
  try {
    answer(403, { error: 'This business is on the do-not-contact list.', code: 'contact_suppressed' });
    await assert.rejects(apiClient.post('/api/leads/l/send', {}), (error: any) => error.message === 'This business is on the do-not-contact list.' && error.code === 'contact_suppressed');
    answer(409, { error: 'Your name is missing.', code: 'SENDER_NAME_MISSING' });
    await assert.rejects(apiClient.post('/api/leads/l/approve', {}), (error: any) => error.isConflict && error.message === 'Your name is missing.');
    answer(200, { id: 'l', status: 'found', raw: {} });
    await assert.rejects(apiClient.get('/api/leads/l', undefined, leadSchema), (error: any) => error.isSchemaValidationError && /name/.test(error.message));
  } finally { globalThis.fetch = fetchBefore; }

  // 7. A request ends after its time, or when the user goes away, and we can tell which of the two it was.
  const pause = (ms: number) => new Promise((done) => setTimeout(done, ms));
  const alone = combineSignals(20);
  await pause(40);
  assert.deepEqual([alone.signal.aborted, alone.isTimedOut()], [true, true]);
  const caller = new AbortController();
  const both = combineSignals(200, caller.signal);
  caller.abort('left the page');
  assert.deepEqual([both.signal.aborted, both.isTimedOut(), both.signal.reason], [true, false, 'left the page']);
  both.cleanup();
  const done = combineSignals(20);
  done.cleanup();
  await pause(40);
  assert.equal(done.isTimedOut(), false);
  console.log('✅ Statuses, reports and the words on the screens are right.');
}
