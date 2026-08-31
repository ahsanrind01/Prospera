import { EligibilityAssessment, EligibilityDecision, EligibilityEvidenceRef, OperatingStatus, RawLeadData } from '../../src/types';
import { isOwnedBusinessWebsite } from '../enrichment/lib/websiteUrl';
import { EligibilityEvidenceContext } from './types';

export const DISCOVERY_HARD_REJECT_MARKERS = [
  'directory',
  'association',
  'chamber of commerce',
  'government office',
  'ministry',
  'municipality',
  'public authority',
  'school board',
  'department of',
];

export const CENTRAL_PROCUREMENT_MARKERS = [
  'headquarters',
  'head office',
  'regional office',
  'corporate office',
  'corporate center',
  'corporate centre',
  'franchise',
  'holding company',
  'international group',
  'national chain',
  'corporate group',
  'hospital system',
  'health network',
  'bank branch',
  'telecom',
  'airlines',
  'corporation',
  'holding',
  'chain',
];

export const PUBLIC_ENTITY_MARKERS = ['government', 'govt', 'municipal', 'federal', 'ministry', 'public authority', 'court', 'courthouse', 'police', 'fire department', 'public library', 'county office', 'transit authority', 'embassy', 'consulate', 'public hospital'];
export const NONPROFIT_MARKERS = ['nonprofit', 'non-profit', 'charity', 'ngo', '501c3', 'community foundation', 'religious organization'];
export const DIRECTORY_MARKERS = ['directory', 'business listings', 'listing service', 'aggregator', 'marketplace', 'yellow pages', 'yelp', 'tripadvisor', 'thumbtack', 'houzz', 'angi list', 'chamber of commerce', 'association', 'society', 'business portal', 'city guide', 'top 10'];
export const PRIVATE_EDUCATION_MARKERS = ['private school', 'private academy', 'academy', 'montessori', 'grammar school', 'international school', 'preschool', 'kindergarten', 'daycare', 'tuition', 'coaching center', 'tutorial center'];
export const NON_COMMERCIAL_CATEGORY_MARKERS = ['administrative', 'political', 'government', 'public_service', 'public authority', 'military', 'religion'];
export const CENTRAL_PROCUREMENT_ENTITY_MARKERS = CENTRAL_PROCUREMENT_MARKERS;

