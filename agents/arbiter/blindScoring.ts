import { LLMClient } from '../../lib/core/llmClient';
import { MODEL } from '../../lib/models';
import { logger } from '../../lib/core/logger';
import { SCORING_POLICY_PROMPT } from '../scoring/lib/scoringGuardrails';
import { RawLeadData, EnrichmentOutput } from '../../src/types';
import { Type } from '@google/genai';
import { safePromptData } from '../enrichment/lib/untrustedContent';
import { BlindScores, clamp } from './types';

/**
 * Call 1: Structurally independent blind assessment across 7 dimensions without seeing Scoring agent's output.
 */
export async function runBlindArbiterScoring(
  lead: RawLeadData,
  enrichment: EnrichmentOutput
): Promise<BlindScores | null> {
  const popSignal =
    lead.rating
      ? `${lead.rating}★ (${lead.userRatingsTotal || 0} reviews)`
      : lead.estimatedPopularity !== undefined && lead.estimatedPopularity !== null
      ? `Estimated popularity: ${lead.estimatedPopularity}/100 (directory ranking metadata, NOT verified review count)`
      : 'No directory rating';

  const prompt = `
You are the ARBITER agent for Prospera performing an independent, blind first-pass assessment.
Evaluate this prospect across the 7-dimension 100-point sales opportunity model based strictly on empirical evidence:

RUBRIC:
1. Website Opportunity (0–25) — 0-5 modern/converting, 6-12 decent/minor gaps, 13-19 poor/stale/HTTP, 20-25 no website/broken.
2. Commercial Value (0–20) — 0-8 low margin, 9-15 moderate ticket local retail/service, 16-20 high-ticket (dental, legal, HVAC, clinics).
3. Ability to Pay (0–15) — 0-5 unverified/dormant, 6-11 moderate trading, 12-15 only when high review count is observed and enrichment review intelligence supports the same business (review volume alone is not independently confirmed ability-to-pay evidence). (Cap <=10 if directory popularity only).
4. Buying Intent / Timing (0–15) — 0-5 none, 6-11 standard ops, 12-15 active triggers (active social without booking, urgent pain).
5. Direct Reachability (0–10) — 0-4 unverified, 5-8 single reliable channel, 9-10 phone AND email/WhatsApp both observed.
6. Decision-Maker Access (0–10) — 0-3 enterprise wall, 4-7 manager layer, 8-10 direct owner/founder access.
7. Service Fit (0–5) — 0-2 out of scope, 3-4 standard site, 5 ideal custom landing page/booking funnel.

DISQUALIFYING RULES:
${SCORING_POLICY_PROMPT}

LEAD DATA:
- Name: ${safePromptData('lead_name', lead.name)}
- Category: ${safePromptData('category', lead.category || 'Local Business')}
- Entity Type: ${safePromptData('entity_type', lead.entityType || 'unknown')}
- Address: ${safePromptData('address', lead.address || 'Unspecified')}
- Contact info: Phone: ${safePromptData('phone', lead.phone || 'None')}, Email: ${safePromptData('email', enrichment.detectedEmail || 'None')}
- Reviews & Reputation: ${safePromptData('reputation', popSignal)}
- Review intelligence: ${enrichment.reviewIntelligence ? safePromptData('review_intelligence', `entity-match ${enrichment.reviewIntelligence.entityMatchConfidence ?? 'unknown'}%, coverage ${enrichment.reviewIntelligence.coverageConfidence}%, analyzed ${enrichment.reviewIntelligence.analyzedReviewCount}, themes ${(enrichment.reviewIntelligence.themes || []).map((theme) => `${theme.theme}:${theme.count}`).join('; ') || 'none'}`) : 'unavailable; raw review count is not independently confirmed ability-to-pay evidence'}
- Website Existence Status: ${safePromptData('website_existence_status', enrichment.websiteExistenceStatus || (enrichment.hasWebsite ? 'exists' : 'none'))}
- Guidance: confirmed 'none' may support a high website-opportunity score; 'inaccessible' or 'js_rendered_uncertain' is not equivalent to a confirmed absent website.
- Quality & SSL: ${safePromptData('website_quality', `${enrichment.websiteQuality || 'unknown'} (${enrichment.sslStatus || 'unknown'})`)}
- Deterministic Website Audit: ${enrichment.websiteAudit ? `${enrichment.websiteAudit.score}/100, coverage ${enrichment.websiteAudit.coverage}%` : 'not available'}
- Audit deficiencies: ${safePromptData('audit_deficiencies', enrichment.websiteAudit?.deficiencies.join('; ') || 'none recorded')}
- Mobile Optimized: ${enrichment.mobileDetectionStatus === 'responsive' ? 'YES' : enrichment.mobileDetectionStatus === 'not_detected' ? 'NO (observed absent)' : 'UNKNOWN — not established by the audit'}
- Key Signals:
${enrichment.signals.map((s, index) => `  * ${safePromptData(`signal_${index + 1}`, s)}`).join('\n')}
- Social Profile Audit: ${enrichment.socialAudit ? safePromptData('social_audit', `${enrichment.socialAudit.identityStatus} identity (${enrichment.socialAudit.identityConfidence}% confidence), ${enrichment.socialAudit.followerCount ?? 'unknown'} followers, last post age ${enrichment.socialAudit.lastPostAgeDays ?? 'unknown'} days, signals: ${enrichment.socialAudit.commercialSignals.join('; ') || 'none'}`) : 'No scraped social profile'}

Score each of the 7 dimensions objectively. Return ONLY JSON matching schema.`;

  const schema = {
    type: Type.OBJECT,
    properties: {
      websiteOpportunityScore: { type: Type.INTEGER, description: 'Independent score 0-25' },
      commercialValueScore: { type: Type.INTEGER, description: 'Independent score 0-20' },
      abilityToPayScore: { type: Type.INTEGER, description: 'Independent score 0-15' },
      buyingIntentTimingScore: { type: Type.INTEGER, description: 'Independent score 0-15' },
      directReachabilityScore: { type: Type.INTEGER, description: 'Independent score 0-10' },
      decisionMakerAccessScore: { type: Type.INTEGER, description: 'Independent score 0-10' },
      serviceFitScore: { type: Type.INTEGER, description: 'Independent score 0-5' },
    },
    required: [
      'websiteOpportunityScore',
      'commercialValueScore',
      'abilityToPayScore',
      'buyingIntentTimingScore',
      'directReachabilityScore',
      'decisionMakerAccessScore',
      'serviceFitScore',
    ],
  };

  let res: BlindScores;
  try {
    res = await LLMClient.generate<BlindScores>('arbiter', prompt, schema, {
      temperature: 0,
      model: process.env.ARBITER_MODEL || MODEL.SMART,
      systemInstruction: 'You are the ARBITER agent in Prospera performing blind independent scoring.',
    });
  } catch (error: any) {
    logger.error({ leadId: lead.placeId, err: error?.message || String(error) }, 'Arbiter blind scoring unavailable; manual review required');
    return null;
  }

  return {
    websiteOpportunityScore: clamp(res.websiteOpportunityScore, 0, 25, 0),
    commercialValueScore: clamp(res.commercialValueScore, 0, 20, 0),
    abilityToPayScore: clamp(res.abilityToPayScore, 0, 15, 0),
    buyingIntentTimingScore: clamp(res.buyingIntentTimingScore, 0, 15, 0),
    directReachabilityScore: clamp(res.directReachabilityScore, 0, 10, 0),
    decisionMakerAccessScore: clamp(res.decisionMakerAccessScore, 0, 10, 0),
    serviceFitScore: clamp(res.serviceFitScore, 0, 5, 0),
  };
}
