import dotenv from 'dotenv';
import { db } from '../server/db/database';
import { LeadRecord, SalesOutcome, RawLeadData } from '../src/types';

dotenv.config();

async function runCockpitWorkflowTests() {
  console.log(`\n========================================================================`);
  console.log(` PROSPERA SALES INTELLIGENCE COCKPIT — END-TO-END QA & WORKFLOW TEST`);
  console.log(`========================================================================\n`);

  let passed = 0;
  let failed = 0;

  function assert(condition: boolean, testName: string, detail?: string) {
    if (condition) {
      console.log(`[PASS] ✅ ${testName}`);
      passed++;
    } else {
      console.error(`[FAIL] ❌ ${testName}: ${detail || 'Assertion failed'}`);
      failed++;
    }
  }

  // 1. Create a legacy lead (without buyerIntelligence or salesOutcome)
  const legacyLeadId = `lead_test_legacy_${Date.now()}`;
  const legacyLead: LeadRecord = {
    id: legacyLeadId,
    runId: 'run_legacy_test',
    status: 'awaiting_approval',
    raw: {
      placeId: 'place_legacy_01',
      name: 'Old Town Antiques',
      address: '123 Main St, Austin, TX',
      phone: '512-555-0101',
      website: 'http://oldtownantiques.com',
      rating: 4.6,
      userRatingsTotal: 45,
      category: 'Antique Store',
      city: 'Austin',
    },
    finalScore: 72,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };

  await db.createLead(legacyLead);
  const fetchedLegacy = await db.getLead(legacyLeadId);
  assert(fetchedLegacy !== null, 'Legacy lead persists in database');
  assert(fetchedLegacy?.buyerIntelligence === undefined, 'Legacy lead handles missing buyerIntelligence gracefully');
  assert(fetchedLegacy?.salesOutcome === undefined, 'Legacy lead handles missing salesOutcome gracefully');

  // 2. Create a modern sales intelligence lead
  const modernLeadId = `lead_test_modern_${Date.now()}`;
  const modernLead: LeadRecord = {
    id: modernLeadId,
    runId: 'run_modern_test',
    status: 'awaiting_approval',
    priority: 'P1',
    finalScore: 92,
    raw: {
      placeId: 'place_modern_01',
      name: 'Summit Cosmetic Surgery',
      address: '400 Congress Ave, Austin, TX',
      phone: '+1 512-555-8888',
      website: null,
      rating: 4.9,
      userRatingsTotal: 280,
      category: 'Plastic Surgery',
      city: 'Austin',
    },
    enrichment: {
      hasWebsite: false,
      websiteQuality: 'none',
      sslStatus: 'none',
      mobileOptimizedHint: false,
      hasBookingOrPayment: false,
      detectedSocials: ['Instagram', 'WhatsApp'],
      signals: ['No official website domain despite 280 reviews (4.9★)'],
      summary: 'High-ticket surgical clinic with active booking loss.',
      commercialGaps: ['High ticket consultation booking unavailable online'],
      detectedAdSpend: true,
      hiringSignal: true,
      socialPlatformCount: 2,
    },
    buyerIntelligence: {
      likelyDecisionMakerRole: 'Lead Surgeon / Medical Director',
      decisionMakerConfidence: 90,
      decisionMakerEvidence: ['Medical aesthetic clinics are owned and directed by the principal surgeon'],
      likelyContactChannels: ['phone', 'whatsapp'],
      contactChannelConfidence: 85,
      businessMaturity: 'established',
      buyingTriggers: ['missed_high_intent_traffic', 'booking_friction'],
      commercialProblems: ['High-value cosmetic surgery leads lost to competitors due to lack of web consultation booking'],
      likelyServiceType: 'lead_generation_website',
      websiteOpportunity: 'high',
      estimatedProjectComplexity: 'standard',
      estimatedCommercialPotential: 'high',
      urgency: 'high',
      strongestSalesAngle: 'Build a dedicated high-converting cosmetic consultation funnel to capture affluent Austin searchers.',
      recommendedNextAction: 'draft_custom_pitch',
      likelyObjections: ['We get enough word-of-mouth clients already.'],
      objectionResponses: ['Word-of-mouth clients still search online before committing to high-ticket surgical procedures.'],
      reasoning: 'Prime candidate for high-ticket acquisition.',
      evidence: [],
    },
    scoring: {
      score: 92,
      priority: 'P1',
      evidenceConfidence: 85,
      websiteOpportunityScore: 25,
      commercialValueScore: 20,
      abilityToPayScore: 15,
      buyingIntentTimingScore: 14,
      directReachabilityScore: 9,
      decisionMakerAccessScore: 9,
      serviceFitScore: 5,
      needScore: 25,
      viabilityScore: 15,
      reachabilityScore: 9,
      fitScore: 5,
      timingScore: 14,
      reasoning: 'Extremely high value prospect.',
    },
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };

  await db.createLead(modernLead);
  const fetchedModern = await db.getLead(modernLeadId);
  assert(fetchedModern !== null, 'Modern Sales Intelligence lead created successfully');
  assert(fetchedModern?.priority === 'P1', 'Priority P1 persists and is retrievable');
  assert(fetchedModern?.buyerIntelligence?.likelyDecisionMakerRole === 'Lead Surgeon / Medical Director', 'Buyer Intelligence decision maker persists');
  assert(fetchedModern?.enrichment?.websiteQuality === 'none', 'Enrichment website quality correctly recorded');

  // 3. Test Outcome & Pipeline Transition (Contacted -> Meeting Booked -> Won)
  const now = new Date().toISOString();
  const outcomeContacted: SalesOutcome = {
    status: 'contacted',
    contactedAt: now,
    notes: 'Sent personalized pitch via WhatsApp business line',
    updatedAt: now,
  };
  await db.updateLead(modernLeadId, { status: 'contacted', salesOutcome: outcomeContacted });
  let leadAfterContact = await db.getLead(modernLeadId);
  assert(leadAfterContact?.status === 'contacted', 'Lead status transitioned to "contacted"');
  assert(leadAfterContact?.salesOutcome?.contactedAt === now, 'contactedAt timestamp recorded');

  // Move to meeting booked
  const meetingTime = new Date().toISOString();
  const outcomeMeeting: SalesOutcome = {
    ...leadAfterContact!.salesOutcome!,
    status: 'meeting_booked',
    meetingAt: meetingTime,
    notes: 'Consultation demo scheduled with Dr. Summit for Friday 2pm',
    updatedAt: meetingTime,
  };
  await db.updateLead(modernLeadId, { status: 'meeting_booked', salesOutcome: outcomeMeeting });
  let leadAfterMeeting = await db.getLead(modernLeadId);
  assert(leadAfterMeeting?.status === 'meeting_booked', 'Lead status transitioned to "meeting_booked"');
  assert(leadAfterMeeting?.salesOutcome?.meetingAt === meetingTime, 'meetingAt timestamp recorded');

  // Move to Won
  const wonTime = new Date().toISOString();
  const outcomeWon: SalesOutcome = {
    ...leadAfterMeeting!.salesOutcome!,
    status: 'won',
    closedAt: wonTime,
    notes: 'Closed $4,500 custom booking portal contract!',
    updatedAt: wonTime,
  };
  await db.updateLead(modernLeadId, { status: 'won', salesOutcome: outcomeWon });
  let leadAfterWon = await db.getLead(modernLeadId);
  assert(leadAfterWon?.status === 'won', 'Lead status transitioned to "won"');
  assert(leadAfterWon?.salesOutcome?.closedAt === wonTime, 'closedAt timestamp recorded for Won deal');

  // 4. Test Lost Lead with Structured Reason
  const lostLeadId = `lead_test_lost_${Date.now()}`;
  const lostLead: LeadRecord = {
    id: lostLeadId,
    runId: 'run_lost_test',
    status: 'lost',
    raw: {
      placeId: 'place_lost_01',
      name: 'Budget Oil Change',
      address: '789 Oak St, Austin, TX',
      phone: '512-555-0909',
      website: null,
      category: 'Auto Repair',
      city: 'Austin',
    },
    salesOutcome: {
      status: 'lost',
      lostReason: 'already_has_developer',
      notes: 'Owner nephew is already building a website for them.',
      updatedAt: new Date().toISOString(),
    },
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };

  await db.createLead(lostLead);
  const fetchedLost = await db.getLead(lostLeadId);
  assert(fetchedLost?.status === 'lost', 'Lost lead status recorded');
  assert(fetchedLost?.salesOutcome?.lostReason === 'already_has_developer', 'Structured lost reason ("already_has_developer") persisted');

  console.log(`\n========================================================================`);
  console.log(` WORKFLOW TEST RESULTS: ${passed} Passed, ${failed} Failed`);
  console.log(`========================================================================\n`);

  if (failed > 0) {
    process.exit(1);
  }
}

runCockpitWorkflowTests().catch((err) => {
  console.error('Workflow test error:', err);
  process.exit(1);
});
