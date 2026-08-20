import { LLMClient } from '../lib/llmClient';
import {
  BuyerIntelligenceOutput,
  EnrichmentOutput,
  RawLeadData,
  ScoringOutput,
  ScoringBreakdown,
  SalesPriority,
} from '../src/types';
import { getIndustryProfile } from '../lib/industryProfiles';
import { computeWeightedTotal } from '../lib/scoringMath';
import { applyScoreCap, applyScoringGuardrails, isGovOrEnterprise } from '../lib/scoringGuardrails';
import { Type } from '@google/genai';

function clamp(val: any, min: number, max: number, fallback: number = min): number {
  const num = typeof val === 'number' && !isNaN(val) ? val : Number(val);
  if (isNaN(num)) return fallback;
  return Math.max(min, Math.min(max, Math.round(num)));
}

/**
 * Deterministically computes evidence confidence (0-100) based purely on verified data availability.
 * Rule-based, decoupled from opportunity score, and immune to model hallucinations.
 */
export function calculateEvidenceConfidence(
  lead: RawLeadData,
  enrichment: EnrichmentOutput,
  buyerIntelligence?: BuyerIntelligenceOutput
): number {
  let confidence = 0;

  // 1. Verified website audit & existence (up to 25 pts)
  if (['js_rendered_uncertain', 'inaccessible'].includes(enrichment.websiteExistenceStatus || '')) {
    // Unverifiable site due to bot protection or JS rendering — do not award verified website confidence
  } else if (enrichment.hasWebsite && enrichment.websiteQuality !== 'none') {
    const coverage = enrichment.websiteAudit?.coverage;
    confidence += coverage === undefined || coverage >= 70 ? 25 : Math.round((Math.max(0, coverage) / 70) * 25);
  } else if (!enrichment.hasWebsite && enrichment.signals.length > 0) {
    confidence += 20; // verified lack of website
  }

  // 2. Direct, valid phone or WhatsApp number (up to 25 pts)
  if (lead.phone && lead.phone.replace(/[^0-9+]/g, '').length >= 7) {
    confidence += 20;
    if (enrichment.detectedFeatures?.hasWhatsAppCta || enrichment.detectedSocials?.includes('WhatsApp')) {
      confidence += 5;
    }
  }

  // 3. Directory social proof & reputation corroborate business activity (up to 25 pts)
  if (
    (lead.socialProfile?.dataSource === 'apify' || lead.socialProfile?.dataSource === 'instaloader_local') &&
    lead.socialProfile.followerCount !== undefined &&
    lead.socialProfile.identityStatus === 'matched'
  ) {
    const socialConfidenceMultiplier = 1;
    if (lead.socialProfile.followerCount >= 2000) {
      confidence += Math.round(25 * socialConfidenceMultiplier);
    } else if (lead.socialProfile.followerCount >= 200) {
      confidence += Math.round(20 * socialConfidenceMultiplier);
    } else {
      confidence += Math.round(15 * socialConfidenceMultiplier);
    }
  } else if (
    lead.socialProfile?.identityStatus === 'uncertain'
  ) {
    // An uncertain account is a review signal, not proof that the business
    // owns the profile. It contributes no reputation confidence.
  } else if (
    lead.isEstimatedFromHeuristic &&
    lead.discoverySource !== 'apify_google_maps' &&
    lead.socialProfile?.dataSource !== 'apify' &&
    lead.socialProfile?.dataSource !== 'instaloader_local'
  ) {
    // Heuristic estimates from social/web-search discovery award at most +10 (lowest directory tier)
    if (lead.estimatedPopularity !== undefined && lead.estimatedPopularity !== null) {
      confidence += 10;
    }
  } else if (lead.userRatingsTotal && lead.userRatingsTotal >= 10) {
    confidence += 25;
  } else if (lead.rating && lead.rating > 0) {
    confidence += 15;
  } else if (lead.userRatingsTotal && lead.userRatingsTotal > 0) {
    confidence += 15;
  } else if (lead.estimatedPopularity !== undefined && lead.estimatedPopularity !== null) {
    confidence += 10;
  }

  // 4. Independently confirmed contact / email / decision maker data (up to 25 pts)
  if (enrichment.detectedEmail) {
    confidence += 15;
  }
  // A category archetype is a routing hint, not independent decision-maker evidence.
  if (buyerIntelligence?.likelyDecisionMakerRole && buyerIntelligence.decisionMakerConfidence >= 70) {
    confidence += 10;
  } else if (enrichment.detectedSocials && enrichment.detectedSocials.length > 0) {
    confidence += 5;
  }

  // 5. Commercial Intent & Budget Proxies
  if (enrichment.detectedAdSpend === true) {
    confidence += 15;
  }
  if (enrichment.hiringSignal === true) {
    confidence += 10;
  }

  return Math.min(100, Math.max(10, confidence));
}

