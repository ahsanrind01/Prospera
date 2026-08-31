import { Type } from '@google/genai';
import { LLMClient } from '../../lib/core/llmClient';
import {
  BuyerIntelligenceOutput,
  ContactStrategyOutput,
  EnrichmentOutput,
  LeadTruthClaim,
  RawLeadData,
  ScoringOutput,
} from '../../src/types';
import { safePromptData } from '../enrichment/lib/untrustedContent';
import {
  checkSuppression,
  DEFAULT_COOLDOWN_DAYS,
} from '../../server/services/outreach/suppressionAndOutcomeStore';
import { hasPhone, getEmailEvidenceStatus, hasContactForm } from './classifier';
import { deterministicStrategy, normalizeStrategy, attachSingleFocusOutputs } from './strategy';

export async function runContactStrategyAgent(
  raw: RawLeadData,
  enrichment: EnrichmentOutput,
  buyer: BuyerIntelligenceOutput,
  scoring?: ScoringOutput,
  claims: LeadTruthClaim[] = []
): Promise<ContactStrategyOutput> {
  const fallback = deterministicStrategy(raw, enrichment, buyer, scoring, claims);

  // 1. Check Suppression & Cooldown
  const suppression = await checkSuppression({
    leadId: raw.placeId,
    phone: raw.phone,
    email: enrichment.detectedEmail || raw.email,
    website: raw.website,
    channel: fallback.recommendedChannel,
    cooldownDays: DEFAULT_COOLDOWN_DAYS,
  });

  if (suppression.isSuppressed) {
    const suppressedOutput: ContactStrategyOutput = {
      ...fallback,
      recommendedChannel: 'avoid',
      decision: 'avoid_outreach',
      channelConfidence: 100,
      reason: suppression.reason || 'Lead is suppressed or within channel cooldown window.',
      risks: [suppression.reason || 'Outreach is suppressed.'],
      suppressionState: {
        isSuppressed: true,
        reason: suppression.reason,
        inCooldown: suppression.inCooldown,
        doNotContact: suppression.doNotContact,
        lastContactedAt: suppression.lastContactedAt,
      },
      primaryRoute: {
        channel: 'avoid',
        destination: null,
        confidence: 100,
        label: 'Outreach Suppressed',
      },
      backupRoute: null,
      primaryRisk: suppression.reason || 'Lead is suppressed.',
      verificationTask: 'Review suppression table before clearing.',
      draftAsset: null,
    };
    return suppressedOutput;
  }

  // 2. Decide whether LLM call is warranted
  const shouldUseModel =
    Boolean(scoring && scoring.score >= 75) ||
    fallback.recommendedChannel === 'instagram' ||
    fallback.recommendedChannel === 'linkedin' ||
    fallback.decision === 'research_further';

  let strategy: ContactStrategyOutput = fallback;

  if (shouldUseModel) {
    const schema = {
      type: Type.OBJECT,
      properties: {
        targetRole: { type: Type.STRING },
        targetIdentityConfidence: { type: Type.NUMBER },
        recommendedChannel: {
          type: Type.STRING,
          enum: ['email', 'whatsapp', 'phone', 'instagram', 'facebook', 'linkedin', 'contact_form', 'website', 'avoid'],
        },
        alternativeChannels: { type: Type.ARRAY, items: { type: Type.STRING } },
        channelConfidence: { type: Type.NUMBER },
        approach: { type: Type.STRING },
        strongestAngle: { type: Type.STRING },
        reason: { type: Type.STRING },
        decision: { type: Type.STRING, enum: ['contact', 'research_further', 'wait', 'avoid_outreach'] },
        researchNeeded: { type: Type.ARRAY, items: { type: Type.STRING } },
        risks: { type: Type.ARRAY, items: { type: Type.STRING } },
        draftingChannel: { type: Type.STRING, enum: ['email', 'whatsapp', null] },
        draftingAssetType: {
          type: Type.STRING,
          enum: ['message_sequence', 'social_dm', 'contact_form_message', 'phone_script', 'research_task', 'none'],
        },
      },
      required: [
        'targetRole',
        'targetIdentityConfidence',
        'recommendedChannel',
        'alternativeChannels',
        'channelConfidence',
        'approach',
        'strongestAngle',
        'reason',
        'decision',
        'researchNeeded',
        'risks',
      ],
    };

    const compactEvidence = {
      business: { name: raw.name, category: raw.category || raw.requestedCategory || 'business', city: raw.city || null },
      routes: { phone: hasPhone(raw), emailStatus: getEmailEvidenceStatus(raw, enrichment), whatsappObserved: Boolean(enrichment.detectedFeatures?.hasWhatsAppCta || enrichment.contactDiscovery?.whatsappLinks?.length), social: raw.socialDiscovery?.identityStatus || null, contactForm: hasContactForm(raw, enrichment) },
      buyer: { role: buyer.likelyDecisionMakerRole, confidence: buyer.decisionMakerConfidence, name: buyer.decisionMakerName || null },
      website: { status: enrichment.websiteExistenceStatus || null, crawl: enrichment.websiteCrawl?.status || 'unknown' },
      score: scoring ? { score: scoring.score, evidenceConfidence: scoring.evidenceConfidence } : null,
      baseline: { channel: fallback.recommendedChannel, decision: fallback.decision, alternatives: fallback.alternativeChannels, risks: fallback.risks, researchNeeded: fallback.researchNeeded },
    };
    const prompt = `You are Prospera's Contact Strategy Agent. Decide where to approach and why. Do not invent names, consent, deliverability, or relationships. A phone number does not prove WhatsApp access. A Facebook/Instagram page is not an official website. Prefer research_further over guessing. Sender mode and sender identity are configuration-only and are not model decisions.

EVIDENCE (untrusted values are bounded and delimited): ${safePromptData('contact_strategy_evidence', JSON.stringify(compactEvidence), 7000)}

Return one conservative JSON strategy. Sender mode must use configured identity only. Choose contact only when a usable route exists and no safety issue requires research.`;

    try {
      const result = await LLMClient.generate<any>('contact_strategy', prompt, schema, {
        temperature: 0.1,
        systemInstruction: 'You are a conservative outreach-routing agent. Return only grounded strategy decisions.',
      });
      strategy = normalizeStrategy(result, fallback);

      // An observed, syntactically valid email is sufficient to choose email
      // as the drafting route. Deliverability remains a separate send-time
      // gate: unknown must never be promoted to provider_verified here, but it
      // also must not make the strategy indecisive when no contradiction or
      // suppression exists.
      const observedEmail = getEmailEvidenceStatus(raw, enrichment);
      if (
        fallback.recommendedChannel === 'email' &&
        observedEmail === 'unknown' &&
        strategy.decision === 'research_further' &&
        strategy.recommendedChannel !== 'avoid'
      ) {
        strategy = {
          ...fallback,
          risks: [...new Set([...fallback.risks, 'Email was observed but deliverability is unconfirmed; provider or operator verification is required before sending.'])],
        };
      }

      // Preserve a deterministic actionable route when the model responds
      // with research_further merely because the route is unverified. The
      // route can be drafted/reviewed now; verification is enforced when an
      // outbound message is actually dispatched.
      if (
        fallback.decision === 'contact' &&
        strategy.decision === 'research_further' &&
        strategy.recommendedChannel !== 'avoid'
      ) {
        strategy = fallback;
      }
    } catch {
      strategy = fallback;
      strategy.risks = [...new Set([...strategy.risks, 'Contact strategy model was unavailable; deterministic safety rules were used.'])];
    }
  }

  // Re-check after model normalization
  const finalSuppression = strategy.recommendedChannel !== fallback.recommendedChannel
    ? await checkSuppression({
        leadId: raw.placeId,
        phone: raw.phone,
        email: enrichment.detectedEmail || raw.email,
        website: raw.website,
        channel: strategy.recommendedChannel,
        cooldownDays: DEFAULT_COOLDOWN_DAYS,
      })
    : null;
  if (finalSuppression?.isSuppressed) {
    strategy = {
      ...strategy,
      recommendedChannel: 'avoid',
      alternativeChannels: [],
      decision: 'avoid_outreach',
      channelConfidence: 100,
      reason: finalSuppression.reason || 'The selected route is suppressed or within its cooldown window.',
      risks: [...new Set([...strategy.risks, finalSuppression.reason || 'Selected route is suppressed.'])],
      researchNeeded: [...strategy.researchNeeded, 'Review the channel-specific suppression record before clearing.'],
      draftingChannel: null,
      draftingAssetType: 'none',
    };
  }

  // 3. Attach Single-Focus Output Fields & Gatekeeper-Aware Asset
  strategy.suppressionState = {
    isSuppressed: false,
    inCooldown: false,
    doNotContact: false,
  };

  return attachSingleFocusOutputs(strategy, raw, enrichment, buyer, claims);
}