export function assessCommercialEligibility(
  name = '', address = '', category = '', types: string[] = [], website: string | null = null,
  context: EligibilityEvidenceContext = {}
): EligibilityAssessment {
  const identityText = `${name} ${category} ${types.join(' ')}`.toLowerCase();
  const fullText = `${name} ${address} ${category} ${types.join(' ')} ${website || ''}`.toLowerCase();
  const now = new Date().toISOString();

  // Determine operating status from context
  let operatingStatus: OperatingStatus = 'unknown';
  if (context.businessStatus === 'OPERATIONAL') operatingStatus = 'operational';
  else if (context.businessStatus === 'CLOSED_TEMPORARILY') operatingStatus = 'temporarily_closed';
  else if (context.businessStatus === 'CLOSED_PERMANENTLY') operatingStatus = 'permanently_closed';

  const baseReturn = (partial: Partial<EligibilityAssessment>): EligibilityAssessment => {
    const commercialEligibility = partial.commercialEligibility || 'needs_review';
    const decision: EligibilityDecision = partial.decision || (
      commercialEligibility === 'eligible'
        ? (operatingStatus === 'temporarily_closed' ? 'wait' : 'pursue')
        : commercialEligibility === 'excluded'
        ? 'suppress'
        : (operatingStatus === 'temporarily_closed' ? 'wait' : 'review')
    );

    const legacyReasons = partial.reasons || [];
    const legacyEvidence = partial.evidence || [name, category, website || address].filter(Boolean);

    const structuredEvidence: EligibilityEvidenceRef[] = partial.structuredEvidence || legacyEvidence.map((ev, idx) => ({
      id: `elig_ev_${idx + 1}`,
      claim: legacyReasons[0] || 'Eligibility evidence observed',
      claimType: 'observed_fact',
      sourceKind: 'directory',
      sourceField: website && ev === website ? 'website' : ev === name ? 'name' : ev === category ? 'category' : 'address',
      sourceUrl: website || undefined,
      observedAt: now,
      confidence: partial.confidence && partial.confidence >= 80 ? 'high' : partial.confidence && partial.confidence >= 50 ? 'medium' : 'low',
    }));

    return {
      entityType: partial.entityType || 'unknown',
      commercialEligibility,
      confidence: partial.confidence ?? 50,
      reasons: legacyReasons,
      evidence: legacyEvidence,
      operatingStatus: partial.operatingStatus || operatingStatus,
      procurementModel: partial.procurementModel || 'unknown',
      decision,
      reasonCodes: partial.reasonCodes || [],
      structuredEvidence,
      missingEvidence: partial.missingEvidence || [],
      conflicts: partial.conflicts || [],
      assessedAt: now,
      policyVersion: '2026.08',
      confidenceSemantics: 'uncalibrated_evidence_score',
    };
  };

  // 1. Education-specific handling (Distinguish Private vs Public vs Ambiguous)
  const hasEducationKeyword = /school|academy|education|university|college|institute|tuition|tutor|preschool|kindergarten|daycare|learning center|training/.test(identityText);
  if (hasEducationKeyword) {
    const explicitPublicEdu = /public school|public university|state school|state university|school district|board of education|department of education|community college|municipal school/.test(identityText) || /\.(edu)(\.[a-z]{2,})?(\/|$)/i.test(website || '');
    const explicitPrivateEdu = /private school|private academy|tutoring|tuition|preschool|kindergarten|daycare|driving school|dance academy|music academy|martial arts|flight school|montessori|grammar school|commercial academy/.test(identityText);

    if (explicitPublicEdu) {
      return baseReturn({
        entityType: 'public_institution',
        commercialEligibility: 'excluded',
        confidence: 95,
        reasons: ['Explicit public-sector education institution'],
        evidence: [name, category, website || address].filter(Boolean),
        reasonCodes: ['PUBLIC_EDUCATION_EXCLUDED'],
      });
    }

    if (explicitPrivateEdu) {
      return baseReturn({
        entityType: 'private_education',
        commercialEligibility: 'eligible',
        confidence: 85,
        procurementModel: 'local_owner',
        reasons: ['Explicit commercial/private education entity'],
        evidence: [name, category, website || address].filter(Boolean),
        reasonCodes: ['PRIVATE_EDUCATION_ELIGIBLE'],
      });
    }

    // Ambiguous education (e.g. "Austin Academy" without explicit private/public markers)
    return baseReturn({
      entityType: 'unknown',
      commercialEligibility: 'needs_review',
      confidence: 55,
      reasons: ['Education entity lacks explicit private/commercial or public corroboration'],
      evidence: [name, category, website || 'No website'].filter(Boolean),
      reasonCodes: ['AMBIGUOUS_EDUCATION_ENTITY'],
      missingEvidence: ['Need proof whether institution is private or public'],
    });
  }

  // 2. Explicit government, public authority, or gov domain
  const publicMarker = PUBLIC_ENTITY_MARKERS.find((marker) => identityText.includes(marker));
  const isGovDomain = /\.(gov|gob|govt|mil)(\.[a-z]{2,})?(\/|$)/i.test(website || '');
  if (publicMarker || isGovDomain) {
    return baseReturn({
      entityType: 'government_entity',
      commercialEligibility: 'excluded',
      confidence: 98,
      reasons: [`Explicit public-sector marker: ${publicMarker || 'government domain'}`],
      evidence: [name, website || address].filter(Boolean),
      reasonCodes: ['EXPLICIT_PUBLIC_SECTOR'],
    });
  }

  // 3. Non-commercial category conflict from provider types
  const categoryConflict = types.find((type) => NON_COMMERCIAL_CATEGORY_MARKERS.some((marker) => type.toLowerCase().includes(marker)));
  if (categoryConflict) {
    return baseReturn({
      entityType: 'public_institution',
      commercialEligibility: 'excluded',
      confidence: 92,
      reasons: [`Non-commercial directory category: ${categoryConflict}`],
      evidence: [categoryConflict],
      reasonCodes: ['NON_COMMERCIAL_CATEGORY'],
    });
  }

  // 4. Directory or aggregator entity itself (not just discovered via directory)
  const directoryMarker = DIRECTORY_MARKERS.find((marker) => identityText.includes(marker));
  if (directoryMarker) {
    return baseReturn({
      entityType: 'directory',
      commercialEligibility: 'excluded',
      confidence: 96,
      reasons: [`Directory or aggregator marker: ${directoryMarker}`],
      evidence: [name, category, website || address].filter(Boolean),
      reasonCodes: ['DIRECTORY_AGGREGATOR_ENTITY'],
    });
  }

  // 5. Nonprofit / charity markers
  const nonprofitMarker = NONPROFIT_MARKERS.find((marker) => identityText.includes(marker));
  if (nonprofitMarker) {
    const nonprofitPolicy = String(process.env.ELIGIBILITY_NONPROFIT_POLICY || 'review').toLowerCase();
    if (nonprofitPolicy === 'allow') {
      return baseReturn({
        entityType: 'nonprofit',
        commercialEligibility: 'eligible',
        confidence: 70,
        reasons: [`Explicit nonprofit marker retained by outreach policy: ${nonprofitMarker}`],
        evidence: [name, address].filter(Boolean),
        reasonCodes: ['NONPROFIT_ALLOWED_BY_POLICY'],
      });
    }
    if (nonprofitPolicy === 'exclude') {
      return baseReturn({
        entityType: 'nonprofit',
        commercialEligibility: 'excluded',
        confidence: 90,
        reasons: [`Explicit nonprofit marker: ${nonprofitMarker}`],
        evidence: [name, address].filter(Boolean),
        reasonCodes: ['NONPROFIT_EXCLUDED_BY_POLICY'],
      });
    }
    return baseReturn({
      entityType: 'nonprofit',
      commercialEligibility: 'needs_review',
      confidence: 60,
      reasons: [`Nonprofit marker requires policy review: ${nonprofitMarker}`],
      evidence: [name, address].filter(Boolean),
      reasonCodes: ['NONPROFIT_NEEDS_REVIEW'],
      missingEvidence: ['Need confirmation whether nonprofit is in scope for current outreach campaign'],
    });
  }

  // 6. Central procurement or franchise signals (Commercial Business with Franchise/Centralized Procurement)
  const procurementMarker = CENTRAL_PROCUREMENT_ENTITY_MARKERS.find((marker) => identityText.includes(marker));
  if (procurementMarker) {
    return baseReturn({
      entityType: 'commercial_business',
      commercialEligibility: 'needs_review',
      procurementModel: /franchise/.test(procurementMarker) ? 'franchise' : 'centralized',
      confidence: 82,
      reasons: [`Commercial business with central procurement or franchise signal: ${procurementMarker}`],
      evidence: [name, category, website || address].filter(Boolean),
      reasonCodes: ['CENTRAL_PROCUREMENT_SIGNAL'],
      missingEvidence: ['Need local versus centralized procurement evidence'],
    });
  }

  // 7. Positive commercial evidence evaluation (Minimum 2 positive signals)
  const positiveSignals: string[] = [];
  if (context.phone && context.phone.replace(/\D/g, '').length >= 7) positiveSignals.push('Reachable business telephone');
  if (website && isOwnedBusinessWebsite(website)) positiveSignals.push('Owned business website');
  if (category.trim() && !/^(business|local business|company|service|commercial)$/i.test(category.trim())) positiveSignals.push(`Specific business category: ${category.trim()}`);
  if (address.trim().length > 8) positiveSignals.push('Valid physical business address');
  if (operatingStatus === 'operational') positiveSignals.push('Operational business status');
  if (Number(context.userRatingsTotal || 0) >= 5 || Number(context.rating || 0) >= 4) positiveSignals.push('Customer review proof');

  if (positiveSignals.length < 2) {
    return baseReturn({
      entityType: 'unknown',
      commercialEligibility: 'needs_review',
      confidence: 45,
      procurementModel: 'unknown',
      reasons: ['Insufficient positive commercial signals (minimum 2 required) to confirm an independent commercial prospect'],
      evidence: [name, category, address, website || 'No owned website'].filter(Boolean),
      reasonCodes: ['INSUFFICIENT_POSITIVE_SIGNALS'],
      missingEvidence: ['Need minimum 2 positive commercial signals (phone, owned website, operational status, or review proof)'],
    });
  }

  return baseReturn({
    entityType: 'commercial_business',
    commercialEligibility: 'eligible',
    procurementModel: 'local_owner',
    confidence: Math.min(95, 60 + positiveSignals.length * 5),
    reasons: [`Confirmed by ${positiveSignals.length} positive commercial signals: ${positiveSignals.join(', ')}`],
    evidence: [name, category, address, website || 'No owned website'].filter(Boolean),
    reasonCodes: ['INDEPENDENT_COMMERCIAL_BUSINESS'],
  });
}

export function annotateLeadEligibility(lead: RawLeadData): RawLeadData {
  const assessment = assessCommercialEligibility(lead.name, lead.address, lead.category, lead.types || [], lead.website, {
    phone: lead.phone,
    businessStatus: lead.businessStatus,
    userRatingsTotal: lead.userRatingsTotal,
    rating: lead.rating,
    estimatedPopularity: lead.estimatedPopularity,
  });
  return {
    ...lead,
    entityType: assessment.entityType,
    commercialEligibility: assessment.commercialEligibility,
    eligibilityConfidence: assessment.confidence,
    eligibilityReasons: assessment.reasons,
    eligibilityEvidence: assessment.evidence,
  };
}
