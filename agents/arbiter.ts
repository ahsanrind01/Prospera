import { LLMClient } from '../lib/llmClient';
import { logger } from '../lib/logger';
import { getIndustryProfile } from '../lib/industryProfiles';
import { computeWeightedTotal } from '../lib/scoringMath';
import { applyScoreCap, applyScoringGuardrails, isGovOrEnterprise } from '../lib/scoringGuardrails';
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
): Promise<BlindScores> {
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
3. Ability to Pay (0–15) — 0-5 unverified/dormant, 6-11 moderate trading, 12-15 verified 50+ reviews/established location. (Cap <=10 if directory popularity only).
4. Buying Intent / Timing (0–15) — 0-5 none, 6-11 standard ops, 12-15 active triggers (active social without booking, urgent pain).
5. Direct Reachability (0–10) — 0-4 unverified, 5-8 single reliable channel, 9-10 verified phone AND email/WhatsApp.
6. Decision-Maker Access (0–10) — 0-3 enterprise wall, 4-7 manager layer, 8-10 direct owner/founder access.
7. Service Fit (0–5) — 0-2 out of scope, 3-4 standard site, 5 ideal custom landing page/booking funnel.

DISQUALIFYING RULES:
- Government / Enterprise / Public Sector: Fit <= 1, Decision Maker <= 1, Total <= 20.
- Modern Excellent Website: Website Opportunity <= 4, Total <= 35.

LEAD DATA:
- Name: ${lead.name}
- Category: ${lead.category || 'Local Business'}
- Entity Type: ${lead.entityType || 'unknown'}
- Address: ${lead.address || 'Unspecified'}
- Contact info: Phone: ${lead.phone || 'None'}, Email: ${enrichment.detectedEmail || 'None'}
- Reviews & Reputation: ${popSignal}
- Website Existence: ${enrichment.hasWebsite ? 'YES' : 'NO (or broken/missing)'}
- Quality & SSL: ${enrichment.websiteQuality || 'unknown'} (${enrichment.sslStatus || 'unknown'})
- Deterministic Website Audit: ${enrichment.websiteAudit ? `${enrichment.websiteAudit.score}/100, coverage ${enrichment.websiteAudit.coverage}%` : 'not available'}
- Audit deficiencies: ${enrichment.websiteAudit?.deficiencies.join('; ') || 'none recorded'}
- Mobile Optimized: ${enrichment.mobileDetectionStatus === 'responsive' ? 'YES' : enrichment.mobileDetectionStatus === 'not_detected' ? 'NO (observed absent)' : 'UNKNOWN — not established by the audit'}
- Key Signals:
${enrichment.signals.map((s) => `  * ${s}`).join('\n')}
- Social Profile Audit: ${enrichment.socialAudit ? `${enrichment.socialAudit.identityStatus} identity (${enrichment.socialAudit.identityConfidence}% confidence), ${enrichment.socialAudit.followerCount ?? 'unknown'} followers, last post age ${enrichment.socialAudit.lastPostAgeDays ?? 'unknown'} days, signals: ${enrichment.socialAudit.commercialSignals.join('; ') || 'none'}` : 'No scraped social profile'}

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

  const res = await LLMClient.generate<BlindScores>('arbiter', prompt, schema, {
    temperature: 0.2,
    systemInstruction: 'You are the ARBITER agent in Prospera performing blind independent scoring.',
  });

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

/**
 * Upgraded Arbiter Agent: 2-Pass Structurally Independent Auditor.
 * Verifies arithmetic, validates evidence support, flags uncorroborated assumptions, and prevents score inflation.
 */
export async function runArbiterAgent(
  lead: RawLeadData,
  enrichment: EnrichmentOutput,
  scoring: ScoringOutput,
  retryFeedback?: string,
  buyerIntelligence?: BuyerIntelligenceOutput
): Promise<ArbiterOutput> {
  const profile = getIndustryProfile(lead.category || '');

  // Pass 1: Blind scoring (structurally independent, prevents prompt anchoring)
  const blind = await runBlindArbiterScoring(lead, enrichment);

  const blindGuarded = applyScoringGuardrails(lead, enrichment, {
      websiteOpportunity: blind.websiteOpportunityScore,
      commercialValue: blind.commercialValueScore,
      abilityToPay: blind.abilityToPayScore,
      buyingIntentTiming: blind.buyingIntentTimingScore,
      reachability: blind.directReachabilityScore,
      decisionMakerAccess: blind.decisionMakerAccessScore,
      serviceFit: blind.serviceFitScore,
    }, profile, new Date(), buyerIntelligence?.buyingTriggerStrength?.score);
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

  const profileInfo = profile
    ? `Industry-Weighted Profile Active: ${profile.avgDealSize.toUpperCase()} deal size (Weights: Need x${profile.weights.need}, Viability x${profile.weights.viability}, Reachability x${profile.weights.reachability}, Fit x${profile.weights.fit}, Timing x${profile.weights.timing})`
    : 'Standard Unweighted Model (All dimensions weighted 1.0)';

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
- Scoring Reasoning: "${scoring.reasoning}"

LEAD CONTEXT:
- Business: ${lead.name} (${lead.category || 'Local Business'} · ${lead.address})
- Phone: ${lead.phone || 'None'} | Email: ${enrichment.detectedEmail || 'None'}
- Enrichment Summary: ${enrichment.summary}

SKEPTICAL AUDIT CRITERIA:
1. Arithmetic & Weighting Verification: Both totals reflect the active industry profile weighting.
2. Evidence Integrity: Check if high scores (e.g. >12 in Ability to Pay or >15 in Commercial Value) have direct review/revenue evidence.
   - Social followers prove audience/activity only; they do not prove revenue, budget, or decision-maker access.
   - Uncertain or mismatched social identity must not be used as confirmed business evidence.
3. Disqualification Enforcements:
   - If Government/Public Sector: MUST reject or cap score <= 20.
   - If Modern Excellent Site: MUST cap score <= 35.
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
    prompt += `\n\n[SYSTEM RETRY NOTICE]: Your previous response was invalid because:\n${retryFeedback}\nCorrect this specific issue and return valid JSON matching the schema.`;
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

  const result = await LLMClient.generate<{
    agrees: boolean;
    adjustedScore?: number | null;
    flags?: string[];
    reasoning: string;
  }>('arbiter', prompt, schema, {
    temperature: 0.2,
    systemInstruction: 'You are the ARBITER agent auditing lead evaluations for Prospera.',
  });

  const agrees = Boolean(result.agrees);
  let adjustedScore: number | null = null;
  let adjustedPriority: SalesPriority | undefined = undefined;

  // An override always uses the deterministic blind total. The LLM may explain
  // the correction, but it cannot invent a third score between the two audits.
  const finalAgrees = agrees && !arithmeticMismatch;
  if (!finalAgrees) {
    adjustedScore = arithmeticMismatch && arithmeticExpectedScore !== null ? arithmeticExpectedScore : blindTotal;
    adjustedPriority = calculateSalesPriority(adjustedScore, scoring.evidenceConfidence, isGovOrEnterprise(lead));
  }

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
      ...(Array.isArray(result.flags) ? result.flags : []),
    ],
    reasoning:
      arithmeticMismatch
        ? 'Scoring total was corrected to the deterministic weighted sum before downstream ranking.'
        : result.reasoning ||
          (finalAgrees ? 'Validated 100-point sales opportunity model in independent audit.' : 'Adjusted score after independent comparison.'),
    needScore: Math.round((blindGuarded.websiteOpportunity / 25) * 35),
    viabilityScore: Math.min(20, blindGuarded.abilityToPay + Math.round((blindGuarded.commercialValue / 20) * 5)),
    reachabilityScore: Math.round((blindGuarded.reachability / 10) * 15),
    fitScore: Math.min(15, blindGuarded.serviceFit * 2 + Math.round((blindGuarded.decisionMakerAccess / 10) * 5)),
    timingScore: blindGuarded.buyingIntentTiming,
  };
}
