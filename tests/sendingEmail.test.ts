import assert from 'node:assert';
import type { AddressInfo } from 'node:net';
import express from 'express';
import { answerError, forwardAsyncErrors } from '../server/middleware/asyncErrors';
import { db } from '../server/db/database';
import { leadsRouter } from '../server/routes/leads';
import { metricsRouter } from '../server/routes/metrics';
import { outreachRouter } from '../server/routes/outreach';
import { followSentEmails, forgetReportsForTesting } from '../server/services/outreach/deliveryReports';
import { sendLeadEmail } from '../server/services/outreach/emailSending';
import { emailHtml, sendcorexTiming } from '../server/services/outreach/sendcorex';
import { checkSuppression, clearSuppressionStoreForTesting, markDoNotContact } from '../server/services/outreach/suppressionAndOutcomeStore';
import type { LeadRecord, OutreachAttempt } from '../src/types';

const SETTINGS = {
  SENDCOREX_API_KEY: 'live-key', SENDCOREX_FROM_EMAIL: 'sam@mail.agency.example.com', SENDCOREX_REPLY_TO: 'sam@agency.example.com',
  OUTREACH_SENDER_MODE: 'hybrid', OUTREACH_PERSONAL_NAME: 'Sam Lee', OUTREACH_AGENCY_NAME: 'Sample Agency', OUTREACH_POSTAL_ADDRESS: '1 Test Street, Austin, TX 78701',
};
const SIGNATURE = 'Sam Lee\nSample Agency\n1 Test Street, Austin, TX 78701\n\nNot interested? Reply "no" and I will not write again.';
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const ago = (ms: number) => new Date(Date.now() - ms).toISOString();

let count = 0;
async function saveLead({ status = 'approved', email, raw = {}, enrichment = {}, text = 'I read a review <about> you & "calls".', ...lead }: any = {}): Promise<LeadRecord> {
  const id = `sending_${++count}`;
  const address = email || `owner@sending${count}.example.com`;
  const touch = (message: string, delayDays: number) => ({ subject: 'your missed calls', message: `Hello,\n\n${message}\n\n${SIGNATURE}`, delayDays });
  return db.createLead({
    id, runId: 'run_sending', status, priority: 'P1', createdAt: ago(0), updatedAt: ago(0), approvedAt: ago(1000),
    raw: {
      placeId: `place_${id}`, name: `Sending Plumbing ${count}`, category: 'Plumber', address: '1 Main St', city: 'Austin', country: 'US', phone: `(512) 555-${1000 + count}`,
      contactVerification: { email: 'provider_verified', emailConfirmed: { address, at: ago(DAY) } }, ...raw,
    },
    enrichment: { hasWebsite: true, detectedEmail: address, signals: [], summary: '', contactDiscovery: { emails: [{ kind: 'email', value: address, source: 'official_site' }], phones: [] }, ...enrichment },
    draft: { channel: 'email', languageNotes: '', sequence: { touch1: touch(text, 0), touch2: touch('Second.', 3), touch3: touch('Third.', 7), touch4: touch('Last.', 15) } },
    ...lead,
  } as unknown as LeadRecord);
}

