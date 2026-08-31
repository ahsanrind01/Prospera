import { RawLeadData } from '../../src/types';
import { logger } from '../../lib/core/logger';
import { getFinderThresholds } from './lib/finderConfig';
import { CandidatePrequalification } from './types';
import { DISCOVERY_HARD_REJECT_MARKERS, CENTRAL_PROCUREMENT_MARKERS } from './eligibility';
import { matchesMarker } from './category';

/**
 * Prequalification scoring executed AFTER cheap identity, geography, and category validation.
 */
export function prequalifyCandidate(lead: RawLeadData, minimumScore: number = getFinderThresholds().minPrequalificationScore): CandidatePrequalification {
  const name = (lead.name || '').toLowerCase();
  const reasons: string[] = [];
  const hasPhone = Boolean(lead.phone && lead.phone.replace(/[^0-9+]/g, '').length >= 7);
  const hasWebsite = Boolean(lead.website && lead.website.trim());
  const hasSocial = Boolean(lead.socialDiscovery?.instagramHandle || lead.socialProfile);
  const reviewCount = lead.userRatingsTotal || 0;
  const rating = lead.rating || 0;

  const hardMarker = DISCOVERY_HARD_REJECT_MARKERS.find((marker) => matchesMarker(name, marker));
  if (hardMarker) {
    return { accepted: false, score: 0, reasons: [`Discovery hard reject: ${hardMarker}`] };
  }
  if (lead.businessStatus === 'CLOSED_PERMANENTLY' || lead.businessStatus === 'CLOSED_TEMPORARILY') {
    return { accepted: false, score: 0, reasons: [`Business status is ${lead.businessStatus}`] };
  }

  const procurementMarker = CENTRAL_PROCUREMENT_MARKERS.find((marker) => matchesMarker(name, marker));
  if (procurementMarker) {
    reasons.push(`Central-procurement review required: ${procurementMarker}`);
  }

  if (!hasPhone && !hasWebsite && !hasSocial && reviewCount === 0 && rating <= 0) {
    return { accepted: false, score: 0, reasons: ['No contact, website, reputation, activity, or social evidence'] };
  }

  let score = 0;
  if (lead.businessStatus === 'OPERATIONAL') {
    score += 20;
    reasons.push('Operational business status');
  } else {
    score += 8;
    reasons.push('Business status not explicitly confirmed');
  }
  if (hasPhone) {
    score += 20;
    reasons.push('Usable phone number');
  }
  if (hasWebsite) {
    score += 12;
    reasons.push('Official website available for audit');
  }
  if (reviewCount >= 100) {
    score += 20;
    reasons.push('Established reputation with 100+ reviews');
  } else if (reviewCount >= 25) {
    score += 15;
    reasons.push('Meaningful reputation with 25+ reviews');
  } else if (reviewCount >= 5 || rating >= 4) {
    score += 8;
    reasons.push('Some reputation/activity evidence');
  }
  if (rating >= 4.2) score += 5;
  if (hasSocial) {
    score += 8;
    reasons.push('Social presence available for verification');
  }
  if (lead.address && lead.address.trim().length > 8) score += 5;
  if (lead.priceLevel) score += 3;

  // Organic search results often lack a directory-supplied OPERATIONAL flag,
  // but an official website plus a grounded address is enough to justify the
  // normal enrichment identity/category checks. Do not discard these leads at
  // discovery; the downstream evidence gates still decide whether they are
  // safe and relevant.
  const webEvidenceCandidate = lead.discoverySource === 'web_search' &&
    hasWebsite &&
    Boolean(lead.address && lead.address.trim().length > 8) &&
    lead.commercialEligibility !== 'excluded';
  const effectiveMinimum = webEvidenceCandidate ? Math.min(minimumScore, 25) : minimumScore;
  const accepted = score >= effectiveMinimum;
  if (!accepted) reasons.push(`Prequalification score ${score} is below minimum ${effectiveMinimum}`);
  return { accepted, score, reasons };
}

export function annotatePrequalification(lead: RawLeadData): RawLeadData | null {
  const result = prequalifyCandidate(lead);
  if (!result.accepted) {
    logger.info({ name: lead.name, score: result.score, reasons: result.reasons }, '[Finder] Discarded low-potential discovery candidate before pipeline');
    return null;
  }
  return {
    ...lead,
    prequalificationScore: result.score,
    prequalificationReasons: result.reasons,
    prequalificationStatus: 'accepted',
  };
}

/**
 * Calculates a balanced candidate ranking score avoiding single review-volume dominance.
 */
export function calculateCandidateRank(lead: RawLeadData): number {
  const geoWeight = lead.geographyStatus === 'verified' ? 25 : lead.geographyStatus === 'probable' ? 18 : 8;
  const catWeight = Math.round((lead.categoryConfidence ?? 0.5) * 35);
  const phoneBonus = lead.phone ? 15 : 0;
  const websiteBonus = lead.website ? 10 : 0;
  const operationalBonus = lead.businessStatus === 'OPERATIONAL' ? 5 : 0;
  const rawReviews = lead.userRatingsTotal || 0;
  const cappedReputation = Math.min(15, Math.round(Math.log10(Math.max(1, rawReviews)) * 7.5));
  return geoWeight + catWeight + phoneBonus + websiteBonus + operationalBonus + cappedReputation;
}
