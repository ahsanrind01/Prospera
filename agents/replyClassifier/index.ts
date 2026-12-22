import { markDoNotContact } from '../../server/services/outreach/suppressionAndOutcomeStore';
import { normalizeEmail } from '../../src/lib/emailEvidence';
import { randomUUID } from 'node:crypto';
import { LLMClient } from '../../lib/core/llmClient';
import { MODEL } from '../../lib/models';
import { InboundReply, ReplyCategory } from '../../src/types';
import { db } from '../../server/db/database';
import { logger } from '../../lib/core/logger';
import { emitTrace } from '../../orchestrator/telemetryEvents';

/**
 * Reply Classifier & SLA Router Agent (§6.2, §16.2)
 *
 * Classifies inbound email/message responses across 10 canonical categories,
 * calculates response SLAs for high-intent replies, triggers automatic suppression
 * for opt-outs/hard bounces, and enqueues items for operator review.
 */

export interface ReplyClassificationResult {
  category: ReplyCategory;
  confidence: number;
  sentiment: 'positive' | 'neutral' | 'negative';
  extractedIntent: string;
  suggestedAction: string;
  isAutoResponder: boolean;
  returnDate?: string | null;
}

const CATEGORY_SLAS_MS: Record<ReplyCategory, number> = {
  interested: 1 * 60 * 60 * 1000,
  question: 4 * 60 * 60 * 1000,
  referral: 8 * 60 * 60 * 1000,             // 8 hours
  not_now: 24 * 60 * 60 * 1000,             // 24 hours
  wrong_person: 24 * 60 * 60 * 1000,        // 24 hours
  not_interested: 0,
  unsubscribe: 0,
  hostile: 0,
  auto_reply: 0,
  bounce_notification: 0,
};

