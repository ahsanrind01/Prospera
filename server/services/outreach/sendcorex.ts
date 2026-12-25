import { logger } from '../../../lib/core/logger';

/**
 * SendCorex delivers the emails that the user approved, and tells what became
 * of them. Its free plan sends 3,000 emails a month, 100 a day, and at most 30
 * first contacts in 24 hours.
 *
 * Documentation: https://docs.sendcorex.com/api-reference/email/send
 */
const SEND = 'https://mail.sendcorex.com/v3.0/send';
const READ = 'https://g.sendcorex.com/v1';
const ANSWER_WITHIN_MS = 15_000;
const TRIES = 3;
/** The pause before the second try. The third one waits twice as long. */
export const sendcorexTiming = { pauseMs: 1000 };

export function sendcorexKey(): string | null {
  const key = process.env.SENDCOREX_API_KEY?.trim();
  return key && !/^(YOUR|MY)_/i.test(key) ? key : null;
}

export interface OutgoingEmail {
  to: string;
  from: string;
  senderName: string;
  replyTo: string;
  subject: string;
  text: string;
  /** Message-IDs of the emails before this one, oldest first. They put a follow-up into the same conversation. */
  thread?: string[];
}

export type SendAnswer =
  | { kind: 'accepted'; id: string; messageId: string | null; test: boolean }
  /** Nothing went out with this request. `sure` is false when an earlier try got no answer, because that one may be out. */
  | { kind: 'refused'; code: string; message: string; sure: boolean }
  /** Nobody knows whether it went out. The same key can be tried again without a second email. */
  | { kind: 'unclear'; message: string };

