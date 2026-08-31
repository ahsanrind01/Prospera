import {
  BuyerIntelligenceOutput,
  EnrichmentOutput,
  RawLeadData,
  SalesPriority,
  EvidenceTier,
} from '../../src/types';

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
  } else if (lead.userRatingsTotal && lead.userRatingsTotal >= 10) {
    confidence += 25;
  } else if (lead.rating && lead.rating > 0) {
    confidence += 15;
  } else if (lead.userRatingsTotal && lead.userRatingsTotal > 0) {
    confidence += 15;
  }

  // 4. Independently confirmed contact / email / decision maker data (up to 25 pts)
  if (enrichment.detectedEmail) {
    confidence += lead.contactVerification?.email === 'provider_verified' || lead.contactVerification?.email === 'operator_verified' ? 15 : 5;
  }
  if (buyerIntelligence?.likelyDecisionMakerRole && buyerIntelligence.decisionMakerConfidence >= 70) {
    confidence += 10;
  } else if (enrichment.detectedSocials && enrichment.detectedSocials.length > 0) {
    confidence += 5;
  }

  // 5. Commercial Intent & Budget Proxies
  if (enrichment.hiringSignal === true) confidence += 10;

  return Math.min(100, Math.max(0, confidence));
}

export function computeEvidenceTier(confidence: number): EvidenceTier {
  if (confidence >= 70) return 'verified';
  if (confidence >= 50) return 'supported';
  if (confidence > 0) return 'thin';
  return 'unknown';
}

/**
 * Computes deterministic Sales Priority (P1-P4, REJECT) based on opportunity score,
 * evidence confidence, and business eligibility.
 */
export function calculateSalesPriority(
  score: number,
  confidence: number,
  isDisqualified: boolean = false,
  minViableScore: number = Number(process.env.REJECT_BELOW_SCORE ?? 45)
): SalesPriority {
  if (isDisqualified || score < minViableScore) return 'REJECT';
  if (score >= 75 && confidence >= 60) return 'P1';
  if (score >= 60 && confidence >= 50) return 'P2';
  if (score >= 45 || (score >= 75 && confidence < 60)) return 'P3';
  return 'P4';
}
