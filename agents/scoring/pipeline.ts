import { LLMClient } from '../../lib/core/llmClient';
import { MODEL } from '../../lib/models';
import {
  BuyerIntelligenceOutput,
  EnrichmentOutput,
  HarvestedSignal,
  LeadGenMode,
  RawLeadData,
  ScoringOutput,
  ScoringBreakdown,
} from '../../src/types';
import { getIndustryProfile } from '../../lib/leadEngine/industryProfiles';
import { getModeDefinition } from '../../lib/leadEngine/leadGenModes';
import { computeWeightedTotal } from './lib/scoringMath';
import { applyScoreCap, applyScoringGuardrails, isGovOrEnterprise, SCORING_POLICY, SCORING_POLICY_PROMPT, evaluateReviewSampleGate } from './lib/scoringGuardrails';
import { Type } from '@google/genai';
import { canPursueLead } from '../eligibility';
import { clamp } from './types';
import { applyVisualWebsiteQuality } from './visualAudit';
import { calculateEvidenceConfidence, computeEvidenceTier, calculateSalesPriority } from './confidence';
import { evaluateFourDimensionRouting } from '../../lib/leadEngine/fourDimensionRouter';

/**
 * Executes the full LLM scoring agent pass with 100-point 7-dimension evaluation,
 * calibrated with dynamic industry profiles and budget weightings.
 */
