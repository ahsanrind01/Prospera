import assert from 'node:assert/strict';
import { db } from '../server/db/database';
import { asksToBook, buildDemoAgent } from '../server/services/proof/demoAgentBuilder';
import { recordDemoEngagement } from '../server/services/proof/demoEngagementSignals';
import { buildProofPage, renderProofAsset } from '../server/services/proof/proofAssetRenderer';
import type { HarvestedSignal, LeadRecord, RawLeadData } from '../src/types';

const now = new Date().toISOString();
const signal = (kind: HarvestedSignal['kind'], type: string, value: unknown = {}, extra: object = {}): HarvestedSignal =>
  ({ kind, type, weight: 40, strength: 'strong', detail: type, source: 'apify_maps', observedAt: now, corroborated: true, value, ...extra }) as HarvestedSignal;
const COMPLAINT = signal('pain', 'customer_reported_unreachable', { unreachableReviewCount: 1, topQuote: 'Called twice and nobody picked up.', publishedAt: '2026-11-03' }, { sourceUrl: 'https://www.google.com/maps/reviews/1' });

const saveLead = (id: string, raw: Partial<RawLeadData>, extra: Partial<LeadRecord> = {}) => db.createLead({
  id, runId: 'run_proof', status: 'scored', createdAt: now, updatedAt: now,
  raw: { placeId: `place_${id}`, name: 'Smith Tree Care', category: 'Tree service', address: '12 Oak St, Dallas, TX 75201', city: 'Dallas', country: 'US', phone: '(214) 555-0134', website: 'https://smithtree.example.com', ...raw } as RawLeadData,
  enrichment: { hasWebsite: true, websiteExistenceStatus: 'exists', signals: [], summary: '' },
  signalHarvest: { mode: 'reviews', signals: [COMPLAINT], moneyScore: 0, painScore: 40, changeScore: 0, stagesCompleted: [], skipped: [], harvestedAt: now },
  ...extra,
} as unknown as LeadRecord);

/** The page and the demo that a lead gets may show only what we know. */
export async function testProofAndDemo() {
  // The page says what the email says: every fact stands on a signal, and nothing is estimated.
  const lead = await saveLead('proof_1', {}, { enrichment: { hasWebsite: true, serviceOfferings: ['Tree removal', 'Stump grinding'], signals: [], summary: '' } as any });
  const page = buildProofPage(lead)!;
  assert.ok(page.facts.length > 0);
  assert.ok(page.facts[0].value.includes('Called twice and nobody picked up.'));
  assert.ok(page.facts.every((fact) => fact.derivedFrom && !fact.isEstimate && fact.observedAt === now));
  assert.equal(buildProofPage({ raw: lead.raw, signalHarvest: undefined }), null, 'nothing found means no page');
  assert.equal(buildProofPage({ raw: lead.raw, signalHarvest: { ...lead.signalHarvest!, signals: [signal('money', 'google_ads_pixel')] } }), null, 'demand alone is nothing to show the owner');
  const asset = await renderProofAsset({ leadId: lead.id, demoUrl: 'https://prospera.example.com/demo/x' });
  assert.ok(asset.html.includes('See it on Google') && asset.html.includes('https://prospera.example.com/demo/x'));
  const odd = await saveLead('proof_2', { name: '<script>alert(1)</script> Ltd' });
  assert.ok(!(await renderProofAsset({ leadId: odd.id })).html.includes('<script>alert(1)'), 'a name from the web is text, not code');

  // The demo knows the services from the website, no price, and the right place on earth.
  const demo = await buildDemoAgent({ leadId: lead.id });
  assert.match(demo.slug, /^demo_[\w-]{20,}$/);
  const client = (await db.getClient(demo.demoClientId, { includeDemo: true }))!;
  assert.deepEqual([client.isDemo, client.country, client.timezone, client.locale, client.monthlyFee, client.businessHours], [true, 'United States', 'America/Chicago', 'en', null, null]);
  const services = await db.getClientServices(client.id);
  assert.deepEqual(services.map((service) => [service.name, service.price]), [['Tree removal', null], ['Stump grinding', null]]);
  assert.equal((await buildDemoAgent({ leadId: lead.id })).id, demo.id, 'one demo per lead');
  const british = await buildDemoAgent({ leadId: (await saveLead('proof_3', { address: '4 Mill Lane, Leeds LS1 4AP', city: 'Leeds', country: 'United Kingdom' })).id });
  const britishClient = (await db.getClient(british.demoClientId, { includeDemo: true }))!;
  assert.deepEqual([britishClient.country, britishClient.timezone], ['United Kingdom', 'Europe/London']);
  assert.deepEqual(await db.getClientServices(british.demoClientId), [], 'services that nobody told us about are not made up');

  // The business gets the link with the first message, so a visit before that is the user checking the page.
  await recordDemoEngagement({ slug: demo.slug, kind: 'view' });
  await recordDemoEngagement({ slug: demo.slug, kind: 'booking_intent' });
  assert.equal((await db.getDemoAgentBySlug(demo.slug))!.viewCount, 0);
  assert.equal((await db.getLead(lead.id))!.signalHarvest!.signals.length, 1, 'your own test is not interest from the business');

  // After it, interest puts the lead on top. The same visit does not count twice.
  await db.recordManualOutreachAttempt('proof_attempt_1', 'email:mike@smithtree.example.com', lead.id, 'email');
  for (const kind of ['view', 'view', 'message'] as const) await recordDemoEngagement({ slug: demo.slug, kind });
  const visited = (await db.getDemoAgentBySlug(demo.slug))!;
  assert.deepEqual([visited.viewCount, visited.messageCount, visited.reachedBookingIntent], [2, 1, false]);
  const wanted = (await db.getLead(lead.id))!;
  assert.deepEqual(wanted.signalHarvest!.signals.filter((item) => item.kind === 'engagement').map((item) => item.type), ['demo_viewed', 'demo_engaged']);
  assert.equal(wanted.disposition, 'hot');
  assert.equal(wanted.painScore ?? wanted.signalHarvest!.painScore, 40, 'a visit is no problem of the business');

  // A wish to book is a question for an appointment, not every sentence with "time" in it.
  for (const text of ['Can I book for Friday?', 'I need an appointment', 'What slots are free?', 'can you schedule a visit']) assert.ok(asksToBook(text), text);
  for (const text of ['What time do you close?', 'Sometimes the gate sticks', 'Is your water alkaline?', 'Do you have a facebook page?']) assert.ok(!asksToBook(text), text);
}
