import { LLMClient } from '../lib/llmClient';
import {
  BuyerIntelligenceOutput,
  DraftingOutput,
  EnrichmentOutput,
  OutreachChannel,
  OutreachTouch,
  RawLeadData,
  ContactStrategyOutput,
} from '../src/types';
import { PRIMARY_PRODUCT } from '../lib/leadGenModes';
import { Type } from '@google/genai';

function buildEvidenceCorpus(lead: RawLeadData, enrichment: EnrichmentOutput): string {
  return [
    lead.name,
    lead.category,
    lead.website,
    ...(enrichment.signals || []),
    ...(enrichment.commercialGaps || []),
    ...(enrichment.conversionGaps || []),
    ...(enrichment.technicalGaps || []),
    ...(enrichment.trustGaps || []),
    ...(enrichment.seoGaps || []),
    enrichment.summary,
    enrichment.websiteOpportunitySummary,
    ...(lead.competitiveContext?.comparisonEvidence || []),
    ...(enrichment.evidence || []).flatMap((item) => [item.claim, item.evidence]),
  ]
    .filter(Boolean)
    .join(' ')
    .toLowerCase();
}

function normalizeWords(value: string): string[] {
  return value.toLowerCase().replace(/[^a-z0-9\s]/g, ' ').split(/\s+/).filter((word) => word.length > 2);
}

function wordCount(value: string): number {
  return normalizeWords(value).length;
}

function compressDraftMessage(message: string, maxWords: number): string {
  let compressed = message.trim().replace(/\s+/g, ' ');
  const fillerPatterns = [
    /I just wanted to reach out to you about/gi,
    /I wanted to reach out to you about/gi,
    /at this point in time/gi,
    /in order to/gi,
    /if you are interested in hearing more/gi,
    /please feel free to/gi,
  ];
  for (const pattern of fillerPatterns) compressed = compressed.replace(pattern, (match) => match.includes('reach out') ? 'About' : '');
  compressed = compressed.replace(/\s+([,.!?])/g, '$1').replace(/\s{2,}/g, ' ').trim();
  if (wordCount(compressed) <= maxWords) return compressed;

  const sentences = compressed.match(/[^.!?]+[.!?]*/g)?.map((sentence) => sentence.trim()).filter(Boolean) || [compressed];
  while (sentences.length > 1 && wordCount(sentences.join(' ')) > maxWords) sentences.pop();
  compressed = sentences.join(' ').trim();
  if (wordCount(compressed) <= maxWords) return compressed;
  const words = compressed.split(/\s+/).slice(0, maxWords);
  return `${words.join(' ').replace(/[,:;]$/, '')}.`;
}

function meaningfulOverlap(left: string, right: string): number {
  const rightWords = new Set(normalizeWords(right));
  return normalizeWords(left).filter((word) => rightWords.has(word)).length;
}

function isSpecificFinding(message: string, enrichment: EnrichmentOutput): boolean {
  const findings = [
    ...(enrichment.signals || []),
    ...(enrichment.commercialGaps || []),
    ...(enrichment.conversionGaps || []),
    ...(enrichment.technicalGaps || []),
    ...(enrichment.trustGaps || []),
    ...(enrichment.seoGaps || []),
    ...(enrichment.evidence || []).map((item) => item.claim),
  ].filter(Boolean);
  return findings.some((finding) => meaningfulOverlap(message, finding) >= 2);
}

