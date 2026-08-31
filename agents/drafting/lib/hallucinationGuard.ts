import { EnrichmentOutput, RawLeadData, ScoringOutput } from '../../../src/types';

export interface HallucinationCheck {
  claim: string;
  sourceField: string;
  sourceValue: string;
  llmValue: string;
  severity: 'critical' | 'warning' | 'info';
  confidence: number;
}

/** Schema-aware checks for high-impact scoring contradictions. */
export function validateScoringOutput(raw: RawLeadData, enrichment: EnrichmentOutput, scoring: ScoringOutput): HallucinationCheck[] {
  const checks: HallucinationCheck[] = [];
  const breakdown = scoring.breakdown;
  if (!breakdown) return checks;

  const add = (claim: string, sourceField: string, sourceValue: unknown, llmValue: unknown, severity: HallucinationCheck['severity'], confidence: number) => checks.push({
    claim, sourceField, sourceValue: String(sourceValue ?? 'unknown'), llmValue: String(llmValue ?? 'unknown'), severity, confidence,
  });

  if (breakdown.websiteOpportunity.score >= 16 && ['js_rendered_uncertain', 'inaccessible'].includes(enrichment.websiteExistenceStatus || '')) {
    add('High website-opportunity score from an unverified crawl', 'enrichment.websiteExistenceStatus', enrichment.websiteExistenceStatus, breakdown.websiteOpportunity.score, 'critical', 0.95);
  }
  if (breakdown.reachability.score >= 9 && !raw.phone && !enrichment.detectedEmail && !enrichment.detectedFeatures?.hasWhatsAppCta) {
    add('High reachability score without a detected contact path', 'raw.phone/enrichment.detectedEmail/hasWhatsAppCta', 'none', breakdown.reachability.score, 'critical', 0.98);
  }
  if (breakdown.abilityToPay.score >= 12 && !raw.userRatingsTotal && !enrichment.detectedAdSpend && !enrichment.hiringSignal) {
    add('High ability-to-pay score without independent stability evidence', 'raw.userRatingsTotal/detectedAdSpend/hiringSignal', 'none', breakdown.abilityToPay.score, 'warning', 0.85);
  }
  if (breakdown.buyingIntentTiming.score >= 12 && !enrichment.customerIntentSignals?.length && !enrichment.digitalPainOpportunity?.corroborated && !enrichment.socialAudit?.commercialSignals?.length) {
    add('High buying-intent score without an explicit intent trigger', 'customerIntentSignals/digitalPain/socialAudit', 'none', breakdown.buyingIntentTiming.score, 'warning', 0.85);
  }
  for (const [dimension, value] of Object.entries(breakdown)) {
    if (value.score >= Math.ceil(value.max * 0.75) && value.evidence.length === 0) {
      add(`High ${dimension} score without cited evidence`, `scoring.breakdown.${dimension}.evidence`, '[]', value.score, 'critical', 0.99);
    }
  }
  return checks;
}
