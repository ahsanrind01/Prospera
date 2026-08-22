import { LLMClient } from '../lib/llmClient';
import { logger } from '../lib/logger';
import { getIndustryProfile } from '../lib/industryProfiles';
import { computeWeightedTotal } from '../lib/scoringMath';
import { applyScoreCap, applyScoringGuardrails, isGovOrEnterprise, SCORING_POLICY_PROMPT } from '../lib/scoringGuardrails';
import {
  ArbiterOutput,
  BuyerIntelligenceOutput,
  EnrichmentOutput,
  RawLeadData,
  ScoringOutput,
  SalesPriority,
} from '../src/types';
import { calculateSalesPriority } from './scoring';
import { Type } from '@google/genai';
import { safePromptData } from '../lib/untrustedContent';

function clamp(val: any, min: number, max: number, fallback: number = min): number {
  const num = typeof val === 'number' && !isNaN(val) ? val : Number(val);
  if (isNaN(num)) return fallback;
  return Math.max(min, Math.min(max, Math.round(num)));
}

interface BlindScores {
  websiteOpportunityScore: number;
  commercialValueScore: number;
  abilityToPayScore: number;
  buyingIntentTimingScore: number;
  directReachabilityScore: number;
  decisionMakerAccessScore: number;
  serviceFitScore: number;
}

/**
 * Call 1: Structurally independent blind assessment across 7 dimensions without seeing Scoring agent's output.
 */
