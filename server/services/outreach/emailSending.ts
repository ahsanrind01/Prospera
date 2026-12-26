import { buildContactRoutes, EMAIL_CHECK_DAYS, emailCheck } from '../../../lib/leadEngine/contactRoutes';
import { isMailboxProvider } from '../../../lib/leadEngine/emailSanity';
import { isSample } from '../../../lib/leadEngine/leadStateMachine';
import { permissionNeeded } from '../../../lib/leadEngine/permission';
import { emailSignature, MISSING_SENDER } from '../../../lib/leadEngine/sender';
import { describeSentEmails } from '../../../lib/telemetry/sentEmails';
import type { ServiceGroup } from '../../../lib/telemetry/serviceStatus';
import { emitTrace } from '../../../orchestrator/telemetryEvents';
import type { EmailSending, LeadRecord, OutreachAttempt } from '../../../src/types';
import { db } from '../../db/database';
import { readReportsWhenOld } from './deliveryReports';
import { listDueManualFollowUps } from './followUpScheduler';
import { neverContactAgain, UNSUBSCRIBED } from './outcomes';
import { ReportsUnreadable, sendcorexKey, sendThroughSendcorex } from './sendcorex';
import { checkSuppression } from './suppressionAndOutcomeStore';

/**
 * Sends the emails that the user approved, one click for each. Nothing in here
 * starts by itself. Every rule that keeps the address out of the spam folder,
 * and every promise in the email, is checked right before the email goes out.
 */
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
/** SendCorex remembers a key for 24 hours. After that a repeated request would be a second email. */
const SAFE_TO_REPEAT_MS = 23 * HOUR;
/** A new address starts slowly: this many emails in 24 hours until so many went out in total. SendCorex allows 30. */
const STEPS: Array<{ until: number; perDay: number }> = [
  { until: 25, perDay: 5 }, { until: 75, perDay: 10 }, { until: 150, perDay: 15 }, { until: 250, perDay: 20 }, { until: Infinity, perDay: 25 },
];
/** Above this share of dead addresses the next emails land in the spam folder. Three are needed, because one of ten says little. */
export const MAX_BOUNCE_RATE = 0.03;
const MIN_BOUNCES = 3;
const REST_DAYS = 7;

const setting = (name: string) => process.env[name]?.trim() || '';
const isAddress = (text: string) => /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(text);
const at = (attempt: OutreachAttempt) => Date.parse(attempt.createdAt);
const dateOf = (time: number) => new Date(time).toLocaleDateString('en-US', { month: 'long', day: 'numeric' });

/** From where and under which name the emails go out. The name must be the same as in SendCorex. */
function sender() {
  const [from, replyTo, person, company] = ['SENDCOREX_FROM_EMAIL', 'SENDCOREX_REPLY_TO', 'OUTREACH_PERSONAL_NAME', 'OUTREACH_AGENCY_NAME'].map(setting);
  // The reader has to see who writes, for which company, and where it is.
  const missing = [
    !isAddress(from) && 'SENDCOREX_FROM_EMAIL', !isAddress(replyTo) && 'SENDCOREX_REPLY_TO',
    setting('OUTREACH_SENDER_MODE') !== 'hybrid' && 'OUTREACH_SENDER_MODE="hybrid"',
    !person && 'OUTREACH_PERSONAL_NAME', !company && 'OUTREACH_AGENCY_NAME', !setting('OUTREACH_POSTAL_ADDRESS') && 'OUTREACH_POSTAL_ADDRESS',
  ].filter(Boolean);
  return { from, replyTo, name: `${person} from ${company}`, missing };
}

const NO_KEY = 'The app cannot send emails yet. Put SENDCOREX_API_KEY into .env, or send it from your own mailbox.';
const notSetUp = (missing: unknown[]) => `Sending is not set up yet. Missing in .env: ${missing.join(', ')}.`;

interface State { attempts: OutreachAttempt[]; sentToday: number; dailyLimit: number; full: string | null; stopped: string | null }

