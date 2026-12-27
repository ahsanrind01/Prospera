import { Type } from '@google/genai';
import { LLMClient } from '../../lib/core/llmClient';
import { logger } from '../../lib/core/logger';
import { emailSignature, senderIntroduction } from '../../lib/leadEngine/sender';
import type { DraftingOutput, HarvestedSignal, OutreachTouch, RawLeadData } from '../../src/types';
import { safePromptData } from '../enrichment/lib/untrustedContent';
import { buildBrief, type MessageBrief } from './talkingPoints';
import { hasGenericSpamLanguage, messageFaults, wordCount } from './validators';

export interface DraftRequest {
  raw: RawLeadData;
  signals: HarvestedSignal[];
  /** 'sequence': the first email and its follow-ups. 'single': one short email, for a lead where one sign is weak. */
  kind: 'sequence' | 'single';
  /** A public page that shows what we found. */
  proofUrl?: string | null;
  /** One sentence about a real client, approved by the operator. */
  caseStudy?: string | null;
}

/** Days after the first email. The last one asks if we should stop. */
const DAYS = { touch1: 0, touch2: 3, touch3: 8, touch4: 15 } as const;
type TouchKey = keyof typeof DAYS;
interface PlainMessage { key: TouchKey; text: string; mention: string | null; maxWords: number }

/** The whole sequence without AI. It is sent as it is when the AI is not available, and it shows the AI what to say. */
export function plainMessages(brief: MessageBrief, request: Pick<DraftRequest, 'kind' | 'proofUrl' | 'caseStudy'>): PlainMessage[] {
  const [first, second] = brief.points;
  // A result of an earlier client belongs to the service that this client bought.
  const work = (brief.service === 'assistant' && request.caseStudy) || brief.proof;
  const paragraphs = (...parts: Array<string | null | undefined>) => parts.filter(Boolean).join('\n\n');
  const opening = first
    ? request.kind === 'single'
      ? paragraphs(first.fact, first.offer, brief.sample)
      : paragraphs(first.fact, brief.demand, first.offer, request.proofUrl ? 'Worth a look?' : brief.sample)
    // No problem was found, so we ask instead of telling.
    : paragraphs(brief.demand || `I looked at what customers find online about ${brief.business}.`, brief.question, `I ask because ${brief.offer} Is that useful to you?`);
  const messages: PlainMessage[] = [{ key: 'touch1', text: opening, mention: first?.fact || null, maxWords: request.kind === 'single' ? 80 : 90 }];
  if (request.kind === 'single' || !first) return messages;

  messages.push({
    key: 'touch2', mention: null, maxWords: 60,
    text: `I wrote to you about ${first.subject}. Do you want to see how that would work for ${brief.business}? Reply "yes" and I will show you.`,
  });
  if (second) {
    messages.push({
      key: 'touch3', mention: second.fact, maxWords: 90,
      text: paragraphs(`One more thing. ${second.fact}`, second.offer === first.offer ? 'The same fix covers that.' : second.offer, 'Is that useful to you?'),
    });
  } else if (work) {
    messages.push({ key: 'touch3', mention: work, maxWords: 90, text: paragraphs(work, brief.sample) });
  }
  messages.push({ key: 'touch4', mention: null, maxWords: 50, text: 'This is my last email about this. Should I leave it there, or ask you again in a few months?' });
  return messages;
}

const SCHEMA = {
  type: Type.OBJECT,
  properties: {
    subject: { type: Type.STRING, description: 'Two to six words that name the fact' },
    messages: { type: Type.ARRAY, items: { type: Type.STRING }, description: 'The rewritten messages, in the same order' },
  },
  required: ['subject', 'messages'],
};

function buildPrompt(brief: MessageBrief, raw: RawLeadData, plain: PlainMessage[], faults: string[]): string {
  return `You help a one-person business write to the owner of a small local business. The owner reads on a phone, between two jobs, and gets sales emails every day. Rewrite the messages below so that they sound like one person who noticed something, writing to another person.

BUSINESS: ${safePromptData('business', `${raw.name} (${raw.category || 'local business'}, ${raw.city || 'city not known'})`, 200)}
WHAT WE KNOW: ${safePromptData('facts', [...brief.points.map((point) => point.fact), brief.demand].filter(Boolean).join('\n') || 'Nothing special.', 1500)}
WHAT WE OFFER, and nothing else: ${brief.points[0]?.offer || brief.offer} ${brief.includes}

MESSAGES TO REWRITE:
${plain.map((message, index) => `${index + 1}. (at most ${message.maxWords} words) ${safePromptData(`message_${index + 1}`, message.text, 1200)}`).join('\n')}

RULES
- Say only what is in the text above. Add no number, name, month, place, result or promise. Copy a quote word for word, inside quotation marks. Put nothing else inside quotation marks.
- Keep the order of each message: the fact, why it matters to them, what we can do, one easy question. The first words are the fact.
- Simple words and short sentences. Blank lines between paragraphs. Fit the wording to their trade.
- No greeting, no sign-off, no link and no introduction of ourselves: they are added later.
- No praise, no pressure, no meeting or call request, and nothing that could stand in a mass email.
- The subject has two to six words and names the fact. No "Re:", no "quick question", no exclamation mark.
- Return ${plain.length} message${plain.length === 1 ? '' : 's'}.${faults.length ? `\n\nYOUR LAST ANSWER WAS NOT USABLE:\n${faults.map((fault) => `- ${fault}`).join('\n')}` : ''}`;
}

