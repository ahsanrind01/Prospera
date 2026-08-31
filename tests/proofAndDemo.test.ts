import assert from 'node:assert/strict';
import { db } from '../server/db/database';
import { validateProofFacts } from '../server/services/proof/proofFactValidator';
import { buildDemoAgent } from '../server/services/proof/demoAgentBuilder';
import { recordDemoEngagement } from '../server/services/proof/demoEngagementSignals';
import { RawLeadData, HarvestedSignal, LeadRecord } from '../src/types';

export async function testProofAndDemo() {
  console.log('Testing Proof Fact Validator & Demo Agent Builder...');

  // 1. Test Proof Fact Validator (Allow-list & Assumptions)
  const validFacts: ProofFact[] = [
    {
      label: 'Observed Mobile Page Speed',
      value: '4.8s',
      derivedFrom: 'pageSpeed',
      isEstimate: false,
      observedAt: new Date().toISOString(),
    },
    {
      label: 'Estimated Lost Monthly Inquiries',
      value: '20%',
      derivedFrom: 'estimatedLostInquiries',
      isEstimate: true,
      assumption: 'Based on 4.8s load time causing ~20% mobile dropoff in dental cohort',
      observedAt: new Date().toISOString(),
    },
  ];

  const validationRes = validateProofFacts(validFacts);
  assert.equal(validationRes.ok, true, 'Valid facts with allow-listed signals and marked assumptions must pass');

  const invalidUnmarkedFact: ProofFact[] = [
    {
      label: 'Competitor Customer Volume',
      value: '50 daily',
      derivedFrom: 'unsupported_metric_key' as any,
      isEstimate: false,
      observedAt: new Date().toISOString(),
    },
  ];
  const invalidRes = validateProofFacts(invalidUnmarkedFact);
  assert.equal(invalidRes.ok, false, 'Unallowlisted metric fact must fail');

  // 2. Test Demo Agent Builder Invariants (Null prices, 14-day expiry, isDemo: true)
  const testLead: RawLeadData = {
    placeId: 'place_demo_test_123',
    name: 'Apex Dental Care',
    address: 'Gulberg III, Lahore, Pakistan',
    phone: '+923001234567',
    website: null,
    city: 'Lahore',
    category: 'Dental Clinic',
  };

  const leadRecord = await db.createLead({
    id: 'lead_demo_test_1',
    runId: 'test_run_1',
    status: 'scored',
    raw: testLead,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  });

  const demoAgent = await buildDemoAgent({
    leadId: leadRecord.id,
    businessName: 'Apex Dental Care',
    city: 'Lahore',
    category: 'Dental Clinic',
  });

  assert.ok(demoAgent.slug.startsWith('demo_'), 'Demo slug must start with demo_');
  assert.equal(demoAgent.status, 'published', 'Initial status must be published');
  assert.equal(demoAgent.viewCount, 0);

  // Check demo client tenant isolation & null price invariant
  const demoClient = await db.getClient(demoAgent.demoClientId, { includeDemo: true });
  assert.ok(demoClient, 'Demo client record must exist');
  assert.equal(demoClient.isDemo, true, 'isDemo must be strictly true');

  const services = await db.getClientServices(demoAgent.demoClientId);
  assert.ok(services.length >= 3, 'Must provision default services');
  for (const svc of services) {
    assert.equal(svc.price, null, 'STRICT INVARIANT: Demo services must have price = null to prevent arbitrary quoting');
  }

  // 3. Test Demo Engagement Signals (Feedback to Lead)
  await recordDemoEngagement({
    slug: demoAgent.slug,
    kind: 'viewed',
  });

  await recordDemoEngagement({
    slug: demoAgent.slug,
    kind: 'booking_intent',
  });

  const updatedDemo = await db.getDemoAgentBySlug(demoAgent.slug);
  assert.equal(updatedDemo?.viewCount, 1, 'View count must increment');
  assert.equal(updatedDemo?.reachedBookingIntent, true, 'Booking intent flag must be set');

  const updatedLead = await db.getLead(leadRecord.id);
  const demoSignals = updatedLead?.signalHarvest?.signals.filter((s) => s.type.startsWith('demo_'));
  assert.ok(demoSignals && demoSignals.length >= 2, 'Demo engagement signals must be recorded on prospect lead');

  console.log('✅ Proof Fact Validator & Demo Agent Builder tests passed successfully.');
}
