import assert from 'node:assert/strict';
import dns from 'node:dns/promises';
import type { AddressInfo } from 'node:net';
import express from 'express';
import { classifyInboundMessage, processInboundReply } from '../agents/replyClassifier';
import { LLMClient } from '../lib/core/llmClient';
import { db } from '../server/db/database';
import { answerError, forwardAsyncErrors } from '../server/middleware/asyncErrors';
import { metricsRouter } from '../server/routes/metrics';
import { outreachRouter } from '../server/routes/outreach';
import { repliesRouter } from '../server/routes/replies';
import { listDueManualFollowUps } from '../server/services/outreach/followUpScheduler';
import { checkSuppression, clearSuppressionStoreForTesting, markDoNotContact } from '../server/services/outreach/suppressionAndOutcomeStore';
import type { LeadRecord, RunRecord } from '../src/types';

const DAY = 86_400_000;
const runId = 'run_replies';
let count = 0;

/** A lead that got its first email today. The second one is due in three days. */
async function contactedLead(extra: { raw?: Record<string, unknown>; enrichment?: Record<string, unknown> } = {}): Promise<LeadRecord> {
  const id = `reply_lead_${++count}`;
  const now = new Date().toISOString();
  const touch = (message: string, delayDays: number) => ({ subject: 'your missed calls', message, delayDays });
  const lead = await db.createLead({
    id, runId, status: 'approved', priority: 'P1', createdAt: now, updatedAt: now,
    raw: {
      placeId: `place_${id}`, name: `Reply Plumbing ${count}`, category: 'Plumber', address: '1 Main St', city: 'Austin', country: 'US',
      phone: `(512) 555-02${10 + count}`, website: `https://reply${count}.example.com/`, ...extra.raw,
    },
    enrichment: { hasWebsite: true, detectedEmail: `owner@reply${count}.example.com`, signals: [], summary: '', ...extra.enrichment },
    draft: { channel: 'email', languageNotes: '', sequence: { touch1: touch('First.', 0), touch2: touch('Second.', 3), touch4: touch('Last.', 15) } },
  } as unknown as LeadRecord);
  const email = lead.enrichment!.detectedEmail!;
  await db.claimAndMarkOutreachSent(`sent:${id}`, `email:${email}`, id, 'email', { sentAt: now });
  return (await db.getLead(id))!;
}

const followUpOf = async (id: string, inDays: number) =>
  (await listDueManualFollowUps(new Date(Date.now() + inDays * DAY))).find((item) => item.leadId === id);