/** Says who we are right before what we can do. Never inside a paragraph with the words of a customer. */
function introduce(paragraphs: string[]): string[] {
  const offer = /(^|[.!?]\s+)(?=I can |I ask because )/;
  const place = paragraphs.findIndex((paragraph) => !/["“”]/.test(paragraph) && offer.test(paragraph));
  const introduction = senderIntroduction();
  return place < 0
    ? [...paragraphs.slice(0, -1), introduction, ...paragraphs.slice(-1)]
    : paragraphs.map((paragraph, index) => (index === place ? paragraph.replace(offer, (before) => `${before}${introduction} `) : paragraph));
}

const validSubject = (subject: unknown): subject is string =>
  typeof subject === 'string' && wordCount(subject) >= 2 && wordCount(subject) <= 7 && !hasGenericSpamLanguage(subject) && !/^(?:re|fwd?):|!|[[\]]/i.test(subject.trim());

/**
 * Writes the email for a lead. The facts and the plan come from rules; the AI
 * only makes the text sound natural. Its text is used when every check passes.
 * If not, the plain text goes out, so a lead never waits for the AI.
 */
export async function runDraftingAgent(request: DraftRequest): Promise<DraftingOutput> {
  const { raw } = request;
  const brief = buildBrief(raw, request.signals);
  const plain = plainMessages(brief, request);
  const facts = [
    brief.business, raw.category, raw.city, brief.offer, brief.includes, brief.question, brief.proof, brief.demand, request.caseStudy,
    ...brief.points.flatMap((point) => [point.subject, point.fact, point.offer]), 'Google',
  ].filter(Boolean).join(' . ');

  let subject = brief.points[0]?.subject || (brief.service === 'assistant' ? `calls to ${brief.business}` : `a question about ${brief.business}`);
  let texts = plain.map((message) => message.text);
  let note = 'Written from the facts on this lead with the standard text, because the AI did not give a usable one.';
  let faults: string[] = [];
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const answer = await LLMClient.generate<{ subject?: string; messages?: string[] }>('drafting', buildPrompt(brief, raw, plain, faults), SCHEMA, {
        tier: 'WRITER', temperature: 0.4,
        systemInstruction: 'You rewrite short, honest emails for a one-person business. You never add a fact. Return only the JSON that was asked for.',
      });
      const written = (answer?.messages || []).map((text) => String(text || '').replace(/\r/g, '').trim());
      faults = written.length !== plain.length
        ? [`There must be ${plain.length} messages, not ${written.length}.`]
        : plain.flatMap((message, index) => messageFaults(written[index], { facts, mention: message.mention, maxWords: message.maxWords }).map((fault) => `Message ${index + 1}: ${fault}`));
      if (faults.length) continue;
      texts = written;
      if (validSubject(answer.subject) && !messageFaults(`${answer.subject} is it so for you as well now?`, { facts, maxWords: 20 }).length) subject = answer.subject.trim();
      note = 'Written by AI from the facts on this lead, then checked against them.';
      break;
    } catch (error: any) {
      logger.warn({ business: raw.name, err: error?.message }, 'The AI could not write the email; using the standard text');
      note = 'Written from the facts on this lead with the standard text, because the AI was not available.';
      break;
    }
  }

  const greeting = brief.firstName ? `Hi ${brief.firstName},` : 'Hello,';
  const signature = emailSignature();
  const sequence: Partial<Record<TouchKey, OutreachTouch>> = {};
  plain.forEach((message, index) => {
    const written = texts[index].split(/\n{2,}/);
    const paragraphs = message.key === 'touch1' ? introduce(written) : written;
    if (request.proofUrl && message.key === 'touch1') paragraphs.splice(-1, 0, `I put what I found on one page: ${request.proofUrl}`);
    if (request.proofUrl && message.key === 'touch2') paragraphs.push(`The page with what I found is still here: ${request.proofUrl}`);
    sequence[message.key] = { subject, message: [greeting, ...paragraphs, signature].join('\n\n'), delayDays: DAYS[message.key] };
  });
  return {
    channel: 'email',
    sequence: sequence as DraftingOutput['sequence'],
    languageNotes: plain.length > 1 ? `${note} Send the later messages as replies to the first one.` : note,
    subject,
    message: sequence.touch1!.message,
  };
}