/** Why no email may go out for some days: too many came back, or somebody reported one as spam. */
function restReason(sent: OutreachAttempt[], now: number): string | null {
  const recent = sent.filter((attempt) => at(attempt) >= now - 30 * DAY);
  const until = (reports: OutreachAttempt[]) => Math.max(0, ...reports.map((attempt) => Date.parse(attempt.reportedAt || '') || 0)) + REST_DAYS * DAY;
  const complaints = until(recent.filter((attempt) => attempt.report === 'complaint'));
  if (complaints > now) return `Somebody marked one of your emails as spam, so the app sends nothing before ${dateOf(complaints)}. Look at that email: was it the right business and an honest reason?`;
  const dead = recent.filter((attempt) => attempt.report === 'bounce_hard');
  if (dead.length >= MIN_BOUNCES && dead.length / recent.length > MAX_BOUNCE_RATE && until(dead) > now) {
    return `${dead.length} of your last ${recent.length} emails came back, because the address does not exist. The app sends nothing before ${dateOf(until(dead))}, so that the next ones do not land in the spam folder.`;
  }
  return null;
}

async function currentState(now = Date.now()): Promise<State> {
  const attempts = await db.listOutreachAttempts();
  const sent = attempts.filter((attempt) => attempt.providerMessageId || attempt.status === 'sending');
  const today = sent.filter((attempt) => at(attempt) > now - DAY).sort((a, b) => at(a) - at(b));
  // Counted without today, so that the limit does not grow in the middle of a day.
  const { perDay } = STEPS.find((step) => sent.length - today.length < step.until)!;
  const free = today.length >= perDay ? new Date(at(today[today.length - perDay]) + DAY) : null;
  return {
    attempts, sentToday: today.length, dailyLimit: perDay, stopped: restReason(sent, now),
    full: free && `${today.length} emails went out in the last 24 hours, and more would look like spam at this point. The next one can go out on ${free.toLocaleString('en-US', { weekday: 'long', hour: 'numeric', minute: '2-digit' })}.`,
  };
}

/** The emails that the app sent to this lead in this round, oldest first. A follow-up goes to the same address, into the same conversation. */
const threadOf = (lead: LeadRecord, state: State) => state.attempts
  .filter((attempt) => attempt.leadId === lead.id && attempt.providerMessageId && attempt.status !== 'failed' && at(attempt) >= (Date.parse(lead.sentAt || '') || 0))
  .sort((a, b) => at(a) - at(b));

const openEmail = (lead: LeadRecord, touch: number, state: State) =>
  state.attempts.find((attempt) => attempt.leadId === lead.id && attempt.touch === touch && attempt.status === 'sending');

function recipientOf(lead: LeadRecord, touch: number, state: State): string | null {
  const known = openEmail(lead, touch, state) || (touch > 1 ? threadOf(lead, state)[0] : null);
  if (known) return known.contactKey.slice('email:'.length);
  return touch === 1 ? buildContactRoutes(lead.raw, lead.enrichment).find((route) => route.type === 'email')?.value.toLowerCase() || null : null;
}

