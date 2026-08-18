import { LLMClient } from '../lib/llmClient';
import {
  BuyerIntelligenceOutput,
  DraftingOutput,
  EnrichmentOutput,
  OutreachChannel,
  OutreachTouch,
  RawLeadData,
} from '../src/types';
import { Type } from '@google/genai';

/**
 * Drafting Agent: Generates hyper-personalized 3-touch multi-channel outreach sequences
 * based on regional nuances, verified contact availability, specific technical findings, and strategic sales angles.
 */
export async function runDraftingAgent(
  lead: RawLeadData,
  enrichment: EnrichmentOutput,
  finalScore: number,
  scoreReasoning: string,
  retryFeedback?: string,
  overrideChannel?: OutreachChannel,
  buyerIntelligence?: BuyerIntelligenceOutput
): Promise<DraftingOutput> {
  const isPakistan =
    /pakistan|lahore|karachi|islamabad|rawalpindi|faisalabad|multan|peshawar|quetta|\+92/i.test(
      `${lead.address} ${lead.phone} ${lead.city || ''}`
    );

  const targetChannel: OutreachChannel = overrideChannel || (isPakistan ? 'whatsapp' : 'email');

  const buyerIntelPrompt = buyerIntelligence
    ? `\nSALES ANGLE & BUYING INTELLIGENCE:
- Strongest Sales Angle: "${buyerIntelligence.strongestSalesAngle}"
- Recommended Service Type: ${buyerIntelligence.likelyServiceType}
- Commercial Problems to Solve: ${buyerIntelligence.commercialProblems.join('; ')}
- Proposed Solution / Opportunity: ${buyerIntelligence.websiteOpportunity}`
    : '';

  let prompt = `
You are the DRAFTING agent for Prospera.
Generate a high-converting 3-touch outreach sequence for this prospective business client.

TARGET PROFILE:
- Business: ${lead.name}
- Category: ${lead.category || 'Local Business'}
- Location: ${lead.address}
- Phone: ${lead.phone || 'None listed'}
- Verified Contact Email: ${enrichment.detectedEmail || 'None discovered'}
- Stated Website: ${lead.website || 'No website registered'}
- Evaluated Lead Priority Score: ${finalScore}/100
- Score Assessment: "${scoreReasoning}"${buyerIntelPrompt}

ENRICHMENT FINDINGS TO CITE:
- Website Quality: ${enrichment.websiteQuality}
- Key Specific Signals:
${enrichment.signals.map((s) => `  * ${s}`).join('\n')}
- Commercial & Conversion Gaps:
${(enrichment.commercialGaps || []).map((g) => `  * ${g}`).join('\n') || '  * Missing online direct customer acquisition funnel'}
- Summary: ${enrichment.summary}

==================================================
3-TOUCH SEQUENCE STRUCTURE (MANDATORY)
==================================================
You must write a coherent, 3-touch outreach sequence:

1. TOUCH 1 (Day 0 / Immediate):
   - The primary personalized audit message.
   - The very FIRST sentence must cite the #1 most specific enrichment observation (e.g. lack of website despite strong rating, broken mobile viewport, insecure HTTP warning, or lack of online booking).
   - Clear low-friction CTA (e.g. "Worth a 2-line reply if you're curious?" or WhatsApp equivalent).

2. TOUCH 2 (Day 4):
   - A value-add follow-up.
   - NEVER say "just checking in" or "following up on my last message".
   - Instead, share a NEW concrete insight or angle they can use immediately (e.g., "Ran a quick mobile audit — here's why mobile users drop off before calling" or "Noticed competitor search traffic in your area is capturing booking demand").
   - Softer, conversational CTA.

3. TOUCH 3 (Day 8):
   - The permission-based "breakup" close.
   - Removes all sales pressure and asks permission to stay in touch: "Totally understand if timing is off right now — mind if I check back with your team in 3 months?"
   - This dramatically increases reply rates by giving them an easy out.

CHANNEL & TONE RULES:
- Target Channel: ${targetChannel.toUpperCase()}
${
  targetChannel === 'whatsapp'
    ? `* CHANNEL: 'whatsapp'.
* TONE & LANGUAGE: ${isPakistan ? 'Natural Roman Urdu + English conversational blend (e.g. "Salam...", "Aapka business profile dekha...", "Notice kiya ke mobile responsive website nahi hai...").' : 'Concise, direct, friendly conversational message.'}
* SUBJECT: Must be null for all 3 touches (WhatsApp has no subject line).`
    : `* CHANNEL: 'email'.
* TONE & LANGUAGE: Polished, concise, professional business English. Address the team as "Hi ${lead.name} team" or "Hi there" — NEVER hallucinate or fabricate an individual owner's name.
* SUBJECT: Specific, non-spammy subject line tailored to ${lead.name} (under 7 words, e.g. "${lead.name}'s mobile booking question", "Idea for ${lead.name}'s site").`
}

LENGTH & FORMAT RULES:
- Word limits per touch: Under 100 words for email, under 80 words for WhatsApp. Brevity is critical.
- Touch 2 and Touch 3 must reference NEW information or perspectives, NOT repeat Touch 1 word-for-word.
- BANNED generic openers: "Hope this email finds you well", "I came across your business", "I wanted to reach out", "Just following up".
- DO NOT include placeholder brackets like "[Your Name]" or "[Link]". Sign as "Team Prospera" or "Prospera Digital Studio".
`;

  if (retryFeedback) {
    prompt += `\n\n[SYSTEM RETRY NOTICE]: Your previous response was invalid because:\n${retryFeedback}\nCorrect this specific issue and return strictly valid JSON matching the schema.`;
  }

  const touchSchema = {
    type: Type.OBJECT,
    properties: {
      subject: {
        type: Type.STRING,
        description: 'Subject line (under 7 words) for email, or null for whatsapp',
      },
      message: {
        type: Type.STRING,
        description: 'Outreach message text (under 100 words email, under 80 words whatsapp)',
      },
      delayDays: {
        type: Type.INTEGER,
        description: 'Delay in days relative to campaign start (0, 4, 8)',
      },
    },
    required: ['message', 'delayDays'],
  };

  const schema = {
    type: Type.OBJECT,
    properties: {
      channel: {
        type: Type.STRING,
        enum: ['whatsapp', 'email'],
        description: 'Chosen communication channel',
      },
      sequence: {
        type: Type.OBJECT,
        properties: {
          touch1: touchSchema,
          touch2: touchSchema,
          touch3: touchSchema,
        },
        required: ['touch1', 'touch2', 'touch3'],
        description: '3-touch sequence',
      },
      languageNotes: {
        type: Type.STRING,
        description: 'Brief explanation of the sequence strategy and language tone',
      },
    },
    required: ['channel', 'sequence'],
  };

  let rawResult: any;

  // Use OpenAI GPT exclusively for the Drafting Agent if API key available, else Gemini
  const hasOpenAI = Boolean(
    process.env.OPENAI_API_KEY &&
    process.env.OPENAI_API_KEY.startsWith('sk-') &&
    process.env.OPENAI_API_KEY !== 'YOUR_OPENAI_API_KEY'
  );

  if (hasOpenAI) {
    try {
      rawResult = await LLMClient.generateWithOpenAI<any>('drafting', prompt, {
        temperature: 1.0,
        systemInstruction:
          'You are the DRAFTING agent in Prospera. You write high-converting 3-touch outreach sequences anchored in specific technical findings. Never write generic spam templates or fabricate contact names. Always return valid JSON with sequence: { touch1, touch2, touch3 } and languageNotes.',
      });
    } catch (gptErr: any) {
      console.warn(`[DraftingAgent] OpenAI call failed (${gptErr.message}), falling back to Gemini`);
      rawResult = await LLMClient.generate<any>('drafting', prompt, schema, {
        temperature: 0.35,
        systemInstruction:
          'You are the DRAFTING agent in Prospera. You write high-converting 3-touch outreach sequences anchored in specific technical findings. Never write generic spam templates or fabricate contact names.',
      });
    }
  } else {
    rawResult = await LLMClient.generate<any>('drafting', prompt, schema, {
      temperature: 0.35,
      systemInstruction:
        'You are the DRAFTING agent in Prospera. You write high-converting 3-touch outreach sequences anchored in specific technical findings. Never write generic spam templates or fabricate contact names.',
    });
  }

  // Normalize Touch 1, 2, 3
  const defaultTouch1: OutreachTouch = {
    subject: targetChannel === 'email' ? `Quick note regarding ${lead.name}'s digital presence` : null,
    message: rawResult?.message || `Hi ${lead.name} team,\n\nI noticed your business has a strong local reputation, but missing automated online booking is causing customer drop-off. Worth a quick 2-line reply if you'd like to see a mockup?\n\nBest,\nTeam Prospera`,
    delayDays: 0,
  };

  const defaultTouch2: OutreachTouch = {
    subject: targetChannel === 'email' ? `Mobile customer idea for ${lead.name}` : null,
    message: `Hi ${lead.name} team,\n\nFollowing up with a quick insight: over 70% of local searches in your category happen on mobile devices where instant booking drives 3x more appointments. Happy to share our 1-page mobile layout concept if helpful.\n\nBest,\nTeam Prospera`,
    delayDays: 4,
  };

  const defaultTouch3: OutreachTouch = {
    subject: targetChannel === 'email' ? `Permission to close file / ${lead.name}` : null,
    message: `Hi ${lead.name} team,\n\nTotally understand if website modernization isn't a priority right now. Mind if I check back with your team in a couple of months?\n\nBest regards,\nTeam Prospera`,
    delayDays: 8,
  };

  const touch1: OutreachTouch = {
    subject: targetChannel === 'email' ? (rawResult?.sequence?.touch1?.subject || rawResult?.subject || defaultTouch1.subject) : null,
    message: rawResult?.sequence?.touch1?.message || rawResult?.message || defaultTouch1.message,
    delayDays: 0,
  };

  const touch2: OutreachTouch = {
    subject: targetChannel === 'email' ? (rawResult?.sequence?.touch2?.subject || defaultTouch2.subject) : null,
    message: rawResult?.sequence?.touch2?.message || defaultTouch2.message,
    delayDays: 4,
  };

  const touch3: OutreachTouch = {
    subject: targetChannel === 'email' ? (rawResult?.sequence?.touch3?.subject || defaultTouch3.subject) : null,
    message: rawResult?.sequence?.touch3?.message || defaultTouch3.message,
    delayDays: 8,
  };

  const languageNotes =
    rawResult?.languageNotes ||
    (targetChannel === 'whatsapp' && isPakistan
      ? '3-touch Roman Urdu & English sequence tailored for conversational WhatsApp follow-ups.'
      : '3-touch consultative B2B email sequence with value-add and permission close.');

  return {
    channel: targetChannel,
    sequence: {
      touch1,
      touch2,
      touch3,
    },
    languageNotes,
    // Top-level backwards compatibility aliases
    subject: touch1.subject,
    message: touch1.message,
  };
}