function containsUnsupportedClaim(message: string, evidenceCorpus: string): boolean {
  if (!message) return true;
  if (/\[[^\]]+\]|\b(?:your name|company name|insert|placeholder)\b/i.test(message)) return true;
  if (/\b(?:guarantee|will definitely|\d+%|\d+x|\d+ times|\$\s?\d+|revenue|customers? (?:gained|lost)|competitors?|most customers?|many customers?)\b/i.test(message)) return true;
  const namedAddress = message.match(/\b(?:hi|hello|dear|owner|doctor|mr\.?|mrs\.?|ms\.?)\s+([A-Z][a-z]{2,})\b/);
  if (namedAddress && !evidenceCorpus.includes(namedAddress[1].toLowerCase()) && !/\b(?:there|team)\b/i.test(namedAddress[1])) return true;
  const requiredEvidence: Array<[RegExp, RegExp]> = [
    [/\b(?:booking|appointment|schedule|reserve|checkout|order online)\b/i, /\b(?:booking|appointment|schedule|reserve|checkout|order|conversion)\b/i],
    [/\b(?:mobile|responsive|viewport|phone)\b/i, /\b(?:mobile|responsive|viewport|phone)\b/i],
    [/\b(?:ssl|https|secure|insecure|http-only)\b/i, /\b(?:ssl|https|secure|insecure|http-only)\b/i],
    [/\b(?:instagram|facebook|social media)\b/i, /\b(?:instagram|facebook|social)\b/i],
    [/\b(?:competitor|competitors|lost customers?|lost leads?|wasted ad spend|revenue)\b/i, /\b(?:competitor|lost|wasted|revenue)\b/i],
  ];
  if (requiredEvidence.some(([claimPattern, evidencePattern]) => claimPattern.test(message) && !evidencePattern.test(evidenceCorpus))) return true;
  return false;
}

function evidenceFinding(enrichment: EnrichmentOutput, touch: number): string {
  const findings = [
    ...(enrichment.signals || []),
    ...(enrichment.commercialGaps || []),
    ...(enrichment.conversionGaps || []),
    ...(enrichment.technicalGaps || []),
    ...(enrichment.trustGaps || []),
    ...(enrichment.seoGaps || []),
  ].filter(Boolean);
  return findings[Math.min(Math.max(touch - 1, 0), Math.max(findings.length - 1, 0))] ||
    enrichment.websiteOpportunitySummary || 'your current online customer journey';
}

function evidenceBoundFallback(lead: RawLeadData, enrichment: EnrichmentOutput, channel: OutreachChannel, touch: number): string {
  const finding = evidenceFinding(enrichment, touch);
  const prefix = channel === 'whatsapp' ? 'Salam' : 'Hi';
  if (touch === 1) {
    return `${prefix} ${lead.name} team,\n\nI noticed ${finding.toLowerCase().replace(/[.!?]+$/, '')}. I set up a working missed-inquiry recovery idea that can help capture enquiries when nobody answers. Worth a look?\n\nTeam Prospera`;
  }
  if (touch === 2) {
    return `${prefix} ${lead.name} team,\n\nOne practical angle from the review: ${finding.toLowerCase().replace(/[.!?]+$/, '')}. The same missed-inquiry recovery flow can answer after-hours questions and route bookings. Worth sending over?\n\nTeam Prospera`;
  }
  return `${prefix} ${lead.name} team,\n\nI’ll close the loop for now. If ${PRIMARY_PRODUCT.toLowerCase()} becomes useful later, you’re welcome to reply here.\n\nTeam Prospera`;
}

function hasGenericSpamLanguage(message: string): boolean {
  return /\b(?:hope this email finds you well|i came across your business|i wanted to reach out|just following up|just checking in|revolutionize your business|take your business to the next level|unlock your potential|game[- ]changing|quick question)\b/i.test(message);
}

function validSubject(subject: string | null, channel: OutreachChannel): boolean {
  if (channel === 'whatsapp') return subject === null;
  return Boolean(subject && wordCount(subject) > 0 && wordCount(subject) < 7 && !hasGenericSpamLanguage(subject));
}

function validTouch(
  touch: any,
  channel: OutreachChannel,
  enrichment: EnrichmentOutput,
  evidenceCorpus: string,
  maxWords: number,
  requireFinding: boolean
): boolean {
  if (!touch || typeof touch.message !== 'string' || wordCount(touch.message) > maxWords) return false;
  if (!validSubject(channel === 'whatsapp' ? null : (touch.subject || null), channel)) return false;
  if (hasGenericSpamLanguage(touch.message) || containsUnsupportedClaim(touch.message, evidenceCorpus)) return false;
  if (requireFinding && !isSpecificFinding(touch.message, enrichment)) return false;
  return true;
}

function validateDraftModelResult(result: any): void {
  if (!result || typeof result !== 'object') {
    throw new Error('Drafting model returned a non-object result');
  }
  const sequence = result.sequence;
  const hasSequence = sequence && typeof sequence === 'object';
  if (!hasSequence) {
    throw new Error('Drafting model returned no complete 4-touch sequence');
  }
  // Individual malformed/missing touch messages are repaired by the
  // evidence-bound fallback below; the provider response itself must still
}

