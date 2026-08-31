import assert from 'node:assert/strict';
import { classifyLeadDisposition, getContactabilityGrade } from '../agents/scoring/lib/leadDisposition';
import { evaluateGates } from '../lib/signals/moneyPainGates';
import { PRIMARY_PRODUCT, getModeDefinition } from '../lib/leadEngine/leadGenModes';
import { RawLeadData } from '../src/types';

function baseLead(overrides: Partial<RawLeadData> = {}): RawLeadData {
  return {
    name: 'Example Business',
    category: 'wedding venue',
    address: '1 Main Street, Austin, TX',
    city: 'Austin',
    country: 'United States',
    phone: '+15125550123',
    website: 'https://example.com',
    placeId: 'place_spec_1',
    businessStatus: 'OPERATIONAL',
    commercialEligibility: 'eligible',
    entityType: 'commercial_business',
    contactVerification: {
      phone: 'present_unverified', email: 'missing', whatsapp: 'missing', hasUsablePath: true,
      hasActuallyVerifiedPath: false, reason: 'fixture', phoneValid: null,
    },
    ...overrides,
  } as RawLeadData;
}

export async function testSpecCompliance(): Promise<void> {
  const route = classifyLeadDisposition({
    raw: baseLead(),
    harvest: {
      mode: 'website',
      signals: [
        { kind: 'money', type: 'aggregator_listing', strength: 'strong', weight: 40, detail: 'Aggregator listing observed', source: 'places_api', observedAt: new Date().toISOString(), corroborated: true },
        { kind: 'pain', type: 'unanswered_negative_reviews', strength: 'strong', weight: 40, detail: 'Review says no callback', source: 'places_api', observedAt: new Date().toISOString(), corroborated: true },
      ],
      moneyScore: 40,
      painScore: 40,
      stagesCompleted: ['stage0_local'],
      skipped: [],
      harvestedAt: new Date().toISOString(),
    },
  });
  assert.equal(route.disposition, 'hot');
  assert.equal(route.contactabilityGrade, 'C2');
  assert.equal(getContactabilityGrade([]), 'C0');

  const incomplete = classifyLeadDisposition({ raw: baseLead({ phone: '', website: '' }) });
  assert.notEqual(incomplete.disposition, 'reject', 'Missing evidence must not be a hard rejection');

  const closed = evaluateGates({
    mode: 'website',
    signals: [],
    harvest: { mode: 'website', signals: [], moneyScore: 0, painScore: 0, stagesCompleted: [], skipped: [], harvestedAt: new Date().toISOString() },
    enrichment: {} as any,
    raw: baseLead({ businessStatus: 'CLOSED_PERMANENTLY' }),
    estimatedDealValue: 0,
    placeBusinessStatus: 'CLOSED',
  });
  assert.equal(closed.gateResults[0]?.passed, false);
  assert.equal(getModeDefinition('website').monthlyFeeTarget, 700);
  assert.equal(getModeDefinition('reviews').primaryOfferFamily, PRIMARY_PRODUCT);
}