export async function runScoringAgent(
  lead: RawLeadData,
  enrichment: EnrichmentOutput,
  retryFeedbackOrIntelligence?: string | BuyerIntelligenceOutput,
  retryFeedback?: string,
  temperatureOverride?: number,
  harvestedSignals: HarvestedSignal[] = [],
  leadMode: LeadGenMode = 'reviews'
): Promise<ScoringOutput> {
  const pursuit = canPursueLead(lead);
  if (pursuit.decision === 'suppress') {
    const zeroDim = (max: number, reason: string) => ({
      score: 0,
      max,
      reasoning: reason,
      evidence: [pursuit.reason],
      confidence: 'high' as const,
    });
    return {
      needScore: 0,
      viabilityScore: 0,
      reachabilityScore: 0,
      fitScore: 0,
      timingScore: 0,
      websiteOpportunityScore: 0,
      commercialValueScore: 0,
      abilityToPayScore: 0,
      buyingIntentTimingScore: 0,
      directReachabilityScore: 0,
      decisionMakerAccessScore: 0,
      serviceFitScore: 0,
      score: 0,
      evidenceConfidence: 0,
      reasoning: `Excluded entity (${pursuit.reason}); commercial scoring is suppressed.`,
      breakdown: {
        websiteOpportunity: zeroDim(25, 'Excluded from commercial scoring'),
        commercialValue: zeroDim(20, 'Excluded from commercial scoring'),
        abilityToPay: zeroDim(15, 'Excluded from commercial scoring'),
        buyingIntentTiming: zeroDim(15, 'Excluded from commercial scoring'),
        reachability: zeroDim(10, 'Excluded from commercial scoring'),
        decisionMakerAccess: zeroDim(10, 'Excluded from commercial scoring'),
        serviceFit: zeroDim(5, 'Excluded from commercial scoring'),
      },
      priority: 'P4',
    };
  }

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

  const visualAudit = lead.visualAudit;
  const visualAuditPrompt = visualAudit && visualAudit.status === 'completed'
    ? `\nVISUAL AUDIT FINDINGS (from standalone visual screenshot inspection):
- Visual Quality: ${visualAudit.visualQuality} (${visualAudit.visualQualityReason})
- Maintenance Status: ${visualAudit.maintenanceStatus} (${visualAudit.maintenanceReason})
- Layout & Usability Issues: ${visualAudit.layoutUsabilityIssues.map((i) => `${i.issue} (${i.severity} on ${i.viewport})`).join('; ') || 'none'}
- Mobile Specific Problems: ${visualAudit.mobileSpecificProblems.join('; ') || 'none'}
- Text Baked Into Images: ${visualAudit.textBakedIntoImages.map((t) => `"${t.textSnippet}" (${t.category} at ${t.locationInScreenshot}) — ${t.relevanceToScoring}`).join(' | ') || 'none observed'}
- Photography: ${visualAudit.photographyType} (${visualAudit.photographyReason})
- Visual Branding: ${visualAudit.brandingConsistency} (${visualAudit.brandingReason})
- Visual Trust Badges: ${visualAudit.visualTrustBadges.map((b) => `${b.badgeName} (${b.category})`).join(', ') || 'none'}`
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
${SCORING_POLICY_PROMPT}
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
- Inquiry Path Audit: ${enrichment.inquiryPathAudit ? `${enrichment.inquiryPathAudit.overallStatus}; booking=${enrichment.inquiryPathAudit.bookingStatus}; form=${enrichment.inquiryPathAudit.formStatus}; quote=${enrichment.inquiryPathAudit.quoteStatus}; phone=${enrichment.inquiryPathAudit.phoneStatus}; WhatsApp=${enrichment.inquiryPathAudit.whatsappStatus}; mobile=${enrichment.inquiryPathAudit.mobileStatus}` : 'Unknown — functional inquiry audit unavailable'}
- Inquiry Path Failures: ${enrichment.inquiryPathAudit?.failureReasons.join('; ') || 'None verified'}
- Verified Contact Email: ${enrichment.detectedEmail || 'None'}
- Commercial Gaps: ${enrichment.commercialGaps?.join('; ') || 'None'}
- Key Signals:
${enrichment.signals.map((s) => `  * ${s}`).join('\n')}
- Summary: ${enrichment.summary}
${buyerIntelText}${visualAuditPrompt}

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
    model: MODEL.SMART,
    temperature: temperatureOverride ?? 0,
    systemInstruction:
      'You are the SCORING agent in Prospera. You evaluate lead quality using an additive 7-dimension 100-point sales opportunity model. Always return valid JSON.',
  });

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
  const visualWebsite = applyVisualWebsiteQuality(guarded.websiteOpportunity, lead.visualAudit);
  guarded.websiteOpportunity = visualWebsite.score;
  const freshnessAdjustment = {
    websiteOpportunity: lead.businessFreshness?.status === 'recently_opened' ? SCORING_POLICY.freshness.recentlyOpenedWebsiteOpportunity : 0,
    buyingIntentTiming: lead.businessFreshness?.status === 'recently_opened' ? SCORING_POLICY.freshness.recentlyOpenedBuyingIntentTiming : 0,
    total: lead.businessFreshness?.status === 'recently_opened' ? SCORING_POLICY.freshness.recentlyOpenedWebsiteOpportunity + SCORING_POLICY.freshness.recentlyOpenedBuyingIntentTiming : 0,
  };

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

  totalScore = applyScoreCap(totalScore, lead, guarded);

  // Review-sample gate. A lead with <30 analyzed reviews cannot reach P1/P2
  // unless a non-review corroborated digital-pain signal has been captured.
  const reviewGate = evaluateReviewSampleGate({
    enrichment,
    painCorroborated: Boolean(harvestedSignals?.some?.((s) => s.kind === 'pain' && s.corroborated) || enrichment.digitalPainOpportunity?.corroborated),
  });
  if (reviewGate.isThin && reviewGate.capScoreAt !== null) {
    totalScore = Math.min(totalScore, reviewGate.capScoreAt);
  }

  const evidenceConfidence = calculateEvidenceConfidence(lead, enrichment, buyerIntelligence);
  const priority = calculateSalesPriority(totalScore, evidenceConfidence, isGovOrEnterprise(lead), profile?.minViableScore ?? Number(process.env.REJECT_BELOW_SCORE ?? 45));

  const breakdown: ScoringBreakdown = {
    websiteOpportunity: {
      score: guarded.websiteOpportunity,
      max: 25,
      reasoning: rawResult.websiteOpportunity?.reasoning || 'Evaluated digital gap.',
      evidence: [
        ...(Array.isArray(rawResult.websiteOpportunity?.evidence) ? rawResult.websiteOpportunity.evidence : []),
        ...visualWebsite.evidence,
        ...(enrichment.inquiryPathAudit?.failureReasons || []),
      ],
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
      evidence: [
        ...(Array.isArray(rawResult.buyingIntentTiming?.evidence) ? rawResult.buyingIntentTiming.evidence : []),
        ...(enrichment.inquiryPathAudit?.failureReasons || []).slice(0, 3),
      ],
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
  const evidenceWarnings = [
    ...(auditUncertain ? ['Website audit was inconclusive; missing HTTPS, mobile, booking, and conversion features must remain unknown unless directly observed.'] : []),
    ...(visualWebsite.adjustment ? [visualWebsite.adjustment] : []),
    ...(reviewGate.isThin ? [reviewGate.reason] : []),
  ];
  if (auditUncertain) {
    breakdown.websiteOpportunity.reasoning = 'Website opportunity is bounded because the automated audit was inconclusive; specific deficiencies require manual verification.';
    breakdown.websiteOpportunity.evidence = ['Automated website audit was incomplete or blocked.'];
    breakdown.websiteOpportunity.confidence = 'low';
  }

  const fourDim = evaluateFourDimensionRouting({
    raw: lead,
    breakdown,
    moneyScore: guarded.commercialValue + guarded.abilityToPay,
    painScore: guarded.websiteOpportunity + guarded.buyingIntentTiming,
    routes: (lead as any).routes || [],
    harvestedSignals,
    painGateAnyOf: getModeDefinition(leadMode).painGate.anyOf,
  });

  // Review-sample gate contribution to disposition. RPC1 is only honoured
  // when review sample size or a corroborated non-review pain signal supports
  // the conclusion. Cap routing priority so it cannot disagree with the gate.
  let resolvedPriority = priority;
  if (reviewGate.isThin) {
    const gatePriorityRank: Record<string, number> = { P1: 1, P2: 2, P3: 3, P4: 4, REJECT: 5 };
    const gateCap = gatePriorityRank[reviewGate.forbiddenPriority || 'P4'] || 4;
    const currentRank = gatePriorityRank[resolvedPriority] || 4;
    if (currentRank < gateCap) {
      resolvedPriority = (reviewGate.forbiddenPriority || 'P4') as typeof resolvedPriority;
    }
  }

  return {
    needScore: Math.round((guarded.websiteOpportunity / 25) * 35),
    viabilityScore: Math.min(20, guarded.abilityToPay + Math.round((guarded.commercialValue / 20) * 5)),
    reachabilityScore: Math.round((guarded.reachability / 10) * 15),
    fitScore: Math.min(15, guarded.serviceFit * 2 + Math.round((guarded.decisionMakerAccess / 10) * 5)),
    timingScore: guarded.buyingIntentTiming,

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
    evidenceTier: computeEvidenceTier(evidenceConfidence),
    confidenceSemantics: 'evidence_strength_uncalibrated',
    identityConfidence: fourDim.identityConfidence,
    commercialFit: fourDim.commercialFit,
    painEvidence: fourDim.painEvidence,
    contactability: fourDim.contactability,
    nurtureReason: fourDim.nurtureReason,
    recheckAfter: fourDim.recheckAfter,
    priority: resolvedPriority,
    industryProfile: profile ? (profile.displayName || profile.categoryKeywords[0]) : undefined,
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
    evidenceWarnings: evidenceWarnings.length ? evidenceWarnings : undefined,
  };
}