export async function testReplies() {
  clearSuppressionStoreForTesting();
  const { generate } = LLMClient;
  const { lookup } = dns;
  const resolver = dns.Resolver.prototype as any;
  const { resolveMx } = resolver;
  const fetchBefore = globalThis.fetch;
  const env = { ...process.env };
  let aiAnswer: Record<string, unknown> | null = null;
  (LLMClient as any).generate = async () => {
    if (!aiAnswer) throw new Error('the AI is not available');
    return aiAnswer;
  };
  const app = express();
  app.use(express.json());
  app.use('/replies', repliesRouter);
  app.use(outreachRouter, metricsRouter);
  app.use(answerError);
  forwardAsyncErrors(app);
  const server = app.listen(0);
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const ask = async (path: string, body?: unknown) => {
    const response = await fetchBefore(`${base}${path}`, body === undefined ? {} : { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    return { status: response.status, body: await response.json() as any };
  };

  try {
    await db.createRun({
      id: runId, category: 'plumber', city: 'Austin', country: 'US', mode: 'reviews', limit: 5, status: 'completed',
      totalLeadsFound: 0, leadsProcessed: 0, startedAt: new Date().toISOString(),
    } satisfies RunRecord);

    // 1. A message that comes in by itself, for example on WhatsApp. Only clear words may block a business for good.
    const readings: Array<[string, string]> = [
      ['Can you stop by on Monday?', 'interested'],
      ['Not interested right now, ask me again in spring', 'not_now'],
      ['We are not interested in a new website, but the missed calls are a problem', 'question'],
      ["We don't need a website. What does the text message thing cost?", 'question'],
      ['Call me at 512-550-0143, I am interested', 'interested'],
      ['Our budget is $550 a month. How does it work?', 'question'],
      ['Sorry, your mail was in my spam folder. Tell me more', 'question'],
      ['How much is it?', 'question'],
      ["I'll pass this on to my manager, please reach out to her", 'referral'],
      ['Not interested', 'not_interested'],
      ['No', 'unsubscribe'],
      ['no thanks.', 'unsubscribe'],
      ['STOP', 'unsubscribe'],
      ['Please stop texting me', 'unsubscribe'],
      ['Take me off your list', 'unsubscribe'],
      ['This is spam, leave us alone', 'hostile'],
      ['I am out of the office until January 4', 'auto_reply'],
      ['band karo', 'unsubscribe'],
      ['Bhai mat bhejo ye messages', 'unsubscribe'],
      ['We already have a demo lined up elsewhere', 'not_now'],
      ["We've already booked a call with another company", 'not_now'],
      // What we wrote ourselves is no answer. Only the new part above the quote counts.
      ['Sounds good, I am interested.\n\nOn Mon, Dec 14, 2026 at 9:02 AM Sam Reed wrote:\n> Not interested? Reply "no" and I will not write again. Unsubscribe', 'interested'],
      ['How much is it?\n\n-----Original Message-----\nFrom: Sam\nIf you want to opt out, reply no.', 'question'],
    ];
    for (const [text, category] of readings) assert.equal((await classifyInboundMessage(text)).category, category, text);

    // 2. Whatever a person answers, the follow-ups end. "A follow-up after a reply is the single most damaging error."
    for (const [text, status] of [['Yes, I am interested', 'interested'], ['How does it work?', 'replied'], ['Try again next month', 'replied']]) {
      const lead = await contactedLead();
      assert.equal((await followUpOf(lead.id, 4))?.touch, 2, 'the second message is planned before the answer');
      const reply = await processInboundReply({ leadId: lead.id, messageText: text, channel: 'whatsapp' });
      const after = (await db.getLead(lead.id))!;
      assert.deepEqual([after.status, after.salesOutcome?.status], [status, status], `the answer "${text}" moves the lead, and the reports count it`);
      assert.ok(after.salesOutcome?.repliedAt && after.salesOutcome.contactedAt);
      assert.equal(await followUpOf(lead.id, 30), undefined, `no follow-up after "${text}"`);
      assert.equal(reply.requiresHumanReview, true, 'it waits for the user');
      assert.equal((await checkSuppression({ leadId: lead.id })).doNotContact, false);
    }

    // 3. The AI alone does not block a business. It stops the follow-ups, and the user decides.
    aiAnswer = { category: 'not_interested', confidence: 0.7, sentiment: 'negative', extractedIntent: 'maybe a no', suggestedAction: 'stop' };
    const unclear = await contactedLead();
    const unclearReply = await processInboundReply({ leadId: unclear.id, messageText: 'We have someone who does that.', channel: 'whatsapp' });
    aiAnswer = null;
    assert.deepEqual([(await db.getLead(unclear.id))!.status, unclearReply.requiresHumanReview], ['replied', true]);
    assert.equal((await checkSuppression({ leadId: unclear.id })).doNotContact, false);
    assert.equal((await ask(`/replies/${unclearReply.id}/resolve`, { handledBy: 'me', actionTaken: 'suppressed_lead' })).status, 200);
    assert.equal((await checkSuppression({ phone: unclear.raw.phone })).doNotContact, true, '"Will not contact them again" really blocks the business');
    assert.equal((await db.getLead(unclear.id))!.status, 'not_interested');

    // 4. Answers by email come to the mailbox of the user, who records them here.
    const yes = await contactedLead();
    assert.ok((await ask('/replies/leads')).body.leads.some((item: any) => item.leadId === yes.id && item.contact === yes.enrichment!.detectedEmail));
    assert.equal((await ask('/replies', { leadId: yes.id, category: 'maybe' })).status, 400);
    assert.equal((await ask('/replies', { leadId: 'nobody', category: 'interested' })).status, 404);
    const saved = await ask('/replies', { leadId: yes.id, category: 'interested', messageText: 'Yes, please send it over.\n\n> Not interested? Reply "no" and I will not write again.' });
    assert.equal(saved.status, 201, JSON.stringify(saved.body));
    assert.deepEqual([saved.body.reply.category, saved.body.lead.status], ['interested', 'interested'], 'the user read the email, so nobody guesses what it means');
    const queued = (await ask('/replies/queue')).body.queue.find((item: any) => item.leadId === yes.id);
    assert.equal(queued.leadName, yes.raw.name, 'the queue says who it is');
    assert.ok(Date.parse(queued.slaTargetAt) <= Date.now() + 60 * 60_000, 'an interested business is answered within the hour');
    await ask(`/replies/${queued.id}/resolve`, { handledBy: 'me', actionTaken: 'booked_meeting' });
    assert.equal((await db.getLead(yes.id))!.status, 'meeting_booked', 'the board shows the meeting');

    const no = await contactedLead();
    await ask('/replies', { leadId: no.id, category: 'not_interested' });
    assert.equal((await db.getLead(no.id))!.status, 'not_interested');
    for (const key of [{ email: no.enrichment!.detectedEmail }, { phone: no.raw.phone }, { website: no.raw.website }]) {
      assert.equal((await checkSuppression(key)).doNotContact, true, `a no that was recorded by hand blocks ${JSON.stringify(key)}`);
    }

    // The database is down at the moment they say no. Nobody may be told that the block is saved.
    const { suppressOutreachContact } = db;
    const lost = await contactedLead();
    (db as any).suppressOutreachContact = async () => { throw new Error('the database does not answer'); };
    const unsaved = await ask('/replies', { leadId: lost.id, category: 'unsubscribe' });
    assert.equal(unsaved.status, 201, 'the answer itself is kept');
    assert.deepEqual([unsaved.body.reply.status, unsaved.body.reply.requiresHumanReview], ['pending', true], 'it stays on the list until the block is saved');
    assert.match(unsaved.body.reply.actionTaken, /could not be saved/i);
    assert.equal(await followUpOf(lost.id, 30), undefined, 'the follow-ups end all the same');
    assert.equal((await ask('/outreach/opt-out', { channel: 'email', contact: 'lost@example.com' })).status, 503, 'the user reads that it did not work');
    const again1 = await ask(`/replies/${unsaved.body.reply.id}/resolve`, { handledBy: 'me', actionTaken: 'suppressed_lead' });
    assert.equal(again1.status, 503);
    // Saved, but the database does not have it afterwards: that is not saved either.
    (db as any).suppressOutreachContact = async () => ({});
    await assert.rejects(markDoNotContact({ email: 'nowhere@example.com', reason: 'no' }), /could not be saved/i);
    db.suppressOutreachContact = suppressOutreachContact;
    assert.equal((await ask(`/replies/${unsaved.body.reply.id}/resolve`, { handledBy: 'me', actionTaken: 'suppressed_lead' })).status, 200, 'the second try works');
    assert.equal((await db.getLead(lost.id))!.status, 'not_interested');
    clearSuppressionStoreForTesting();
    assert.equal((await checkSuppression({ email: lost.enrichment!.detectedEmail })).doNotContact, true, 'the block is in the database, so a restart keeps it');

    // 5. An out-of-office message is no answer. The next message waits a week.
    const away = await contactedLead();
    await ask('/replies', { leadId: away.id, category: 'auto_reply' });
    assert.equal((await db.getLead(away.id))!.status, 'sent');
    assert.equal((await followUpOf(away.id, 4))?.status, 'scheduled');
    assert.equal((await followUpOf(away.id, 7.1))?.status, 'due');

    // 6. The email came back, so nobody has read it: another address, and without one a call.
    (dns as any).lookup = async () => [{ address: '203.0.113.31', family: 4 }];
    resolver.resolveMx = async () => [{ exchange: 'mx.example.com', priority: 1 }];
    const sites = new Map<string, string>();
    globalThis.fetch = (async (input: any) => {
      const html = sites.get(String(input?.url || input));
      return new Response(html ?? 'not found', { status: html ? 200 : 404, headers: { 'content-type': 'text/html' } });
    }) as any;
    for (const key of Object.keys(process.env)) if (/^(FIRECRAWL|TAVILY|SERPAPI|HUNTER|QUICKEMAIL|ZEROBOUNCE|GOOGLE_|COMPANIES_HOUSE|PUBLIC_BASE_URL|PAGESPEED)/.test(key)) delete process.env[key];
    Object.assign(process.env, { WEBSITE_HEADLESS_FIRST: 'false', OUTREACH_SENDER_MODE: 'personal', OUTREACH_PERSONAL_NAME: 'Sam Reed' });
    const review = { text: 'Called three times and nobody picked up.', rating: 1, publishedAt: new Date(Date.now() - 20 * DAY).toISOString(), reviewId: 'r1', sourceUrl: 'https://www.google.com/maps/reviews/1', source: 'apify_google_maps' };
    const bounced = async (n: number, addresses: string[]) => {
      const website = `https://203.0.113.${n}/`;
      sites.set(website, `<html><head><title>Reply Plumbing</title><meta name="viewport" content="width=device-width"><script>gtag('config','AW-123456789');</script></head><body><h1>Reply Plumbing Austin</h1><p>${'We repair pipes and heaters with a careful crew, and we tell you the price before we start. '.repeat(5)}</p>
        <a href="tel:+1512555021${n}">Call us</a>${addresses.map((email) => `<a href="mailto:${email}">${email}</a>`).join(' ')}</body></html>`);
      const lead = await contactedLead({
        raw: { website, name: 'Reply Plumbing', placeId: `ChIJ${String.fromCharCode(65 + n).repeat(23)}`, rating: 4.3, userRatingsTotal: 180, verificationStatus: 'directory_verified', entityType: 'commercial_business', commercialEligibility: 'eligible', publicReviewSnippets: [review], sourceObservations: [{ source: 'apify_maps', observedAt: new Date().toISOString() }] },
        enrichment: { detectedEmail: addresses[0] },
      });
      const answer = await ask('/replies', { leadId: lead.id, category: 'bounce_notification' });
      assert.equal(answer.status, 201, JSON.stringify(answer.body));
      return (await db.getLead(lead.id))!;
    };
    const second = await bounced(41, ['replyplumbingold@gmail.com', 'replyplumbing@gmail.com']);
    assert.equal(second.status, 'awaiting_approval', second.errorMessage || second.nurtureReason || '');
    assert.equal(second.enrichment!.detectedEmail, 'replyplumbing@gmail.com', 'the other address on the website is used');
    assert.equal(second.sentAt ?? null, null);
    assert.equal(await followUpOf(second.id, 30), undefined, 'no follow-up goes to the dead address');
    const callOnly = await bounced(42, ['replyplumbingaustin@gmail.com']);
    assert.deepEqual([callOnly.status, callOnly.manualOutreachAsset?.type], ['qualified_no_contact', 'phone_script'], 'without another address the lead is not lost');
    globalThis.fetch = fetchBefore;

    // The new address can be used at once: the message that came back does not start the 30-day pause.
    await db.updateLeadStatus(second.id, 'approved', {}, 'operator');
    const sentAgain = await ask(`/leads/${second.id}/mark-sent`, {});
    assert.equal(sentAgain.status, 200, JSON.stringify(sentAgain.body));
    assert.equal((await ask(`/leads/${second.id}/mark-sent`, {})).status, 400, 'one click sends once');
    const overview = (await ask('/operator-overview')).body;
    assert.ok(overview.bounceRate > 0 && overview.bounceRate < 1, `the share of emails that came back is measured: ${overview.bounceRate}`);

    // A sample lead shows how the app looks. It is no result, so no report counts it.
    const totals = async () => { const { totalLeads, contacted, funnel } = (await ask('/sales/metrics')).body; return [totalLeads, contacted, funnel.stages.discovered]; };
    const beforeSample = await totals();
    const sample = await contactedLead({ raw: { isSynthetic: true } });
    assert.deepEqual(await totals(), beforeSample);
    assert.equal((await ask(`/leads/${sample.id}/manual-outreach`, { channel: 'phone' })).status, 400, 'nobody can call an invented business');

    // 7. A second round, months later, starts with its own first message.
    const again = await contactedLead();
    await new Promise((resolve) => setTimeout(resolve, 5));
    await db.updateLeadStatus(again.id, 'nurture', { sentAt: null });
    await db.updateLeadStatus(again.id, 'awaiting_approval', { enrichment: { ...again.enrichment!, detectedEmail: 'new@reply.example.com' } });
    await db.updateLeadStatus(again.id, 'approved', {}, 'operator');
    const round = await ask(`/leads/${again.id}/mark-sent`, {});
    assert.equal(round.status, 200, `a lead can be contacted again after something new happened: ${JSON.stringify(round.body)}`);
    assert.equal((await followUpOf(again.id, 4))?.touch, 2, 'the messages of the first round do not count');

    // 8. A wrong click can be taken back, step by step, with everything that it caused.
    const undoOf = async (id: string) => (await ask(`/leads/${id}/undo-result`)).body.undo;
    const undo = async (id: string, status: string) => ask(`/leads/${id}/undo-result`, { status });
    const mistake = await contactedLead();
    const neighbour = await contactedLead({ raw: { phone: mistake.raw.phone } });
    const reachable = async (lead: LeadRecord) => !(await checkSuppression({ email: lead.enrichment!.detectedEmail, website: lead.raw.website, cooldownDays: 0 })).doNotContact;
    const contactedBefore = (await totals())[1];
    assert.equal((await ask('/replies', { leadId: mistake.id, category: 'not_interested', messageText: 'No thanks.' })).status, 201);
    assert.equal(await reachable(mistake), false);
    const offered = await undoOf(mistake.id);
    assert.deepEqual([offered.status, offered.back, offered.reason, offered.blocked, offered.forgetsContact], ['not_interested', 'sent', 'They answered: not interested', null, false]);
    assert.ok(Date.parse(offered.at) > 0, 'it says since when');
    assert.equal((await undo(mistake.id, 'lost')).status, 409, 'an old window does not take back something else');
    const back = await undo(mistake.id, 'not_interested');
    assert.deepEqual([back.status, back.body.status, back.body.salesOutcome ?? null], [200, 'sent', null], JSON.stringify(back.body));
    assert.equal(await reachable(mistake), true, 'the do-not-contact entry is gone');
    assert.equal((await db.listInboundReplies()).filter((reply) => reply.leadId === mistake.id).length, 0, 'the answer that nobody gave is gone');
    assert.equal((await followUpOf(mistake.id, 4))?.touch, 2, 'the follow-ups go on');
    const mark = await undoOf(mistake.id);
    assert.deepEqual([mark.status, mark.back, mark.forgetsContact], ['sent', 'approved', true]);
    const neverSent = (await undo(mistake.id, 'sent')).body;
    assert.deepEqual([neverSent.status, neverSent.sentAt ?? null, (await db.listOutreachAttemptsForLead(mistake.id)).length], ['approved', null, 0]);
    assert.equal((await totals())[1], contactedBefore - 1, 'no report counts a contact that never was');
    assert.equal(await undoOf(mistake.id), null, 'an approval is no result');
    assert.equal((await undo(mistake.id, 'approved')).status, 409);

    // Only this mistake goes. Another business with the same phone number said no for itself.
    for (const lead of [mistake, neighbour]) {
      if (lead === mistake) assert.equal((await ask(`/leads/${lead.id}/mark-sent`, {})).status, 200, 'it can be sent for real now');
      assert.equal((await ask(`/leads/${lead.id}/outcome`, { status: 'not_interested' })).status, 200);
    }
    await undo(mistake.id, 'not_interested');
    assert.equal((await checkSuppression({ phone: mistake.raw.phone, cooldownDays: 0 })).doNotContact, true);

    // Won is no dead end either, and the step before keeps its dates.
    const won = await contactedLead();
    for (const status of ['interested', 'meeting_booked', 'proposal_sent', 'won']) assert.equal((await ask(`/leads/${won.id}/outcome`, { status })).status, 200);
    const notWon = (await undo(won.id, 'won')).body;
    assert.deepEqual([notWon.status, notWon.salesOutcome.status, notWon.salesOutcome.closedAt], ['proposal_sent', 'proposal_sent', null]);
    assert.ok(notWon.salesOutcome.repliedAt);

    // What the business did itself stays.
    const { neverContactAgain, UNSUBSCRIBED } = await import('../server/services/outreach/outcomes');
    const left = await contactedLead();
    await neverContactAgain(left, UNSUBSCRIBED);
    assert.match((await undoOf(left.id)).blocked, /They unsubscribed/);
    assert.equal((await undo(left.id, 'not_interested')).status, 409);
    const wrote = await contactedLead();
    await processInboundReply({ leadId: wrote.id, messageText: 'STOP', channel: 'whatsapp' });
    assert.equal((await db.getLead(wrote.id))!.status, 'not_interested');
    assert.equal((await undo(wrote.id, 'not_interested')).status, 409, 'their own message is no wrong click');
    for (const lead of [left, wrote]) assert.equal(await reachable(lead), false);

    // An email that the app sent went out, so only the result can be taken back.
    const real = await contactedLead();
    await db.updateOutreachAttempt(`sent:${real.id}`, { status: 'accepted', providerMessageId: 'mail_1' });
    assert.match((await undoOf(real.id)).blocked, /The app sent/);
    assert.equal((await undo(real.id, 'sent')).status, 409);
    await db.releaseEmail(`sent:${real.id}`);

    // Older versions kept no steps. Such a lead goes back to the approval.
    const old = await contactedLead();
    const { id: _id, ...without } = old;
    const legacy = await db.createLead({ ...without, id: 'reply_lead_old', raw: { ...old.raw, placeId: 'place_old', website: 'https://old.example.com/', phone: '(512) 555-0299' }, status: 'not_interested', sentAt: old.sentAt } as LeadRecord);
    assert.deepEqual([(await undoOf(legacy.id)).back, (await undo(legacy.id, 'not_interested')).body.status], ['awaiting_approval', 'awaiting_approval']);
  } finally {
    globalThis.fetch = fetchBefore;
    LLMClient.generate = generate;
    Object.assign(dns, { lookup });
    resolver.resolveMx = resolveMx;
    for (const key of Object.keys(process.env)) if (!(key in env)) delete process.env[key];
    Object.assign(process.env, env);
    server.close();
  }
}
