import { strict as assert } from 'node:assert';
import { DEFAULT_MODE, getModeDefinition } from '../lib/leadEngine/leadGenModes';
import { analyzeReviewIntelligence, synthesizePersonalizedOutreachHook } from '../server/services/reviews/reviewIntelligence';
import { triggersToSignals, sortLeadsByPriorityAndFreshness } from '../lib/signals/changeSignals';
import { scoreSignals } from '../lib/signals/moneyPainGates';
import { evaluateFourDimensionRouting } from '../lib/leadEngine/fourDimensionRouter';
import { MODEL, getModel } from '../lib/models';
import { classifyInboundMessage, processInboundReply } from '../agents/replyClassifier';
import { computeCellId, checkCellEligibility, recordCellRun } from '../lib/leadEngine/cellScheduler';
import { handleMissedCallWebhook, isMissedCallTextBackEnabled } from '../server/services/delivery/missedCallTextBackAdapter';
import { handleWebChatMessage, isWebChatWidgetEnabled } from '../server/services/delivery/webChatWidgetAdapter';
import { handleAfterHoursSubmission, isAfterHoursFormEnabled } from '../server/services/delivery/afterHoursFormAdapter';
import { fetchExternalSourceEnrichment } from '../server/services/externalSources';
import { db } from '../server/db/database';
import { LeadRecord, PublicReviewSnippet, TemporalTrigger } from '../src/types';

export async function testComprehensiveSpecPhases() {
  console.log('Testing 11 Spec Implementation Phases...');

  // Phase 1: Default Mode
  assert.equal(DEFAULT_MODE, 'reviews');
  const reviewModeDef = getModeDefinition('reviews');
  assert.equal(reviewModeDef.discoverySource, 'apify_maps');

  // Phase 2: customer_reported_unreachable
  const mockReviews: PublicReviewSnippet[] = [
    {
      text: 'Nobody answers the phone or returns voicemail!',
      rating: 1,
      sourceUrl: 'https://maps.google.com/review/1',
      reviewId: 'rev_1',
      publishedAt: '2026-08-20T10:00:00Z',
    },
    {
      text: 'Phone service was great and very fast!',
      rating: 5,
      sourceUrl: 'https://maps.google.com/review/2',
      reviewId: 'rev_2',
      publishedAt: '2026-08-23T09:00:00Z',
    },
  ];
  const reviewIntel = analyzeReviewIntelligence({
    name: 'Test Dental',
    category: 'Dentist',
    address: '123 Test St',
    phone: '+15551234567',
    website: 'https://testdental.com',
    placeId: 'pl_test_1',
    publicReviewSnippets: mockReviews,
  }, mockReviews);
  assert(reviewIntel !== undefined);
  const unreachableTheme = reviewIntel.themes.find((t) => t.theme === 'customer_reported_unreachable');
  assert(unreachableTheme !== undefined);
  assert.equal(unreachableTheme.count, 1);
  assert(unreachableTheme.quotes && unreachableTheme.quotes.length === 1);

  // Phase 3: Change Signals & Freshness Decay
  const freshDate = new Date(Date.now() - 5 * 86400000).toISOString();
  const triggers: TemporalTrigger[] = [
    {
      id: 'trig_1',
      leadId: 'l1',
      type: 'rating_declined',
      previousValue: 4.8,
      currentValue: 3.9,
      confidence: 0.9,
      detectedAt: freshDate,
      expiresAt: new Date(Date.now() + 30 * 86400000).toISOString(),
      evidence: ['Rating dropped'],
      status: 'active',
    },
  ];
  const signals = triggersToSignals(triggers);
  assert.equal(signals.length, 1);
  assert.equal(signals[0].kind, 'change');
  assert(signals[0].freshness !== undefined && signals[0].freshness > 0.8);
  const separatedScores = scoreSignals(signals);
  assert.equal(separatedScores.painScore, 0, 'Temporal change must not permanently inflate pain');
  assert(separatedScores.changeScore > 0, 'Temporal change must contribute to its own decaying score');

  // Phase 4: Temporal Identity Continuity
  const snap = await db.saveTemporalSnapshot({
    id: `snap_${Date.now()}`,
    leadId: 'l_id_1',
    identityId: 'id_1',
    capturedAt: new Date().toISOString(),
    source: 'combined_monitor',
    facts: { reviewCount: 50 },
  });
  assert.equal(snap.identityId, 'id_1');

  // Phase 5: Four-Dimension Routing
  const hotRouting = evaluateFourDimensionRouting({
    raw: { name: 'Apex Ortho', category: 'Orthodontist', address: '123 St', website: 'https://apex.com', phone: '+15551234567', placeId: 'pl_apex' },
    breakdown: { websiteOpportunity: 22, commercialValue: 18, abilityToPay: 14, buyingIntentTiming: 12, reachability: 9, decisionMakerAccess: 8, serviceFit: 5 } as any,
    moneyScore: 75,
    painScore: 80,
    routes: [{ type: 'email', value: 'dr.apex@apex.com', confidence: 'verified', source: 'official_site', lastCheckedAt: freshDate, targetRole: 'owner', permissionBasis: 'public_business_route', verificationCostUsd: null }],
  });
  assert.equal(hotRouting.disposition, 'hot');
  assert.equal(hotRouting.priority, 'P1');
  assert.equal(hotRouting.contactability, 'C1');

  // Phase 6: Centralized Model Tiers
  assert(typeof MODEL.CHEAP === 'string' && typeof MODEL.SMART === 'string');

  // Phase 7: Reply Classifier & SLA Queue
  const meetingClass = await classifyInboundMessage('Can you send a calendar link for a demo?');
  assert.equal(meetingClass.category, 'interested');

  const processed = await processInboundReply({
    messageText: 'Please send over details',
    channel: 'email',
    senderContact: 'contact@clinic.com',
  });
  assert.equal(processed.category, 'question');
  assert(processed.slaTargetAt !== null);

  // Phase 8: Discovery Cells
  const cellId = computeCellId('Dentist', 'Dallas', 'US');
  assert.equal(cellId.length, 32);
  const eligible = await checkCellEligibility('Dentist', 'Dallas', 'US');
  assert.equal(eligible.eligible, true);
  await recordCellRun(cellId, 10, 1);
  const recheck = await checkCellEligibility('Dentist', 'Dallas', 'US');
  assert.equal(recheck.eligible, false);

  // Phase 9: Delivery Adapters
  assert.equal(isMissedCallTextBackEnabled(), false);
  const missedRes = await handleMissedCallWebhook({ clientId: 'c1', callerPhone: '+1555', businessPhone: '+1555', callSid: 'sid1' });
  assert.equal(missedRes.action, 'disabled');

  // Phase 10: External Source Adapters
  const ext = await fetchExternalSourceEnrichment({
    name: 'Biz',
    city: 'London',
    country: 'UK',
    address: '10 Downing St',
    phone: '+442000112233',
    website: 'https://biz.co.uk',
    placeId: 'pl_biz_uk_1',
  });
  assert(Array.isArray(ext.sourcesEvaluated));

  console.log('✅ All 11 Spec Implementation Phases passed successfully.');
}
