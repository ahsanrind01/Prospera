import assert from 'node:assert';
import type { AddressInfo } from 'node:net';
import express from 'express';
import { processInboundReply } from '../agents/replyClassifier';
import { LLMClient } from '../lib/core/llmClient';
import { db } from '../server/db/database';
import { outreachRouter } from '../server/routes/outreach';
import { listDueManualFollowUps } from '../server/services/outreach/followUpScheduler';
import { checkSuppression, clearSuppressionStoreForTesting, markDoNotContact } from '../server/services/outreach/suppressionAndOutcomeStore';
import type { LeadRecord } from '../src/types';

let count = 0;

async function saveLead(status: string, raw: Record<string, unknown> = {}, enrichment: Record<string, unknown> = {}): Promise<LeadRecord> {
  const id = `outreach_rule_${++count}`;
  const now = new Date().toISOString();
  const touch = (message: string, delayDays: number) => ({ subject: 'your missed calls', message, delayDays });
  return db.createLead({
    id, runId: 'run_outreach_rules', status, priority: 'P1', createdAt: now, updatedAt: now,
    raw: { placeId: `place_${id}`, name: `Sample Plumbing ${count}`, category: 'Plumber', address: '1 Main St', city: 'Austin', country: 'US', phone: `(512) 555-01${10 + count}`, website: `https://sample${count}.example.com/`, ...raw },
    enrichment: { hasWebsite: true, detectedEmail: `owner@sample${count}.example.com`, signals: [], summary: '', ...enrichment },
    draft: { channel: 'email', languageNotes: '', sequence: { touch1: touch('First.', 0), touch2: touch('Second.', 3), touch4: touch('Last.', 15) } },
  } as unknown as LeadRecord);
}