const FAST_RULE_PATTERNS: Array<{
  category: ReplyCategory;
  pattern: RegExp;
  sentiment: 'positive' | 'neutral' | 'negative';
}> = [
  { category: 'unsubscribe', pattern: /\b(unsubscribe|remove me|band karo|mat bhejo|rok do|stop (?:emailing|contacting|sending|messaging|texting)|opt[ -]out|take me off|(?:do not|don't|never) (?:email|contact|message|call)|no thanks|no thank you)\b|^(?:please\s+)?stop[.!\s]*$/im, sentiment: 'negative' },
  { category: 'bounce_notification', pattern: /\b(550|554|user unknown|mailbox not found|no such user|address rejected|recipient address rejected|delivery failed|mailbox full|temporarily unavailable)\b/i, sentiment: 'negative' },
  { category: 'auto_reply', pattern: /\b(out of the office|out of office|auto-reply|automatic reply|on leave|maternity leave|annual leave|away from my desk)\b/i, sentiment: 'neutral' },
  { category: 'hostile', pattern: /\b(never contact|leave me alone|harassment|spam|screw off|go away)\b/i, sentiment: 'negative' },
  { category: 'not_interested', pattern: /\b(not interested|no thank you|no thanks|pass on this|we are not looking|not for us|not currently looking)\b/i, sentiment: 'negative' },
  { category: 'wrong_person', pattern: /\b(wrong person|no longer with|left the company|not the right person|not responsible for)\b/i, sentiment: 'neutral' },
  { category: 'not_now', pattern: /\b(reach back out|follow up in|next quarter|next month|check back later|busy right now|circle back)\b/i, sentiment: 'neutral' },
  { category: 'not_interested', pattern: /already have .*demo|demo .*elsewhere/i, sentiment: 'negative' },
  { category: 'interested', pattern: /\b((?:send|see|schedule|book|arrange|show|want|request) (?:me )?(?:your |a |the )?demo|calendar link|schedule a call|book a time|hop on a call|speak next|call next|available at|let's chat|let's talk|set up a time|zoom|interested)\b/i, sentiment: 'positive' },
  { category: 'question', pattern: /\?|\b(more details|send over details|pricing|more info|more information|how much does|what does it cost|brochure|tell me more|send me details|send information)\b/i, sentiment: 'positive' },
  { category: 'referral', pattern: /\b(speak with|forwarded to|reach out to|contact my colleague|talk to our|head of|director of|manager is|forwarding this)\b/i, sentiment: 'neutral' },
];

export async function classifyInboundMessage(text: string): Promise<ReplyClassificationResult> {
  const trimmed = (text || '').split(/^(?:\s*>|On .+ wrote:|From:\s|--\s*$|-+\s*Original Message\s*-+)/im)[0].trim();
  if (!trimmed) {
    return {
      category: 'auto_reply',
      confidence: 0.5,
      sentiment: 'neutral',
      extractedIntent: 'Empty message text',
      suggestedAction: 'ignore',
      isAutoResponder: false,
    };
  }

  // 1. Fast deterministic heuristic rules
  for (const rule of FAST_RULE_PATTERNS) {
    if (rule.pattern.test(trimmed)) {
      return {
        category: rule.category,
        confidence: 0.95,
        sentiment: rule.sentiment,
        extractedIntent: `Matched deterministic rule for ${rule.category}`,
      suggestedAction: rule.category === 'unsubscribe' || rule.category === 'hostile' ? 'suppress_entity' : rule.category === 'auto_reply' ? 'delay_followup' : 'log_outcome',
      isAutoResponder: rule.category === 'auto_reply',
      };
    }
  }

  // 2. LLM Classification with MODEL.CHEAP
  const prompt = `Classify the following inbound business reply into exactly ONE of these 10 categories:
1. interested (wants a call, demo, meeting, or next step)
2. question (asking questions, requesting pricing, or seeking details)
3. referral (directs to another colleague or department)
4. not_now (interested in the future or timing mismatch)
5. not_interested (polite or direct rejection)
6. unsubscribe (requests removal or opt-out)
7. hostile (aggressive or spam/harassment complaint)
8. auto_reply (automated out-of-office response)
9. bounce_notification (delivery failure notification)
10. wrong_person (not the right contact or no longer with the business)

Reply text:
"""
${trimmed.slice(0, 2000)}
"""

Respond with valid JSON:
{
  "category": "interested" | "question" | "referral" | "not_now" | "not_interested" | "unsubscribe" | "hostile" | "auto_reply" | "bounce_notification" | "wrong_person",
  "confidence": 0.0 to 1.0,
  "sentiment": "positive" | "neutral" | "negative",
  "extractedIntent": "one sentence explaining what the sender wants",
  "suggestedAction": "suggested next step for the sales operator",
  "isAutoResponder": true/false,
  "returnDate": "ISO date string or null if mentioned in OOO"
}`;

  try {
    const schema = {
      type: 'OBJECT' as any,
      properties: {
        category: { type: 'STRING' as any },
        confidence: { type: 'NUMBER' as any },
        sentiment: { type: 'STRING' as any },
        extractedIntent: { type: 'STRING' as any },
        suggestedAction: { type: 'STRING' as any },
        isAutoResponder: { type: 'BOOLEAN' as any },
        returnDate: { type: 'STRING' as any },
      },
      required: ['category', 'confidence', 'sentiment', 'extractedIntent', 'suggestedAction'],
    };

    const res = await LLMClient.generate<ReplyClassificationResult>('reply_classifier', prompt, schema, {
      model: MODEL.CHEAP,
      temperature: 0,
      systemInstruction: 'You are an accurate inbound sales reply classifier. Always categorize correctly into one of the 10 defined categories and return strictly valid JSON.',
    });

    return {
      category: res.category || 'question',
      confidence: typeof res.confidence === 'number' ? Math.max(0, Math.min(1, res.confidence)) : 0.85,
      sentiment: ['positive', 'neutral', 'negative'].includes(res.sentiment) ? res.sentiment : 'neutral',
      extractedIntent: res.extractedIntent || 'Inbound prospect reply',
      suggestedAction: res.suggestedAction || 'Review response',
      isAutoResponder: Boolean(res.isAutoResponder),
      returnDate: res.returnDate || null,
    };
  } catch (err: any) {
    logger.warn({ err: err?.message }, '[ReplyClassifier] LLM classification failed, falling back to question');
    return {
      category: 'question',
      confidence: 0.5,
      sentiment: 'neutral',
      extractedIntent: 'Unclassified inbound reply',
      suggestedAction: 'Manual operator review required',
      isAutoResponder: false,
    };
  }
}

/**
 * Ingests, classifies, persists, and routes an inbound reply.
 */
export async function processInboundReply(input: {
  leadId?: string | null;
  runId?: string | null;
  messageText: string;
  channel?: string;
  senderContact?: string | null;
}): Promise<InboundReply> {
  const matched = input.leadId ? await db.getLead(input.leadId) : null;
  // Unmatched replies have a durable inbox record but no run for a trace FK.
  input = { ...input, leadId: matched?.id || null, runId: matched?.runId || null };
  const classification = await classifyInboundMessage(input.messageText);
  if (input.runId) emitTrace({
    runId: input.runId,
    leadId: input.leadId || undefined,
    agent: 'human_gate',
    status: 'info',
    message: `Inbound reply classified as ${classification.category}.`,
    data: { stage: 'reply_classification', classification, channel: input.channel || 'email', senderContact: input.senderContact || null },
  });
  const now = Date.now();
  const createdAt = new Date(now).toISOString();
  const slaDurationMs = CATEGORY_SLAS_MS[classification.category] || 0;
  const slaTargetAt = slaDurationMs > 0 ? new Date(now + slaDurationMs).toISOString() : null;

  let requiresHumanReview = [
    'bounce_notification',
    'interested',
    'question',
    'referral',
    'not_now',
    'wrong_person',
  ].includes(classification.category);

  let initialStatus: InboundReply['status'] = 'pending';
  let actionTaken: string | null = null;

  // Execute immediate automated policies
  if (classification.category === 'unsubscribe' || classification.category === 'hostile') {
    try {
      const sender = input.senderContact?.trim();
      const email = normalizeEmail(sender);
      const phone = sender && /^\+?[\d\s()-]{7,}$/.test(sender) ? sender : null;
      const reason = `Inbound reply: ${classification.category}`;
      // Protect the sender independently of lead matching or state transitions.
      if (email || phone) await markDoNotContact({ email, phone, reason });
      const lead = matched;
      if (lead) {
        await markDoNotContact({ leadId: lead.id, website: lead.raw.website, phone: lead.raw.phone,
          email: lead.enrichment?.detectedEmail || lead.raw.email, reason });
        await db.updateLead(lead.id, { deliveryStatus: 'suppressed' });
      } else if (!email && !phone) throw new Error('No recipient to suppress');
      initialStatus = 'suppressed';
      actionTaken = 'Suppression confirmed';
    } catch (error) {
      requiresHumanReview = true;
      actionTaken = 'Urgent review required. Suppression could not be confirmed.';
      logger.error({ error }, '[ReplyClassifier] Suppression failed');
    }
  } else if (classification.category === 'auto_reply') {
    initialStatus = 'auto_handled';
    actionTaken = 'Auto-responder logged. Follow-up paused.';
  }

  const replyRecord: InboundReply = {
    id: `reply_${randomUUID()}`,
    leadId: input.leadId || null,
    runId: input.runId || null,
    messageText: input.messageText,
    channel: input.channel || 'email',
    senderContact: input.senderContact || null,
    category: classification.category,
    confidence: classification.confidence,
    sentiment: classification.sentiment,
    extractedIntent: classification.extractedIntent,
    requiresHumanReview,
    slaTargetAt,
    status: initialStatus,
    handledBy: initialStatus === 'suppressed' || initialStatus === 'auto_handled' ? 'system_policy' : null,
    handledAt: initialStatus === 'suppressed' || initialStatus === 'auto_handled' ? createdAt : null,
    actionTaken,
    notes: classification.suggestedAction,
    urgency: (requiresHumanReview && !slaTargetAt) || classification.category === 'interested' ? 'now' : classification.category === 'question' || classification.category === 'referral' ? 'today' : classification.category === 'not_now' || classification.category === 'wrong_person' ? 'this_week' : null,
    extractedFacts: { intent: classification.extractedIntent, returnDate: classification.returnDate || null },
    receivedAt: createdAt,
    respondedAt: null,
    createdAt,
  };

  const saved = await db.saveInboundReply(replyRecord);
  if (input.runId) emitTrace({
    runId: input.runId,
    leadId: input.leadId || undefined,
    agent: 'human_gate',
    status: 'completed',
    message: `Inbound reply persisted with status ${saved.status}.`,
    data: { stage: 'reply_routing', reply: saved, actionTaken },
  });
  return saved;
}
