import type { InboundReply, LeadRecord, OutreachAttempt, ReplyCategory } from '../../src/types';
import { isSample } from '../leadEngine/leadStateMachine';

/** What became of one email, as far as anybody can know. "arrived" can also mean the spam folder. */
export type EmailResult =
  | 'answered' | 'said_no' | 'unsubscribed' | 'complaint'
  | 'came_back' | 'never_out' | 'arrived' | 'on_its_way' | 'unclear' | 'by_hand';

export interface SentEmail {
  key: string;
  leadId: string;
  /** Null when the lead was deleted. */
  leadName: string | null;
  city: string | null;
  address: string;
  /** 1 is the first email, 2 to 4 are the follow-ups. Not known for some that went out by hand. */
  touch: number | null;
  sentAt: string;
  result: EmailResult;
  /** Why it came back, in the words of SendCorex: bounce_hard, bounce_soft, blocked or dropped. */
  report: string | null;
  /** The newest email to a business that can still answer. */
  waiting: boolean;
}

export interface SentEmailNumbers {
  emails: number;
  /** Only about these ones SendCorex reports spam complaints. */
  byApp: number;
  /** That got at least one email. Four emails to one business are one business. */
  businesses: number;
  /** Any answer from a person, also a no. */
  answered: number;
  answeredWell: number;
  cameBack: number;
  complaints: number;
  unsubscribed: number;
}

const DAY = 86_400_000;
const NO: ReplyCategory[] = ['not_interested', 'unsubscribe', 'hostile'];
/** A mail server wrote these, not a person. */
const AUTOMATIC: ReplyCategory[] = ['auto_reply', 'bounce_notification'];

type Answer = { at: number; no: boolean };

function answersOf(lead: LeadRecord | undefined, replies: InboundReply[], refusedByLink: boolean): Answer[] {
  const answers = replies.filter((reply) => !AUTOMATIC.includes(reply.category)).map((reply) => ({ at: Date.parse(reply.createdAt), no: NO.includes(reply.category) }));
  // The lead window records an answer without a reply behind it.
  const outcome = lead?.salesOutcome;
  if (outcome?.repliedAt) answers.push({ at: Date.parse(outcome.repliedAt), no: false });
  // The unsubscribe link and a spam complaint also make a lead "not interested", but nobody wrote.
  if (outcome?.status === 'not_interested' && outcome.updatedAt && !refusedByLink) answers.push({ at: Date.parse(outcome.updatedAt), no: true });
  return answers.sort((a, b) => a.at - b.at);
}

function deliveryOf({ status, report, providerMessageId }: OutreachAttempt): EmailResult {
  if (report === 'complaint') return 'complaint';
  if (status === 'failed') return report === 'dropped' ? 'never_out' : 'came_back';
  if (status === 'sending') return 'unclear';
  if (!providerMessageId) return 'by_hand';
  return status === 'delivered' ? 'arrived' : 'on_its_way';
}

/** Every email, the newest first, with what became of it, and the numbers of the last 30 days. */
export function describeSentEmails({ attempts, leads, replies, unsubscribed, now = Date.now() }: {
  attempts: OutreachAttempt[];
  leads: LeadRecord[];
  replies: InboundReply[];
  /** The addresses ("email:...") and leads ("id:...") that pressed the unsubscribe link. */
  unsubscribed: string[];
  now?: number;
}): { emails: SentEmail[]; last30Days: SentEmailNumbers } {
  const leadsById = new Map(leads.map((lead) => [lead.id, lead]));
  const refused = new Set(unsubscribed);
  const contacts = new Map<string, OutreachAttempt[]>();
  for (const attempt of attempts) contacts.set(attempt.leadId, [...(contacts.get(attempt.leadId) || []), attempt]);
  const repliesOf = new Map<string, InboundReply[]>();
  for (const reply of replies) if (reply.leadId) repliesOf.set(reply.leadId, [...(repliesOf.get(reply.leadId) || []), reply]);

  const emails: Array<SentEmail & { byApp: boolean; answer: Answer | null }> = [];
  for (const [leadId, all] of contacts) {
    const lead = leadsById.get(leadId);
    if (lead && isSample(lead)) continue;
    const reached = all.filter((attempt) => !['failed', 'sending'].includes(attempt.status)).sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt));
    const newest = reached.at(-1);
    const pressedLink = (attempt: OutreachAttempt) => refused.has(attempt.contactKey.toLowerCase()) || refused.has(`id:${leadId.toLowerCase()}`);
    const lastEmail = reached.filter((attempt) => attempt.channel === 'email').at(-1);
    const refusedByLink = all.some((attempt) => attempt.report === 'complaint') || Boolean(lastEmail && pressedLink(lastEmail));

    // An answer belongs to the last message before it, whatever the channel. The newest answer to a message counts.
    const answerTo = new Map<OutreachAttempt, Answer>();
    for (const answer of answersOf(lead, repliesOf.get(leadId) || [], refusedByLink)) {
      const message = reached.filter((attempt) => Date.parse(attempt.createdAt) <= answer.at).at(-1);
      if (message) answerTo.set(message, answer);
    }

    for (const attempt of all.filter((item) => item.channel === 'email')) {
      const answer = answerTo.get(attempt) || null;
      let result = deliveryOf(attempt);
      if (!['complaint', 'came_back', 'never_out', 'unclear'].includes(result)) {
        if (attempt === lastEmail && pressedLink(attempt)) result = 'unsubscribed';
        else if (answer) result = answer.no ? 'said_no' : 'answered';
      }
      emails.push({
        key: attempt.idempotencyKey, leadId, leadName: lead?.raw.name || null, city: lead?.raw.city || null, address: attempt.contactKey.replace(/^email:/, ''),
        touch: attempt.touch || null, sentAt: attempt.createdAt, result, report: attempt.report || null,
        waiting: attempt === newest && ['sent', 'contacted'].includes(lead?.status || ''), byApp: Boolean(attempt.providerMessageId), answer,
      });
    }
  }
  emails.sort((a, b) => Date.parse(b.sentAt) - Date.parse(a.sentAt));

  const recent = emails.filter((email) => Date.parse(email.sentAt) >= now - 30 * DAY);
  const businesses = (which: (email: typeof emails[number]) => boolean) => new Set(recent.filter(which).map((email) => email.leadId)).size;
  const count = (...results: EmailResult[]) => recent.filter((email) => results.includes(email.result)).length;
  return {
    emails: emails.map(({ byApp: _byApp, answer: _answer, ...email }) => email),
    last30Days: {
      emails: recent.length, byApp: recent.filter((email) => email.byApp).length,
      businesses: businesses((email) => !['came_back', 'never_out', 'unclear'].includes(email.result)),
      answered: businesses((email) => Boolean(email.answer)), answeredWell: businesses((email) => Boolean(email.answer && !email.answer.no)),
      cameBack: count('came_back', 'never_out'), complaints: count('complaint'), unsubscribed: count('unsubscribed'),
    },
  };
}
