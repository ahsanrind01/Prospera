import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import express from 'express';
import { LLMClient } from '../lib/core/llmClient';
import { db } from '../server/db/database';
import { securityHeaders } from '../server/middleware/securityHeaders';
import { demoRouter } from '../server/routes/demo';
import { proofRouter } from '../server/routes/proof';
import { asksToBook, buildDemoAgent } from '../server/services/proof/demoAgentBuilder';
import { recordDemoEngagement, recordPageView, remindAboutVisitors } from '../server/services/proof/demoEngagementSignals';
import { listLeadPages, takeDownPages } from '../server/services/proof/leadPages';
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
  await recordPageView(asset.slug);
  assert.equal((await db.getDemoAgentBySlug(demo.slug))!.viewCount, 0);
  assert.equal((await db.getProofAssetBySlug(asset.slug))!.viewCount, 0);
  assert.equal((await db.getLead(lead.id))!.signalHarvest!.signals.length, 1, 'your own test is not interest from the business');

  // After it, interest puts the lead on top. The same visit does not count twice.
  for (const status of ['qualified_no_contact', 'contacted'] as const) await db.updateLead(lead.id, { status });
  for (const kind of ['view', 'view', 'message'] as const) await recordDemoEngagement({ slug: demo.slug, kind });
  const visited = (await db.getDemoAgentBySlug(demo.slug))!;
  assert.deepEqual([visited.viewCount, visited.messageCount, visited.reachedBookingIntent], [2, 1, false]);
  const wanted = (await db.getLead(lead.id))!;
  assert.deepEqual(wanted.signalHarvest!.signals.filter((item) => item.kind === 'engagement').map((item) => item.type), ['demo_viewed', 'demo_engaged']);
  assert.equal(wanted.disposition, 'hot');
  assert.equal(wanted.painScore ?? wanted.signalHarvest!.painScore, 40, 'a visit is no problem of the business');

  // The first email links to the page, not to the demo, so a visit to the page is the first sign of interest.
  await db.updateLead(odd.id, { status: 'qualified_no_contact' });
  await db.updateLead(odd.id, { status: 'contacted' });
  const oddPage = (await db.getProofAssetsByLeadId(odd.id))[0];
  const rowOf = async (leadId: string, at?: Date) => (await listLeadPages(at)).find((row) => row.leadId === leadId)!;
  assert.deepEqual([(await rowOf(odd.id)).views, (await rowOf(odd.id)).writeAgain], [0, false]);
  await recordPageView(oddPage.slug);
  assert.deepEqual((await db.getLead(odd.id))!.signalHarvest!.signals.filter((item) => item.kind === 'engagement').map((item) => item.type), ['demo_viewed']);
  assert.deepEqual([(await rowOf(odd.id)).views, (await rowOf(odd.id)).pageSlug, (await rowOf(odd.id)).writeAgain], [1, oddPage.slug, false]);
  assert.deepEqual([(await rowOf(lead.id)).views, (await rowOf(lead.id)).messages, (await rowOf(lead.id)).demoSlug], [2, 1, demo.slug]);

  // Who looked and stayed quiet for two days gets one more message. Who wrote to the demo or answered does not.
  const later = new Date(Date.now() + 49 * 60 * 60 * 1000);
  assert.deepEqual([(await rowOf(odd.id, later)).writeAgain, (await rowOf(lead.id, later)).writeAgain], [true, false]);
  // Other tests can leave visitors in the same database, so the list says how many there are.
  const quiet = (await listLeadPages(later)).filter((page) => page.writeAgain).length;
  assert.deepEqual([await remindAboutVisitors(later), await remindAboutVisitors(later)], [quiet, 0], 'one reminder is enough');
  await db.updateLead(odd.id, { status: 'not_interested' });
  assert.equal((await rowOf(odd.id, later)).writeAgain, false, 'a no is an answer');

  // In production the browser runs only scripts that the server allowed. Without that the chat was dead: a message reloaded the page.
  const app = express();
  app.use(securityHeaders, express.json(), demoRouter, proofRouter);
  const server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  const open = async (path: string) => {
    const response = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}${path}`);
    const html = await response.text();
    const scripts = [...html.matchAll(/<script([^>]*)>/g)].map((match) => match[1].match(/nonce="([^"]+)"/)?.[1]);
    return { status: response.status, html, scripts, allowed: response.headers.get('content-security-policy')?.match(/script-src 'nonce-([^']+)'/)?.[1] };
  };
  const mode = process.env.NODE_ENV;
  process.env.NODE_ENV = 'production';
  try {
    for (const path of [`/demo/${demo.slug}`, `/proof/${asset.slug}`]) {
      const page = await open(path);
      assert.deepEqual([page.status, page.scripts], [200, [page.allowed]], `${path} may run its own script`);
      assert.ok(page.allowed && page.allowed !== (await open(path)).allowed, 'and nobody can guess the permission');
    }
    assert.deepEqual((await open(`/proof/${asset.slug}?preview`)).scripts, [], 'your own look at the page is not counted');
    assert.ok((await open(`/demo/${demo.slug}?preview`)).html.includes('const preview = true;'));

    // The assistant knows what was said before, and it still takes the request when the free AI requests are used up.
    const generate = LLMClient.generateRawText;
    const prompts: string[] = [];
    const write = async (message: string, history: object[] = []) => {
      const response = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/api/demo/${demo.slug}/message`, {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ message, history, preview: true }),
      });
      return [response.status, (await response.json()).reply];
    };
    try {
      (LLMClient as any).generateRawText = async (_agent: string, prompt: string) => { prompts.push(prompt); return ' Ten o\'clock is noted. '; };
      assert.deepEqual(await write('Ten would be good', [{ from: 'assistant', text: 'Which time suits you?' }, { from: 'visitor', text: 'My oak has to go' }, { text: 7 }]), [200, 'Ten o\'clock is noted.']);
      assert.match(prompts[0], /Assistant: Which time suits you\? Customer: My oak has to go/);
      (LLMClient as any).generateRawText = async () => { throw new Error('all free requests are used up'); };
      const [status, reply] = await write('Can you come tomorrow?');
      assert.equal(status, 200);
      assert.match(reply, /Smith Tree Care.*phone number/);
    } finally {
      (LLMClient as any).generateRawText = generate;
    }
    assert.equal((await db.getDemoAgentBySlug(demo.slug))!.messageCount, 1, 'your own test messages are not counted');

    // A page with something wrong on it can be taken off the web.
    assert.equal(await takeDownPages(lead.id), 2);
    assert.deepEqual([(await open(`/demo/${demo.slug}`)).status, (await open(`/proof/${asset.slug}`)).status], [404, 404]);
    assert.deepEqual([(await rowOf(lead.id)).pageSlug, (await rowOf(lead.id)).demoSlug, await takeDownPages(lead.id)], [null, null, 0]);
  } finally {
    process.env.NODE_ENV = mode;
    server.close();
  }

  // A wish to book is a question for an appointment, not every sentence with "time" in it.
  for (const text of ['Can I book for Friday?', 'I need an appointment', 'What slots are free?', 'can you schedule a visit', 'Can you come tomorrow?', 'could somebody come on Friday']) assert.ok(asksToBook(text), text);
  for (const text of ['What time do you close?', 'Sometimes the gate sticks', 'Is your water alkaline?', 'Do you have a facebook page?', 'Where do you come from?']) assert.ok(!asksToBook(text), text);
}
