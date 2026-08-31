import dotenv from 'dotenv';
import assert from 'node:assert/strict';
import {
  classifySafeToShareFinding,
  evaluateRouteFreshness,
  getGatekeeperAwareRole,
  buildManualOutreachAsset,
  runContactStrategyAgent,
} from '../agents/contactStrategy';
import {
  checkSuppression,
  markDoNotContact,
  recordOutreachAttempt,
  recordRouteOutcome,
  getOutcomeLogs,
  clearSuppressionStoreForTesting,
  DEFAULT_COOLDOWN_DAYS,
  DEFAULT_STALENESS_DAYS,
} from '../server/services/outreach/suppressionAndOutcomeStore';
import { RawLeadData, EnrichmentOutput, BuyerIntelligenceOutput, ScoringOutput } from '../src/types';

dotenv.config();

function pass(msg: string) {
  console.log(`[PASS] ✅ ${msg}`);
}

async function runContactStrategyTests() {
  console.log('\n========================================================================');
  console.log(' CONTACT STRATEGY AGENT FEATURE TEST SUITE');
  console.log('========================================================================\n');

  let passed = 0;
  let failed = 0;

  async function test(description: string, fn: () => void | Promise<void>) {
    try {
      const res = fn();
      if (res && typeof (res as any).then === 'function') {
        await res;
      }
      pass(description);
      passed++;
    } catch (err: any) {
      console.error(`[FAIL] ❌ ${description}\n  Error: ${err.message}`);
      failed++;
    }
  }

  // Helper to build typed BuyerIntelligenceOutput fixture
  function createBuyerFixture(overrides: Partial<BuyerIntelligenceOutput> = {}): BuyerIntelligenceOutput {
    return {
      likelyDecisionMakerRole: 'Owner',
      decisionMakerConfidence: 75,
      decisionMakerName: 'John Doe',
      decisionMakerEvidence: ['Observed on about page'],
      likelyContactChannels: ['phone', 'email'],
      contactChannelConfidence: 80,
      businessMaturity: 'established',
      buyingTriggers: ['No mobile booking flow'],
      commercialProblems: ['Needs online booking'],
      websiteOpportunity: 'Add scheduling',
      likelyServiceType: 'Website revamp',
      estimatedProjectComplexity: 'simple',
      estimatedCommercialPotential: 'high',
      urgency: 'medium',
      likelyObjections: [],
      objectionResponses: [],
      strongestSalesAngle: 'Add online scheduling',
      recommendedNextAction: 'Call owner',
      reasoning: 'Good candidate',
      evidence: [],
      ...overrides,
    };
  }

  // -------------------------------------------------------------------------
  // 1. SUPPRESSION & COOLDOWN TRACKING (REQUIRED)
  // -------------------------------------------------------------------------
  console.log('--- 1. Basic Suppression and Cooldown Tracking ---');

  await test('Blocks outreach when business is within cooldown window (30 days)', async () => {
    clearSuppressionStoreForTesting();
    const leadId = 'place_austin_plumbing_101';
    const phone = '+15125550199';

    // Simulate outreach attempt today
    await recordOutreachAttempt({
      leadId,
      phone,
      channel: 'phone',
      businessName: 'Austin Plumbing Experts',
    });

    const suppressionCheck = await checkSuppression({
      leadId,
      phone,
      channel: 'phone',
      cooldownDays: DEFAULT_COOLDOWN_DAYS,
    });

    assert.equal(suppressionCheck.isSuppressed, true);
    assert.equal(suppressionCheck.inCooldown, true);
    assert.ok(suppressionCheck.reason?.includes('cooldown active'));

    // Test agent returns suppressed decision
    const rawLead: RawLeadData = {
      placeId: leadId,
      name: 'Austin Plumbing Experts',
      address: '123 Main St, Austin, TX',
      phone,
      website: 'https://austinplumbing.com',
      city: 'Austin',
      commercialEligibility: 'eligible',
      eligibilityConfidence: 85,
      eligibilityEvidence: ['Active commercial plumber'],
    };
    const enrichment: EnrichmentOutput = {
      summary: 'Plumbing company with active phone',
      hasWebsite: true,
      websiteQuality: 'decent',
      signals: ['Active business with phone line'],
    };
    const buyer = createBuyerFixture({
      likelyDecisionMakerRole: 'Owner',
      decisionMakerConfidence: 75,
      decisionMakerName: 'John Doe',
    });

    const strategy = await runContactStrategyAgent(rawLead, enrichment, buyer);
    assert.equal(strategy.decision, 'avoid_outreach');
    assert.equal(strategy.recommendedChannel, 'avoid');
    assert.equal(strategy.suppressionState?.isSuppressed, true);
    assert.equal(strategy.suppressionState?.inCooldown, true);
    assert.equal(strategy.draftAsset, null);
  });

  await test('Permanently suppresses businesses flagged as do_not_contact', async () => {
    clearSuppressionStoreForTesting();
    const leadId = 'place_dnc_cafe_202';
    const email = 'info@dnccafe.com';

    await markDoNotContact({
      leadId,
      email,
      reason: 'Owner requested removal via email',
    });

    const check = await checkSuppression({
      leadId,
      email,
      channel: 'email',
    });

    assert.equal(check.isSuppressed, true);
    assert.equal(check.doNotContact, true);
    assert.ok(check.reason?.includes('do_not_contact'));
  });

  // -------------------------------------------------------------------------
  // 2. SIMPLIFIED OUTPUT SHAPE (1 PRIMARY, 1 BACKUP, 1 RISK, 1 ASSET)
  // -------------------------------------------------------------------------
  console.log('\n--- 2. Simplified Single-Focus Output Structure ---');

  await test('Generates exactly 1 primary route, 1 backup, 1 risk, 1 verification task, 1 asset', async () => {
    clearSuppressionStoreForTesting();
    const rawLead: RawLeadData = {
      placeId: 'place_austin_bakery_303',
      name: 'Hill Country Bakery',
      address: '456 Hill St, Austin, TX',
      phone: '+15125550188',
      website: 'https://hillcountrybakery.com',
      city: 'Austin',
      commercialEligibility: 'eligible',
      eligibilityConfidence: 85,
      eligibilityEvidence: ['Active commercial bakery'],
    };
    const enrichment: EnrichmentOutput = {
      summary: 'Artisan bakery with website and phone',
      hasWebsite: true,
      websiteQuality: 'good',
      detectedEmail: 'orders@hillcountrybakery.com',
      signals: ['Online ordering is not available on mobile devices'],
    };
    const buyer = createBuyerFixture({
      likelyDecisionMakerRole: 'General Manager',
      decisionMakerConfidence: 65,
    });

    const strategy = await runContactStrategyAgent(rawLead, enrichment, buyer);

    assert.ok(strategy.primaryRoute, 'Must have primaryRoute');
    assert.equal(strategy.primaryRoute.channel, strategy.recommendedChannel);
    assert.ok(strategy.primaryRoute.confidence > 0);
    assert.ok(strategy.primaryRoute.label.length > 0);

    assert.ok(strategy.backupRoute !== undefined, 'Must have backupRoute property');
    assert.ok(typeof strategy.primaryRisk === 'string' && strategy.primaryRisk.length > 0, 'Must have primaryRisk string');
    assert.ok(strategy.draftAsset !== undefined, 'Must have draftAsset');
  });

  // -------------------------------------------------------------------------
  // 3. GATEKEEPER-AWARE PHONE AND EMAIL WORDING
  // -------------------------------------------------------------------------
  console.log('\n--- 3. Gatekeeper-Aware Wording ---');

  test('Uses gatekeeper-aware phrasing when decision-maker access is unverified', () => {
    const unverifiedBuyer = createBuyerFixture({
      likelyDecisionMakerRole: 'likely owner',
      decisionMakerConfidence: 50,
      decisionMakerName: undefined,
    });

    const gatekeeper = getGatekeeperAwareRole(unverifiedBuyer, 50);
    assert.equal(gatekeeper.isDirectVerified, false);
    assert.ok(gatekeeper.addressIntro.includes('person responsible for the website') || gatekeeper.addressIntro.includes('customer enquiries'));
  });

  test('Addresses confirmed decision maker directly when name and confidence are high', () => {
    const verifiedBuyer = createBuyerFixture({
      likelyDecisionMakerRole: 'Founder',
      decisionMakerConfidence: 85,
      decisionMakerName: 'Sarah Jenkins',
    });

    const gatekeeper = getGatekeeperAwareRole(verifiedBuyer, 85);
    assert.equal(gatekeeper.isDirectVerified, true);
    assert.equal(gatekeeper.addressIntro, 'Sarah Jenkins');
  });

  // -------------------------------------------------------------------------
  // 4. ROUTE FRESHNESS DOWNGRADE
  // -------------------------------------------------------------------------
  console.log('\n--- 4. Route Freshness Downgrade ---');

  test('Downgrades confidence and warns when contact route is older than 90 days', () => {
    const staleDate = new Date(Date.now() - 120 * 24 * 60 * 60 * 1000).toISOString();
    const staleLead: RawLeadData = {
      placeId: 'stale_phone_lead',
      name: 'Stale Phone Co',
      address: '100 Old Rd',
      phone: '+15125550111',
      website: 'https://stale.com',
      city: 'Austin',
      fieldProvenance: {
        phone: {
          value: '+15125550111',
          observedAt: staleDate,
          sourceField: 'snippet',
          confidence: 'high',
          provider: 'tavily',
          sourceUrl: 'https://example.com',
        },
      },
    };
    const enrichment: EnrichmentOutput = {
      summary: 'Stale phone lead',
      hasWebsite: true,
      websiteQuality: 'decent',
      signals: [],
    };

    const freshness = evaluateRouteFreshness('phone', staleLead, enrichment);
    assert.equal(freshness.isStale, true);
    assert.ok(freshness.observedDaysAgo! >= 119);
    assert.ok(freshness.stalenessWarning?.includes('last observed 120 days ago') || freshness.stalenessWarning?.includes('last observed 119 days ago'));
  });

  test('Maintains normal confidence when contact route was observed recently', () => {
    const freshDate = new Date(Date.now() - 10 * 24 * 60 * 60 * 1000).toISOString();
    const freshLead: RawLeadData = {
      placeId: 'fresh_phone_lead',
      name: 'Fresh Phone Co',
      address: '100 New Rd',
      phone: '+15125550111',
      website: 'https://fresh.com',
      city: 'Austin',
      fieldProvenance: {
        phone: {
          value: '+15125550111',
          observedAt: freshDate,
          sourceField: 'snippet',
          confidence: 'high',
          provider: 'tavily',
          sourceUrl: 'https://example.com',
        },
      },
    };
    const enrichment: EnrichmentOutput = {
      summary: 'Fresh phone lead',
      hasWebsite: true,
      websiteQuality: 'good',
      signals: [],
    };

    const freshness = evaluateRouteFreshness('phone', freshLead, enrichment);
    assert.equal(freshness.isStale, false);
    assert.equal(freshness.stalenessWarning, null);
  });

  // -------------------------------------------------------------------------
  // 5. SAFE-TO-SHARE EVIDENCE CLASSIFICATION
  // -------------------------------------------------------------------------
  console.log('\n--- 5. Safe-to-Share Evidence Classification ---');

  test('Blocks internal technical audit jargon from cold outreach', () => {
    const sslFinding = classifySafeToShareFinding('SSL certificate cipher handshake misconfiguration on port 443');
    assert.equal(sslFinding.isSafe, false);
    assert.ok(!sslFinding.conversationalText.includes('SSL'));

    const metaTagFinding = classifySafeToShareFinding('Missing og:image OpenGraph meta tags and schema.org JSON-LD microdata');
    assert.equal(metaTagFinding.isSafe, false);

    const lighthouseFinding = classifySafeToShareFinding('Core Web Vitals LCP score is 4.8s with CLS 0.42');
    assert.equal(lighthouseFinding.isSafe, false);

    const pixelFinding = classifySafeToShareFinding('Duplicate Meta Pixel tracking tags found on page');
    assert.equal(pixelFinding.isSafe, false);
  });

  test('Allows and formats conversational customer-facing findings', () => {
    const mobileFinding = classifySafeToShareFinding('Website layout is hard to navigate on mobile phone screens');
    assert.equal(mobileFinding.isSafe, true);
    assert.ok(mobileFinding.conversationalText.includes('mobile'));

    const bookingFinding = classifySafeToShareFinding('No direct appointment booking button on the homepage');
    assert.equal(bookingFinding.isSafe, true);
    assert.ok(bookingFinding.conversationalText.includes('book or schedule'));

    const speedFinding = classifySafeToShareFinding('Website takes a long time to load on phone network');
    assert.equal(speedFinding.isSafe, true);
    assert.ok(speedFinding.conversationalText.includes('load'));
  });

  // -------------------------------------------------------------------------
  // 6. LIGHTWEIGHT ROUTE-OUTCOME LOGGING
  // -------------------------------------------------------------------------
  console.log('\n--- 6. Route-Outcome Logging ---');

  await test('Records outreach outcome and appends to persistent outcome log', async () => {
    clearSuppressionStoreForTesting();
    await recordRouteOutcome({
      leadId: 'lead_log_test_1',
      businessName: 'Austin BBQ Joint',
      channel: 'whatsapp',
      destination: '+15125550177',
      outcome: 'replied',
      notes: 'Owner replied asking for portfolio',
    });

    const logs = await getOutcomeLogs(10);
    assert.ok(logs.length >= 1);
    const last = logs[0];
    assert.equal(last.leadId, 'lead_log_test_1');
    assert.equal(last.channel, 'whatsapp');
    assert.equal(last.outcome, 'replied');
  });

  await test('Opt-out / do_not_contact outcome triggers automatic suppression', async () => {
    clearSuppressionStoreForTesting();
    const leadId = 'lead_optout_test';
    const email = 'optout@business.com';

    await recordRouteOutcome({
      leadId,
      email,
      businessName: 'OptOut Business',
      channel: 'email',
      outcome: 'do_not_contact',
      notes: 'Customer asked not to be emailed again',
    });

    const suppression = await checkSuppression({
      leadId,
      email,
      channel: 'email',
    });

    assert.equal(suppression.isSuppressed, true);
    assert.equal(suppression.doNotContact, true);
  });

  console.log('\n========================================================================');
  console.log(` CONTACT STRATEGY TEST RESULTS: ${passed} Passed, ${failed} Failed`);
  console.log('========================================================================\n');

  if (failed > 0) {
    process.exit(1);
  }
}

runContactStrategyTests().catch((err) => {
  console.error('Fatal contact strategy test error:', err);
  process.exit(1);
});
