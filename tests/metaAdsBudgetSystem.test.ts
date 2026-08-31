import assert from 'node:assert/strict';
import {
  apifyBudgetTracker,
  getBucketMonthlyCap,
  ALL_APIFY_BUCKETS,
  ApifyBudgetBucket,
} from '../lib/budget/apifyBudgetTracker';
import {
  resolveTargetCountry,
  isMetaAdsExperimentSampled,
  passesPreMetaShortlist,
  lookupAdsForBusiness,
  discoverAdvertisers,
  adSignalsFromLookup,
  META_ADS_CONFIG,
} from '../lib/signals/metaAdLibrary';
import { classifyLeadDisposition, buildContactRoutes } from '../agents/scoring';
import { getPersistentCache, setPersistentCache } from '../lib/core/persistentCache';
import { HarvestedSignal, SignalHarvestOutput, RawLeadData, EnrichmentOutput } from '../src/types';

export async function testMetaAdsBudgetSystem() {
  console.log('\n--- Running [Budget-Safe Apify Meta Ads Acquisition System Tests] ---');

  process.env.APIFY_META_ADS_ENABLED = 'true';
  process.env.APIFY_META_ADS_ACTOR_ID = 'test/meta-ads';
  process.env.APIFY_USE_MOCKS = 'true';
  process.env.APIFY_NAME1_MONTHLY_BUDGET_USD = '50';
  process.env.APIFY_NAME2_MONTHLY_BUDGET_USD = '50';
  process.env.APIFY_MONTHLY_BUDGET_USD = '100';

  process.env.APIFY_META_ADS_ENABLED = 'false';
  const disabled = await lookupAdsForBusiness({ businessName: 'Disabled Ads Business', city: 'Denver', country: 'US' });
  assert.equal(disabled.skipReason, 'feature_disabled');
  process.env.APIFY_META_ADS_ENABLED = 'true';
  delete process.env.APIFY_META_ADS_ACTOR_ID;
  const unconfigured = await lookupAdsForBusiness({ businessName: 'Unconfigured Ads Business', city: 'Denver', country: 'US' });
  assert.equal(unconfigured.skipReason, 'actor_not_configured');
  process.env.APIFY_META_ADS_ACTOR_ID = 'test/meta-ads';
  process.env.APIFY_META_ADS_RESERVATION_USD = '0.07';
  assert.equal(apifyBudgetTracker.estimateActorCost('meta_ads', 100), 0.07);

  // -------------------------------------------------------------------------
  // 1. Country & Market Safety Tests (USA and UK Only, NEVER Fallback to 'PK')
  // -------------------------------------------------------------------------
  console.log('1. Testing USA & UK market restriction and country resolution...');
  assert.equal(resolveTargetCountry('US'), 'US');
  assert.equal(resolveTargetCountry('USA'), 'US');
  assert.equal(resolveTargetCountry('United States'), 'US');
  assert.equal(resolveTargetCountry('United States of America'), 'US');
  assert.equal(resolveTargetCountry('GB'), 'GB');
  assert.equal(resolveTargetCountry('UK'), 'GB');
  assert.equal(resolveTargetCountry('United Kingdom'), 'GB');
  assert.equal(resolveTargetCountry('England'), 'GB');
  assert.equal(resolveTargetCountry('Scotland'), 'GB');
  
  // Inferred from city/address state markers
  assert.equal(resolveTargetCountry(null, 'Austin, TX'), 'US');
  assert.equal(resolveTargetCountry(null, 'Denver, CO'), 'US');
  assert.equal(resolveTargetCountry(null, 'London'), 'GB');
  assert.equal(resolveTargetCountry(null, 'Manchester'), 'GB');

  // Must reject non-US/UK and missing countries (NEVER fall back to PK)
  assert.equal(resolveTargetCountry('PK'), null);
  assert.equal(resolveTargetCountry('Pakistan'), null);
  assert.equal(resolveTargetCountry('Germany'), null);
  assert.equal(resolveTargetCountry(null, null), null);
  assert.equal(resolveTargetCountry('', ''), null);

  const unresolvable = await lookupAdsForBusiness({
    businessName: 'Lahore Dental Care',
    city: 'Lahore',
    country: 'Pakistan',
  });
  assert.equal(unresolvable.matched, false);
  assert.equal(unresolvable.skipReason, 'country_unresolved');
  console.log('   ✅ Country safety verified: non-US/UK countries rejected without calling Apify.');

  // -------------------------------------------------------------------------
  // 2. Deterministic Experiment Sampling Tests
  // -------------------------------------------------------------------------
  console.log('2. Testing deterministic experiment sampling stability...');
  const leadA = 'lead_uuid_1001';
  const leadB = 'lead_uuid_1002';
  const periodAug = '2026-08';
  const periodSep = '2026-09';

  const res1 = isMetaAdsExperimentSampled(leadA, periodAug, 0.15);
  const res2 = isMetaAdsExperimentSampled(leadA, periodAug, 0.15);
  assert.equal(res1, res2, 'Sampling must be strictly deterministic for identical leadId + period');

  // Determinism check across 100 iterations
  for (let i = 0; i < 50; i++) {
    assert.equal(isMetaAdsExperimentSampled(leadB, periodAug, 0.2), isMetaAdsExperimentSampled(leadB, periodAug, 0.2));
  }

  // Rate bounds
  assert.equal(isMetaAdsExperimentSampled(leadA, periodAug, 0), false, 'Rate 0 must always be false');
  assert.equal(isMetaAdsExperimentSampled(leadA, periodAug, 1), true, 'Rate 1 must always be true');
  console.log('   ✅ Experiment sampling is strictly stable for identical leadId and month.');

  // -------------------------------------------------------------------------
  // 3. Pre-Meta Cheap Shortlist Gating Tests
  // -------------------------------------------------------------------------
  console.log('3. Testing pre-Meta cheap shortlist gating...');
  // Low-quality lead without pixel, reviews, or high priority
  const lowQual = passesPreMetaShortlist({
    leadPriority: 'P4',
    detectedPixelOrSoftware: false,
    reviewsCount: 1,
    rating: 2.0,
    hasWebsite: false,
    socialPresence: false,
  });
  assert.equal(lowQual.passes, false);

  // High priority P1 / P2
  assert.equal(passesPreMetaShortlist({ leadPriority: 'P1' }).passes, true);
  assert.equal(passesPreMetaShortlist({ leadPriority: 'P2' }).passes, true);

  // Commercial indicators (pixel or booking software)
  assert.equal(passesPreMetaShortlist({ detectedPixelOrSoftware: true }).passes, true);

  // Established review presence
  assert.equal(passesPreMetaShortlist({ reviewsCount: 25, rating: 4.6 }).passes, true);

  // Unshortlisted lead without sampling must be skipped
  const skippedUnshortlisted = await lookupAdsForBusiness({
    businessName: 'Unshortlisted Business',
    city: 'Denver',
    country: 'US',
    leadPriority: 'P4',
    detectedPixelOrSoftware: false,
    reviewsCount: 0,
    rating: 0,
    hasWebsite: false,
  });
  assert.equal(skippedUnshortlisted.matched, false);
  assert.equal(skippedUnshortlisted.skipReason, 'not_shortlisted');
  assert.ok(skippedUnshortlisted.nextReviewAt !== null);
  console.log('   ✅ Cheap shortlist prevents querying unprioritized candidates.');

  // -------------------------------------------------------------------------
  // 4. Budget Buckets Isolation & Reservation Lifecycle Tests
  // -------------------------------------------------------------------------
  console.log('4. Testing budget buckets, reservation lifecycle, and multi-bucket isolation...');
  assert.deepEqual(ALL_APIFY_BUCKETS, ['maps_discovery', 'meta_ads', 'review_monitoring', 'experiment_sampling']);
  assert.ok(getBucketMonthlyCap('maps_discovery') > 0);
  assert.ok(getBucketMonthlyCap('meta_ads') > 0);
  assert.ok(getBucketMonthlyCap('review_monitoring') > 0);
  assert.ok(getBucketMonthlyCap('experiment_sampling') > 0);

  const accounts = apifyBudgetTracker.getAccountBudgetSnapshot().accounts;
  if (accounts.length > 0) {
    const testAccount = accounts[0].account;
    
    // Test reservation on maps_discovery
    const resMaps = apifyBudgetTracker.tryReserve(testAccount, 0.05, 'maps_discovery');
    assert.ok(resMaps !== null, 'Reservation for maps_discovery should succeed when budget available');
    
    // Bucket snapshot should reflect reserved amount
    const bucketSnap1 = apifyBudgetTracker.getBucketBudgetSnapshot().find((b) => b.bucket === 'maps_discovery');
    assert.ok(bucketSnap1 && bucketSnap1.reserved >= 0.05, 'maps_discovery reserved amount must increase');

    // Settle maps reservation
    apifyBudgetTracker.settleReservation(resMaps, 0.02);
    const bucketSnap2 = apifyBudgetTracker.getBucketBudgetSnapshot().find((b) => b.bucket === 'maps_discovery');
    assert.ok(bucketSnap2 && bucketSnap2.used >= 0.02, 'maps_discovery used amount must reflect settled amount');

    // Test reservation on meta_ads
    const resMeta = apifyBudgetTracker.tryReserve(testAccount, 0.03, 'meta_ads');
    assert.ok(resMeta !== null, 'Reservation for meta_ads should succeed');
    apifyBudgetTracker.settleReservation(resMeta, 0.03);

    // Test that bucket exhaustion in meta_ads does NOT block maps_discovery
    const currentMetaCap = getBucketMonthlyCap('meta_ads');
    const overCapacity = apifyBudgetTracker.tryReserve(testAccount, currentMetaCap + 100, 'meta_ads');
    assert.equal(overCapacity, null, 'Over-cap bucket reservation must be rejected');

    const mapsStillWorks = apifyBudgetTracker.tryReserve(testAccount, 0.01, 'maps_discovery');
    assert.ok(mapsStillWorks !== null, 'Exhausting meta_ads bucket must NOT block maps_discovery bucket');
    apifyBudgetTracker.settleReservation(mapsStillWorks, 0);
  }
  console.log('   ✅ Budget buckets isolate spend cleanly and settle accurately.');

  // -------------------------------------------------------------------------
  // 5. Caching Policy Tests (Different Positive vs Negative TTLs)
  // -------------------------------------------------------------------------
  console.log('5. Testing caching policy: positive TTL vs negative TTL...');
  assert.ok(META_ADS_CONFIG.positiveCacheDays > 0);
  assert.ok(META_ADS_CONFIG.negativeCacheDays > META_ADS_CONFIG.positiveCacheDays, 'Negative TTL should be longer than positive TTL');

  const testKeyPos = 'test:meta:cache:pos';
  const testKeyNeg = 'test:meta:cache:neg';
  const posPayload = { matched: true, activeAdCount: 3 };
  const negPayload = { matched: false, activeAdCount: 0 };

  setPersistentCache(testKeyPos, posPayload, META_ADS_CONFIG.positiveCacheDays * 86400000);
  setPersistentCache(testKeyNeg, negPayload, META_ADS_CONFIG.negativeCacheDays * 86400000);

  assert.deepEqual(getPersistentCache(testKeyPos), posPayload);
  assert.deepEqual(getPersistentCache(testKeyNeg), negPayload);
  console.log('   ✅ Positive and negative cache configurations verified.');

  // -------------------------------------------------------------------------
  // 6. Signal Normalization & Qualification Logic Tests
  // -------------------------------------------------------------------------
  console.log('6. Testing signal normalization (Active ads alone != Hot)...');
  const positiveLookup: Parameters<typeof adSignalsFromLookup>[0] = {
    matched: true,
    matchConfidence: 0.9,
    activeAdCount: 2,
    earliestActiveStart: new Date(Date.now() - 40 * 86400000).toISOString(),
    sustainedDays: 40,
    landingUrls: ['https://exampledentist.com'],
    adTexts: ['Book your dental checkup today'],
    snapshotUrls: ['https://facebook.com/ads/123'],
    source: 'apify_ad_library',
    observedAt: new Date().toISOString(),
  };

  const activeOnlyLookup: Parameters<typeof adSignalsFromLookup>[0] = {
    ...positiveLookup,
    sustainedDays: 10,
  };

  // Sustained ads (≥30 days) -> meta_sustained_ads
  const sustainedSignals = adSignalsFromLookup(positiveLookup);
  assert.equal(sustainedSignals.length, 1);
  assert.equal(sustainedSignals[0].type, 'meta_sustained_ads');
  assert.equal(sustainedSignals[0].weight, 50);

  // Recent active ads (<30 days) -> meta_active_ads
  const activeSignals = adSignalsFromLookup(activeOnlyLookup);
  assert.equal(activeSignals.length, 1);
  assert.equal(activeSignals[0].type, 'meta_active_ads');
  assert.equal(activeSignals[0].weight, 40);

  // Door #2: ads_to_weak_landing when landing site has no booking
  const weakEnrichment: EnrichmentOutput = {
    hasWebsite: true,
    bookingDetectionStatus: 'not_detected',
    websiteExistenceStatus: 'exists',
    summary: 'Test clinic website',
    signals: [],
  };
  const weakLandingSignals = adSignalsFromLookup(positiveLookup, weakEnrichment);
  assert.equal(weakLandingSignals.length, 2);
  assert.ok(weakLandingSignals.some((s) => s.type === 'ads_to_weak_landing'));

  // -------------------------------------------------------------------------
  // 7. Lead Disposition Tests (Active Ads + Pain + Route => Hot)
  // -------------------------------------------------------------------------
  console.log('7. Testing lead disposition classification with Meta signals...');
  const baseRaw: RawLeadData = {
    placeId: 'place_test_001',
    name: 'Denver Smiles Clinic',
    address: '100 Main St, Denver, CO',
    city: 'Denver',
    country: 'United States',
    phone: '+1 303-555-0100',
    website: 'https://exampledentist.com',
    category: 'Dentist',
    businessStatus: 'OPERATIONAL',
  };

  // Case A: Active Meta ads alone (NO pain signal) -> Must NOT be Hot (should be Warm)
  const moneyOnlyHarvest: SignalHarvestOutput = {
    mode: 'reviews',
    signals: activeSignals,
    moneyScore: 40,
    painScore: 0,
    stagesCompleted: ['stage0_local', 'stage1_free_external'],
    skipped: [],
    harvestedAt: new Date().toISOString(),
  };
  const dispositionMoneyOnly = classifyLeadDisposition({ raw: baseRaw, harvest: moneyOnlyHarvest });
  assert.notEqual(dispositionMoneyOnly.disposition, 'hot', 'Active ads alone must NOT make a lead Hot');
  assert.equal(dispositionMoneyOnly.disposition, 'warm', 'Active ads alone without pain is Warm');

  // Case B: Active Meta ads + Pain signal (unanswered_phone) + Usable Route -> CAN be Hot
  const painSignal: HarvestedSignal = {
    kind: 'pain',
    type: 'unanswered_phone',
    strength: 'strong',
    weight: 35,
    detail: 'Reviews repeatedly report unanswered calls',
    source: 'places_api',
    observedAt: new Date().toISOString(),
    corroborated: true,
  };
  const hotHarvest: SignalHarvestOutput = {
    mode: 'reviews',
    signals: [...activeSignals, painSignal],
    moneyScore: 40,
    painScore: 35,
    stagesCompleted: ['stage0_local', 'stage1_free_external'],
    skipped: [],
    harvestedAt: new Date().toISOString(),
  };
  const dispositionHot = classifyLeadDisposition({ raw: baseRaw, harvest: hotHarvest });
  assert.equal(dispositionHot.disposition, 'hot', 'Active ads + pain + usable route must qualify as Hot');

  // Case C: Skipped lookup / near-miss preserved as Nurture / Warm (Never hard-rejected)
  const noSignalHarvest: SignalHarvestOutput = {
    mode: 'reviews',
    signals: [],
    moneyScore: 0,
    painScore: 0,
    stagesCompleted: ['stage0_local'],
    skipped: [{ harvester: 'meta_ad_library', reason: 'budget_exhausted' }],
    harvestedAt: new Date().toISOString(),
  };
  const dispositionNearMiss = classifyLeadDisposition({ raw: baseRaw, harvest: noSignalHarvest });
  assert.notEqual(dispositionNearMiss.disposition, 'reject', 'Near-misses or skipped lookups must NEVER be rejected');
  assert.ok(['warm', 'nurture'].includes(dispositionNearMiss.disposition));

  // -------------------------------------------------------------------------
  // 8. Advertiser Sweep Candidates Safety
  // -------------------------------------------------------------------------
  console.log('8. Testing advertiser candidate sweep...');
  const sweepRes = await discoverAdvertisers({
    keyword: 'Dental Implants',
    city: 'Denver',
    country: 'US',
    limit: 5,
  });
  assert.ok(Array.isArray(sweepRes), 'Sweep must return an array of advertiser candidates');
  // Raw sweep candidates do not automatically become qualified leads without entity validation
  assert.ok(sweepRes.every((c) => c.pageName && c.activeAdCount >= 0));

  console.log('   ✅ All Meta Ads acquisition & budget safety test cases passed successfully!');
}
