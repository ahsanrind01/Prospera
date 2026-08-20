import { EnrichmentOutput, RawLeadData } from '../src/types';
import { IndustryProfile } from './industryProfiles';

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
    (lead.category && /government|court|municipal|public authority|agency/i.test(lead.category)) ||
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

  if (enrichment.websiteAudit) {
    if (enrichment.websiteAudit.coverage >= 70) {
      next.websiteOpportunity = Math.round(((100 - enrichment.websiteAudit.score) / 100) * 25);
    } else {
      // A partial/uncertain crawl cannot establish the size of the digital gap.
      // Preserve only a bounded model hypothesis until the site is refreshed.
      next.websiteOpportunity = Math.min(next.websiteOpportunity, 15);
    }
  }

  const hasExplicitBudgetSignal = enrichment.detectedAdSpend === true || enrichment.hiringSignal === true;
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

  const currentMonth = now.getMonth() + 1;
  if (profile?.timingSeasonality) {
    next.buyingIntentTiming = Math.max(
      0,
      Math.min(15, next.buyingIntentTiming + (profile.timingSeasonality.includes(currentMonth) ? 2 : -2))
    );
  }
  if (lead.businessFreshness?.status === 'recently_opened') {
    next.websiteOpportunity = Math.min(25, next.websiteOpportunity + 3);
    next.buyingIntentTiming = Math.min(15, next.buyingIntentTiming + 1);
  }
  if (['js_rendered_uncertain', 'inaccessible'].includes(enrichment.websiteExistenceStatus || '')) {
    next.websiteOpportunity = Math.min(next.websiteOpportunity, 15);
  }
  const phoneDigits = (lead.phone || '').replace(/\D/g, '');
  if (phoneDigits.length < 7 || lead.businessStatus === 'CLOSED_PERMANENTLY') {
    next.abilityToPay = Math.min(next.abilityToPay, 4);
    next.reachability = Math.min(next.reachability, 3);
  }

  if (isGovOrEnterprise(lead) || next.serviceFit <= 1) {
    next.serviceFit = Math.min(next.serviceFit, 1);
    next.decisionMakerAccess = Math.min(next.decisionMakerAccess, 1);
  }
  if (isGovOrEnterprise(lead) || next.serviceFit <= 1) {
    return next;
  }
  if (next.websiteOpportunity <= 4) {
    // A modern site is a low-opportunity lead even if the model inflated other axes.
    return { ...next, websiteOpportunity: Math.min(next.websiteOpportunity, 4) };
  }
  return next;
}

export function applyScoreCap(total: number, lead: RawLeadData, dimensions: GuardrailedDimensions): number {
  let result = Math.max(0, Math.min(100, total));
  if (isGovOrEnterprise(lead) || dimensions.serviceFit <= 1) result = Math.min(result, 20);
  else if (dimensions.websiteOpportunity <= 4) result = Math.min(result, 35);
  return result;
}