async function runBlindArbiterScoring(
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
      model: process.env.ARBITER_MODEL || process.env.GEMINI_MODEL || 'gemini-3.5-flash-lite',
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

export interface EvidenceCeilingResult {
  scores: {
    websiteOpportunity: number;
    commercialValue: number;
    abilityToPay: number;
    buyingIntentTiming: number;
    reachability: number;
    decisionMakerAccess: number;
    serviceFit: number;
  };
  ceilingsApplied: string[];
  dimensionsCapped: string[];
}

/**
 * Applies deterministic score ceilings based on evidence-quality and inspection completeness signals.
 * Caps unverified or provisional dimensions before skeptical audit and reconciliation.
 */
export function applyEvidenceQualityCeilings(
  enrichment: EnrichmentOutput,
  scores: {
    websiteOpportunity: number;
    commercialValue: number;
    abilityToPay: number;
    buyingIntentTiming: number;
    reachability: number;
    decisionMakerAccess: number;
    serviceFit: number;
  }
): EvidenceCeilingResult {
  const ceilingsApplied: string[] = [];
  const dimensionsCapped = new Set<string>();
  let websiteOpportunity = scores.websiteOpportunity;
  let buyingIntentTiming = scores.buyingIntentTiming;

  // 1. Provisional website quality status ceiling (site not fully inspected / JS-rendered uncertain)
  if (
    enrichment.websiteQualityStatus === 'provisional' ||
    enrichment.websiteExistenceStatus === 'js_rendered_uncertain' ||
    enrichment.websiteExistenceStatus === 'inaccessible'
  ) {
    websiteOpportunity = Math.min(websiteOpportunity, 15);
    dimensionsCapped.add('websiteOpportunity');
    ceilingsApplied.push('Provisional website quality ceiling applied (websiteOpportunity capped at <=15/25)');
  }

  // 2. Uncertain / Mismatched social identity ceiling
  const socialIdentity = enrichment.socialAudit?.identityStatus;
  if (
    socialIdentity === 'uncertain' ||
    socialIdentity === 'mismatched' ||
    socialIdentity === 'conflict'
  ) {
    buyingIntentTiming = Math.min(buyingIntentTiming, 8);
    dimensionsCapped.add('buyingIntentTiming');
    ceilingsApplied.push('Uncertain social identity ceiling applied (buyingIntentTiming capped at <=8/15)');
  }

  // 3. Low feature detection confidence ceiling (e.g. non-English or mixed language)
  if (
    enrichment.featureDetectionConfidence !== undefined &&
    enrichment.featureDetectionConfidence < 0.7
  ) {
    websiteOpportunity = Math.min(websiteOpportunity, 16);
    buyingIntentTiming = Math.min(buyingIntentTiming, 10);
    dimensionsCapped.add('websiteOpportunity');
    dimensionsCapped.add('buyingIntentTiming');
    ceilingsApplied.push('Low feature-detection confidence ceiling applied (websiteOpportunity <=16/25, timing <=10/15)');
  }

  // 4. Low website audit coverage ceiling
  if (enrichment.websiteAudit && enrichment.websiteAudit.coverage < 50) {
    const maxAllowed = Math.min(25, Math.max(10, Math.round((enrichment.websiteAudit.coverage / 100) * 20) + 5));
    websiteOpportunity = Math.min(websiteOpportunity, maxAllowed);
    dimensionsCapped.add('websiteOpportunity');
    ceilingsApplied.push(`Low website audit coverage (${enrichment.websiteAudit.coverage}%) ceiling applied (websiteOpportunity capped at <=${maxAllowed}/25)`);
  }

  return {
    scores: {
      ...scores,
      websiteOpportunity,
      buyingIntentTiming,
    },
    ceilingsApplied,
    dimensionsCapped: Array.from(dimensionsCapped),
  };
}

/**
 * Upgraded Arbiter Agent: 2-Pass Structurally Independent Auditor.
 * Verifies arithmetic, validates evidence support, flags uncorroborated assumptions, and prevents score inflation.
 */
export async function runArbiterAgent(
  lead: RawLeadData,
  enrichment: EnrichmentOutput,
  scoring: ScoringOutput,
  retryFeedback?: string,
  buyerIntelligence?: BuyerIntelligenceOutput,
  minViableScore: number = Number(process.env.REJECT_BELOW_SCORE ?? 45)
): Promise<ArbiterOutput> {
  const profile = getIndustryProfile(lead.category || '');

  // Pass 1: Blind scoring (structurally independent, prevents prompt anchoring)
  const blind = await runBlindArbiterScoring(lead, enrichment);
  if (!blind) {
    return {
      agrees: false,
      adjustedScore: null,
      reasoning: 'Blind arbiter scoring was unavailable; the lead requires manual review before arbitration can be trusted.',
      flags: ['arbiter_llm_unavailable_manual_review_required', 'manual_review_recommended'],
    };
  }

  const initialBlindGuarded = applyScoringGuardrails(lead, enrichment, {
      websiteOpportunity: blind.websiteOpportunityScore,
      commercialValue: blind.commercialValueScore,
      abilityToPay: blind.abilityToPayScore,
      buyingIntentTiming: blind.buyingIntentTimingScore,
      reachability: blind.directReachabilityScore,
      decisionMakerAccess: blind.decisionMakerAccessScore,
      serviceFit: blind.serviceFitScore,
    }, profile, new Date(), buyerIntelligence?.buyingTriggerStrength?.score);

  // Apply deterministic evidence-quality score ceilings
  const ceilingResult = applyEvidenceQualityCeilings(enrichment, initialBlindGuarded);
  const blindGuarded = ceilingResult.scores;
  const blindTotal = applyScoreCap(computeWeightedTotal(blindGuarded, profile), lead, blindGuarded);

  // Deterministic non-LLM sanity check: verify Scoring agent's reported score matches computeWeightedTotal.
  // This is corrective, not merely diagnostic: arithmetic drift must not survive
  // into the final score or ranking.
  let arithmeticExpectedScore: number | null = null;
  let arithmeticMismatch = false;
  if (
    scoring.websiteOpportunityScore !== undefined &&
    scoring.commercialValueScore !== undefined &&
    scoring.abilityToPayScore !== undefined &&
    scoring.buyingIntentTimingScore !== undefined &&
    scoring.directReachabilityScore !== undefined &&
    scoring.decisionMakerAccessScore !== undefined &&
    scoring.serviceFitScore !== undefined
  ) {
    // Scoring has already applied the shared guardrails (including seasonality)
    // before returning its dimension scores. Re-applying them here would apply
    // seasonality and timing caps twice and create artificial score drift.
    const scoringGuarded = {
        websiteOpportunity: scoring.websiteOpportunityScore,
        commercialValue: scoring.commercialValueScore,
        abilityToPay: scoring.abilityToPayScore,
        buyingIntentTiming: scoring.buyingIntentTimingScore,
        reachability: scoring.directReachabilityScore,
        decisionMakerAccess: scoring.decisionMakerAccessScore,
        serviceFit: scoring.serviceFitScore,
      };
    const expectedScoringTotal = applyScoreCap(computeWeightedTotal(scoringGuarded, profile), lead, scoringGuarded);
    arithmeticExpectedScore = expectedScoringTotal;

    if (Math.abs(scoring.score - expectedScoringTotal) > 1) {
      arithmeticMismatch = true;
      logger.error(
        {
          leadId: lead.placeId || lead.name,
          leadName: lead.name,
          reportedScore: scoring.score,
          expectedScore: expectedScoringTotal,
          profile: profile ? profile.categoryKeywords[0] : 'unweighted',
        },
        'Scoring agent arithmetic drift detected: scoring.score does not match computeWeightedTotal'
      );
    }
  }

  const dimensionComparisons: Array<{ name: string; blind: number; scoring: number }> = [
    { name: 'Website Opportunity', blind: blindGuarded.websiteOpportunity, scoring: scoring.websiteOpportunityScore },
    { name: 'Commercial Value', blind: blindGuarded.commercialValue, scoring: scoring.commercialValueScore },
    { name: 'Ability to Pay', blind: blindGuarded.abilityToPay, scoring: scoring.abilityToPayScore },
    { name: 'Buying Intent/Timing', blind: blindGuarded.buyingIntentTiming, scoring: scoring.buyingIntentTimingScore },
    { name: 'Direct Reachability', blind: blindGuarded.reachability, scoring: scoring.directReachabilityScore },
    { name: 'Decision-Maker Access', blind: blindGuarded.decisionMakerAccess, scoring: scoring.decisionMakerAccessScore },
    { name: 'Service Fit', blind: blindGuarded.serviceFit, scoring: scoring.serviceFitScore },
  ];
  const dimensionDeltas = dimensionComparisons.map((item) => ({ ...item, delta: Math.abs(item.blind - item.scoring) }));
  const deterministicDisagreement = Math.abs(blindTotal - scoring.score) > 8 || dimensionDeltas.some((item) => item.delta > 4);
  const disagreementDimensions = dimensionDeltas.filter((item) => item.delta > 4).map((item) => `${item.name} delta ${item.delta} (blind ${item.blind}, scoring ${item.scoring})`);
  if (deterministicDisagreement) {
    logger.warn({ leadId: lead.placeId, totalDelta: Math.abs(blindTotal - scoring.score), disagreementDimensions }, 'Deterministic arbiter disagreement detected');
  }

  const profileInfo = profile
    ? `Industry-Weighted Profile Active: ${profile.avgDealSize.toUpperCase()} deal size (Weights: Need x${profile.weights.need}, Viability x${profile.weights.viability}, Reachability x${profile.weights.reachability}, Fit x${profile.weights.fit}, Timing x${profile.weights.timing})`
    : 'Standard Unweighted Model (All dimensions weighted 1.0)';

  const scoringBreakdownPrompt = scoring.breakdown
    ? dimensionComparisons.map((item) => {
        const key = item.name === 'Website Opportunity' ? 'websiteOpportunity' : item.name === 'Commercial Value' ? 'commercialValue' : item.name === 'Ability to Pay' ? 'abilityToPay' : item.name === 'Buying Intent/Timing' ? 'buyingIntentTiming' : item.name === 'Direct Reachability' ? 'reachability' : item.name === 'Decision-Maker Access' ? 'decisionMakerAccess' : 'serviceFit';
        const dimension = scoring.breakdown?.[key as keyof typeof scoring.breakdown];
        return `- ${item.name}: score ${dimension?.score ?? 'N/A'}, confidence ${dimension?.confidence ?? 'N/A'}, evidence ${safePromptData(`scoring_${key}_evidence`, (dimension?.evidence || []).join('; ') || 'none recorded')}, reasoning ${safePromptData(`scoring_${key}_reasoning`, dimension?.reasoning || 'none recorded')}`;
      }).join('\n')
    : 'Per-dimension scoring breakdown/evidence was not provided by ScoringOutput; do not infer it from the aggregate reasoning.';
  const buyerPrompt = buyerIntelligence
    ? `- Trigger strength: ${buyerIntelligence.buyingTriggerStrength?.score ?? 'unknown'}/${buyerIntelligence.buyingTriggerStrength?.max ?? 'unknown'} (${safePromptData('buyer_trigger_level', buyerIntelligence.buyingTriggerStrength?.level || 'unknown')})\n- Buying triggers: ${safePromptData('buyer_triggers', buyerIntelligence.buyingTriggers.join('; ') || 'none recorded')}\n- Commercial problems: ${safePromptData('buyer_commercial_problems', buyerIntelligence.commercialProblems.join('; ') || 'none recorded')}\n- Business maturity: ${safePromptData('buyer_maturity', buyerIntelligence.businessMaturity)}; urgency: ${safePromptData('buyer_urgency', buyerIntelligence.urgency)}; commercial potential: ${safePromptData('buyer_potential', buyerIntelligence.estimatedCommercialPotential)}\n- Decision-maker confidence: ${buyerIntelligence.decisionMakerConfidence}/100\n- Strongest sales angle: ${safePromptData('buyer_sales_angle', buyerIntelligence.strongestSalesAngle)}\n- Recommended next action: ${safePromptData('buyer_next_action', buyerIntelligence.recommendedNextAction)}\n- Buyer reasoning: ${safePromptData('buyer_reasoning', buyerIntelligence.reasoning)}`
    : 'Buyer intelligence was not provided.';
  const reviewPrompt = enrichment.reviewIntelligence
    ? `- Review intelligence: entity-match confidence ${enrichment.reviewIntelligence.entityMatchConfidence ?? 'unknown'}%, coverage confidence ${enrichment.reviewIntelligence.coverageConfidence}%, analyzed ${enrichment.reviewIntelligence.analyzedReviewCount} review(s), themes ${safePromptData('review_themes', enrichment.reviewIntelligence.themes.map((theme) => `${theme.theme}:${theme.count}`).join('; ') || 'none')}`
    : '- Review intelligence: unavailable; raw rating/review count is not independently confirmed ability-to-pay evidence.';

  // Pass 2: Comparison & skeptical audit
  let prompt = `
You are the ARBITER agent for Prospera in the skeptical audit pass.
You have already formed your own independent blind assessment. Now compare your numbers with the Scoring agent's evaluation.
Both your Blind Total and the Scoring Total are calculated using the unified weighted formula under the active industry profile.

ACTIVE PROFILE: ${profileInfo}

YOUR INDEPENDENT BLIND SCORES:
- Website Opportunity: ${blindGuarded.websiteOpportunity}/25
- Commercial Value: ${blindGuarded.commercialValue}/20
- Ability to Pay: ${blindGuarded.abilityToPay}/15
- Buying Intent/Timing: ${blindGuarded.buyingIntentTiming}/15
- Direct Reachability: ${blindGuarded.reachability}/10
- Decision-Maker Access: ${blindGuarded.decisionMakerAccess}/10
- Service Fit: ${blindGuarded.serviceFit}/5
(Your Industry-Weighted Blind Total: ${blindTotal}/100)

SCORING AGENT'S EVALUATION:
- Website Opportunity: ${scoring.websiteOpportunityScore ?? 'N/A'}/25
- Commercial Value: ${scoring.commercialValueScore ?? 'N/A'}/20
- Ability to Pay: ${scoring.abilityToPayScore ?? 'N/A'}/15
- Buying Intent/Timing: ${scoring.buyingIntentTimingScore ?? 'N/A'}/15
- Direct Reachability: ${scoring.directReachabilityScore ?? 'N/A'}/10
- Decision-Maker Access: ${scoring.decisionMakerAccessScore ?? 'N/A'}/10
- Service Fit: ${scoring.serviceFitScore ?? 'N/A'}/5
(Scoring Total: ${scoring.score}/100, Priority: ${scoring.priority}, Confidence: ${scoring.evidenceConfidence}%)
- Scoring Reasoning: ${safePromptData('scoring_reasoning', scoring.reasoning)}
- Per-dimension scoring evidence:
${scoringBreakdownPrompt}

ARITHMETIC CHECK:
- Scoring agent's reported total: ${scoring.score}
- Deterministic recomputed total from scoring's own dimensions: ${arithmeticExpectedScore ?? 'not computed (incomplete dimension data)'}
- Mismatch detected: ${arithmeticMismatch ? 'YES — deterministic correction is required' : 'NO'}

BUYER INTELLIGENCE:
${buyerPrompt}

REVIEW INTELLIGENCE:
${reviewPrompt}

LEAD CONTEXT:
- Business: ${safePromptData('lead_name', lead.name)} (${safePromptData('category', lead.category || 'Local Business')} · ${safePromptData('address', lead.address)})
- Phone: ${safePromptData('phone', lead.phone || 'None')} | Email: ${safePromptData('email', enrichment.detectedEmail || 'None')}
- Enrichment Summary: ${safePromptData('enrichment_summary', enrichment.summary)}
- Enrichment Signals: ${safePromptData('enrichment_signals', enrichment.signals.join('; '))}

SKEPTICAL AUDIT CRITERIA:
1. Arithmetic & Weighting Verification: Both totals reflect the active industry profile weighting.
2. Evidence Integrity: Check if high scores (e.g. >12 in Ability to Pay or >15 in Commercial Value) have direct review/revenue evidence.
   - Social followers prove audience/activity only; they do not prove revenue, budget, or decision-maker access.
   - Uncertain or mismatched social identity must not be used as confirmed business evidence.
   - Treat single-source claims, directory estimates, inferred ownership, and generic category assumptions as unverified. Only independently corroborated evidence can support the top end of a dimension.
   - When evidence is missing, score the unknown conservatively; do not fill the gap with the Scoring agent's reasoning.
3. Disqualification Enforcements:
${SCORING_POLICY_PROMPT}
4. If your total differs by >8 points, OR any single dimension differs by >4 points, OR you identify an unverified/inflated claim:
   - Set "agrees": false
   - Set "adjustedScore": your adjusted total (${blindTotal})
   - Provide "flags": list of specific audit discrepancies (e.g. "Over-scored viability without review evidence", "Arithmetic mismatch")
   - In "reasoning", clearly explain what you corrected.
5. If close and evidenced:
   - Set "agrees": true
   - Set "adjustedScore": null
   - Set "flags": []
   - In "reasoning", confirm the validated sub-scores.
`;

  if (retryFeedback) {
    prompt += `\n\n[SYSTEM RETRY NOTICE]: Your previous response was invalid because:\n${safePromptData('retry_feedback', retryFeedback.slice(0, 500), 500)}\nCorrect this specific issue and return valid JSON matching the schema.`;
  }

  const schema = {
    type: Type.OBJECT,
    properties: {
      agrees: {
        type: Type.BOOLEAN,
        description: 'True if agreeing with Scoring agent, false if modifying score',
      },
      adjustedScore: {
        type: Type.INTEGER,
        description: 'Total adjusted score when agrees is false, or null if agrees is true',
      },
      flags: {
        type: Type.ARRAY,
        items: { type: Type.STRING },
        description: 'Audit flags identifying specific discrepancies or over-scoring',
      },
      reasoning: {
        type: Type.STRING,
        description: 'Detailed audit explanation citing specific dimensions and evidence checks',
      },
    },
    required: ['agrees', 'flags', 'reasoning'],
  };

  let result: {
    agrees: boolean;
    adjustedScore?: number | null;
    flags?: string[];
    reasoning: string;
  };
  try {
    result = await LLMClient.generate<{
      agrees: boolean;
      adjustedScore?: number | null;
      flags?: string[];
      reasoning: string;
    }>('arbiter', prompt, schema, {
      temperature: 0,
      model: process.env.ARBITER_MODEL || process.env.GEMINI_MODEL || 'gemini-3.5-flash-lite',
      systemInstruction: 'You are the ARBITER agent auditing lead evaluations for Prospera.',
    });
  } catch (error: any) {
    logger.error({ leadId: lead.placeId, err: error?.message || String(error) }, 'Arbiter skeptical audit unavailable; manual review required');
    return {
      agrees: false,
      adjustedScore: null,
      blindTotal,
      arithmeticMismatch,
      arithmeticExpectedScore,
      blindBreakdown: {
        websiteOpportunity: blindGuarded.websiteOpportunity,
        commercialValue: blindGuarded.commercialValue,
        abilityToPay: blindGuarded.abilityToPay,
        buyingIntentTiming: blindGuarded.buyingIntentTiming,
        reachability: blindGuarded.reachability,
        decisionMakerAccess: blindGuarded.decisionMakerAccess,
        serviceFit: blindGuarded.serviceFit,
      },
      flags: ['arbiter_llm_unavailable_manual_review_required', ...(deterministicDisagreement ? disagreementDimensions : [])],
      reasoning: 'Skeptical arbiter audit was unavailable; no automatic score adjustment was applied. Manual review is required.',
    };
  }

  const agrees = Boolean(result.agrees);
  let adjustedScore: number | null = null;
  let adjustedPriority: SalesPriority | undefined = undefined;

  // An override uses the deterministic blind total (or the deterministic
  // recomputation for arithmetic drift). The LLM may explain the correction,
  // but it cannot suppress a threshold breach or invent a third score.
  const finalAgrees = agrees && !arithmeticMismatch && !deterministicDisagreement;
  if (!finalAgrees) {
    adjustedScore = arithmeticMismatch && arithmeticExpectedScore !== null ? arithmeticExpectedScore : blindTotal;
    // A corrected score caused by arithmetic or material disagreement carries
    // weaker evidence than the original scoring label. A 15-point penalty is
    // intentionally conservative and is not a calibrated probability update.
    const adjustedEvidenceConfidence = arithmeticMismatch || deterministicDisagreement
      ? Math.max(0, scoring.evidenceConfidence - 15)
      : scoring.evidenceConfidence;
    adjustedPriority = calculateSalesPriority(adjustedScore, adjustedEvidenceConfidence, isGovOrEnterprise(lead), minViableScore);
  }

  const lowEvidenceConfidence = (scoring.evidenceConfidence ?? 100) < 65;
  const closeScores = Math.abs(blindTotal - scoring.score) <= 8;

  const manualReviewRecommended =
    closeScores && (lowEvidenceConfidence || ceilingResult.dimensionsCapped.length > 1);

  const manualReviewNote = manualReviewRecommended
    ? `\n[Manual Review Recommended]: Evidence confidence is thin or provisional (confidence ${scoring.evidenceConfidence ?? 'unknown'}%, ${ceilingResult.ceilingsApplied.length} uncertainty ceiling(s) active). Operator verification is recommended before outreach.`
    : '';

  return {
    agrees: finalAgrees,
    adjustedScore,
    adjustedPriority,
    blindTotal,
    arithmeticMismatch,
    arithmeticExpectedScore,
    blindBreakdown: {
      websiteOpportunity: blindGuarded.websiteOpportunity,
      commercialValue: blindGuarded.commercialValue,
      abilityToPay: blindGuarded.abilityToPay,
      buyingIntentTiming: blindGuarded.buyingIntentTiming,
      reachability: blindGuarded.reachability,
      decisionMakerAccess: blindGuarded.decisionMakerAccess,
      serviceFit: blindGuarded.serviceFit,
    },
    flags: [
      ...(arithmeticMismatch ? ['Deterministic arithmetic correction applied'] : []),
      ...(deterministicDisagreement ? ['Deterministic disagreement threshold breached', ...disagreementDimensions] : []),
      ...ceilingResult.ceilingsApplied,
      ...(manualReviewRecommended ? ['manual_review_recommended'] : []),
      ...(Array.isArray(result.flags) ? result.flags : []),
    ],
    reasoning:
      (arithmeticMismatch
        ? 'Scoring total was corrected to the deterministic weighted sum before downstream ranking.'
        : result.reasoning ||
          (finalAgrees ? 'Validated 100-point sales opportunity model in independent audit.' : 'Adjusted score after independent comparison.')) + manualReviewNote,
    needScore: Math.round((blindGuarded.websiteOpportunity / 25) * 35),
    viabilityScore: Math.min(20, blindGuarded.abilityToPay + Math.round((blindGuarded.commercialValue / 20) * 5)),
    reachabilityScore: Math.round((blindGuarded.reachability / 10) * 15),
    fitScore: Math.min(15, blindGuarded.serviceFit * 2 + Math.round((blindGuarded.decisionMakerAccess / 10) * 5)),
    timingScore: blindGuarded.buyingIntentTiming,
  };
}
