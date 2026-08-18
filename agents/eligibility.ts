import { Type } from '@google/genai';
import { LLMClient } from '../lib/llmClient';
import { CommercialEligibility, EligibilityAssessment, EntityType, RawLeadData } from '../src/types';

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

/**
 * Resolves ambiguous directory entities only. This is intentionally a small
 * classification pass; it is not allowed to invent ownership, revenue, or
 * decision-maker facts.
 */
export async function runEligibilityAgent(lead: RawLeadData): Promise<EligibilityAssessment> {
  const prompt = `
You are Prospera's COMMERCIAL ELIGIBILITY agent.
Decide whether this directory candidate is an appropriate independent commercial sales prospect.

Rules:
- Explicit government, public-sector, ministry, department, school board, public school,
  public university, municipal entity, nonprofit, charity, directory, or aggregator = excluded.
- A clearly private/commercial school, academy, tutoring center, preschool, or local business = eligible.
- If the evidence cannot distinguish private commercial operation from a public/nonprofit institution = needs_review.
- Do not infer ownership, revenue, staff, or decision-maker identity.
- Use only the supplied evidence. Return JSON only.

Candidate:
- Name: ${lead.name}
- Category: ${lead.category || 'unknown'}
- Address: ${lead.address || 'unknown'}
- Phone: ${lead.phone || 'none'}
- Website: ${lead.website || 'none'}
- Directory types: ${(lead.types || []).join(', ') || 'none'}
- Source: ${lead.socialDiscovery?.discoverySource || 'directory'}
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

  const result = await LLMClient.generate<Partial<EligibilityAssessment>>('eligibility', prompt, schema, {
    temperature: 0,
    systemInstruction:
      'Classify commercial eligibility conservatively. Never turn missing evidence into a positive fact. Return strictly valid JSON.',
  });

  const entityType = VALID_ENTITY_TYPES.includes(result.entityType as EntityType)
    ? (result.entityType as EntityType)
    : 'unknown';
  const commercialEligibility = VALID_ELIGIBILITY.includes(result.commercialEligibility as CommercialEligibility)
    ? (result.commercialEligibility as CommercialEligibility)
    : 'needs_review';
  const confidence = Math.max(0, Math.min(100, Math.round(Number(result.confidence) || 0)));

  return {
    entityType,
    commercialEligibility,
    confidence,
    reasons: Array.isArray(result.reasons) ? result.reasons.map(String).slice(0, 5) : ['Eligibility evidence was inconclusive'],
    evidence: Array.isArray(result.evidence) ? result.evidence.map(String).slice(0, 5) : [],
  };
}