/** The first reason why the app cannot send this email now, or null. By hand it can still go out, except to somebody who said no. */
async function whyNot(lead: LeadRecord, touch: number, state: State): Promise<string | null> {
  const { missing } = sender();
  if (missing.length) return notSetUp(missing);
  const text = lead.draft?.sequence?.[`touch${touch}` as 'touch1'];
  if (!text?.message || lead.draft?.channel !== 'email') return 'There is no email text for this lead.';
  const to = recipientOf(lead, touch, state);
  if (!to) return touch === 1 ? 'No email address was found for this business.' : 'The first email went out from your own mailbox, so send this one as a reply from there.';

  const refusal = await checkSuppression({ leadId: lead.id, email: to, phone: lead.raw.phone, website: lead.raw.website });
  if (refusal.doNotContact) return 'This business is on the do-not-contact list.';
  if (refusal.lookupFailed) return 'The do-not-contact list cannot be read right now. Try again in a minute.';

  const agreed = (await db.getOutreachControl(`email:${to}`))?.consentStatus === 'opted_in';
  const permission = permissionNeeded(lead.raw, lead.enrichment, 'email');
  if (permission && !agreed) return `${permission} Record their permission first.`;
  if (isMailboxProvider(to.split('@')[1]) && !agreed) return 'This is a personal mailbox. SendCorex only allows those for people who asked for your email, so send this one from your own mailbox.';
  if (state.attempts.some((attempt) => attempt.contactKey === `email:${to}` && ['blocked', 'dropped'].includes(attempt.report || ''))) return 'Their mail server did not take the last email from the app. Send this one from your own mailbox.';

  const again = openEmail(lead, touch, state);
  if (touch === 1 && !again) {
    if (refusal.inCooldown) return 'This business was already contacted in the last 30 days.';
    const route = buildContactRoutes(lead.raw, lead.enrichment).find((item) => item.type === 'email');
    if (route?.source === 'prospera_inference') return 'The app guessed this address and the business does not publish it. SendCorex does not allow guessed addresses, so send this one from your own mailbox.';
    // A server that takes every address does not send the email back either, and the business published this one itself.
    const lastAnswer = lead.enrichment?.contactResearch?.filter((item) => item.email?.toLowerCase() === to && item.emailStatus && item.emailStatus !== 'unknown').at(-1);
    const takesAll = lastAnswer?.emailStatus === 'catch_all' && Date.now() - Date.parse(lastAnswer.observedAt) < EMAIL_CHECK_DAYS * DAY;
    if (route?.confidence !== 'verified' && !takesAll) {
      return emailCheck(lead.raw, lead.enrichment) || lastAnswer
        ? `This address was checked more than ${EMAIL_CHECK_DAYS} days ago and may be gone by now. Press "Check again" first.`
        : 'The email checkers gave no clear answer about this address, so the email may come back. Send this one from your own mailbox.';
    }
  }

  const flat = (value: string) => value.toLowerCase().replace(/[\s,]+/g, ' ');
  const absent = [setting('OUTREACH_PERSONAL_NAME'), setting('OUTREACH_AGENCY_NAME'), setting('OUTREACH_POSTAL_ADDRESS')].filter((part) => !flat(text.message).includes(flat(part)));
  if (absent.length || text.message.includes(MISSING_SENDER)) return `The text has to name you, your company and your postal address. Add this at its end in the Message tab: ${absent.join(', ')}.`;
  if (!text.subject || /^\s*(?:re|fwd?)\s*:/i.test(text.subject)) return 'The email needs an honest subject, and none that starts with "Re:" or "Fwd:".';
  return state.stopped || (again ? null : state.full);
}

/** How many emails may still go out, and why none may go out now. Null when the app does not send emails. */
async function sendingLimit(): Promise<{ sentToday: number; dailyLimit: number; waiting: string | null } | null> {
  if (!sendcorexKey() || sender().missing.length) return null;
  const { sentToday, dailyLimit, stopped, full } = await currentState();
  return { sentToday, dailyLimit, waiting: stopped || full };
}

/** The page with all sent emails. */
export async function listSentEmails() {
  const [attempts, leads, replies, unsubscribed, limit] = await Promise.all([
    db.listOutreachAttempts(), db.listLeads(), db.listInboundReplies(), db.listSuppressedContacts(UNSUBSCRIBED), sendingLimit(),
  ]);
  return { ...describeSentEmails({ attempts, leads, replies, unsubscribed }), limit };
}

/** What the lead window and the follow-up list show. */
export async function emailSendingFor(lead: LeadRecord, touch = 1, known?: State): Promise<EmailSending> {
  if (!sendcorexKey() || lead.draft?.channel !== 'email' || isSample(lead)) return { on: false };
  const state = known || await currentState();
  return { on: true, blocked: await whyNot(lead, touch, state), from: sender().name, to: recipientOf(lead, touch, state), sentToday: state.sentToday, dailyLimit: state.dailyLimit };
}

/** The follow-ups, each with the answer to "can the app send it?". */
export async function followUpsToSend() {
  const queue = await listDueManualFollowUps();
  if (!sendcorexKey()) return queue.map((item) => ({ ...item, sending: { on: false } as EmailSending }));
  const state = await currentState();
  return Promise.all(queue.map(async (item) => {
    const lead = item.status === 'due' ? await db.getLead(item.leadId) : null;
    return { ...item, sending: lead ? await emailSendingFor(lead, item.touch, state) : { on: false } as EmailSending };
  }));
}