/** SendCorex as its documentation describes it. */
function fakeSendcorex() {
  const state = {
    sent: [] as Array<{ headers: Record<string, string>; body: any }>,
    /** What the next calls of the send address answer instead of "accepted". */
    next: [] as Array<{ status: number; body: any } | 'timeout' | 'lost answer'>,
    answers: new Map<string, any>(),
    events: [] as any[], unsubscribed: [] as string[], logs: [] as any[],
    broken: null as string | null, testKey: false, reads: 0,
  };
  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  const reply = (input: any, init: any): Response => {
    const url = new URL(String(input));
    const body = JSON.parse(init.body);
    if (url.hostname === 'mail.sendcorex.com') {
      state.sent.push({ headers: init.headers, body });
      const special = state.next.shift();
      if (special === 'timeout') throw Object.assign(new Error('timeout'), { name: 'TimeoutError' });
      if (special && special !== 'lost answer') return json(special.body, special.status);
      const key = init.headers['Idempotency-Key'];
      const known = state.answers.get(key);
      const id = known?.id || `mail_${state.answers.size + 1}`;
      state.answers.set(key, { success: true, code: 'EMAIL_QUEUED_SUCCESS', id, recipients: 1, ...(state.testKey ? { test_mode: true } : { message_id: `<${id}@mail.agency.example.com>` }) });
      if (special === 'lost answer') throw new TypeError('fetch failed');
      return json(state.answers.get(key));
    }
    assert.equal(url.hostname, 'g.sendcorex.com');
    state.reads += 1;
    const [{ command, args }] = body.commands;
    if (state.broken) return json({ type: 'SUCCESS', results: [{ command, type: 'ERROR', code: state.broken, message: 'no' }] });
    const data = {
      list_feedback: () => ({ events: state.events.filter((event) => event.at >= args.since), next_cursor: 'end', has_more: false }),
      query_contacts: () => (args.cursor ? { contacts: state.unsubscribed.map((email) => ({ email, status: 'unsubscribed' })), has_more: false } : { contacts: [], has_more: true, next_cursor: 'second' }),
      get_logs: () => ({ logs: state.logs.filter((log) => args.ids.includes(log.id)), not_found: [] }),
      list_logs: () => ({ logs: state.logs.filter((log) => log.to === args.recipient && log.sent_at >= args.after), has_more: false }),
    }[command as 'list_feedback']();
    return json({ type: 'SUCCESS', results: [{ command, type: 'SUCCESS', data }] });
  };
  return { state, reply };
}

