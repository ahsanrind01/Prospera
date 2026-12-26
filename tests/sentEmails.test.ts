import assert from 'node:assert';
import { describeSentEmails } from '../lib/telemetry/sentEmails';
import type { InboundReply, LeadRecord, OutreachAttempt } from '../src/types';

const NOW = Date.parse('2027-03-31T12:00:00Z');
const daysAgo = (days: number) => new Date(NOW - days * 86_400_000).toISOString();

const lead = (id: string, extra: Partial<LeadRecord> = {}) =>
  ({ id, status: 'sent', raw: { name: `Business ${id}`, city: 'Miami', placeId: id }, ...extra }) as unknown as LeadRecord;
const email = (leadId: string, days: number, extra: Partial<OutreachAttempt> = {}): OutreachAttempt => ({
  idempotencyKey: `${leadId}:${days}`, contactKey: `email:info@${leadId}.example.com`, leadId, channel: 'email', status: 'delivered',
  createdAt: daysAgo(days), providerMessageId: `id_${leadId}_${days}`, touch: 1, ...extra,
});
const reply = (leadId: string, days: number, category: InboundReply['category']) => ({ id: `${leadId}:${days}`, leadId, category, channel: 'email', createdAt: daysAgo(days) }) as InboundReply;
const page = (input: Partial<Parameters<typeof describeSentEmails>[0]>) => describeSentEmails({ attempts: [], leads: [], replies: [], unsubscribed: [], now: NOW, ...input });
const resultOf = (attempt: OutreachAttempt, extra: Partial<Parameters<typeof describeSentEmails>[0]> = {}) =>
  page({ attempts: [attempt], leads: [lead(attempt.leadId)], ...extra }).emails[0].result;

export async function testSentEmails() {
  // 1. What is known about the way of an email, and nothing more.
  assert.equal(resultOf(email('a', 2)), 'arrived');
  assert.equal(resultOf(email('a', 2, { status: 'accepted' })), 'on_its_way');
  assert.equal(resultOf(email('a', 2, { status: 'sending', providerMessageId: null })), 'unclear');
  assert.equal(resultOf(email('a', 2, { status: 'manual_recorded', providerMessageId: null })), 'by_hand', 'nobody reports what became of an email from the own mailbox');
  assert.equal(resultOf(email('a', 2, { status: 'failed', report: 'bounce_hard' })), 'came_back');
  assert.equal(resultOf(email('a', 2, { status: 'failed', report: 'dropped' })), 'never_out', 'SendCorex stopped it, so no server sent it back');
  assert.equal(resultOf(email('a', 2, { report: 'complaint' })), 'complaint');

  // 2. An answer belongs to the last message before it. An out-of-office note is none.
  const two = [email('b', 9), email('b', 5, { touch: 2 }), email('b', 1, { touch: 1 })];
  const answers = page({ attempts: two, leads: [lead('b')], replies: [reply('b', 4, 'question')] }).emails;
  assert.deepEqual(answers.map((item) => [item.sentAt, item.result]), [[daysAgo(1), 'arrived'], [daysAgo(5), 'answered'], [daysAgo(9), 'arrived']], 'newest first');
  assert.equal(resultOf(email('b', 5), { replies: [reply('b', 4, 'auto_reply')] }), 'arrived');
  assert.equal(resultOf(email('b', 5), { replies: [reply('b', 4, 'not_interested')] }), 'said_no');
  assert.equal(resultOf(email('b', 5), { replies: [reply('b', 6, 'question')] }), 'arrived', 'they wrote before this email');
  const called = [email('b', 5), email('b', 3, { channel: 'phone', contactKey: 'phone:+15125550100', status: 'manual_recorded', providerMessageId: null })];
  assert.deepEqual(page({ attempts: called, leads: [lead('b')], replies: [reply('b', 2, 'interested')] }).emails.map((item) => item.result), ['arrived'], 'the call brought this answer, and a call is no email');

  // An answer that was recorded in the lead window has no reply behind it.
  const outcome = (status: string, extra = {}) => lead('b', { salesOutcome: { status, updatedAt: daysAgo(3), ...extra } } as any);
  assert.equal(resultOf(email('b', 5), { leads: [outcome('meeting_booked', { repliedAt: daysAgo(4) })] }), 'answered');
  assert.equal(resultOf(email('b', 5), { leads: [outcome('not_interested')] }), 'said_no');

  // 3. The unsubscribe link is not an answer, although the lead then counts as "not interested".
  const unsubscribed = page({ attempts: [email('c', 9), email('c', 5, { touch: 2 })], leads: [lead('c', { salesOutcome: { status: 'not_interested', updatedAt: daysAgo(4) } } as any)], unsubscribed: ['email:info@c.example.com', 'id:c'] });
  assert.deepEqual(unsubscribed.emails.map((item) => item.result), ['unsubscribed', 'arrived']);
  assert.deepEqual([unsubscribed.last30Days.answered, unsubscribed.last30Days.unsubscribed], [0, 1]);
  const spam = page({ attempts: [email('c', 5, { report: 'complaint' })], leads: [lead('c', { salesOutcome: { status: 'not_interested', updatedAt: daysAgo(4) } } as any)] });
  assert.deepEqual([spam.emails[0].result, spam.last30Days.answered], ['complaint', 0]);

  // 4. The numbers: four emails to one business are one business. Only the last 30 days count.
  const { last30Days, emails } = page({
    leads: ['d', 'e', 'f', 'g', 'old'].map((id) => lead(id)),
    attempts: [
      email('d', 9), email('d', 5, { touch: 2 }), email('e', 4, { report: 'complaint' }), email('f', 3, { status: 'failed', report: 'bounce_hard' }),
      email('g', 2, { status: 'manual_recorded', providerMessageId: null }), email('old', 40, { report: 'complaint' }),
    ],
    replies: [reply('d', 4, 'interested'), reply('g', 1, 'hostile')],
  });
  assert.deepEqual(last30Days, { emails: 5, byApp: 4, businesses: 3, answered: 2, answeredWell: 1, cameBack: 1, complaints: 1, unsubscribed: 0 });
  assert.equal(emails.length, 6, 'the list also shows older ones');

  // 5. Who can still answer, and what the list says about a lead that is gone.
  assert.deepEqual(page({ attempts: [email('h', 5), email('h', 1, { touch: 2 })], leads: [lead('h')] }).emails.map((item) => item.waiting), [true, false], 'only at the newest email');
  assert.equal(page({ attempts: [email('h', 5)], leads: [lead('h', { status: 'won' })] }).emails[0].waiting, false);
  const gone = page({ attempts: [email('i', 5)] }).emails[0];
  assert.deepEqual([gone.leadName, gone.address, gone.result], [null, 'info@i.example.com', 'arrived']);
  assert.equal(page({ attempts: [email('j', 5)], leads: [lead('j', { isSynthetic: true } as any)] }).emails.length, 0, 'no sample leads');
  assert.deepEqual(page({}), { emails: [], last30Days: { emails: 0, byApp: 0, businesses: 0, answered: 0, answeredWell: 0, cameBack: 0, complaints: 0, unsubscribed: 0 } });
}
