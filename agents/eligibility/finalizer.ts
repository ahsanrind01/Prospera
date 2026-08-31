import {
  EligibilityAssessment,
  RawLeadData,
  OperatingStatus,
  ProcurementModel,
  EligibilityEvidenceRef,
} from '../../src/types';
import { canPursueLead } from './lib/eligibilityPolicy';

export function finalizeEligibility(assessment: EligibilityAssessment, lead: RawLeadData): EligibilityAssessment {
  const now = new Date().toISOString();
  const operatingStatus: OperatingStatus =
    assessment.operatingStatus ||
    (lead.businessStatus === 'OPERATIONAL'
      ? 'operational'
      : lead.businessStatus === 'CLOSED_TEMPORARILY'
      ? 'temporarily_closed'
      : lead.businessStatus === 'CLOSED_PERMANENTLY'
      ? 'permanently_closed'
      : 'unknown');

  const pursuit = canPursueLead({
    ...lead,
    commercialEligibility: assessment.commercialEligibility,
    entityType: assessment.entityType,
    eligibilityConfidence: assessment.confidence,
    eligibilityEvidence: assessment.evidence,
    operatingStatus,
    procurementModel: assessment.procurementModel,
  });

  const sourceObservation = lead.sourceObservations?.find((item) => item.sourceUrl || item.provider);
  const sourceKind = lead.discoverySource?.includes('social')
    ? 'social'
    : lead.discoverySource?.includes('web')
    ? 'search'
    : lead.discoverySource
    ? 'directory'
    : 'unknown';

  const structuredEvidence: EligibilityEvidenceRef[] =
    assessment.structuredEvidence && assessment.structuredEvidence.length > 0
      ? assessment.structuredEvidence
      : assessment.evidence.map((item, index) => ({
          id: `eligibility-${lead.placeId || 'candidate'}-${index + 1}`,
          claim: item,
          claimType: 'observed_fact' as const,
          sourceKind: sourceKind as any,
          sourceUrl: sourceObservation?.sourceUrl || lead.googleMapsUrl || lead.website || null,
          sourceField: 'eligibility_input',
          observedAt: sourceObservation?.observedAt || now,
          provider: sourceObservation?.provider || null,
          confidence:
            assessment.confidence >= 80
              ? ('high' as const)
              : assessment.confidence >= 60
              ? ('medium' as const)
              : ('low' as const),
        }));

  const procurementModel: ProcurementModel =
    assessment.procurementModel ||
    (/franchise|chain|headquarters|holding|national brand/i.test(`${lead.name} ${lead.category}`)
      ? 'franchise'
      : /government|municipal|public|university|school board/i.test(`${lead.name} ${lead.category}`)
      ? 'formal_tender'
      : 'local_owner');

  const missingEvidence: string[] = [...(assessment.missingEvidence || [])];
  if (assessment.commercialEligibility === 'needs_review' && missingEvidence.length === 0) {
    if (assessment.entityType === 'unknown') {
      missingEvidence.push('Need confirmation of commercial entity type and business independence');
    }
    if (operatingStatus === 'unknown') {
      missingEvidence.push('Need current operating-status confirmation');
    }
    if (!lead.website) {
      missingEvidence.push('Need official website/domain ownership');
    }
    if (procurementModel === 'franchise' || procurementModel === 'centralized') {
      missingEvidence.push('Need local versus centralized procurement evidence');
    }
  }

  return {
    ...assessment,
    sourceKind,
    operatingStatus,
    procurementModel,
    decision: pursuit.decision,
    reasonCodes: assessment.reasonCodes || assessment.reasons.map((r) => r.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '')).slice(0, 8),
    structuredEvidence,
    missingEvidence,
    conflicts: assessment.conflicts || [],
    assessedAt: assessment.assessedAt || now,
    policyVersion: assessment.policyVersion || '2026.08',
    confidenceSemantics: 'uncalibrated_evidence_score',
    recheckAfter:
      operatingStatus === 'temporarily_closed'
        ? new Date(Date.now() + 30 * 86400000).toISOString()
        : null,
  };
}