/**
 * Drafting Agent: Generates hyper-personalized 4-touch multi-channel outreach sequences
 * based on regional nuances, verified contact availability, specific technical findings, and strategic sales angles.
 */
export async function runDraftingAgent(
  lead: RawLeadData,
  enrichment: EnrichmentOutput,
  finalScore: number,
  scoreReasoning: string,
  retryFeedback?: string,
  overrideChannel?: OutreachChannel,
  buyerIntelligence?: BuyerIntelligenceOutput,
  temperatureOverride?: number,
  contactStrategy?: ContactStrategyOutput,
  proofAssetUrl?: string,
  demoAgentUrl?: string,
  caseStudySnippet?: string
): Promise<DraftingOutput> {
  const isPakistan =
    /pakistan|lahore|karachi|islamabad|rawalpindi|faisalabad|multan|peshawar|quetta|\+92/i.test(
      `${lead.address} ${lead.phone} ${lead.city || ''}`
    );

  const hasVerifiedWhatsApp = Boolean(
    enrichment.detectedFeatures?.hasWhatsAppCta || enrichment.detectedSocials?.some((social) => /whatsapp/i.test(social))
  );
  const targetChannel: OutreachChannel = overrideChannel ||
    (enrichment.detectedEmail ? 'email' : (isPakistan && hasVerifiedWhatsApp ? 'whatsapp' : 'email'));

  const evidenceCorpus = [
    buildEvidenceCorpus(lead, enrichment),
    ...(buyerIntelligence?.evidence || []).flatMap((item) => [item.claim, item.evidence]),
    proofAssetUrl || '',
    demoAgentUrl || '',
    caseStudySnippet || '',
  ].filter(Boolean).join(' ').toLowerCase();

  const buyerIntelPrompt = buyerIntelligence
    ? `\nSALES ANGLE & BUYING INTELLIGENCE:
- Strongest Sales Angle: "${buyerIntelligence.strongestSalesAngle}"
- Recommended Service Type: ${buyerIntelligence.likelyServiceType}
- Commercial Problems to Solve: ${buyerIntelligence.commercialProblems.join('; ')}
- Proposed Solution / Opportunity: ${buyerIntelligence.websiteOpportunity}`
    : '';
  const contactStrategyPrompt = contactStrategy
    ? `\nCONTACT STRATEGY (follow this route; do not invent a different identity):\n- Target role: ${contactStrategy.targetRole}\n- Recommended channel: ${contactStrategy.recommendedChannel}\n- Sender: ${contactStrategy.senderMode} / ${contactStrategy.senderIdentity}\n- Approach: ${contactStrategy.approach}\n- Strongest angle: ${contactStrategy.strongestAngle}\n- Strategy risks: ${(contactStrategy.risks || []).join('; ') || 'none listed'}`
    : '';

  const proofContextPrompt = [
    proofAssetUrl ? `- Verified Research / Audit Report URL: ${proofAssetUrl}` : '',
    demoAgentUrl ? `- Interactive AI Trial Demo URL: ${demoAgentUrl}` : '',
    caseStudySnippet ? `- Case Study Metric Proof (insert verbatim): "${caseStudySnippet}"` : '',
  ].filter(Boolean).join('\n');

  let prompt = `
You are the DRAFTING agent for Prospera.
Generate a high-converting 4-touch outreach sequence for this prospective business client.
The single product is ${PRIMARY_PRODUCT}. The evidence changes by lead; the product does not.

TARGET PROFILE:
- Business: ${lead.name}
- Category: ${lead.category || 'Local Business'}
- Location: ${lead.address}
- Phone: ${lead.phone || 'None listed'}
- Verified Contact Email: ${enrichment.detectedEmail || 'None discovered'}
- Verified WhatsApp capability: ${hasVerifiedWhatsApp ? 'Yes' : 'No'}
- Stated Website: ${lead.website || 'No website registered'}
- Evaluated Lead Priority Score: ${finalScore}/100
- Score Assessment: "${scoreReasoning}"${buyerIntelPrompt}${contactStrategyPrompt}

ENRICHMENT FINDINGS TO CITE:
- Website Quality: ${enrichment.websiteQuality}
- Website Audit Score: ${enrichment.websiteAudit ? `${enrichment.websiteAudit.score}/100 (coverage ${enrichment.websiteAudit.coverage}%)` : 'not available'}
- Website Audit Deficiencies: ${enrichment.websiteAudit?.deficiencies.join('; ') || 'None recorded'}
- Conversion Opportunities: ${enrichment.conversionOpportunities?.map((item) => `${item.title}: ${item.outreachAngle} Evidence: ${item.evidence.join('; ')}`).join(' | ') || 'None detected'}
- Review Intelligence: ${enrichment.reviewIntelligence?.themes.map((theme) => `${theme.theme} (${theme.count} matching reviews) — ${theme.examples[0] || ''}`).join(' | ') || 'No review text analyzed'}
- Owner-response evidence: ${enrichment.reviewIntelligence?.ownerResponseEvidence?.join('; ') || 'No owner-response sample analyzed'}
- Same-run competitive context: ${lead.competitiveContext?.comparisonEvidence.join('; ') || 'No same-run comparison available'}
- Customer Pain Opportunity: ${enrichment.digitalPainOpportunity ? `${enrichment.digitalPainOpportunity.score}/100 — ${enrichment.digitalPainOpportunity.evidence.slice(0, 3).join('; ')}` : 'Not available'}
- Key Specific Signals:
${enrichment.signals.map((s) => `  * ${s}`).join('\n')}
- Commercial & Conversion Gaps:
${(enrichment.commercialGaps || []).map((g) => `  * ${g}`).join('\n') || '  * Missing online direct customer acquisition funnel'}
- Summary: ${enrichment.summary}
- Evidence ledger (the only source of factual claims allowed in outreach):
${(enrichment.evidence || []).map((item) => `  * ${item.claim}: ${item.evidence}`).join('\n') || enrichment.signals.map((s) => `  * ${s}`).join('\n')}

${proofContextPrompt ? `VERIFIABLE PROOF & SOCIAL PROOF TO EMBED:\n${proofContextPrompt}\n* Rule: Include the proof asset or demo URL and cite the case study snippet verbatim where relevant in Touch 1 or Touch 2.\n` : ''}
==================================================
4-TOUCH SEQUENCE STRUCTURE (MANDATORY)
==================================================
You must write a coherent, 4-touch outreach sequence:

1. TOUCH 1 (Day 0 / Immediate):
   - The primary personalized missed-inquiry observation and artifact message.
   - The very FIRST sentence must cite the #1 most specific enrichment observation (e.g. lack of website despite strong rating, broken mobile viewport, insecure HTTP warning, or lack of online booking).
   - Clear low-friction CTA (e.g. "Worth a 2-line reply if you're curious?" or WhatsApp equivalent).

2. TOUCH 2 (Day 3):
   - A value-add follow-up.
   - NEVER say "just checking in" or "following up on my last message".
   - Instead, share a NEW concrete insight or angle they can use immediately (e.g., "Ran a quick mobile audit — here's the observed issue" or "Compared the same-run peer sample and found that most had a listed website while this one did not").
   - Softer, conversational CTA.

3. TOUCH 3 (Day 8):
   - A second evidence-bound angle or case study.

4. TOUCH 4 (Day 15):
   - The permission-based "breakup" close.
   - Removes all sales pressure and asks permission to stay in touch: "Totally understand if timing is off right now — mind if I check back with your team in 3 months?"
   - This dramatically increases reply rates by giving them an easy out.

CHANNEL & TONE RULES:
- Target Channel: ${targetChannel.toUpperCase()}
${
  targetChannel === 'whatsapp'
    ? `* CHANNEL: 'whatsapp'.
* TONE & LANGUAGE: ${isPakistan ? 'Natural Roman Urdu + English conversational blend (e.g. "Salam...", "Aapka business profile dekha...", "Notice kiya ke mobile responsive website nahi hai...").' : 'Concise, direct, friendly conversational message.'}
* SUBJECT: Must be null for all 4 touches (WhatsApp has no subject line).`
    : `* CHANNEL: 'email'.
* TONE & LANGUAGE: Polished, concise, professional business English. Address the team as "Hi ${lead.name} team" or "Hi there" — NEVER hallucinate or fabricate an individual owner's name.
* SUBJECT: Specific, non-spammy subject line tailored to ${lead.name} (under 7 words, e.g. "${lead.name}'s mobile booking question", "Idea for ${lead.name}'s site").`
}

LENGTH & FORMAT RULES:
- Word limits per touch: Under 100 words for email, under 80 words for WhatsApp. Brevity is critical.
- These limits are enforced after generation; do not rely on truncation.
- Touch 2 and Touch 3 must reference NEW information or perspectives, NOT repeat Touch 1 word-for-word.
- BANNED generic openers: "Hope this email finds you well", "I came across your business", "I wanted to reach out", "Just following up".
- DO NOT include placeholder brackets like "[Your Name]" or "[Link]". Sign as "Team Prospera" or "Prospera Digital Studio".
- Every factual claim must appear in the evidence ledger or the specific findings above. Do not invent percentages, performance multipliers, customer counts, competitors, or losses.
- Only mention competitors or peer comparisons when the supplied same-run competitive context explicitly supports them; otherwise describe the observed digital gap without attributing customer loss to anyone.
- Do not address an individual by name unless that exact name appears in the verified target evidence; address the team instead.
- If there is not enough evidence for a claim, use a hypothesis framing such as "may" or "could" and keep it tied to the observed finding.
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
        description: 'Delay in days relative to campaign start (0, 3, 8, 15)',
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
          touch4: touchSchema,
        },
        required: ['touch1', 'touch2', 'touch3', 'touch4'],
        description: '4-touch sequence',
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
        temperature: temperatureOverride ?? 1.0,
        responseSchema: schema,
        systemInstruction:
          'You are the DRAFTING agent in Prospera. You write high-converting 4-touch outreach sequences anchored in specific technical findings. Never write generic spam templates or fabricate contact names. Always return valid JSON with sequence: { touch1, touch2, touch3, touch4 } and languageNotes.',
      });
    } catch (gptErr: any) {
      console.warn(`[DraftingAgent] OpenAI call failed (${gptErr.message}), falling back to Gemini`);
      rawResult = await LLMClient.generate<any>('drafting', prompt, schema, {
        temperature: temperatureOverride ?? 0.35,
        systemInstruction:
          'You are the DRAFTING agent in Prospera. You write high-converting 4-touch outreach sequences anchored in specific technical findings. Never write generic spam templates or fabricate contact names.',
      });
    }
  } else {
    rawResult = await LLMClient.generate<any>('drafting', prompt, schema, {
      temperature: temperatureOverride ?? 0.35,
      systemInstruction:
        'You are the DRAFTING agent in Prospera. You write high-converting 4-touch outreach sequences anchored in specific technical findings. Never write generic spam templates or fabricate contact names.',
      });
  }

  // Validate the provider response before normalization. This prevents a
  // malformed provider response from being silently converted into a draft
  // that appears valid to the rest of the pipeline.
  validateDraftModelResult(rawResult);

  // Normalize Touch 1–4
  const defaultTouch1: OutreachTouch = {
    subject: targetChannel === 'email' ? `${lead.name}: booking idea` : null,
    message: evidenceBoundFallback(lead, enrichment, targetChannel, 1),
    delayDays: 0,
  };

  const defaultTouch2: OutreachTouch = {
    subject: targetChannel === 'email' ? `${lead.name}: practical idea` : null,
    message: evidenceBoundFallback(lead, enrichment, targetChannel, 2),
    delayDays: 3,
  };

  const defaultTouch3: OutreachTouch = {
    subject: targetChannel === 'email' ? `${lead.name}: another angle` : null,
    message: evidenceBoundFallback(lead, enrichment, targetChannel, 3),
    delayDays: 8,
  };
  const defaultTouch4: OutreachTouch = {
    subject: targetChannel === 'email' ? `Close the loop: ${lead.name}` : null,
    message: evidenceBoundFallback(lead, enrichment, targetChannel, 4),
    delayDays: 15,
  };

  const maxWords = targetChannel === 'email' ? 99 : 79;
  const touch1Candidate = rawResult?.sequence?.touch1 ? { ...rawResult.sequence.touch1, message: compressDraftMessage(rawResult.sequence.touch1.message || '', maxWords) } : null;
  const touch2Candidate = rawResult?.sequence?.touch2 ? { ...rawResult.sequence.touch2, message: compressDraftMessage(rawResult.sequence.touch2.message || '', maxWords) } : null;
  const touch3Candidate = rawResult?.sequence?.touch3 ? { ...rawResult.sequence.touch3, message: compressDraftMessage(rawResult.sequence.touch3.message || '', maxWords) } : null;
  const touch4Candidate = rawResult?.sequence?.touch4 ? { ...rawResult.sequence.touch4, message: compressDraftMessage(rawResult.sequence.touch4.message || '', maxWords) } : null;
  const touch1Message = touch1Candidate?.message || rawResult?.message || defaultTouch1.message;
  const touch2Message = touch2Candidate?.message || defaultTouch2.message;
  const touch3Message = touch3Candidate?.message || defaultTouch3.message;
  const touch4Message = touch4Candidate?.message || defaultTouch4.message;

  const touch1Accepted = validTouch(
    touch1Candidate,
    targetChannel,
    enrichment,
    evidenceCorpus,
    maxWords,
    true
  );
  const touch2Accepted = validTouch(
    touch2Candidate,
    targetChannel,
    enrichment,
    evidenceCorpus,
    maxWords,
    true
  ) && meaningfulOverlap(touch1Message, touch2Message) < Math.max(3, Math.floor(wordCount(touch2Message) * 0.65));
  const touch3Accepted = validTouch(
    touch3Candidate,
    targetChannel,
    enrichment,
    evidenceCorpus,
    maxWords,
    false
  ) && meaningfulOverlap(touch2Message, touch3Message) < Math.max(5, Math.floor(wordCount(touch3Message) * 0.8));
  const touch4Accepted = validTouch(
    touch4Candidate,
    targetChannel,
    enrichment,
    evidenceCorpus,
    maxWords,
    false
  ) && meaningfulOverlap(touch3Message, touch4Message) < Math.max(5, Math.floor(wordCount(touch4Message) * 0.8));

  const touch1: OutreachTouch = {
    subject: targetChannel === 'email' ? (touch1Candidate?.subject || rawResult?.subject || defaultTouch1.subject) : null,
    message: touch1Accepted ? touch1Message : defaultTouch1.message,
    delayDays: 0,
  };

  const touch2: OutreachTouch = {
    subject: targetChannel === 'email' ? (touch2Candidate?.subject || defaultTouch2.subject) : null,
    message: touch2Accepted ? touch2Message : defaultTouch2.message,
    delayDays: 3,
  };

  const touch3: OutreachTouch = {
    subject: targetChannel === 'email' ? (touch3Candidate?.subject || defaultTouch3.subject) : null,
    message: touch3Accepted ? touch3Message : defaultTouch3.message,
    delayDays: 8,
  };
  const touch4: OutreachTouch = {
    subject: targetChannel === 'email' ? (touch4Candidate?.subject || defaultTouch4.subject) : null,
    message: touch4Accepted ? touch4Message : defaultTouch4.message,
    delayDays: 15,
  };

  // Approved proof claims and public links are deterministic inserts. They
  // must not be paraphrased or silently dropped by the model.
  const proofInsert = [demoAgentUrl, proofAssetUrl].filter(Boolean).join('\n');
  if (proofInsert || caseStudySnippet) {
    touch1.message = `${touch1.message}\n\n${proofInsert}${proofInsert && caseStudySnippet ? '\n' : ''}${caseStudySnippet || ''}`.trim();
  }

  const languageNotes =
    rawResult?.languageNotes ||
    (targetChannel === 'whatsapp' && isPakistan
      ? '4-touch Roman Urdu & English sequence tailored for conversational WhatsApp follow-ups.'
      : '4-touch consultative B2B email sequence with value-add and permission close.');

  return {
    channel: targetChannel,
    sequence: {
      touch1,
      touch2,
      touch3,
      touch4,
    },
    languageNotes,
    // Top-level backwards compatibility aliases
    subject: touch1.subject,
    message: touch1.message,
  };
}