const escapeHtml = (text: string) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** The approved text word for word, with links that work. SendCorex puts the personal link of each reader where [unsubscribe] stands. */
export function emailHtml(text: string): string {
  const paragraphs = text.replace(/\r/g, '').trim().split(/\n{2,}/).map((paragraph) => {
    const parts = paragraph.split(/(https?:\/\/[^\s<>"]*[^\s<>".,;:!?)\]'])/);
    return `<p>${parts.map((part, index) => (index % 2 ? `<a href="${escapeHtml(part)}">${escapeHtml(part)}</a>` : escapeHtml(part).replace(/\n/g, '<br>'))).join('')}</p>`;
  });
  return `<div style="font-family:Arial,sans-serif;font-size:14px;line-height:1.5;color:#222222">${paragraphs.join('')}<p style="font-size:12px"><a href="[unsubscribe]" style="color:#666666">Unsubscribe</a></p></div>`;
}

/** What the user can do about a refusal. The codes are listed at https://docs.sendcorex.com/api-reference/errors */
const REFUSALS: Record<string, string> = {
  INVALID_API_KEY: 'The SendCorex key is wrong or was revoked. Check SENDCOREX_API_KEY in .env.',
  MISSING_USER_PRIVILEGES: 'The SendCorex key may not send emails. Give it that permission in the SendCorex dashboard.',
  ACCOUNT_BLOCKED: 'SendCorex blocked your account. Write to their support.',
  ACCOUNT_RESTRICTED: 'SendCorex paused your account for now. Look into its dashboard for the reason.',
  ACCOUNT_SUSPENDED_SPOOFING: 'SendCorex suspended your account. Write to their support.',
  EMAIL_NOT_VALIDATED: 'Confirm the email address of your SendCorex account first.',
  NO_CREDITS_LEFT: 'The free SendCorex emails of this month are used up.',
  DOMAIN_NOT_VALIDATED: 'SendCorex has not confirmed your sending domain yet. Check its DNS records in the SendCorex dashboard.',
  FROM_HEADER_DOMAIN_MISMATCH: 'The domain in SENDCOREX_FROM_EMAIL does not belong to this SendCorex key.',
  LISTED_SPAM_HAUS: 'Your sending domain is on the Spamhaus blocklist, so nothing can go out before it is taken off.',
  DAILY_LIMIT: 'The SendCorex limit for today is reached. Try again tomorrow.',
  MARKETING_LIMIT_REACHED: 'SendCorex allows 30 first contacts in 24 hours on the free plan, and they are used up. Try again tomorrow.',
  SPAM_DETECTED: 'SendCorex thinks that this text looks like spam. Change the text, or send it from your own mailbox.',
  SCAM_PATTERN_DETECTED: 'SendCorex thinks that this text looks like a scam. Change the text, or send it from your own mailbox.',
  FOLLOWUP_PATTERN_DETECTED: 'SendCorex thinks that this follow-up looks like spam. Change the text, or send it from your own mailbox.',
  SENDER_NAME_MISMATCH: 'SendCorex knows your sending address under another name. The sender there must be called exactly as in this app: see Settings, Services.',
  RECIPIENT_UNSUBSCRIBED: 'They unsubscribed from your emails, so nothing was sent. The business is on the do-not-contact list now.',
  CREDENTIAL_TEMPORARILY_BLOCKED: 'SendCorex blocked your key for a while, because several emails broke its rules. Look into its dashboard.',
  IP_TEMPORARILY_BLOCKED: 'SendCorex blocked your internet address for a while, because several emails broke its rules.',
  AUTH_UNAVAILABLE: 'SendCorex could not check your key just now. Try again in a minute.',
  UNSUBSCRIBE_UNAVAILABLE: 'SendCorex could not make the unsubscribe link just now. Try again in a minute.',
};
/** Answers of the 5xx kind after which the documentation says that nothing was sent. */
const SURELY_NOT_SENT = new Set(['AUTH_UNAVAILABLE', 'UNSUBSCRIBE_UNAVAILABLE', 'PARSE_ERROR', 'PERSIST_FAILED']);

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Hands one email over. `idempotencyKey` makes sure that a repeated request is
 * never a second email: SendCorex remembers it for 24 hours.
 */
export async function sendThroughSendcorex(email: OutgoingEmail, idempotencyKey: string): Promise<SendAnswer> {
  const { text, thread = [], ...fields } = email;
  const body = JSON.stringify({
    ...fields, body: emailHtml(text), unsubscribe: true,
    ...(thread.length ? { in_reply_to: thread.at(-1), references: thread.slice(0, -1).slice(-20) } : {}),
  });
  let problem = 'no answer';
  let sure = true;
  for (let attempt = 0; attempt < TRIES; attempt++) {
    if (attempt) await wait(sendcorexTiming.pauseMs * attempt);
    try {
      const response = await fetch(SEND, {
        method: 'POST', body, signal: AbortSignal.timeout(ANSWER_WITHIN_MS),
        headers: { Authorization: `Bearer ${sendcorexKey()}`, 'Content-Type': 'application/json', 'Idempotency-Key': idempotencyKey },
      });
      const answer: any = await response.json().catch(() => null);
      if (response.ok && answer?.id) return { kind: 'accepted', id: String(answer.id), messageId: answer.message_id || null, test: answer.test_mode === true };
      const code = String(answer?.code || `HTTP_${response.status}`);
      problem = code;
      // Another text already used this key, so that email is out or was refused. The sending log knows it.
      if (response.ok || code === 'IDEMPOTENCY_KEY_REUSED') break;
      if (response.status >= 500 && !SURELY_NOT_SENT.has(code)) sure = false;
      const again = response.status >= 500 || ['IDEMPOTENCY_IN_PROGRESS', 'TOO_MANY_CONCURRENT_CONNECTIONS'].includes(code);
      if (again && attempt < TRIES - 1) continue;
      if (code === 'IDEMPOTENCY_IN_PROGRESS' || (response.status >= 500 && !SURELY_NOT_SENT.has(code))) break;
      logger.warn({ code, status: response.status }, '[SendCorex] An email was refused');
      return { kind: 'refused', code, sure, message: REFUSALS[code] || `SendCorex refused the email (${code}). ${String(answer?.error || answer?.message || '').slice(0, 200)}`.trim() };
    } catch (error: any) {
      problem = error?.name === 'TimeoutError' ? 'no answer in time' : 'no connection';
      sure = false;
    }
  }
  logger.warn({ problem }, '[SendCorex] It is not clear whether an email went out');
  return { kind: 'unclear', message: `SendCorex gave no clear answer (${problem}), so the app does not know yet whether this email went out. Press "Send email" again: the same email never goes out twice.` };
}

/** The reports of SendCorex cannot be read. The message is for the user. */
export class ReportsUnreadable extends Error {}

const SCOPES: Record<string, string> = { feedback: 'feedback:read', contacts: 'contact:read', logs: 'logs:read' };

async function read(area: 'feedback' | 'contacts' | 'logs', command: string, args: Record<string, unknown>): Promise<any> {
  let answer: any = null;
  let status = 0;
  try {
    const response = await fetch(`${READ}/${area}`, {
      method: 'POST', body: JSON.stringify({ commands: [{ command, args }] }), signal: AbortSignal.timeout(ANSWER_WITHIN_MS),
      headers: { Authorization: String(sendcorexKey()), 'Content-Type': 'application/json' },
    });
    status = response.status;
    answer = await response.json();
  } catch {
    // The message below says what the user needs to know.
  }
  const result = answer?.results?.[0];
  if (result?.type === 'SUCCESS') return result.data || {};
  const code = String(result?.code || answer?.code || (status ? `HTTP_${status}` : 'no connection'));
  throw new ReportsUnreadable(code === 'MISSING_SCOPE'
    ? `The SendCorex key may not read what became of your emails. Give it the permission ${SCOPES[area]} in the SendCorex dashboard.`
    : code === 'INVALID_API_KEY' ? REFUSALS.INVALID_API_KEY
    : `SendCorex did not tell what became of your emails (${code}). Try again in a few minutes.`);
}

/** Reads page after page. A page can be empty while there are more. */
async function readAll(area: 'feedback' | 'contacts', command: string, args: Record<string, unknown>, list: string): Promise<any[]> {
  const rows: any[] = [];
  let next = args;
  for (let page = 0; page < 20; page++) {
    const data = await read(area, command, next);
    rows.push(...(data[list] || []));
    if (!data.has_more || !data.next_cursor) return rows;
    next = { ...args, cursor: data.next_cursor };
  }
  return rows;
}

/** What can happen to an email, from harmless to serious. */
export const FEEDBACK_KINDS = ['bounce_soft', 'dropped', 'blocked', 'bounce_hard', 'complaint'] as const;
export type FeedbackKind = typeof FEEDBACK_KINDS[number];
export interface Feedback { emailId: string; kind: FeedbackKind; at: string; reason: string }

/** Every email since then that did not arrive or was reported as spam, with its most serious report. SendCorex keeps them for 90 days. */
export async function readFeedback(since: string): Promise<Map<string, Feedback>> {
  const worst = new Map<string, Feedback>();
  for (const event of await readAll('feedback', 'list_feedback', { since, limit: 1000 }, 'events')) {
    const kind = event.kind as FeedbackKind;
    const before = worst.get(event.email_id);
    if (!FEEDBACK_KINDS.includes(kind) || (before && FEEDBACK_KINDS.indexOf(before.kind) >= FEEDBACK_KINDS.indexOf(kind))) continue;
    worst.set(event.email_id, { emailId: event.email_id, kind, at: event.at || new Date().toISOString(), reason: String(event.diagnostic || '').slice(0, 200) });
  }
  return worst;
}

/** Everybody who pressed the unsubscribe link or reported an email as spam. */
export async function readUnsubscribed(): Promise<string[]> {
  const contacts = await readAll('contacts', 'query_contacts', { where: { status: ['unsubscribed', 'complained'] }, select: ['status'], limit: 1000 }, 'contacts');
  return contacts.map((contact) => String(contact.email || '').toLowerCase()).filter(Boolean);
}

export interface SendingLogEntry { id: string; status: string; messageId: string | null; test: boolean }
const logEntry = (entry: any): SendingLogEntry => ({
  id: String(entry.id), status: String(entry.status), messageId: entry.message_id || null, test: /simulated/i.test(`${entry.response || ''} ${entry.message || ''}`),
});

/** What became of up to 50 emails. */
export async function readSendingLog(ids: string[]): Promise<SendingLogEntry[]> {
  return ((await read('logs', 'get_logs', { ids: ids.slice(0, 50) })).logs || []).map(logEntry);
}

/** The first email to this address after a moment, or null. An email that still waits for its next try is not in the log yet. */
export async function findInSendingLog(recipient: string, after: string): Promise<SendingLogEntry | null> {
  const entries = (await read('logs', 'list_logs', { recipient, after, limit: 50 })).logs || [];
  return entries.length ? logEntry(entries.at(-1)) : null;
}