export async function testSendingEmail() {
  clearSuppressionStoreForTesting();
  const env = { ...process.env };
  const { pauseMs } = sendcorexTiming;
  sendcorexTiming.pauseMs = 1;
  const fetchBefore = globalThis.fetch;
  const { state, reply } = fakeSendcorex();
  globalThis.fetch = (async (input: any, init?: any) => (/sendcorex\.com/.test(String(input)) ? reply(input, init) : fetchBefore(input, init))) as typeof fetch;

  const app = express();
  app.use(express.json(), outreachRouter, leadsRouter, metricsRouter);
  forwardAsyncErrors(app);
  app.use(answerError);
  const server = app.listen(0);
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const ask = async (path: string, body?: unknown) => {
    const response = await fetchBefore(`${base}${path}`, body === undefined ? undefined : { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    return { status: response.status, body: await response.json() as any };
  };
  const send = (lead: LeadRecord, touch?: number) => ask(`/leads/${lead.id}/send-email`, touch ? { touch } : {});
  const attemptsOf = (lead: LeadRecord) => db.listOutreachAttemptsForLead(lead.id);
  const fresh = async (lead: LeadRecord) => (await db.getLead(lead.id))!;
  const sendingRow = async () => { const { services, warnings } = (await ask('/providers/health')).body; return { ...services.find((group: any) => group.job === 'Sending an email').steps[0], warnings: warnings.join('\n') }; };
  /** As if everything that went out so far had gone out long ago. */
  const letTimePass = async (ms: number, lead?: LeadRecord) => {
    const back = (value: string) => new Date(Date.parse(value) - ms).toISOString();
    for (const attempt of (db as any).memoryFallback.outreachAttempts as OutreachAttempt[]) {
      if (lead && attempt.leadId !== lead.id) continue;
      attempt.createdAt = back(attempt.createdAt);
      if (attempt.reportedAt) attempt.reportedAt = back(attempt.reportedAt);
    }
    for (const item of await db.listLeads()) if (item.id.startsWith('sending_') && item.sentAt && (!lead || item.id === lead.id)) await db.updateLead(item.id, { sentAt: back(item.sentAt) });
  };
  const nothingWentOut = async (lead: LeadRecord, reason: RegExp, touch?: number) => {
    const before = state.sent.length;
    const answer = await send(lead, touch);
    assert.match(String(answer.body.error), reason);
    assert.ok(answer.status >= 400);
    assert.equal(state.sent.length, before, `nothing goes to SendCorex: ${reason}`);
  };

  try {
    for (const name of Object.keys(process.env)) if (/^(SENDCOREX_|OUTREACH_)/.test(name)) delete process.env[name];

    // 1. Without a key the app works as before: the user sends by hand.
    const byHand = await saveLead();
    assert.deepEqual((await ask(`/leads/${byHand.id}/review-packet`)).body.emailSending, { on: false });
    assert.equal((await sendingRow()).state, 'not_set');
    await nothingWentOut(byHand, /SENDCOREX_API_KEY/);
    assert.equal((await ask(`/leads/${byHand.id}/mark-sent`, {})).status, 200);
    assert.equal((await ask(`/leads/${byHand.id}/send`, {}).catch(() => ({ status: 404 }))).status, 404, 'the old address, which only marked, is gone');

    // 2. A key alone is not enough: the reader has to see who writes, and the user hears what is missing.
    process.env.SENDCOREX_API_KEY = SETTINGS.SENDCOREX_API_KEY;
    const first = await saveLead();
    assert.match((await ask('/outreach/test-email', {})).body.error, /Missing in \.env: SENDCOREX_FROM_EMAIL/);
    await nothingWentOut(first, /SENDCOREX_FROM_EMAIL, SENDCOREX_REPLY_TO, OUTREACH_SENDER_MODE="hybrid", OUTREACH_PERSONAL_NAME, OUTREACH_AGENCY_NAME, OUTREACH_POSTAL_ADDRESS/);
    assert.match((await sendingRow()).warnings, /missing in \.env: SENDCOREX_FROM_EMAIL/);
    Object.assign(process.env, SETTINGS);
    assert.deepEqual((await ask(`/leads/${first.id}/review-packet`)).body.emailSending, { on: true, blocked: null, from: 'Sam Lee from Sample Agency', to: first.enrichment!.detectedEmail, sentToday: 0, dailyLimit: 5 });

    // The user sees an email of their own before a stranger gets one. It is no contact and costs nothing of the daily limit.
    const mine = await ask('/outreach/test-email', {});
    assert.deepEqual([mine.status, state.sent.at(-1)!.body.to, state.sent.at(-1)!.body.senderName], [200, SETTINGS.SENDCOREX_REPLY_TO, 'Sam Lee from Sample Agency']);
    assert.match(mine.body.message, /Sent a test email to sam@agency\.example\.com/);
    assert.ok(state.sent.at(-1)!.body.body.includes('1 Test Street, Austin, TX 78701'), 'it looks like a real one');
    assert.equal((await sendingRow()).detail, '0 of 5 in 24 hours, as "Sam Lee from Sample Agency"');
    state.next = [{ status: 403, body: { code: 'DOMAIN_NOT_VALIDATED' } }];
    assert.match((await ask('/outreach/test-email', {})).body.error, /not confirmed your sending domain/);

    // 3. A test key runs every check and delivers nothing, so the lead stays where it is.
    state.testKey = true;
    const tested = await send(first);
    assert.deepEqual([tested.status, tested.body.test], [200, true]);
    assert.match(tested.body.message, /delivered nothing/);
    assert.deepEqual([(await fresh(first)).status, (await attemptsOf(first)).length], ['approved', 0]);
    const testKey = state.sent.at(-1)!.headers['Idempotency-Key'];
    state.testKey = false;
    await new Promise((resolve) => setTimeout(resolve, 5));

    // 4. The real one: exactly the approved text, honest about who writes, and with a way out.
    const answer = await send(first);
    assert.equal(answer.status, 200, JSON.stringify(answer.body));
    const { headers, body } = state.sent.at(-1)!;
    assert.equal(headers.Authorization, 'Bearer live-key');
    assert.match(headers['Idempotency-Key'], /^[\w:.-]{1,255}$/);
    assert.notEqual(headers['Idempotency-Key'], testKey, 'the test before does not stand in the way');
    assert.deepEqual([body.to, body.from, body.senderName, body.replyTo, body.subject, body.unsubscribe, 'in_reply_to' in body],
      [first.enrichment!.detectedEmail, SETTINGS.SENDCOREX_FROM_EMAIL, 'Sam Lee from Sample Agency', SETTINGS.SENDCOREX_REPLY_TO, 'your missed calls', true, false]);
    assert.ok(body.body.includes('I read a review &lt;about&gt; you &amp; &quot;calls&quot;.'), body.body);
    assert.ok(body.body.includes('1 Test Street, Austin, TX 78701') && body.body.includes('href="[unsubscribe]"'));
    const sent = await fresh(first);
    const [attempt] = await attemptsOf(first);
    assert.deepEqual([sent.status, sent.deliveryStatus, sent.sentAt], ['sent', 'provider_accepted', attempt.createdAt]);
    assert.deepEqual([attempt.status, attempt.providerMessageId, attempt.messageId, attempt.touch], ['accepted', 'mail_3', '<mail_3@mail.agency.example.com>', 1]);
    await nothingWentOut(first, /went out already/);
    assert.equal(emailHtml('See https://a.example.com/p/x?a=1&b=2.\nBye').match(/<a href="https:\/\/a\.example\.com\/p\/x\?a=1&amp;b=2">/)?.length, 1, 'a link works, and the full stop is not part of it');

    // 5. What the app does not send. The user reads the reason and can still use their own mailbox.
    const guessed = await saveLead({ email: 'info@guessed.example.com', enrichment: { contactDiscovery: { emails: [{ kind: 'email', value: 'info@guessed.example.com', source: 'prospera_inference' }], phones: [] } } });
    await nothingWentOut(guessed, /guessed this address/);
    assert.equal((await ask(`/leads/${guessed.id}/mark-sent`, {})).status, 200);
    const personal = await saveLead({ email: 'sendingplumbing@gmail.com' });
    await nothingWentOut(personal, /personal mailbox/);
    await nothingWentOut(await saveLead({ email: 'old@check.example.com', raw: { contactVerification: { email: 'provider_verified', emailConfirmed: { address: 'old@check.example.com', at: ago(40 * DAY) } } } }), /more than 30 days ago/);
    await nothingWentOut(await saveLead({ raw: { contactVerification: { email: 'unverified' } } }), /no clear answer/);
    await nothingWentOut(await saveLead({ raw: { country: 'UK', city: 'Leeds', address: '1 High St, Leeds' } }), /sole trader/);
    await nothingWentOut(await saveLead({ raw: { isSynthetic: true } }), /sample lead/);
    await nothingWentOut(await saveLead({ status: 'awaiting_approval' }), /approve the email first/);
    const refused = await saveLead();
    await markDoNotContact({ website: 'https://no.example.com', email: refused.enrichment!.detectedEmail, reason: 'They said no' });
    await nothingWentOut(refused, /do-not-contact list/);
    const nameless = await saveLead();
    const draft = structuredClone(nameless.draft!);
    draft.sequence.touch1.message = 'Hello, do you miss calls?\n\nSam Lee, Sample Agency';
    await db.updateLead(nameless.id, { draft });
    await nothingWentOut(nameless, /postal address\. Add this at its end in the Message tab: 1 Test Street/);
    draft.sequence.touch1 = { ...first.draft!.sequence.touch1, subject: 'Re: your calls' };
    await db.updateLead(nameless.id, { draft });
    await nothingWentOut(nameless, /honest subject/);

    // A server that accepts everything does not send the email back, and the business published the address.
    const catchAll = await saveLead({ email: 'office@catchall.example.com', raw: { contactVerification: { email: 'unverified' } }, enrichment: { contactResearch: [{ provider: 'zerobounce', status: 'completed', email: 'office@catchall.example.com', emailStatus: 'catch_all', evidence: [], observedAt: ago(DAY) }] } });
    assert.equal((await send(catchAll)).status, 200);

    // 6. A refusal: nothing went out, the user reads what to do, and can try again.
    state.next = [{ status: 403, body: { error: 'Email content flagged as spam.', code: 'SPAM_DETECTED' } }];
    const spammy = await saveLead();
    const spam = await send(spammy);
    assert.deepEqual([spam.status, spam.body.code], [409, 'SPAM_DETECTED']);
    assert.match(spam.body.error, /looks like spam/);
    assert.deepEqual([(await fresh(spammy)).status, (await attemptsOf(spammy)).length], ['approved', 0]);
    state.next = [{ status: 422, body: { code: 'RECIPIENT_UNSUBSCRIBED', unsubscribed: ['x'] } }];
    assert.equal((await send(spammy)).status, 409);
    assert.equal((await checkSuppression({ phone: spammy.raw.phone })).doNotContact, true, 'who unsubscribed is never contacted again, on any way');

    // 7. No clear answer. The same email never goes out twice, whatever happened to the answer.
    const unclear = await saveLead();
    state.next = ['lost answer', 'timeout', { status: 500, body: { code: 'INTERNAL_SERVER_ERROR' } }];
    const nobodyKnows = await send(unclear);
    assert.deepEqual([nobodyKnows.status, nobodyKnows.body.code], [502, 'SEND_UNCLEAR']);
    assert.deepEqual([(await fresh(unclear)).status, (await attemptsOf(unclear))[0].status], ['approved', 'sending']);
    assert.equal((await ask(`/leads/${unclear.id}/mark-sent`, {})).status, 409, 'it is not contacted a second time by hand either');
    assert.equal((await ask(`/leads/${unclear.id}/review-packet`)).body.emailSending.blocked, null);
    assert.equal((await send(unclear)).status, 200);
    const keys = new Set(state.sent.slice(-4).map((item) => `${item.body.to} ${item.headers['Idempotency-Key']}`));
    assert.equal(keys.size, 1, 'all four requests carry the same key, so SendCorex sends one email');
    assert.equal((await fresh(unclear)).status, 'sent');

    // Two clicks at the same time are one email.
    const impatient = await saveLead();
    const before = state.sent.length;
    const clicks = await Promise.all([send(impatient), send(impatient)]);
    assert.deepEqual(clicks.map((item) => item.status).sort(), [200, 409]);
    assert.equal(state.sent.length, before + 1);

    // 8. A new address starts slowly.
    const [fifth, sixth] = [await saveLead(), await saveLead()];
    const together = await Promise.allSettled([sendLeadEmail(fifth.id), sendLeadEmail(sixth.id)]);
    assert.deepEqual(together.map((item) => item.status), ['fulfilled', 'rejected'], 'one place is left, also when both are clicked at the same moment');
    await nothingWentOut(sixth, /5 emails went out in the last 24 hours/);
    assert.deepEqual([(await sendingRow()).state, (await sendingRow()).detail], ['used_up', '5 of 5 in 24 hours, as "Sam Lee from Sample Agency"']);

    // 9. A follow-up goes into the same conversation, only when it is due, and only after a first email from here.
    await nothingWentOut(first, /not due/, 2);
    await letTimePass(4 * DAY);
    const queue = (await ask('/outreach/follow-ups')).body.queue as any[];
    const due = queue.filter((item) => item.status === 'due').length;
    assert.ok(due > 0);
    assert.equal((await ask('/operator-overview')).body.followUpsDue, due, 'the Summary shows how many follow-ups wait');
    const followUp = queue.find((item) => item.leadId === first.id);
    assert.deepEqual([followUp.touch, followUp.status, followUp.sending.blocked, followUp.contact], [2, 'due', null, first.enrichment!.detectedEmail]);
    assert.match(queue.find((item) => item.leadId === byHand.id).sending.blocked, /from your own mailbox, so send this one as a reply from there/);
    await nothingWentOut(byHand, /own mailbox/, 2);
    assert.equal((await send(first, 2)).status, 200);
    assert.deepEqual([state.sent.at(-1)!.body.in_reply_to, state.sent.at(-1)!.body.references, state.sent.at(-1)!.body.subject], ['<mail_3@mail.agency.example.com>', [], 'your missed calls']);
    await nothingWentOut(first, /not due/, 2);
    await letTimePass(5 * DAY);
    assert.equal((await send(first, 3)).status, 200);
    assert.equal(state.sent.at(-1)!.body.references.length, 1);

    // 10. What became of them. Without that knowledge nothing goes out.
    forgetReportsForTesting();
    state.broken = 'MISSING_SCOPE';
    await nothingWentOut(sixth, /Nothing was sent\. The SendCorex key may not read .* feedback:read/);
    state.broken = null;
    const idOf = async (lead: LeadRecord) => (await attemptsOf(lead))[0].providerMessageId!;
    const refusedByServer = catchAll;
    state.events = [
      { email_id: await idOf(refusedByServer), kind: 'blocked', diagnostic: '554 5.7.1 blocked by policy', at: ago(HOUR) },
      { email_id: 'an email of another app', kind: 'complaint', at: ago(HOUR) },
    ];
    state.unsubscribed = [impatient.enrichment!.detectedEmail!.toUpperCase()];
    state.logs = [{ id: await idOf(unclear), to: unclear.enrichment!.detectedEmail, status: 'delivered', message_id: '<real@id>', sent_at: ago(HOUR) }];
    await followSentEmails();
    const back = await fresh(refusedByServer);
    assert.deepEqual([back.status, back.sentAt ?? null, (await attemptsOf(back))[0].status], ['awaiting_approval', null, 'failed'], 'nobody read it, so the lead waits for the user again');
    await db.updateLeadStatus(back.id, 'approved', {}, 'operator');
    await nothingWentOut(back, /did not take the last email/);
    assert.equal((await fresh(impatient)).status, 'not_interested');
    assert.equal((await checkSuppression({ phone: impatient.raw.phone })).doNotContact, true, 'the unsubscribe link counts like a no');
    assert.deepEqual([(await attemptsOf(unclear))[0].status, (await attemptsOf(unclear))[0].messageId], ['delivered', '<real@id>']);
    // The page with all sent emails shows the same.
    const sentPage = async () => (await ask('/outreach/sent-emails')).body;
    const resultsOf = async (lead: LeadRecord) => (await sentPage()).emails.filter((item: any) => item.leadId === lead.id).map((item: any) => item.result);
    assert.deepEqual([await resultsOf(refusedByServer), await resultsOf(impatient), await resultsOf(unclear), await resultsOf(byHand)], [['came_back'], ['unsubscribed'], ['arrived'], ['by_hand']]);
    const { limit } = await sentPage();
    assert.deepEqual([limit.sentToday, limit.dailyLimit, limit.waiting], [1, 5, null]);
    const reads = state.reads;
    await followSentEmails();
    assert.deepEqual([(await fresh(back)).status, state.reads > reads], ['approved', true], 'reading the same reports again changes nothing');

    // Somebody who already talks with the user pressed the link: no more emails, but the talk stays.
    await db.updateLeadStatus(unclear.id, 'interested', {}, 'operator');
    state.unsubscribed.push(unclear.enrichment!.detectedEmail!);
    await followSentEmails();
    assert.deepEqual([(await fresh(unclear)).status, (await checkSuppression({ email: unclear.enrichment!.detectedEmail })).doNotContact], ['interested', true]);

    // 11. An open email is settled with the sending log, also when the user never comes back to it.
    const forgotten = await saveLead();
    state.next = ['timeout', 'timeout', 'timeout'];
    assert.equal((await send(forgotten)).status, 502);
    // A refusal says nothing about the try before it, which may be out.
    const lost = await saveLead();
    state.next = ['timeout', { status: 429, body: { code: 'DAILY_LIMIT' } }];
    assert.match((await send(lost)).body.error, /limit for today is reached.* An earlier try got no answer/);
    state.next = [{ status: 429, body: { code: 'DAILY_LIMIT' } }];
    assert.match((await send(lost)).body.error, /An earlier try got no answer/);
    await letTimePass(2 * HOUR);
    state.logs.push({ id: 'found_in_log', to: forgotten.enrichment!.detectedEmail, status: 'delivered', message_id: '<found@log>', sent_at: ago(2 * HOUR - 5000) });
    await followSentEmails();
    assert.deepEqual([(await fresh(forgotten)).status, (await attemptsOf(forgotten))[0].providerMessageId], ['sent', 'found_in_log']);
    assert.equal((await attemptsOf(lost))[0].status, 'sending', 'it may still wait for its next try');
    await letTimePass(23 * HOUR);
    await followSentEmails();
    assert.deepEqual([(await fresh(lost)).status, (await attemptsOf(lost)).length], ['approved', 0], 'it never went out, so it can be sent');

    // 12. Too many dead addresses or one complaint: the app rests for a week.
    const overview = async () => (await ask('/operator-overview')).body;
    assert.equal((await overview()).complaintRate, 0);
    state.events.push({ email_id: await idOf(fifth), kind: 'complaint', at: ago(HOUR) });
    forgetReportsForTesting();
    await nothingWentOut(sixth, /marked one of your emails as spam/);
    assert.equal((await checkSuppression({ phone: fifth.raw.phone })).doNotContact, true);
    assert.deepEqual([(await sendingRow()).state, (await overview()).complaintRate > 0], ['paused', true]);
    assert.match((await sentPage()).limit.waiting, /marked one of your emails as spam/);
    assert.deepEqual(await resultsOf(fifth), ['complaint']);
    state.events.at(-1).at = ago(9 * DAY);
    await letTimePass(8 * DAY);
    const dead = [await saveLead(), await saveLead(), await saveLead()];
    for (const lead of dead) assert.equal((await send(lead)).status, 200);
    for (const lead of dead) state.events.push({ email_id: await idOf(lead), kind: 'bounce_hard', diagnostic: '550 5.1.1 no such user', at: ago(3000) }, { email_id: await idOf(lead), kind: 'bounce_soft', at: ago(2000) });
    // The search for another address reads websites, which a test does not do.
    for (const lead of dead) await db.claimLeadStage(lead.raw.placeId!, 'full_pipeline', 'somebody else', 60_000);
    await followSentEmails();
    assert.deepEqual((await attemptsOf(dead[0])).map((item) => [item.status, item.report]), [['failed', 'bounce_hard']], 'the worst report counts');
    await nothingWentOut(sixth, /3 of your last \d+ emails came back/);
    await letTimePass(8 * DAY);
    assert.equal((await send(sixth)).status, 200, 'after the rest it goes on');
  } finally {
    globalThis.fetch = fetchBefore;
    sendcorexTiming.pauseMs = pauseMs;
    forgetReportsForTesting();
    clearSuppressionStoreForTesting();
    // The suites after this one count leads and contacts.
    const memory = (db as any).memoryFallback;
    for (const id of Object.keys(memory.leads)) if (id.startsWith('sending_')) delete memory.leads[id];
    memory.outreachAttempts = memory.outreachAttempts.filter((attempt: OutreachAttempt) => !attempt.leadId.startsWith('sending_'));
    for (const key of Object.keys(process.env)) if (!(key in env)) delete process.env[key];
    Object.assign(process.env, env);
    server.close();
  }
}
