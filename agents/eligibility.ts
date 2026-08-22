import { Type } from '@google/genai';
import { safePromptData } from '../lib/untrustedContent';
import { LLMClient } from '../lib/llmClient';
import {
  CommercialEligibility,
  EligibilityAssessment,
  EntityType,
  RawLeadData,
  EligibilityDecision,
  OperatingStatus,
  ProcurementModel,
  EligibilityEvidenceRef,
} from '../src/types';
import { assessCommercialEligibility } from './finder';
import { canPursueLead } from '../lib/eligibilityPolicy';

export { canPursueLead } from '../lib/eligibilityPolicy';

const VALID_ENTITY_TYPES: EntityType[] = [
  'commercial_business',
  'private_education',
  'government_entity',
  'public_institution',
  'nonprofit',
  'directory',
  'unknown',
];

const VALID_ELIGIBILITY: CommercialEligibility[] = ['eligible', 'excluded', 'needs_review'];

function finalizeEligibility(assessment: EligibilityAssessment, lead: RawLeadData): EligibilityAssessment {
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
    // The shared workflow policy is authoritative. A model/deterministic
    // assessment must not mark a centralized, closed, or under-evidenced lead
    // as pursue merely by returning decision: 'pursue'.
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

/**
 * Resolves ambiguous directory entities only.
 * High-confidence deterministic results remain authoritative.
 * LLM pass handles ambiguous/needs_review cases without silently overriding deterministic findings.
 */
async function runEligibilityAgentInternal(lead: RawLeadData): Promise<EligibilityAssessment> {
  const status = String(lead.businessStatus || '').toUpperCase();
  const statusObservation = (lead.sourceObservations || []).find((observation) => Boolean(observation.observedAt));
  const statusObservedAt = statusObservation?.observedAt ? Date.parse(statusObservation.observedAt) : NaN;
  const statusFresh =
    Number.isFinite(statusObservedAt) &&
    statusObservedAt <= Date.now() &&
    Date.now() - statusObservedAt <= 30 * 24 * 60 * 60 * 1000;

  const existingEvidence = lead.eligibilityEvidence || [];
  const existingConfidence = Number(lead.eligibilityConfidence || 0);

  // 1. Authoritative Deterministic Pass Check
  if (
    !status.startsWith('CLOSED') &&
    lead.commercialEligibility &&
    lead.entityType &&
    lead.entityType !== 'unknown' &&
    existingConfidence >= 70 &&
    existingEvidence.length > 0
  ) {
    return {
      entityType: lead.entityType,
      commercialEligibility: lead.commercialEligibility,
      confidence: Math.min(100, existingConfidence),
      reasons: (lead.eligibilityReasons || ['Existing deterministic eligibility assessment']).slice(0, 6),
      evidence: existingEvidence.slice(0, 6),
      structuredEvidence: lead.eligibilityStructuredEvidence,
      decision: lead.eligibilityDecision,
      operatingStatus: lead.operatingStatus,
      procurementModel: lead.procurementModel,
      reasonCodes: lead.eligibilityReasonCodes,
    };
  }

  const deterministic = assessCommercialEligibility(
    lead.name,
    lead.address,
    lead.category,
    lead.types || [],
    lead.website,
    {
      phone: lead.phone,
      businessStatus: lead.businessStatus,
      userRatingsTotal: lead.userRatingsTotal,
      rating: lead.rating,
      estimatedPopularity: lead.estimatedPopularity,
    }
  );

  // If deterministic assessment is strong (not unknown, confidence >= 70, non-empty evidence, no closure),
  // it is authoritative — DO NOT invoke LLM.
  if (
    !status.startsWith('CLOSED') &&
    deterministic.entityType !== 'unknown' &&
    deterministic.commercialEligibility !== 'needs_review' &&
    deterministic.confidence >= 70 &&
    deterministic.evidence.length > 0
  ) {
    return deterministic;
  }

  // 2. Closure rules
  if (status === 'CLOSED_TEMPORARILY' || status === 'CLOSED') {
    return {
      entityType: lead.entityType || (deterministic.entityType !== 'unknown' ? deterministic.entityType : 'unknown'),
      commercialEligibility: 'needs_review',
      confidence: 75,
      operatingStatus: 'temporarily_closed',
      decision: 'wait',
      reasons: ['Business is temporarily or ambiguously closed; entity type is preserved and reopening should be rechecked'],
      evidence: [`businessStatus=${status}`],
      reasonCodes: ['TEMPORARILY_CLOSED'],
      missingEvidence: ['Need confirmation of business reopening date'],
    };
  }
  if (status === 'CLOSED_PERMANENTLY' && statusFresh) {
    return {
      entityType: lead.entityType || (deterministic.entityType !== 'unknown' ? deterministic.entityType : 'unknown'),
      commercialEligibility: 'excluded',
      confidence: 85,
      operatingStatus: 'permanently_closed',
      decision: 'suppress',
      reasons: ['Business is marked permanently closed; standard outreach is suppressed pending current corroboration'],
      evidence: [`businessStatus=${status}`],
      reasonCodes: ['PERMANENTLY_CLOSED_CORROBORATED'],
    };
  }
  if (status === 'CLOSED_PERMANENTLY' && !statusFresh) {
    return {
      entityType: lead.entityType || (deterministic.entityType !== 'unknown' ? deterministic.entityType : 'unknown'),
      commercialEligibility: 'needs_review',
      confidence: 55,
      operatingStatus: 'permanently_closed',
      decision: 'review',
      reasons: ['Permanent-closure status lacks a fresh provider observation; current operation must be rechecked'],
      evidence: [`businessStatus=${status}`, statusObservation?.sourceUrl || 'No status source URL recorded'],
      reasonCodes: ['PERMANENTLY_CLOSED_STALE'],
      missingEvidence: ['Need current operating-status confirmation'],
    };
  }

  // 3. Ambiguous Case — LLM Classification Pass
  const nonprofitPolicy = String(process.env.ELIGIBILITY_NONPROFIT_POLICY || 'review').toLowerCase();
  const sourceKind = lead.discoverySource || (lead.discoverySources || [])[0] || 'unknown';
  const inputCorpus = [
    lead.name,
    lead.category,
    lead.address,
    lead.phone,
    lead.website,
    ...(lead.types || []),
    sourceKind,
    lead.businessStatus,
  ]
    .filter(Boolean)
    .join(' ')
    .toLowerCase();

  const evidenceIsSupported = (item: string): boolean => {
    const text = String(item || '').trim().toLowerCase();
    if (!text) return false;
    if (status && text.includes(`businessstatus=${status.toLowerCase()}`)) return true;
    const tokens = text.match(/[a-z0-9]{4,}/g) || [];
    return tokens.filter((token) => inputCorpus.includes(token)).length >= Math.min(2, Math.max(1, tokens.length));
  };

  const prompt = `
You are Prospera's COMMERCIAL ELIGIBILITY agent.
Decide whether this directory candidate is an appropriate independent commercial sales prospect.

Rules:
- Explicit government, public-sector, ministry, department, school board, public school,
  public university, municipal entity, directory, or aggregator = excluded when the candidate itself is that entity.
- Nonprofit/charity treatment follows the supplied policy: allow may remain eligible, exclude is excluded,
  and review remains needs_review. Discovery through a directory is source provenance, not directory entity type.
- A clearly private/commercial school, academy, tutoring center, preschool, or local business = eligible.
- If the evidence cannot distinguish private commercial operation from a public/nonprofit institution = needs_review.
- Do not infer ownership, revenue, staff, or decision-maker identity.
- Use only the supplied evidence. Return JSON only.

Candidate:
- Name: ${safePromptData('business_name', lead.name)}
- Category: ${safePromptData('category', lead.category || 'unknown')}
- Address: ${safePromptData('address', lead.address || 'unknown')}
- Phone: ${safePromptData('phone', lead.phone || 'none')}
- Website: ${safePromptData('website', lead.website || 'none')}
- Directory/provider type labels: ${safePromptData('provider_types', (lead.types || []).join(', ') || 'none')}
- Source kind (discovery provenance only, not entity type): ${safePromptData('source_kind', sourceKind)}
- Existing deterministic assessment: ${safePromptData('deterministic_assessment', JSON.stringify(deterministic))}
- Nonprofit policy: ${safePromptData('nonprofit_policy', nonprofitPolicy)}
`;

  const schema = {
    type: Type.OBJECT,
    properties: {
      entityType: { type: Type.STRING, enum: VALID_ENTITY_TYPES },
      commercialEligibility: { type: Type.STRING, enum: VALID_ELIGIBILITY },
      confidence: { type: Type.INTEGER, description: '0-100 confidence in the classification' },
      reasons: { type: Type.ARRAY, items: { type: Type.STRING } },
      evidence: { type: Type.ARRAY, items: { type: Type.STRING } },
    },
    required: ['entityType', 'commercialEligibility', 'confidence', 'reasons', 'evidence'],
  };

  let result: Partial<EligibilityAssessment> = {};
  try {
    result = await LLMClient.generate<Partial<EligibilityAssessment>>('eligibility', prompt, schema, {
      temperature: 0,
      systemInstruction:
        'Classify commercial eligibility conservatively. Never turn missing evidence into a positive fact. Return strictly valid JSON.',
    });
  } catch {
    return {
      entityType: deterministic.entityType !== 'unknown' ? deterministic.entityType : 'unknown',
      commercialEligibility: 'needs_review',
      confidence: 0,
      decision: 'review',
      reasons: ['Eligibility provider failed; manual review is required', ...deterministic.reasons],
      evidence: deterministic.evidence,
      missingEvidence: ['Need manual eligibility verification due to LLM provider failure'],
    };
  }

  const entityType = VALID_ENTITY_TYPES.includes(result.entityType as EntityType)
    ? (result.entityType as EntityType)
    : 'unknown';
  const commercialEligibility = VALID_ELIGIBILITY.includes(result.commercialEligibility as CommercialEligibility)
    ? (result.commercialEligibility as CommercialEligibility)
    : 'needs_review';
  const confidence = Math.max(0, Math.min(100, Math.round(Number(result.confidence) || 0)));
  const reasons = Array.isArray(result.reasons)
    ? result.reasons.map(String).slice(0, 5)
    : ['Eligibility evidence was inconclusive'];
  const evidence = Array.isArray(result.evidence)
    ? result.evidence.map(String).filter(evidenceIsSupported).slice(0, 5)
    : [];

  // 4. Explicit Conflict Handling (Deterministic vs LLM Disagreement)
  const conflicts: string[] = [];
  if (
    deterministic.entityType !== 'unknown' &&
    entityType !== 'unknown' &&
    deterministic.entityType !== entityType
  ) {
    conflicts.push(
      `Deterministic pass assessed entityType="${deterministic.entityType}", but LLM assessed "${entityType}"`
    );
  }
  if (
    deterministic.commercialEligibility !== 'needs_review' &&
    commercialEligibility !== 'needs_review' &&
    deterministic.commercialEligibility !== commercialEligibility
  ) {
    conflicts.push(
      `Deterministic pass assessed commercialEligibility="${deterministic.commercialEligibility}", but LLM assessed "${commercialEligibility}"`
    );
  }

  if (conflicts.length > 0) {
    return {
      entityType: 'unknown',
      commercialEligibility: 'needs_review',
      confidence: Math.min(deterministic.confidence, confidence, 50),
      decision: 'review',
      reasons: [
        'Deterministic assessment and LLM assessment disagreed; routed to manual review to prevent silent override',
        ...conflicts,
        ...reasons,
      ].slice(0, 6),
      evidence: Array.from(new Set([...deterministic.evidence, ...evidence])).slice(0, 6),
      conflicts,
      missingEvidence: ['Need manual resolution of conflict between deterministic rules and model assessment'],
    };
  }

  // 5. Nonprofit policy override
  if (entityType === 'nonprofit' && nonprofitPolicy === 'allow' && commercialEligibility === 'excluded') {
    return {
      entityType,
      commercialEligibility: 'eligible',
      confidence: Math.min(confidence, 70),
      decision: 'pursue',
      reasons: [...reasons, 'Nonprofit retained as eligible by configured outreach policy'].slice(0, 6),
      evidence,
      reasonCodes: ['NONPROFIT_ALLOWED_BY_POLICY'],
    };
  }

  // 6. Downgrade invalid positive or negative claims lacking evidence
  if (commercialEligibility === 'eligible' && (entityType === 'unknown' || confidence < 70 || evidence.length === 0)) {
    return {
      entityType: 'unknown',
      commercialEligibility: 'needs_review',
      confidence,
      decision: 'review',
      reasons: [...reasons, 'Eligible classification downgraded because entity, confidence, or evidence was insufficient'].slice(0, 6),
      evidence,
      missingEvidence: ['Need proof of independent commercial identity and minimum corroborated evidence'],
    };
  }

  if (commercialEligibility === 'excluded' && evidence.length === 0) {
    return {
      entityType: 'unknown',
      commercialEligibility: 'needs_review',
      confidence: Math.min(confidence, 50),
      decision: 'review',
      reasons: [...reasons, 'Exclusion downgraded because no supplied input evidence supported the disqualifying claim'].slice(0, 6),
      evidence: [],
      missingEvidence: ['Need corroborated evidence for exclusion'],
    };
  }

  return {
    entityType,
    commercialEligibility,
    confidence,
    reasons,
    evidence,
    decision: commercialEligibility === 'eligible' ? 'pursue' : commercialEligibility === 'excluded' ? 'suppress' : 'review',
  };
}

export async function runEligibilityAgent(lead: RawLeadData): Promise<EligibilityAssessment> {
  return finalizeEligibility(await runEligibilityAgentInternal(lead), lead);
}
