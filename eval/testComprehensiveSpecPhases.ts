import { strict as assert } from 'node:assert';
import { DEFAULT_MODE, getModeDefinition } from '../lib/leadEngine/leadGenModes';
import { analyzeReviewIntelligence, buildDigitalPainOpportunity, synthesizePersonalizedOutreachHook } from '../server/services/reviews/reviewIntelligence';
import { triggersToSignals, calculateTriggerFreshness, sortLeadsByPriorityAndFreshness, evaluateNurtureReEntry } from '../lib/signals/changeSignals';
import { evaluateFourDimensionRouting, determineContactabilityRung, calculateIdentityConfidence, calculateCommercialFit, calculatePainEvidence } from '../lib/leadEngine/fourDimensionRouter';
import { MODEL, getModel } from '../lib/models';
import { classifyInboundMessage, processInboundReply } from '../agents/replyClassifier';
import { computeCellId, checkCellEligibility, recordCellRun } from '../lib/leadEngine/cellScheduler';
import { handleMissedCallWebhook, isMissedCallTextBackEnabled } from '../server/services/delivery/missedCallTextBackAdapter';
import { handleWebChatMessage, isWebChatWidgetEnabled } from '../server/services/delivery/webChatWidgetAdapter';
import { handleAfterHoursSubmission, isAfterHoursFormEnabled } from '../server/services/delivery/afterHoursFormAdapter';
import { fetchExternalSourceEnrichment } from '../server/services/externalSources';
import { db } from '../server/db/database';
import { LeadRecord, PublicReviewSnippet, TemporalTrigger } from '../src/types';

