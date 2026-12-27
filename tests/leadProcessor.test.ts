import assert from 'node:assert/strict';
import dns from 'node:dns/promises';
import express from 'express';
import { LLMClient } from '../lib/core/llmClient';
import { continueLead, offerService, processLead, withBusiness } from '../orchestrator/leadProcessor';
import { db } from '../server/db/database';
import { suppressLead } from '../server/services/outreach/suppressionAndOutcomeStore';
import { recordPageView } from '../server/services/proof/demoEngagementSignals';
import { renderProofAsset } from '../server/services/proof/proofAssetRenderer';
import { leadsRouter } from '../server/routes/leads';
import { recheckDueLeads, recheckLeads } from '../server/workers/recheckLeads';
import { refreshOldTexts } from '../server/workers/refreshOldTexts';
import type { LeadRecord, PublicReviewSnippet, RawLeadData, RunRecord } from '../src/types';
import { withReviewRows } from './leadChecks.test';

const DAY = 86_400_000;
const daysAgo = (days: number) => new Date(Date.now() - days * DAY).toISOString();
const QUOTE = 'Called three times and nobody picked up.';
const review = (text: string, rating: number, days: number): PublicReviewSnippet => ({ text, rating, publishedAt: daysAgo(days), reviewId: text.slice(0, 20), sourceUrl: 'https://www.google.com/maps/reviews/1', source: 'apify_google_maps' });
const placeId = (letter: string) => `ChIJ${letter.repeat(23)}`;

/** Every business has a website of its own at a reserved address, which the fake network below answers. */
const sites = new Map<string, string>();
let count = 0;
function business(site: { body: string } | null, extra: Partial<RawLeadData> = {}): RawLeadData {
  const n = ++count;
  const website = site ? `https://203.0.113.${100 + n}/` : null;
  if (site) sites.set(website!, `<html><head><title>Alvarez Tree Care ${n}</title><meta name="viewport" content="width=device-width"><script>gtag('config','AW-123456789');</script></head><body><h1>Alvarez Tree Care ${n}</h1>
    <p>${'We remove and trim trees with a careful crew, and we answer every question about the price of the work. '.repeat(5)}</p><a href="tel:+1512555010${n}">Call (512) 555-010${n}</a>${site.body}</body></html>`);
  return {
    placeId: placeId(String.fromCharCode(97 + n)), name: `Alvarez Tree Care ${n}`, category: 'Tree service', address: `${n} Oak St, Austin, TX 78701`, city: 'Austin', country: 'US',
    phone: `(512) 555-010${n}`, website, rating: 4.4, userRatingsTotal: 180, verificationStatus: 'directory_verified', entityType: 'commercial_business', commercialEligibility: 'eligible',
    publicReviewSnippets: [review(QUOTE, 1, 20), review('Good work, fair price.', 5, 40)],
    sourceObservations: [{ source: 'apify_maps', observedAt: new Date().toISOString() }], ...extra,
  } as unknown as RawLeadData;
}
const mailbox = (n = count + 1) => ({ body: `<p>Write to <a href="mailto:alvareztree${n}@gmail.com">alvareztree${n}@gmail.com</a></p>` });