/** Nothing went out, or nobody knows. The message tells the user what to do. */
export class NotSent extends Error {
  constructor(message: string, readonly code: string, readonly statusCode = 409) { super(message); }
}

/** SendCorex has the email. The first one also moves the lead on. */
export async function recordAccepted(attempt: OutreachAttempt, id: string, messageId: string | null): Promise<LeadRecord | null> {
  await db.updateOutreachAttempt(attempt.idempotencyKey, { status: 'accepted', providerMessageId: id, messageId });
  const lead = await db.getLead(attempt.leadId);
  if (!lead || attempt.touch !== 1 || lead.status !== 'approved') return lead;
  const { updated } = await db.transitionLeadStatus(lead.id, 'approved', 'sent', { sentAt: attempt.createdAt, deliveryStatus: 'provider_accepted', deliveryAttemptKey: attempt.idempotencyKey }, 'outreach_send');
  return updated;
}

async function send(leadId: string, touch: number): Promise<{ lead: LeadRecord; test: boolean; message: string }> {
  if (!sendcorexKey()) throw new NotSent(NO_KEY, 'SENDING_NOT_SET_UP');
  // Who said no an hour ago, and how many came back, decides whether this one may go out.
  try {
    await readReportsWhenOld();
  } catch (error) {
    if (error instanceof ReportsUnreadable) throw new NotSent(`Nothing was sent. ${error.message}`, 'REPORTS_UNREADABLE', 503);
    throw error;
  }

  const lead = await db.getLead(leadId);
  if (!lead) throw new NotSent('Lead not found', 'NOT_FOUND', 404);
  if (isSample(lead)) throw new NotSent('This is a sample lead, so there is nobody to write to.', 'SAMPLE_LEAD', 400);
  if (touch === 1 && lead.status !== 'approved') throw new NotSent(lead.sentAt ? 'This email went out already.' : 'Read and approve the email first.', 'NOT_APPROVED');
  if (touch > 1 && !(await listDueManualFollowUps()).some((item) => item.leadId === lead.id && item.touch === touch && item.status === 'due')) {
    throw new NotSent('This follow-up is not due. They answered, or it went out already.', 'NOT_DUE');
  }
  const state = await currentState();
  const reason = await whyNot(lead, touch, state);
  if (reason) throw new NotSent(reason, 'NOT_ALLOWED');

  const to = recipientOf(lead, touch, state)!;
  const text = lead.draft!.sequence[`touch${touch}` as 'touch1'];
  const open = openEmail(lead, touch, state);
  if (open && Date.now() - at(open) > SAFE_TO_REPEAT_MS) throw new NotSent('The app is still finding out whether this email went out yesterday. Look again in an hour.', 'STILL_OPEN');
  const number = state.attempts.filter((attempt) => attempt.leadId === lead.id).length;
  const attempt = open || await db.claimEmail(`send:${lead.id}:${number}`, `email:${to}`, lead.id, touch);
  if (!attempt) throw new NotSent('Something changed at this lead a moment ago. Open it again and look before you send.', 'STATE_CONFLICT');

  const { from, replyTo, name } = sender();
  const answer = await sendThroughSendcorex({
    to, from, replyTo, senderName: name, subject: text.subject!, text: text.message,
    thread: threadOf(lead, state).map((earlier) => earlier.messageId).filter((id): id is string => Boolean(id)),
  }, `${attempt.idempotencyKey}:${attempt.createdAt}`.replace(/[^\w:.-]/g, '_').slice(-255));

  if (answer.kind === 'unclear') throw new NotSent(answer.message, 'SEND_UNCLEAR', 502);
  if (answer.kind === 'refused') {
    // An earlier try without an answer may be out. Only the sending log can tell, and until then nobody writes to them again.
    const settled = answer.sure && !open;
    if (settled) await db.releaseEmail(attempt.idempotencyKey);
    if (answer.code === 'RECIPIENT_UNSUBSCRIBED') await neverContactAgain(lead, UNSUBSCRIBED);
    throw new NotSent(settled ? answer.message : `${answer.message} An earlier try got no answer. The app looks into the sending log to find out if that one went out, which can take a day.`, answer.code);
  }
  const say = (message: string) => emitTrace({ runId: lead.runId, leadId: lead.id, leadName: lead.raw.name, agent: 'human_gate', status: 'completed', message, data: { to, touch, test: answer.test } });
  if (answer.test) {
    await db.releaseEmail(attempt.idempotencyKey);
    const message = `Test passed: SendCorex checked the email to ${to} and delivered nothing, because SENDCOREX_API_KEY is a test key.`;
    say(message);
    return { lead, test: true, message };
  }
  const updated = await recordAccepted(attempt, answer.id, answer.messageId);
  const message = `Sent ${touch === 1 ? 'the first email' : `message ${touch}`} to ${to}.`;
  say(message);
  return { lead: updated || lead, test: false, message };
}

