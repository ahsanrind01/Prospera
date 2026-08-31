import { EnrichmentOutput, RawLeadData } from '../../../src/types';
import { IndustryProfile } from '../../../lib/leadEngine/industryProfiles';
import { hasActionableDirectionalReviewEvidence, hasSufficientReviewEvidence } from '../../../server/services/reviews/reviewIntelligence';

export const SCORING_POLICY = {
  governmentOrEnterprise: { maxServiceFit: 1, maxDecisionMakerAccess: 1, maxTotalScore: 20 },
  modernExcellentWebsite: { maxWebsiteOpportunity: 4, maxTotalScore: 35 },
  freshness: { recentlyOpenedWebsiteOpportunity: 3, recentlyOpenedBuyingIntentTiming: 1 },
};

/** Shared wording injected into both model prompts; deterministic code below remains authoritative. */
export const SCORING_POLICY_PROMPT = `
- Government / Enterprise / Public Sector: Service Fit <= ${SCORING_POLICY.governmentOrEnterprise.maxServiceFit}, Decision Maker Access <= ${SCORING_POLICY.governmentOrEnterprise.maxDecisionMakerAccess}, total score capped at ${SCORING_POLICY.governmentOrEnterprise.maxTotalScore}.
- Modern Excellent Website: Website Opportunity <= ${SCORING_POLICY.modernExcellentWebsite.maxWebsiteOpportunity}, total score capped at ${SCORING_POLICY.modernExcellentWebsite.maxTotalScore}.
- Recently opened business: the deterministic post-score guardrail adds +${SCORING_POLICY.freshness.recentlyOpenedWebsiteOpportunity} Website Opportunity and +${SCORING_POLICY.freshness.recentlyOpenedBuyingIntentTiming} Buying Intent/Timing when the freshness status is directly observed.
`;

export interface GuardrailedDimensions {
  websiteOpportunity: number;
  commercialValue: number;
  abilityToPay: number;
  buyingIntentTiming: number;
  reachability: number;
  decisionMakerAccess: number;
  serviceFit: number;
}

export function isGovOrEnterprise(lead: RawLeadData): boolean {
  return Boolean(
    // "Agency" is not a public-sector or enterprise marker: local staffing,
    // recruiting, marketing, and travel agencies are valid SMB prospects.
    (lead.category && /government|court|municipal|public authority/i.test(lead.category)) ||
      /government|court|county|municipal|public school|state school|school board|board of education|ministry|department of education/i.test(lead.name) ||
      lead.commercialEligibility === 'excluded' ||
      lead.entityType === 'government_entity' ||
      lead.entityType === 'public_institution' ||
      lead.entityType === 'nonprofit'
  );
}