/**
 * Computes deterministic Sales Priority (P1-P4, REJECT) based on opportunity score,
 * evidence confidence, and business eligibility.
 */
export function calculateSalesPriority(
  score: number,
  confidence: number,
  isDisqualified: boolean = false
): SalesPriority {
  if (isDisqualified || score < 30) return 'REJECT';
  if (score >= 75 && confidence >= 60) return 'P1';
  if (score >= 60) return 'P2';
  if (score >= 45 || (score >= 75 && confidence < 60)) return 'P3';
  return 'P4';
}

/**
 * Upgraded Scoring Agent: Evaluates lead attractiveness using a strict 7-dimension 100-point sales opportunity model
 * calibrated with dynamic industry profiles and budget weightings.
 */
export async function runScoringAgent(
  lead: RawLeadData,
  enrichment: EnrichmentOutput,
  retryFeedbackOrIntelligence?: string | BuyerIntelligenceOutput,
  retryFeedback?: string,
  temperatureOverride?: number
): Promise<ScoringOutput> {
  const profile = getIndustryProfile(lead.category || '');
  const buyerIntelligence: BuyerIntelligenceOutput | undefined =
    typeof retryFeedbackOrIntelligence === 'object' ? retryFeedbackOrIntelligence : undefined;
  const actualRetryFeedback =
    typeof retryFeedbackOrIntelligence === 'string' ? retryFeedbackOrIntelligence : retryFeedback;

  const popSignal =
    lead.rating
      ? `${lead.rating}★ (${lead.userRatingsTotal || 0} reviews)`
      : lead.estimatedPopularity !== undefined && lead.estimatedPopularity !== null
      ? `Estimated popularity: ${lead.estimatedPopularity}/100 (directory ranking metadata, NOT a verified Google review count)`
      : 'No directory rating';

  const buyerIntelText = buyerIntelligence
    ? `\nBUYER & SALES INTELLIGENCE:
- Business Maturity: ${buyerIntelligence.businessMaturity}
- Decision Maker Archetype: ${buyerIntelligence.likelyDecisionMakerRole} (${buyerIntelligence.decisionMakerConfidence}% confidence)
- Verified Buying Triggers: ${buyerIntelligence.buyingTriggers.join(', ')}
- Commercial Problems: ${buyerIntelligence.commercialProblems.join('; ')}
- Estimated Commercial Potential: ${buyerIntelligence.estimatedCommercialPotential}
- Urgency: ${buyerIntelligence.urgency}
- Strongest Sales Angle: "${buyerIntelligence.strongestSalesAngle}"`
    : '';

  const industryContextPrompt = profile
    ? `\n==================================================
INDUSTRY CONTEXT & SCORING CALIBRATION
==================================================
This lead is in the "${profile.categoryKeywords[0]}" vertical.
Average project value: ${profile.avgDealSize.toUpperCase()}. Typical sales cycle: ${profile.typicalSalesCycle.toUpperCase()}.
${profile.timingSeasonality ? `Peak buying seasonality months: [${profile.timingSeasonality.join(', ')}].` : ''}

SCORING CALIBRATION:
Because this is a ${profile.avgDealSize}-ticket industry, Viability and Reachability matter more than raw technical Need. A business with a decent website but strong commercial capacity is a better acquisition target than a broke business with zero web presence.`
    : `\n==================================================
INDUSTRY CONTEXT
==================================================
Standard general local service vertical. Score using standard baseline opportunity weights.`;

  let prompt = `
You are the SCORING agent for Prospera.
Your objective is to answer:
"How attractive is this business as a realistic website / digital client acquisition opportunity?"

Evaluate this prospect across the 7-dimension 100-point Sales Opportunity model below.
You MUST score each dimension individually before computing the total.
${industryContextPrompt}

==================================================
100-POINT SALES OPPORTUNITY MODEL
==================================================
A. Website Opportunity (0–25 points) — How severe is their digital gap?
   - 20-25: No website at all, or broken/unreachable domain for an active business.
   - 13-19: Outdated, insecure HTTP only, broken mobile viewport, no booking/ordering, or stale copyright (>3 yrs).
   - 6-12: Functional/decent website with minor gaps (weak SEO, missing lead capture).
   - 0-5: Modern, high-converting, responsive website with active booking/e-commerce.

B. Commercial Value (0–20 points) — How valuable is a website project to this specific business?
   - 16-20: High customer lifetime value, high-ticket services (dental, clinics, legal, HVAC, luxury goods).
   - 9-15: Moderate ticket or repeat local business (restaurants, bakeries, boutique fitness, auto repair).
   - 0-8: Micro-transaction, non-commercial, or low margin businesses.

C. Ability to Pay (0–15 points) — Estimated business stability & budget capacity (Inference)
   - 12-15: Established physical footprint, high review volume (50+ reviews), multiple staff/locations.
   - 6-11: Moderate signals, active trading, established presence.
   - 0-5: Unverified directory stub, placeholder, dormant, or zero proof of customer volume.
   * CAP RULE: If only estimated directory popularity without review proof, CAP Ability to Pay at <= 10/15.

D. Buying Intent / Timing (0–15 points) — Reasons to act right now
   - 12-15: Active buying triggers (active social followings without booking funnel, severe browser warning on emergency services, high review volume with no site).
   - 6-11: Basic ongoing operations without acute urgency.
   - 0-5: Dormant or zero apparent catalyst.

E. Direct Reachability (0–10 points) — Presence of verified communication channels
   - 9-10: Valid direct phone AND verified email or active WhatsApp.
   - 5-8: Single reliable contact pathway (phone or WhatsApp).
   - 0-4: Disconnected number, unverified directory placeholder, or generic info@ only.

F. Decision-Maker Access (0–10 points) — Can we reach the actual buyer?
   - 8-10: Owner-operated, founder, doctor/clinic owner, managing partner (direct access).
   - 4-7: Manager / office staff layer requiring standard pitch routing.
   - 0-3: Corporate hierarchy, large franchise, or enterprise procurement wall.

G. Service Fit (0–5 points) — Match with agency website services
   - 5: Perfect fit for landing page, conversion site, or booking/WhatsApp funnel.
   - 3-4: Standard website project with minor custom requirements.
   - 0-2: Out of scope (enterprise ERP, government public tender).

==================================================
HARD DETERMINISTIC GUARDRAILS
==================================================
- Government / Municipal / Public Sector: Set Service Fit <= 1, Decision Maker <= 1, and CAP total score <= 20.
- Modern Excellent Website: Set Website Opportunity <= 4 and CAP total score <= 35.
- Unverified / Dormant / Invalid Phone: Set Ability to Pay <= 4, Reachability <= 3.

LEAD DETAILS:
- Business: ${lead.name}
- Category: ${lead.category || 'Local Business'}
- Entity Type: ${lead.entityType || 'unknown'}
- Commercial Eligibility: ${lead.commercialEligibility || 'unknown'} (${lead.eligibilityConfidence ?? 0}% confidence)
- Eligibility Reasons: ${(lead.eligibilityReasons || []).join('; ') || 'None recorded'}
- Address: ${lead.address}
- Phone: ${lead.phone || 'None listed'}
- Website: ${lead.website || 'None'}
- Sourcing Signals: ${popSignal}

SOCIAL PROFILE EVIDENCE:
${enrichment.socialAudit ? `- Identity: ${enrichment.socialAudit.identityStatus} (${enrichment.socialAudit.identityConfidence}% confidence)
- Followers: ${enrichment.socialAudit.followerCount ?? 'Not scraped'}
- Profile verified: ${enrichment.socialAudit.profileVerified === null || enrichment.socialAudit.profileVerified === undefined ? 'Unknown' : enrichment.socialAudit.profileVerified ? 'Yes' : 'No'}
- Last post age: ${enrichment.socialAudit.lastPostAgeDays === null || enrichment.socialAudit.lastPostAgeDays === undefined ? 'Unknown' : `${enrichment.socialAudit.lastPostAgeDays} days`}
- Commercial signals: ${enrichment.socialAudit.commercialSignals.join('; ') || 'None observed'}
- Evidence: ${enrichment.socialAudit.evidence.join('; ') || 'None'}
Rules: matched identity may support activity, timing, and reachability. Uncertain identity may support only a cautious hypothesis. Mismatched or unverified profiles must not increase ability-to-pay or reachability.` : '- No scraped social profile evidence available.'}

ENRICHMENT FINDINGS:
- Has Website: ${enrichment.hasWebsite} (Status: ${enrichment.websiteExistenceStatus || 'exists'})
- Website Quality: ${enrichment.websiteQuality}
- Deterministic Website Audit: ${enrichment.websiteAudit ? `${enrichment.websiteAudit.score}/100 (coverage ${enrichment.websiteAudit.coverage}%)` : 'not available'}
- Website Audit Deficiencies: ${enrichment.websiteAudit?.deficiencies.join('; ') || 'none recorded'}
- Conversion Opportunities: ${enrichment.conversionOpportunities?.map((item) => `${item.title} (${item.severity}) — ${item.evidence.join('; ')}`).join(' | ') || 'none detected'}
- Customer Pain Opportunity: ${enrichment.digitalPainOpportunity ? `${enrichment.digitalPainOpportunity.score}/100 (${enrichment.digitalPainOpportunity.corroborated ? 'corroborated' : 'review evidence only'})` : 'not available'}
- Customer Intent Signals: ${enrichment.customerIntentSignals?.map((item) => `${item.intent} (${item.confidence}) — ${item.capabilityGap}`).join(' | ') || 'none observed'}
- Business Freshness: ${lead.businessFreshness ? `${lead.businessFreshness.status} (${lead.businessFreshness.score ?? 'unknown'}/100) — ${lead.businessFreshness.evidence.join('; ')}` : 'unknown'}
- SSL: ${enrichment.sslStatus || 'Unknown — audit did not establish this'}
- Mobile Optimized: ${enrichment.mobileDetectionStatus === 'responsive' ? 'Yes' : enrichment.mobileDetectionStatus === 'not_detected' ? 'No (observed absent)' : 'Unknown — audit did not establish this'}
- Booking/Payment Present: ${enrichment.bookingDetectionStatus === 'present' ? 'Yes' : enrichment.bookingDetectionStatus === 'not_detected' ? 'No (observed absent)' : 'Unknown — audit did not establish this'}
- Verified Contact Email: ${enrichment.detectedEmail || 'None'}
- Commercial Gaps: ${enrichment.commercialGaps?.join('; ') || 'None'}
- Key Signals:
${enrichment.signals.map((s) => `  * ${s}`).join('\n')}
- Summary: ${enrichment.summary}
${buyerIntelText}

TASK:
1. Score all 7 dimensions individually.
2. Provide concise reasoning and empirical evidence items for each dimension.
3. Compute total score as exact sum of all 7 dimensions.
`;

  if (actualRetryFeedback) {
    prompt += `\n\n[SYSTEM RETRY NOTICE]: Your previous response was invalid because:\n${actualRetryFeedback}\nCorrect this specific issue and return strictly valid JSON matching the schema.`;
  }

  const dimensionSchema = {
    type: Type.OBJECT,
    properties: {
      score: { type: Type.INTEGER },
      max: { type: Type.INTEGER },
      reasoning: { type: Type.STRING },
      evidence: { type: Type.ARRAY, items: { type: Type.STRING } },
      confidence: { type: Type.STRING, enum: ['low', 'medium', 'high'] },
    },
    required: ['score', 'max', 'reasoning', 'evidence', 'confidence'],
  };

  const schema = {
    type: Type.OBJECT,
    properties: {
      websiteOpportunity: dimensionSchema,
      commercialValue: dimensionSchema,
      abilityToPay: dimensionSchema,
      buyingIntentTiming: dimensionSchema,
      reachability: dimensionSchema,
      decisionMakerAccess: dimensionSchema,
      serviceFit: dimensionSchema,
      totalScore: { type: Type.INTEGER, description: 'Sum of all 7 dimension scores (0-100)' },
      overallReasoning: { type: Type.STRING, description: '2-3 sentences synthesizing the sales opportunity' },
    },
    required: [
      'websiteOpportunity',
      'commercialValue',
      'abilityToPay',
      'buyingIntentTiming',
      'reachability',
      'decisionMakerAccess',
      'serviceFit',
      'totalScore',
      'overallReasoning',
    ],
  };

  const rawResult = await LLMClient.generate<any>('scoring', prompt, schema, {
    temperature: temperatureOverride ?? 0.2,
    systemInstruction:
      'You are the SCORING agent in Prospera. You evaluate lead quality using an additive 7-dimension 100-point sales opportunity model. Always return valid JSON.',
  });

  // Missing model output is not evidence. Default every dimension to zero so
  // malformed/partial responses cannot manufacture a middling opportunity.
  const webOpp = clamp(rawResult.websiteOpportunity?.score, 0, 25, 0);
  const commVal = clamp(rawResult.commercialValue?.score, 0, 20, 0);
  let payAbil = clamp(rawResult.abilityToPay?.score, 0, 15, 0);
  let buyTiming = clamp(rawResult.buyingIntentTiming?.score, 0, 15, 0);
  const directReach = clamp(rawResult.reachability?.score, 0, 10, 0);
  const dmAccess = clamp(rawResult.decisionMakerAccess?.score, 0, 10, 0);
  const srvFit = clamp(rawResult.serviceFit?.score, 0, 5, 0);

  const currentMonth = new Date().getMonth() + 1;
  const inSeason = Boolean(profile?.timingSeasonality?.includes(currentMonth));
  const guarded = applyScoringGuardrails(lead, enrichment, {
    websiteOpportunity: webOpp,
    commercialValue: commVal,
    abilityToPay: payAbil,
    buyingIntentTiming: buyTiming,
    reachability: directReach,
    decisionMakerAccess: dmAccess,
    serviceFit: srvFit,
  }, profile, new Date(), buyerIntelligence?.buyingTriggerStrength?.score);
  const freshnessAdjustment = lead.businessFreshness?.status === 'recently_opened' ? 3 : 0;

  // Apply Dynamic Industry Rubric Weights
  let totalScore = computeWeightedTotal(
    {
      websiteOpportunity: guarded.websiteOpportunity,
      commercialValue: guarded.commercialValue,
      abilityToPay: guarded.abilityToPay,
      buyingIntentTiming: guarded.buyingIntentTiming,
      reachability: guarded.reachability,
      decisionMakerAccess: guarded.decisionMakerAccess,
      serviceFit: guarded.serviceFit,
    },
    profile
  );

  // Enforce Hard Deterministic Guardrails
  totalScore = applyScoreCap(totalScore, lead, guarded);

  const evidenceConfidence = calculateEvidenceConfidence(lead, enrichment, buyerIntelligence);
  const priority = calculateSalesPriority(totalScore, evidenceConfidence, isGovOrEnterprise(lead));

  const breakdown: ScoringBreakdown = {
    websiteOpportunity: {
      score: guarded.websiteOpportunity,
      max: 25,
      reasoning: rawResult.websiteOpportunity?.reasoning || 'Evaluated digital gap.',
      evidence: Array.isArray(rawResult.websiteOpportunity?.evidence) ? rawResult.websiteOpportunity.evidence : [],
      confidence: rawResult.websiteOpportunity?.confidence || 'low',
    },
    commercialValue: {
      score: guarded.commercialValue,
      max: 20,
      reasoning: rawResult.commercialValue?.reasoning || 'Evaluated commercial value.',
      evidence: Array.isArray(rawResult.commercialValue?.evidence) ? rawResult.commercialValue.evidence : [],
      confidence: rawResult.commercialValue?.confidence || 'low',
    },
    abilityToPay: {
      score: guarded.abilityToPay,
      max: 15,
      reasoning: rawResult.abilityToPay?.reasoning || 'Evaluated ability to pay.',
      evidence: Array.isArray(rawResult.abilityToPay?.evidence) ? rawResult.abilityToPay.evidence : [],
      confidence: rawResult.abilityToPay?.confidence || 'low',
    },
    buyingIntentTiming: {
      score: guarded.buyingIntentTiming,
      max: 15,
      reasoning: rawResult.buyingIntentTiming?.reasoning || 'Evaluated buying intent and timing.',
      evidence: Array.isArray(rawResult.buyingIntentTiming?.evidence) ? rawResult.buyingIntentTiming.evidence : [],
      confidence: rawResult.buyingIntentTiming?.confidence || 'low',
    },
    reachability: {
      score: guarded.reachability,
      max: 10,
      reasoning: rawResult.reachability?.reasoning || 'Evaluated contact reachability.',
      evidence: Array.isArray(rawResult.reachability?.evidence) ? rawResult.reachability.evidence : [],
      confidence: rawResult.reachability?.confidence || 'low',
    },
    decisionMakerAccess: {
      score: guarded.decisionMakerAccess,
      max: 10,
      reasoning: rawResult.decisionMakerAccess?.reasoning || 'Evaluated decision-maker access.',
      evidence: Array.isArray(rawResult.decisionMakerAccess?.evidence) ? rawResult.decisionMakerAccess.evidence : [],
      confidence: rawResult.decisionMakerAccess?.confidence || 'low',
    },
    serviceFit: {
      score: guarded.serviceFit,
      max: 5,
      reasoning: rawResult.serviceFit?.reasoning || 'Evaluated agency service fit.',
      evidence: Array.isArray(rawResult.serviceFit?.evidence) ? rawResult.serviceFit.evidence : [],
      confidence: rawResult.serviceFit?.confidence || 'low',
    },
  };

  const auditUncertain = ['js_rendered_uncertain', 'inaccessible'].includes(enrichment.websiteExistenceStatus || '') ||
    enrichment.websiteAudit?.coverage !== undefined && enrichment.websiteAudit.coverage < 70;
  const evidenceWarnings = auditUncertain
    ? ['Website audit was inconclusive; missing HTTPS, mobile, booking, and conversion features must remain unknown unless directly observed.']
    : undefined;
  if (auditUncertain) {
    breakdown.websiteOpportunity.reasoning = 'Website opportunity is bounded because the automated audit was inconclusive; specific deficiencies require manual verification.';
    breakdown.websiteOpportunity.evidence = ['Automated website audit was incomplete or blocked.'];
    breakdown.websiteOpportunity.confidence = 'low';
  }

  return {
    // Legacy 5-dimension mappings for 100% backward compatibility
    needScore: Math.round((guarded.websiteOpportunity / 25) * 35),
    viabilityScore: Math.min(20, guarded.abilityToPay + Math.round((guarded.commercialValue / 20) * 5)),
    reachabilityScore: Math.round((guarded.reachability / 10) * 15),
    fitScore: Math.min(15, guarded.serviceFit * 2 + Math.round((guarded.decisionMakerAccess / 10) * 5)),
    timingScore: guarded.buyingIntentTiming,

    // 7-Dimension 100-Point Sales Opportunity Model
    websiteOpportunityScore: guarded.websiteOpportunity,
    commercialValueScore: guarded.commercialValue,
    abilityToPayScore: guarded.abilityToPay,
    buyingIntentTimingScore: guarded.buyingIntentTiming,
    directReachabilityScore: guarded.reachability,
    decisionMakerAccessScore: guarded.decisionMakerAccess,
    serviceFitScore: guarded.serviceFit,

    breakdown,
    score: totalScore,
    evidenceConfidence,
    confidenceSemantics: 'evidence_strength_uncalibrated',
    priority,
    industryProfile: profile ? profile.categoryKeywords[0] : undefined,
    seasonality: profile?.timingSeasonality ? {
      month: currentMonth,
      inSeason,
      adjustment: profile?.timingSeasonality ? (inSeason ? 2 : -2) : 0,
      evidence: inSeason
        ? `Current month ${currentMonth} is in the profile's buying season.`
        : `Current month ${currentMonth} is outside the profile's defined buying season.`,
    } : undefined,
    freshnessAdjustment,
    reasoning: rawResult.overallReasoning || 'Evaluated 100-point sales opportunity model.',
    evidenceWarnings,
  };
}