let line: Promise<unknown> = Promise.resolve();

/** One email after the other, so that the daily limit is exact and a second click sees what the first one did. */
export function sendLeadEmail(leadId: string, touch = 1): ReturnType<typeof send> {
  const result = line.then(() => send(leadId, touch));
  line = result.catch(() => undefined);
  return result;
}

/** A sample to the user's own mailbox, to see how an email arrives before a stranger gets one. It is no contact, so nothing is stored. */
export async function sendTestEmail(): Promise<string> {
  if (!sendcorexKey()) throw new NotSent(NO_KEY, 'SENDING_NOT_SET_UP');
  const { from, replyTo, name, missing } = sender();
  if (missing.length) throw new NotSent(notSetUp(missing), 'SENDING_NOT_SET_UP');
  const answer = await sendThroughSendcorex({
    to: replyTo, from, replyTo, senderName: name, subject: 'A test from Prospera',
    text: `Hello,\n\nthis is a test. Your emails to businesses arrive like this one, with the lines below at the end. Did it land in the inbox or in the spam folder?\n\nPlease do not press "Unsubscribe" here, or SendCorex stops your next tests.\n\n${emailSignature()}`,
  }, `test:${Date.now()}`);
  if (answer.kind === 'unclear') throw new NotSent('SendCorex gave no clear answer. Look into your mailbox, and try again if nothing arrives.', 'SEND_UNCLEAR', 502);
  if (answer.kind === 'refused') throw new NotSent(answer.code === 'RECIPIENT_UNSUBSCRIBED' ? `SendCorex sends nothing to ${replyTo}, because somebody pressed "Unsubscribe" there. Take it off the list in the SendCorex dashboard.` : answer.message, answer.code);
  return answer.test
    ? `The set-up works. SendCorex checked a test email to ${replyTo} and delivered nothing, because SENDCOREX_API_KEY is a test key.`
    : `Sent a test email to ${replyTo}. Look whether it arrived, also in the spam folder.`;
}

/** The row in Settings. */
export async function emailSendingStatus(): Promise<{ group: ServiceGroup; warnings: string[] }> {
  const byHand = { name: 'Your own mailbox', state: 'ready' as const, detail: 'you send it and mark it as sent' };
  const group = (state: ServiceGroup['steps'][number]['state'], detail: string | null) => ({ job: 'Sending an email', steps: [{ name: 'SendCorex', state, detail }, byHand] });
  if (!sendcorexKey()) return { group: group('not_set', null), warnings: [] };
  const { missing, name } = sender();
  if (missing.length) return { group: group('paused', 'not set up yet'), warnings: [`The app cannot send emails yet. SENDCOREX_API_KEY is there, but these are missing in .env: ${missing.join(', ')}.`] };
  const state = await currentState();
  if (state.stopped) return { group: group('paused', 'too many problems'), warnings: [state.stopped] };
  return { group: group(state.full ? 'used_up' : 'ready', `${state.sentToday} of ${state.dailyLimit} in 24 hours, as "${name}"`), warnings: [] };
}