/** Applies all deterministic post-LLM corrections shared by Scoring and Arbiter. */
export function applyScoringGuardrails(
  lead: RawLeadData,
  enrichment: EnrichmentOutput,
  dimensions: GuardrailedDimensions,
  profile?: IndustryProfile,
  now = new Date(),
  buyingTriggerStrength?: number
): GuardrailedDimensions {
  const next = { ...dimensions };

  // A verified broken conversion path is a direct missed-inquiry defect, not
  // merely a generic website-quality observation. Keep it deterministic and
  // bounded so model scoring cannot wash it out.
  const inquiryAudit = enrichment.inquiryPathAudit;
  const brokenInquiryPath = inquiryAudit?.bookingStatus === 'broken' || inquiryAudit?.formStatus === 'broken' || inquiryAudit?.quoteStatus === 'broken';
  if (brokenInquiryPath && inquiryAudit.safeToClaimFailure) {
    next.websiteOpportunity = Math.max(next.websiteOpportunity, 20);
    next.buyingIntentTiming = Math.max(next.buyingIntentTiming, 10);
  }

  if (enrichment.websiteAudit) {
    if (enrichment.websiteAudit.coverage >= 70) {
      next.websiteOpportunity = Math.round(((100 - enrichment.websiteAudit.score) / 100) * 25);
    } else {
      // A partial/uncertain crawl cannot establish the size of the digital gap.
      // Preserve only a bounded model hypothesis until the site is refreshed.
      next.websiteOpportunity = Math.min(next.websiteOpportunity, 15);
    }
  }

  // Tracking pixels indicate marketing instrumentation, not confirmed spend
  // or budget. Hiring is still treated as the stronger explicit growth proxy.
  const hasExplicitBudgetSignal = enrichment.hiringSignal === true;
  const hasExplicitIntentSignal = Boolean(
    (enrichment.customerIntentSignals || []).some((signal: any) => signal?.confidence === 'high' || Number(signal?.confidence) >= 0.8) ||
      (enrichment.socialAudit?.identityStatus === 'matched' && (enrichment.socialAudit.commercialSignals || []).length > 0) ||
      enrichment.digitalPainOpportunity?.corroborated === true
  );
  if (!hasExplicitBudgetSignal) next.abilityToPay = Math.min(next.abilityToPay, 10);
  if (!hasExplicitIntentSignal) next.buyingIntentTiming = Math.min(next.buyingIntentTiming, 8);

  // Trigger count alone must not create urgency. A weighted, capped trigger
  // strength can loosen the conservative timing cap only when several
  // materially different signals support it.
  if (buyingTriggerStrength !== undefined) {
    if (buyingTriggerStrength < 4) next.buyingIntentTiming = Math.min(next.buyingIntentTiming, 6);
    else if (buyingTriggerStrength < 7) next.buyingIntentTiming = Math.min(next.buyingIntentTiming, 10);
  }

  // Customer-reported digital friction is a commercial opportunity signal,
  // but only when review themes are present. Keep the adjustment bounded so
  // a small sample cannot dominate the score.
  const reviewThemes = enrichment.reviewIntelligence?.themes || [];
  const digitalPainThemes = new Set(['booking_friction', 'unanswered_phone', 'outdated_website', 'online_ordering', 'pricing_clarity', 'availability']);
  const corroboratedPain = hasSufficientReviewEvidence(enrichment.reviewIntelligence) && reviewThemes.some((theme) => digitalPainThemes.has(theme.theme)) && Boolean(enrichment.digitalPainOpportunity?.corroborated);
  if (corroboratedPain) {
    next.websiteOpportunity = Math.min(25, next.websiteOpportunity + 4);
    next.buyingIntentTiming = Math.min(15, next.buyingIntentTiming + 2);
  }
  const directionalPain = hasActionableDirectionalReviewEvidence(enrichment.reviewIntelligence) && Boolean(enrichment.digitalPainOpportunity);
  if (directionalPain && !corroboratedPain) {
    next.websiteOpportunity = Math.min(25, next.websiteOpportunity + 2);
    next.buyingIntentTiming = Math.min(15, next.buyingIntentTiming + 1);
  }

  const currentMonth = now.getMonth() + 1;
  if (profile?.timingSeasonality) {
    next.buyingIntentTiming = Math.max(
      0,
      Math.min(15, next.buyingIntentTiming + (profile.timingSeasonality.includes(currentMonth) ? 2 : -2))
    );
  }
  if (lead.businessFreshness?.status === 'recently_opened') {
    next.websiteOpportunity = Math.min(25, next.websiteOpportunity + SCORING_POLICY.freshness.recentlyOpenedWebsiteOpportunity);
    next.buyingIntentTiming = Math.min(15, next.buyingIntentTiming + SCORING_POLICY.freshness.recentlyOpenedBuyingIntentTiming);
  }
  if (['js_rendered_uncertain', 'inaccessible'].includes(enrichment.websiteExistenceStatus || '')) {
    next.websiteOpportunity = Math.min(next.websiteOpportunity, 15);
  }
  const phoneDigits = (lead.phone || '').replace(/\D/g, '');
  if (phoneDigits.length < 7 || lead.businessStatus === 'CLOSED_PERMANENTLY') {
    next.abilityToPay = Math.min(next.abilityToPay, 4);
    next.reachability = Math.min(next.reachability, 3);
  }

  if (isGovOrEnterprise(lead) || next.serviceFit <= SCORING_POLICY.governmentOrEnterprise.maxServiceFit) {
    next.serviceFit = Math.min(next.serviceFit, SCORING_POLICY.governmentOrEnterprise.maxServiceFit);
    next.decisionMakerAccess = Math.min(next.decisionMakerAccess, SCORING_POLICY.governmentOrEnterprise.maxDecisionMakerAccess);
  }
  if (isGovOrEnterprise(lead) || next.serviceFit <= SCORING_POLICY.governmentOrEnterprise.maxServiceFit) {
    return next;
  }
  if (next.websiteOpportunity <= SCORING_POLICY.modernExcellentWebsite.maxWebsiteOpportunity) {
    // A modern site is a low-opportunity lead even if the model inflated other axes.
    return { ...next, websiteOpportunity: Math.min(next.websiteOpportunity, SCORING_POLICY.modernExcellentWebsite.maxWebsiteOpportunity) };
  }
  return next;
}