/** One business from the first fact to something that the user can act on. */
export async function testLeadProcessor() {
  const env = { ...process.env };
  const { generate } = LLMClient;
  const { lookup } = dns;
  const resolver = dns.Resolver.prototype as any;
  const { resolveMx } = resolver;
  const fetchBefore = globalThis.fetch;
  let written = 0;
  (dns as any).lookup = async () => [{ address: '203.0.113.30', family: 4 }];
  resolver.resolveMx = async () => [{ exchange: 'mx.example.com', priority: 1 }];
  // Without the AI the standard text goes out, so a lead never waits for it.
  (LLMClient as any).generate = async () => { written++; throw new Error('the AI is not available'); };
  globalThis.fetch = (async (input: any) => {
    const url = String(input?.url || input);
    const html = sites.get(url);
    return new Response(html ?? 'not found', { status: html ? 200 : 404, headers: { 'content-type': 'text/html' } });
  }) as any;
  process.env.WEBSITE_HEADLESS_FIRST = 'false';
  for (const key of Object.keys(process.env)) if (/^(FIRECRAWL|TAVILY|SERPAPI|HUNTER|QUICKEMAIL|ZEROBOUNCE|GOOGLE_|COMPANIES_HOUSE|PUBLIC_BASE_URL|PAGESPEED)/.test(key)) delete process.env[key];
  Object.assign(process.env, { OUTREACH_SENDER_MODE: 'personal', OUTREACH_PERSONAL_NAME: 'Sam Reed' });

  const runId = 'run_processor';
  await db.createRun({
    id: runId, category: 'tree service', city: 'Austin', country: 'US', mode: 'reviews', limit: 5, status: 'completed',
    totalLeadsFound: 0, leadsProcessed: 0, startedAt: new Date().toISOString(),
  } satisfies RunRecord);
  const find = async (raw: RawLeadData): Promise<LeadRecord | undefined> => (await db.listLeads()).find((lead) => lead.raw.placeId === raw.placeId);

  try {
    // 1. A clear problem, proof of demand and an address: a finished email waits for the user.
    const good = business(mailbox());
    assert.equal(await processLead(good, { runId }), 'email_ready');
    const ready = (await find(good))!;
    assert.deepEqual([ready.status, ready.disposition, ready.contactStrategy?.recommendedChannel], ['awaiting_approval', 'hot', 'email']);
    assert.ok(ready.draft!.message.includes(QUOTE), `the email quotes the customer: ${ready.draft!.message}`);
    assert.ok(ready.draft!.message.includes('Sam Reed') && !/\/proof\//.test(ready.draft!.message), 'no link to a page as long as nobody else can open it');
    assert.equal(ready.decisionSummary?.contactabilityRung, 'C2', 'a small firm reads its own Gmail inbox');
    assert.ok(written <= 2, `the AI is asked for the wording only: ${written} calls`);
    assert.ok((await db.listTruthClaims(ready.id)).length > 0, 'every sentence can be traced to a fact');

    // 2. No address: the user gets the words for a call, and the board does not say "email to approve".
    const callOnly = business({ body: '' });
    assert.equal(await processLead(callOnly, { runId }), 'by_hand');
    const byHand = (await find(callOnly))!;
    assert.deepEqual([byHand.status, byHand.draft ?? null, byHand.manualOutreachAsset?.type], ['qualified_no_contact', null, 'phone_script']);
    assert.ok(byHand.manualOutreachAsset!.message.includes(QUOTE));

    // 2b. After an update of the app, a text that nobody used yet gets the new words. The user's own text stays.
    const oldDraft = (text: string) => ({ ...ready.draft!, message: text, sequence: { ...ready.draft!.sequence, touch1: { ...ready.draft!.sequence.touch1, message: text } } });
    const refresh = async () => refreshOldTexts([(await find(good))!, (await find(callOnly))!]);
    await db.updateLead(ready.id, { draft: oldDraft('An old text.') });
    await db.updateLead(byHand.id, { contactStrategy: undefined, manualOutreachAsset: { ...byHand.manualOutreachAsset!, message: 'Old words.' } }); // PostgreSQL has no column for the plan
    assert.equal(await refresh(), 2);
    const [newEmail, newCall] = [(await find(good))!, (await find(callOnly))!];
    assert.deepEqual([newEmail.status, newEmail.draft!.message], ['awaiting_approval', ready.draft!.message]);
    assert.deepEqual(newEmail.draft!.truthClaimIds, ready.draft!.truthClaimIds, 'the facts behind it stay linked');
    assert.deepEqual([newCall.status, newCall.manualOutreachAsset], ['qualified_no_contact', byHand.manualOutreachAsset]);
    const callsBefore = written;
    assert.equal(await refresh(), 0, 'a new text is not written again');
    assert.equal(written, callsBefore, 'and the AI is not asked');
    await db.updateLead(ready.id, { draft: { ...oldDraft('My own text.'), editedAt: new Date().toISOString() } });
    assert.equal(await refresh(), 0);
    assert.equal((await find(good))!.draft!.message, 'My own text.');
    await db.updateLead(ready.id, { draft: ready.draft });

    // 3. An open question. The answer "go on" does the rest of the work, and the question does not come back.
    const twin = business(mailbox(), { possibleDuplicateUnresolved: true });
    assert.equal(await processLead(twin, { runId }), 'question');
    const asked = (await find(twin))!;
    assert.equal(asked.status, 'verification_required');
    assert.match(asked.errorMessage!, /same business as another lead/);
    assert.equal(asked.draft ?? null, null);
    assert.equal(await continueLead(asked), 'email_ready');
    const answered = (await find(twin))!;
    assert.deepEqual([answered.status, answered.errorMessage ?? null, answered.raw.verificationStatus], ['awaiting_approval', null, 'operator_verified']);

    // 4. Nothing to write about: it stays for later, with a date and a reason.
    const quiet = business({ body: '<form action="/send"><input type="email" name="email"><textarea name="message"></textarea><button>Send</button></form>' }, { publicReviewSnippets: [review('Good work, fair price.', 5, 40)], userRatingsTotal: 8 });
    sites.set(quiet.website!, sites.get(quiet.website!)!.replace(/<script>.*?<\/script>/, ''));
    assert.equal(await processLead(quiet, { runId }), 'later');
    const parked = (await find(quiet))!;
    assert.equal(parked.status, 'nurture');
    assert.ok(parked.nurtureReason && Date.parse(parked.recheckAfter!) > Date.now() + 5 * DAY);

    // 5. A hard fact costs nothing: no website is read and no lead is made.
    const closed = business(null, { businessStatus: 'CLOSED_PERMANENTLY' });
    assert.equal(await processLead(closed, { runId }), 'rejected');
    assert.equal(await find(closed), undefined);

    // 5b. A hospital that an older search saved leaves the list, whatever its category says.
    await processLead({ ...callOnly, website: 'https://www.leedsth.nhs.uk/' }, { runId }, byHand);
    const hospital = (await find(callOnly))!;
    assert.equal(hospital.status, 'rejected');
    assert.match(hospital.errorMessage!, /public body/);

    // 5c. A lead that says "message to approve" and has no message gets one at the next check.
    await db.updateLead(answered.id, { draft: null } as any);
    const empty = (await find(twin))!;
    assert.deepEqual([empty.status, empty.draft ?? null], ['awaiting_approval', null]);
    await withReviewRows(() => [], async () => recheckLeads([empty]));
    assert.ok((await find(twin))!.draft?.message.includes(QUOTE));

    // 6. A business that said no is never written to again, also when a new search finds it.
    const refused = business(mailbox());
    await suppressLead({ raw: refused, enrichment: { detectedEmail: `alvareztree${count}@gmail.com` } } as any, 'They said no.');
    assert.equal(await processLead(refused, { runId }), 'rejected');
    assert.match((await find(refused))!.errorMessage!, /asked not to be contacted/);

    // 7. A fault in our own work is no fault of the business: it is tried again.
    const { appendTruthClaims } = db;
    (db as any).appendTruthClaims = async () => { throw new Error('the disk is full'); };
    const unlucky = business(mailbox());
    try { assert.equal(await processLead(unlucky, { runId }), 'failed'); } finally { delete (db as any).appendTruthClaims; }
    assert.equal(db.appendTruthClaims, appendTruthClaims);
    const failed = (await find(unlucky))!;
    assert.deepEqual([failed.status, failed.errorMessage], ['failed', 'the disk is full']);
    const again = await withReviewRows(() => [], () => recheckDueLeads(50, Date.now() + 2 * DAY));
    assert.deepEqual([again.errors, (await find(unlucky))!.status], [[], 'awaiting_approval']);

    // 8. Two searches find the same business at the same moment: one works on it.
    const shared = business(mailbox());
    const twice = await Promise.all([1, 2].map(() => withBusiness(shared, () => processLead(shared, { runId }))));
    assert.deepEqual(twice.sort(), ['email_ready', null].sort());
    assert.equal((await db.listLeads()).filter((lead) => lead.raw.placeId === shared.placeId).length, 1);

    // 9. A text that the user approved stays, also when the facts are read again. The new facts are saved.
    await db.updateLeadStatus(ready.id, 'approved', { draft: { ...ready.draft!, message: 'My own words.', editedAt: new Date().toISOString() } }, 'operator');
    const complaint = { inputPlaceId: good.placeId, reviewId: 'fresh', text: 'I called twice and they never called back.', stars: 1, publishedAtDate: new Date(Date.now() + 1000).toISOString() };
    const checked = await withReviewRows(() => [complaint], async () => recheckLeads([(await db.getLead(ready.id))!]));
    assert.deepEqual([checked.checked, checked.newReviews, checked.errors], [1, 1, []]);
    assert.ok(checked.changes > 0, 'a new complaint is a change');
    const kept = (await db.getLead(ready.id))!;
    assert.deepEqual([kept.status, kept.draft?.message], ['approved', 'My own words.']);
    assert.equal(kept.raw.publicReviewSnippets![0].text, complaint.text);

    // 10. A lead that was written to comes back only when something new happened after that.
    const contacted = (await find(shared))!;
    await db.updateLeadStatus(contacted.id, 'approved', {}, 'operator');
    await db.updateLeadStatus(contacted.id, 'sent', {}, 'operator');
    await db.recordManualOutreachAttempt('processor_1', `email:${contacted.enrichment!.detectedEmail}`, contacted.id, 'email');
    const check = async () => withReviewRows(() => [], async () => recheckLeads([(await db.getLead(contacted.id))!]));
    await check();
    assert.equal((await db.getLead(contacted.id))!.status, 'sent', 'nothing new: it stays where it is');

    // 11. They opened the page that the email links to. No website shows that, so a new check has to keep it, but not for ever.
    const visits = async () => (await db.getLead(contacted.id))!.signalHarvest!.signals.filter((signal) => signal.kind === 'engagement');
    await recordPageView((await renderProofAsset({ leadId: contacted.id })).slug);
    const wanted = (await db.getLead(contacted.id))!;
    await check();
    assert.deepEqual((await visits()).map((signal) => signal.type), ['demo_viewed']);
    assert.deepEqual([(await db.getLead(contacted.id))!.finalScore, (await db.getLead(contacted.id))!.disposition], [wanted.finalScore, 'hot']);
    await db.updateLead(contacted.id, { signalHarvest: { ...wanted.signalHarvest!, signals: wanted.signalHarvest!.signals.map((signal) => (signal.kind === 'engagement' ? { ...signal, observedAt: daysAgo(50) } : signal)) } });
    await check();
    assert.deepEqual(await visits(), []);

    // 12. A check of many leads takes minutes. A lead that the user changed in that time is left alone until the next check.
    assert.equal((await withReviewRows(() => [], () => recheckLeads([wanted]))).checked, 0);

    // 13. The user offers something else. The facts stay, no page is read again, and everything speaks about the new service.
    const other = business(mailbox());
    await processLead(other, { runId });
    const before = (await find(other))!;
    assert.deepEqual([before.decisionSummary?.service, before.raw.pickedService ?? null], ['assistant', null]);
    let reads = 0;
    const answer = globalThis.fetch;
    globalThis.fetch = (async (input: any) => { reads++; return answer(input); }) as any;
    assert.equal(await offerService(before, 'web_app'), 'email_ready');
    const changed = (await find(other))!;
    assert.deepEqual([changed.status, changed.decisionSummary?.service, changed.raw.pickedService, reads], ['awaiting_approval', 'web_app', 'web_app', 0]);
    assert.match(changed.draft!.message, /no way to book a time[\s\S]*small web app where people see your free times/, 'a clue for that service comes before a question');
    assert.ok(!changed.draft!.message.includes(QUOTE), 'the missed call belongs to another service');
    assert.match(changed.decisionSummary!.oneExtraCustomerMath, /\$1,200/);
    assert.deepEqual(changed.signalHarvest, before.signalHarvest);

    // The choice stays when the business is checked again, and the app decides again when the user says so.
    await withReviewRows(() => [], async () => recheckLeads([(await db.getLead(changed.id))!]));
    assert.equal((await find(other))!.decisionSummary?.service, 'web_app');
    assert.equal(await offerService((await find(other))!, null), 'email_ready');
    assert.ok((await find(other))!.draft!.message.includes(QUOTE));

    // A lead that waits because nothing is known about its needs gets a message when the user chooses a service.
    assert.equal(await offerService((await find(quiet))!, 'maintenance'), 'by_hand');
    assert.match((await find(quiet))!.manualOutreachAsset!.message, /Who looks after your website/);

    // 14. The same through the address that the screen uses.
    globalThis.fetch = fetchBefore;
    const server = express().use(express.json(), leadsRouter).listen(0);
    try {
      const choose = async (id: string, service: unknown) => {
        const response = await fetch(`http://localhost:${(server.address() as any).port}/leads/${id}/service`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ service }) });
        return [response.status, ((await response.json()) as any).code ?? null];
      };
      assert.deepEqual(await choose(changed.id, 'ui_ux'), [200, null]);
      assert.equal((await find(other))!.decisionSummary?.service, 'ui_ux');
      assert.deepEqual(await choose(changed.id, 'free beer'), [400, 'UNKNOWN_SERVICE']);
      assert.deepEqual(await choose(changed.id, undefined), [400, 'UNKNOWN_SERVICE']);
      assert.deepEqual(await choose('nobody', 'website'), [404, null]);
      assert.deepEqual(await choose(contacted.id, 'website'), [409, 'SERVICE_IS_FIXED'], 'they already know what the message was about');
    } finally { server.close(); }
  } finally {
    globalThis.fetch = fetchBefore;
    LLMClient.generate = generate;
    Object.assign(dns, { lookup });
    resolver.resolveMx = resolveMx;
    for (const key of Object.keys(process.env)) if (!(key in env)) delete process.env[key];
    Object.assign(process.env, env);
  }
}