export async function testOutreachRules() {
  clearSuppressionStoreForTesting();
  const app = express();
  app.use(express.json(), outreachRouter);
  const server = app.listen(0);
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const post = async (path: string, body: unknown = {}) => {
    const response = await fetch(`${base}${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    return { status: response.status, body: await response.json() as any };
  };
  const generate = LLMClient.generate;

  try {
    // 1. A first business email needs no permission in the US, and none to a registered company in the UK.
    const american = await saveLead('approved');
    const sent = await post(`/leads/${american.id}/mark-sent`);
    assert.equal(sent.status, 200, `a cold email to a US business can be marked as sent: ${JSON.stringify(sent.body)}`);
    assert.equal((await db.getLead(american.id))!.status, 'sent');
    assert.equal((await post(`/leads/${american.id}/mark-sent`)).status, 400, 'it can be sent only once');

    const company = { number: '01234567', name: 'SAMPLE PLUMBING LTD', status: 'active', url: 'https://example.com', matchedBy: 'number_on_website' };
    const british = await saveLead('approved', { country: 'UK', city: 'Leeds', phone: '0113 496 0101' }, { company });
    assert.equal((await post(`/leads/${british.id}/mark-sent`)).status, 200, 'a registered UK company can be emailed');

    // 2. A UK business without a registration may be a sole trader, who has to agree first.
    const soleTrader = await saveLead('approved', { country: 'UK', city: 'Leeds', phone: '0113 496 0102' });
    const refused = await post(`/leads/${soleTrader.id}/mark-sent`);
    assert.equal(refused.status, 403);
    assert.equal(refused.body.code, 'consent_required');
    assert.match(refused.body.error, /sole trader/i, 'the user reads why');
    await post('/outreach/consent', { channel: 'email', contact: soleTrader.enrichment!.detectedEmail, source: 'said yes on the phone' });
    assert.equal((await post(`/leads/${soleTrader.id}/mark-sent`)).status, 200, 'it can be sent after they agreed');

    // 3. The email promises "reply no and I will not write again". Every way of saying no has to keep that promise.
    (LLMClient as any).generate = async () => ({ category: 'unsubscribe', confidence: 1, sentiment: 'negative', extractedIntent: 'stop', suggestedAction: 'stop' });
    const unsubscribed = await saveLead('sent');
    await processInboundReply({ leadId: unsubscribed.id, messageText: 'no', channel: 'email' });
    for (const [name, key] of Object.entries({ email: { email: unsubscribed.enrichment!.detectedEmail }, phone: { phone: unsubscribed.raw.phone }, website: { website: `${unsubscribed.raw.website}?utm_source=google` } })) {
      assert.equal((await checkSuppression(key)).doNotContact, true, `a reply that says no blocks the ${name} of the business`);
    }
    const uninterested = await saveLead('sent');
    assert.equal((await post(`/leads/${uninterested.id}/outcome`, { status: 'not_interested' })).status, 200);
    assert.equal((await checkSuppression({ email: uninterested.enrichment!.detectedEmail })).doNotContact, true, 'an answer that was recorded by hand counts too');

    // The block holds for the whole website, but never for everybody who has a page on the same platform.
    await markDoNotContact({ website: 'https://www.smithplumbing.example.com/dallas?utm_source=google', reason: 'They said no' });
    assert.equal((await checkSuppression({ website: 'http://smithplumbing.example.com/' })).doNotContact, true, 'another page of the same business');
    await markDoNotContact({ website: 'https://www.facebook.com/profile.php?id=111', reason: 'They said no' });
    assert.equal((await checkSuppression({ website: 'https://facebook.com/profile.php?id=111&ref=page' })).doNotContact, true, 'the same page on Facebook');
    assert.equal((await checkSuppression({ website: 'https://facebook.com/profile.php?id=222' })).doNotContact, false, 'another business on Facebook');
    await markDoNotContact({ website: 'https://sites.google.com/view/smith-roofing/home', reason: 'They said no' });
    assert.equal((await checkSuppression({ website: 'https://sites.google.com/view/jones-roofing/home' })).doNotContact, false, 'another business at the same website builder');

    // 4. A call or a form that was done by hand.
    const called = await saveLead('qualified_no_contact', {}, { detectedEmail: undefined });
    assert.equal((await post(`/leads/${called.id}/manual-outreach`, { channel: 'phone', outcome: 'spoke_to_them' })).status, 200);
    assert.equal((await db.getLead(called.id))!.status, 'contacted', 'the lead moves on after a real conversation');
    assert.equal((await checkSuppression({ phone: called.raw.phone })).inCooldown, true, 'nobody calls the same number again next week');
    const noAnswer = await saveLead('qualified_no_contact', {}, { detectedEmail: undefined });
    await post(`/leads/${noAnswer.id}/manual-outreach`, { channel: 'phone', outcome: 'no_answer' });
    assert.equal((await db.getLead(noAnswer.id))!.status, 'qualified_no_contact', 'no answer: it stays on the list');
    assert.equal((await checkSuppression({ leadId: noAnswer.id, phone: noAnswer.raw.phone })).inCooldown, false, 'nobody was reached, so the 30-day pause does not start');
    assert.equal((await checkSuppression({ leadId: american.id, phone: american.raw.phone })).inCooldown, true, 'the pause after an email also holds for the phone');
    const byHand = await saveLead('sent');
    const recorded = await post(`/leads/${byHand.id}/manual-outreach`, { channel: 'email' });
    assert.equal(recorded.body.attempt.contactKey, `email:${byHand.enrichment!.detectedEmail}`, 'an email is recorded with the email address, not with the phone number');

    // 5. The follow-ups of an email are in the queue, and a follow-up that was not written is skipped.
    const day = 24 * 60 * 60 * 1000;
    const next = async (id: string, days: number) => (await listDueManualFollowUps(new Date(Date.now() + days * day))).find((item) => item.leadId === id);
    const followUp = await next(american.id, 3.5);
    assert.equal(followUp?.touch, 2);
    assert.equal(followUp?.status, 'due', 'the second email is due three days after the first');
    assert.equal(followUp?.contact, american.enrichment!.detectedEmail);
    assert.equal((await next(american.id, 1))?.status, 'scheduled');
    await post(`/leads/${american.id}/manual-outreach`, { channel: 'email' });
    const last = await next(american.id, 16);
    assert.equal(last?.touch, 4, 'there is no third message, so the last one comes next');
    assert.equal(last?.status, 'due');
    assert.equal((await next(american.id, 13))?.status, 'scheduled', 'the days count from the first email');
  } finally {
    LLMClient.generate = generate;
    server.close();
  }
}