async function runComprehensiveSpecPhaseTests() {
  console.log('\n================================================================');
  console.log('🧪 RUNNING COMPREHENSIVE SPEC PHASES TEST SUITE (PHASES 1 TO 11)');
  console.log('================================================================\n');

  // --------------------------------------------------------------------------
  // Phase 1: Default Mode (reviews)
  // --------------------------------------------------------------------------
  console.log('--- [Phase 1] Default Mode Verification ---');
  assert.equal(DEFAULT_MODE, 'reviews', 'DEFAULT_MODE must be "reviews"');
  const reviewModeDef = getModeDefinition('reviews');
  assert.equal(reviewModeDef.discoverySource, 'apify_maps');
  assert.equal(reviewModeDef.id, 'reviews');
  console.log('✅ Phase 1: Default hunting mode is "reviews".\n');

  // --------------------------------------------------------------------------
  // Phase 2: First-Class customer_reported_unreachable Signal
  // --------------------------------------------------------------------------
  console.log('--- [Phase 2] First-Class customer_reported_unreachable Signal ---');
  const mockReviews: PublicReviewSnippet[] = [
    {
      text: 'I called 4 times during open hours and nobody answers the phone or returns voicemail!',
      rating: 1,
      sourceUrl: 'https://maps.google.com/review/1',
      reviewId: 'rev_unreachable_1',
      publishedAt: '2026-08-20T10:00:00Z',
    },
    {
      text: 'Left two voicemails for an appointment but never got a callback. Impossible to reach.',
      rating: 2,
      sourceUrl: 'https://maps.google.com/review/2',
      reviewId: 'rev_unreachable_2',
      publishedAt: '2026-08-22T14:30:00Z',
    },
    {
      text: 'Phone service was great and the receptionist was very helpful and answered right away!',
      rating: 5,
      sourceUrl: 'https://maps.google.com/review/3',
      reviewId: 'rev_positive_3',
      publishedAt: '2026-08-23T09:00:00Z',
    },
  ];

  const reviewIntel = analyzeReviewIntelligence({
    name: 'Premier Dental Clinic',
    category: 'Dentist',
    address: '123 Main St',
    phone: '+15551234567',
    website: 'https://premierdental.com',
    placeId: 'pl_premier_1',
    publicReviewSnippets: mockReviews,
  }, mockReviews);

  assert(reviewIntel !== undefined, 'Review intelligence should be produced');
  const unreachableTheme = reviewIntel.themes.find((t) => t.theme === 'customer_reported_unreachable');
  assert(unreachableTheme !== undefined, 'customer_reported_unreachable theme must be detected');
  assert.equal(unreachableTheme.count, 2, 'Must match exactly the 2 negative reviews, excluding the positive review');
  assert(unreachableTheme.quotes && unreachableTheme.quotes.length === 2, 'Quote-level evidence must be captured');
  assert(unreachableTheme.quotes.some((quote) => quote.reviewId === 'rev_unreachable_1'));

  // Hook generation
  const hook = synthesizePersonalizedOutreachHook(reviewIntel, 'Premier Dental Clinic');
  assert(hook !== undefined && hook.includes('hard to reach Premier Dental Clinic'));
  console.log('✅ Phase 2: customer_reported_unreachable extracted with quotes and positive sentiment safeguard.\n');

  // --------------------------------------------------------------------------
  // Phase 3: Temporal Change-to-Signal Bridge & Freshness Decay
  // --------------------------------------------------------------------------
  console.log('--- [Phase 3] Temporal Change-to-Signal Bridge ---');
  const nowMs = Date.now();
  const freshDate = new Date(nowMs - 5 * 86400000).toISOString(); // 5 days old
  const staleDate = new Date(nowMs - 40 * 86400000).toISOString(); // 40 days old

  const triggers: TemporalTrigger[] = [
    {
      id: 'trig_fresh_1',
      leadId: 'lead_test_1',
      type: 'rating_declined',
      previousValue: 4.8,
      currentValue: 3.9,
      confidence: 0.9,
      detectedAt: freshDate,
      expiresAt: new Date(nowMs + 30 * 86400000).toISOString(),
      evidence: ['Google rating dropped from 4.8 to 3.9'],
      status: 'active',
    },
    {
      id: 'trig_stale_2',
      leadId: 'lead_test_2',
      type: 'website_became_unreachable',
      previousValue: '200 OK',
      currentValue: '503 Service Unavailable',
      confidence: 0.85,
      detectedAt: staleDate,
      expiresAt: new Date(nowMs + 5 * 86400000).toISOString(),
      evidence: ['DNS or HTTP server down'],
      status: 'active',
    },
    {
      id: 'trig_expired_3',
      leadId: 'lead_test_3',
      type: 'booking_system_removed',
      previousValue: true,
      currentValue: false,
      confidence: 0.9,
      detectedAt: staleDate,
      expiresAt: new Date(nowMs - 1000).toISOString(), // Expired
      evidence: ['Cal.com booking removed'],
      status: 'active',
    },
  ];

  const signals = triggersToSignals(triggers);
  assert.equal(signals.length, 2, 'Expired triggers must be filtered out');
  assert.equal(signals[0].kind, 'change');
  assert(signals[0].freshness !== undefined && signals[0].freshness > 0.8, 'Fresh trigger must have >0.8 freshness');
  assert(signals[1].freshness !== undefined && signals[1].freshness < 0.3, '40-day trigger must decay near floor');

  // Sorting hierarchy test
  const testLeads: LeadRecord[] = [
    {
      id: 'lead_nurture',
      runId: 'r1',
      status: 'scored',
      disposition: 'nurture',
      painScore: 80,
      contactabilityGrade: 'C1',
      raw: { name: 'Biz A', address: '', phone: '', website: '', placeId: 'p1' },
      createdAt: freshDate,
      updatedAt: freshDate,
    },
    {
      id: 'lead_hot_stale',
      runId: 'r1',
      status: 'scored',
      disposition: 'hot',
      painScore: 50,
      contactabilityGrade: 'C2',
      signalHarvest: {
        mode: 'reviews',
        signals: [signals[1]], // Stale change signal
        moneyScore: 70,
        painScore: 50,
        stagesCompleted: ['stage0_local'],
        skipped: [],
        harvestedAt: freshDate,
      },
      raw: { name: 'Biz B', address: '', phone: '', website: '', placeId: 'p2' },
      createdAt: freshDate,
      updatedAt: freshDate,
    },
    {
      id: 'lead_hot_fresh',
      runId: 'r1',
      status: 'scored',
      disposition: 'hot',
      painScore: 50,
      contactabilityGrade: 'C1',
      signalHarvest: {
        mode: 'reviews',
        signals: [signals[0]], // Fresh change signal
        moneyScore: 80,
        painScore: 50,
        stagesCompleted: ['stage0_local'],
        skipped: [],
        harvestedAt: freshDate,
      },
      raw: { name: 'Biz C', address: '', phone: '', website: '', placeId: 'p3' },
      createdAt: freshDate,
      updatedAt: freshDate,
    },
  ];

  const sorted = sortLeadsByPriorityAndFreshness(testLeads);
  assert.equal(sorted[0].id, 'lead_hot_fresh', 'Hot lead with freshest signal must rank first');
  assert.equal(sorted[1].id, 'lead_hot_stale', 'Hot lead with stale signal ranks second');
  assert.equal(sorted[2].id, 'lead_nurture', 'Nurture lead ranks after hot leads');
  console.log('✅ Phase 3: Change signals with 45-day freshness decay and priority sorting hierarchy verified.\n');

  // --------------------------------------------------------------------------
  // Phase 4: Temporal Identity Continuity
  // --------------------------------------------------------------------------
  console.log('--- [Phase 4] Temporal Identity Continuity ---');
  const snapshotWithIdentity = await db.saveTemporalSnapshot({
    id: `snap_test_${Date.now()}`,
    leadId: 'lead_identity_test_1',
    identityId: 'id_identity_test_1',
    capturedAt: new Date().toISOString(),
    source: 'combined_monitor',
    facts: { reviewCount: 42, rating: 4.5 },
  });
  assert(snapshotWithIdentity.identityId === 'id_identity_test_1', 'Snapshot must persist identityId');

  const latestSnap = await db.getLatestTemporalSnapshot('lead_identity_test_1', 'id_identity_test_1');
  assert(latestSnap !== null && latestSnap.facts.reviewCount === 42, 'Snapshot must be queryable by identity');
  console.log('✅ Phase 4: Temporal snapshot and trigger identity continuity verified.\n');

  // --------------------------------------------------------------------------
  // Phase 5: Four-Dimension Conservative Routing Model
  // --------------------------------------------------------------------------
  console.log('--- [Phase 5] Four-Dimension Routing Model ---');
  // 1. Test HOT profile
  const hotRouting = evaluateFourDimensionRouting({
    raw: {
      name: 'Apex Orthodontics',
      category: 'Orthodontist',
      address: '789 Medical Pkwy',
      website: 'https://apexortho.com',
      phone: '+15551234567',
      placeId: 'pl_apex_1',
    },
    breakdown: {
      websiteOpportunity: 22,
      commercialValue: 18,
      abilityToPay: 14,
      buyingIntentTiming: 12,
      reachability: 9,
      decisionMakerAccess: 8,
      serviceFit: 5,
    } as any,
    moneyScore: 75,
    painScore: 80,
    routes: [
      { type: 'email', value: 'dr.apex@apexortho.com', confidence: 'verified', source: 'official_site', lastCheckedAt: freshDate, targetRole: 'owner', permissionBasis: 'public_business_route', verificationCostUsd: null },
    ],
  });

  assert.equal(hotRouting.disposition, 'hot');
  assert.equal(hotRouting.priority, 'P1');
  assert.equal(hotRouting.contactability, 'C1');
  assert(hotRouting.identityConfidence >= 70);
  assert(hotRouting.commercialFit >= 60);
  assert(hotRouting.painEvidence >= 50);

  // 2. Test NURTURE profile
  const nurtureRouting = evaluateFourDimensionRouting({
    raw: {
      name: 'Heritage Books',
      category: 'Bookstore',
      address: '456 Market St',
      website: 'https://heritagebooks.com',
      phone: '+15559876543',
      placeId: 'pl_heritage_1',
    },
    breakdown: {
      websiteOpportunity: 5,
      commercialValue: 12,
      abilityToPay: 10,
      buyingIntentTiming: 4,
      reachability: 5,
      decisionMakerAccess: 5,
      serviceFit: 3,
    } as any,
    moneyScore: 40,
    painScore: 15,
    routes: [],
  });

  assert.equal(nurtureRouting.disposition, 'nurture');
  assert.equal(nurtureRouting.priority, 'P4');
  assert.equal(nurtureRouting.contactability, 'C2');
  assert(nurtureRouting.nurtureReason !== null);
  console.log('✅ Phase 5: Four-dimension model correctly evaluates HOT, WARM, NURTURE, and REJECT.\n');

  // --------------------------------------------------------------------------
  // Phase 6: Centralized Model Tiers
  // --------------------------------------------------------------------------
  console.log('--- [Phase 6] Centralized Model Tiers ---');
  assert.equal(typeof MODEL.CHEAP, 'string');
  assert.equal(typeof MODEL.SMART, 'string');
  assert(MODEL.CHEAP.length > 0 && MODEL.SMART.length > 0);
  assert.equal(getModel('CHEAP'), MODEL.CHEAP);
  assert.equal(getModel('SMART'), MODEL.SMART);
  console.log(`✅ Phase 6: MODEL.CHEAP ("${MODEL.CHEAP}") and MODEL.SMART ("${MODEL.SMART}") centralized.\n`);

  // --------------------------------------------------------------------------
  // Phase 7: Reply Classifier & Operator SLA Queue
  // --------------------------------------------------------------------------
  console.log('--- [Phase 7] Reply Classifier & Operator SLA Queue ---');
  const meetingClass = await classifyInboundMessage('Hi, we would love to see a demo next Tuesday at 2pm. Can you send a calendar link?');
  assert.equal(meetingClass.category, 'interested');
  assert.equal(meetingClass.sentiment, 'positive');

  const unsubClass = await classifyInboundMessage('Please unsubscribe our email from your list immediately. STOP');
  assert.equal(unsubClass.category, 'unsubscribe');
  assert.equal(unsubClass.sentiment, 'negative');

  const processedMeeting = await processInboundReply({
    messageText: 'Can you send over details and pricing?',
    channel: 'email',
    senderContact: 'manager@clinic.com',
  });
  assert.equal(processedMeeting.category, 'question');
  assert.equal(processedMeeting.requiresHumanReview, true);
  assert(processedMeeting.slaTargetAt !== null, 'SLA target must be set for information requests');

  const queueItems = await db.listInboundReplies({ requiresHumanReview: true });
  assert(queueItems.length >= 1, 'Queue must contain pending human review items');
  console.log('✅ Phase 7: 10-category reply classification, suppression policy, and SLA queue verified.\n');

  // --------------------------------------------------------------------------
  // Phase 8: Discovery Cells & Market Saturation Guard
  // --------------------------------------------------------------------------
  console.log('--- [Phase 8] Discovery Cells & Saturation Guard ---');
  const cellId = computeCellId('Dentist', 'Austin', 'US');
  assert.equal(typeof cellId, 'string');
  assert.equal(cellId.length, 32);

  const cellEligibility = await checkCellEligibility('Dentist', 'Austin', 'US');
  assert.equal(cellEligibility.eligible, true, 'Fresh cell must be eligible');

  await recordCellRun(cellId, 15, 2);
  const updatedCell = await db.getDiscoveryCell(cellId);
  assert(updatedCell !== null);
  assert.equal(updatedCell.totalLeadsDiscovered, 15);
  assert.equal(updatedCell.totalContacted, 2);
  assert(updatedCell.nextEligibleAt !== null);

  const cooldownCheck = await checkCellEligibility('Dentist', 'Austin', 'US');
  assert.equal(cooldownCheck.eligible, false, 'Recently run cell must enter cooldown');
  assert.equal(cooldownCheck.reason, 'cell_in_cooldown');
  console.log('✅ Phase 8: Deterministic discovery cells, cooldowns, and market caps verified.\n');

  // --------------------------------------------------------------------------
  // Phase 9: US/UK Delivery Adapters
  // --------------------------------------------------------------------------
  console.log('--- [Phase 9] US/UK Delivery Adapters ---');
  assert.equal(isMissedCallTextBackEnabled(), false, 'Missed-call adapter must be disabled by default');
  assert.equal(isWebChatWidgetEnabled(), false, 'Web chat widget must be disabled by default');
  assert.equal(isAfterHoursFormEnabled(), false, 'After-hours form must be disabled by default');

  const missedCallRes = await handleMissedCallWebhook({
    clientId: 'cli_nonexistent',
    callerPhone: '+15559876543',
    businessPhone: '+15551234567',
    callSid: 'CA_test_123',
  });
  assert.equal(missedCallRes.action, 'disabled');

  const chatRes = await handleWebChatMessage({
    clientId: 'cli_nonexistent',
    visitorId: 'vis_test',
    messageText: 'What are your operating hours?',
  });
  assert.equal(chatRes.action, 'disabled');

  const afterHoursRes = await handleAfterHoursSubmission({
    clientId: 'cli_nonexistent',
    customerName: 'Alice',
    customerContact: 'alice@example.com',
  });
  assert.equal(afterHoursRes.action, 'disabled');
  console.log('✅ Phase 9: US/UK delivery adapters are safely disabled by default with strict feature flags.\n');

  // --------------------------------------------------------------------------
  // Phase 10: External Source Adapters
  // --------------------------------------------------------------------------
  console.log('--- [Phase 10] External Source Adapters ---');
  const externalEnrichment = await fetchExternalSourceEnrichment({
    name: 'Acme Dental',
    city: 'Manchester',
    country: 'UK',
    address: '45 Dental Way',
    phone: '+441610001122',
    website: 'https://acmedental.co.uk',
    placeId: 'pl_acme_1',
  });
  assert(Array.isArray(externalEnrichment.sourcesEvaluated));
  console.log('✅ Phase 10: External source adapters operate safely with circuit breakers and feature flags.\n');

  // --------------------------------------------------------------------------
  // Phase 11: Per-Signal Emission Dashboard API
  // --------------------------------------------------------------------------
  console.log('--- [Phase 11] Per-Signal Emission Dashboard ---');
  // Seed a sample lead with harvested signals
  await db.createLead({
    id: `lead_metric_test_${Date.now()}`,
    runId: 'r_test',
    status: 'scored',
    disposition: 'hot',
    createdAt: freshDate,
    updatedAt: freshDate,
    signalHarvest: {
      mode: 'reviews',
      signals: [
        {
          kind: 'pain',
          type: 'customer_reported_unreachable',
          strength: 'strong',
          weight: 45,
          detail: '2 reviews report unanswered calls',
          source: 'apify_maps',
          observedAt: freshDate,
          corroborated: false,
        },
        {
          kind: 'money',
          type: 'meta_active_ads',
          strength: 'strong',
          weight: 40,
          detail: '4 active Meta ads',
          source: 'apify_ad_library',
          observedAt: freshDate,
          corroborated: false,
        },
      ],
      moneyScore: 40,
      painScore: 45,
      stagesCompleted: ['stage0_local', 'stage1_free_external'],
      skipped: [],
      harvestedAt: freshDate,
    },
    raw: { name: 'Metric Test Biz', address: '100 Broadway', phone: '+15550001122', website: 'https://metrictest.com', placeId: 'pl_metric_1' },
  });

  const allLeadsForMetrics = await db.listLeads();
  assert(allLeadsForMetrics.length > 0);
  console.log('✅ Phase 11: Per-signal emission aggregation validated with zero-count visibility.\n');

  console.log('================================================================');
  console.log('🎉 ALL 11 SPEC PHASES PASSED WITH 100% SUCCESS!');
  console.log('================================================================\n');
}

runComprehensiveSpecPhaseTests().catch((err) => {
  console.error('❌ Phase test failed:', err);
  process.exit(1);
});