export function applyScoreCap(total: number, lead: RawLeadData, dimensions: GuardrailedDimensions): number {
  let result = Math.max(0, Math.min(100, total));
  if (isGovOrEnterprise(lead) || dimensions.serviceFit <= SCORING_POLICY.governmentOrEnterprise.maxServiceFit) result = Math.min(result, SCORING_POLICY.governmentOrEnterprise.maxTotalScore);
  else if (dimensions.websiteOpportunity <= SCORING_POLICY.modernExcellentWebsite.maxWebsiteOpportunity) result = Math.min(result, SCORING_POLICY.modernExcellentWebsite.maxTotalScore);
  return result;
}

/**
 * Review sample size gate.
 *
 * Inference rules of thumb (PRIOR, not measured):
 *   - < 30 analyzed reviews → themes are statistical noise; treat as directional only.
 *   - ≥ 30 analyzed reviews + corroborated digital-pain opportunity → can support a P1/P2 verdict.
 *   - high review count + zero analyzed sample → no evidence; same as < 30.
 *
 * The cap is asymmetric on purpose: a thin sample may NOT promote to P1,
 * but it MAY demote a previously-inflated P1 to P3. There is no path for
 * a thin sample to dominate the verdict.
 */
export const SAMPLE_GUARDRAIL = {
  minimumReviewsForConclusion: 30,
  thinSampleScoreCap: 55,
  thinSamplePriorityCap: 'P3' as const,
};

export type CapPriority = 'P1' | 'P2' | 'P3' | 'P4' | 'REJECT';

export interface ReviewGateResult {
  thinnnessChecked: boolean;
  isThin: boolean;
  forbiddenPriority: CapPriority | null;
  capScoreAt: number | null;
  reason: string;
}

/**
 * Centralised predicate so the four-dimension router, scoring pipeline, and
 * leadProcessor all agree on the answer for the same lead.
 */
export function evaluateReviewSampleGate(input: {
  enrichment: EnrichmentOutput;
  painCorroborated: boolean;
}): ReviewGateResult {
  const ri = input.enrichment?.reviewIntelligence;
  const analyzed = ri?.analyzedReviewCount ?? 0;
  const total = ri?.reviewCount ?? 0;
  const minimum = ri?.minimumReviewsForConclusion ?? SAMPLE_GUARDRAIL.minimumReviewsForConclusion;

  const sampleSizeIsUnknown = total === 0 && analyzed === 0;
  const sampleIsThin = sampleSizeIsUnknown || (total > 0 && analyzed < minimum);

  if (!sampleIsThin) {
    return {
      thinnnessChecked: true,
      isThin: false,
      forbiddenPriority: null,
      capScoreAt: null,
      reason: `Review sample is sufficient (${analyzed} analyzed / ${total} total; minimum ${minimum}).`,
    };
  }

  if (input.painCorroborated) {
    return {
      thinnnessChecked: true,
      isThin: false,
      forbiddenPriority: null,
      capScoreAt: null,
      reason: 'Thin review sample is overridden by a non-review corroborated digital-pain signal.',
    };
  }

  return {
    thinnnessChecked: true,
    isThin: true,
    forbiddenPriority: SAMPLE_GUARDRAIL.thinSamplePriorityCap,
    capScoreAt: SAMPLE_GUARDRAIL.thinSampleScoreCap,
    reason: `Review sample is too thin (${analyzed} analyzed / ${total} total; minimum ${minimum}). Without a non-review corroborated digital-pain signal, priority is capped at ${SAMPLE_GUARDRAIL.thinSamplePriorityCap} and total score at ${SAMPLE_GUARDRAIL.thinSampleScoreCap}.`,
  };
}
