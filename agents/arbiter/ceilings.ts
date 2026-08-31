import { EnrichmentOutput } from '../../src/types';
import { EvidenceCeilingResult } from './types';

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
