import { validateGoldenDataset, getEvaluatableSubset, GoldenEntryLike } from './validateGoldenDataset';
import { prepareAblationFixtures, computeVariantMetrics, evaluateLead, EvalResult } from './runEval';
import { AblationVariant, GoldenLabels } from './goldenTypes';
import { RawLeadData, EnrichmentOutput } from '../src/types';

function runTests() {
  console.log(`\n========================================================================`);
  console.log(` SCIENTIFIC EVALUATION, PROVENANCE & ABLATION TEST SUITE`);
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

  // TEST 1: Provenance Rejection - Claims Adjudicated with <2 reviewers or placeholder reviewer IDs
  console.log('1. Testing Provenance Validation & Adjudication Rules...');
  const fakeAdjudicatedEntry: GoldenEntryLike = {
    id: 'test_fake_01',
    raw: { placeId: 'p1', name: 'Fake Clinic', address: '123 Main', city: 'Austin, TX', isSynthetic: false },
    enrichment: { hasWebsite: false, websiteQuality: 'none', sslStatus: 'none', mobileOptimizedHint: false, hasBookingOrPayment: false, detectedSocials: [], signals: [], summary: '' },
    humanScore: 80,
    labels: {
      schemaVersion: 2,
      tier: 'adjudicated',
      eligibility: 'eligible',
      websiteQuality: 'none',
      buyingIntent: 'high',
      commercialValue: 'high',
      decisionMakerAccess: 'high',
      reachability: 'high',
      overallLeadQuality: 'high_priority',
      scoreRange: { min: 75, max: 85 },
      outreachAngle: { allowed: true, primary: 'Test angle', prohibitedClaims: [] },
      evidence: [{ field: 'websiteQuality', source: 'operator_observation', observed: 'No site found.', confidence: 'high' }],
      annotation: {
        reviewerIds: ['generated_provisional'], // Single placeholder reviewer!
        reviewedAt: '2026-08-19T00:00:00Z',
        adjudicated: true, // Claims adjudication falsely
        provisional: false,
        sourceSnapshotId: 'snap_01',
      },
    },
  };

  const validationReport = validateGoldenDataset([fakeAdjudicatedEntry], true);
  assert(validationReport.errors.length >= 1, 'Rejects record claiming adjudicated=true with fewer than 2 reviewers / placeholder reviewer ID');
  assert(validationReport.errors.some((e) => e.includes('placeholder/generated reviewer IDs')), 'Identifies placeholder reviewer ID violation');

  // TEST 2: Synthetic Records Excluded from Default Headline Metrics
  console.log('\n2. Testing Dataset Tier Filtering (Synthetic Exclusion)...');
  const sampleCorpus: GoldenEntryLike[] = [
    {
      id: 'reviewed_01',
      raw: { placeId: 'r1', name: 'Real Reviewed Lead', address: 'Austin, TX', isSynthetic: false },
      enrichment: { hasWebsite: true, websiteQuality: 'poor', sslStatus: 'http_only', mobileOptimizedHint: false, hasBookingOrPayment: false, detectedSocials: [], signals: [], summary: '' },
      labels: {
        schemaVersion: 2,
        tier: 'reviewed',
        eligibility: 'eligible',
        websiteQuality: 'poor',
        buyingIntent: 'high',
        commercialValue: 'high',
        decisionMakerAccess: 'high',
        reachability: 'high',
        overallLeadQuality: 'high_priority',
        scoreRange: { min: 70, max: 90 },
        outreachAngle: { allowed: true, primary: 'Test', prohibitedClaims: [] },
        evidence: [{ field: 'websiteQuality', source: 'website_crawl', observed: 'HTTP only site.', confidence: 'high' }],
        annotation: { reviewerIds: ['human_operator_1'], reviewedAt: '2026-08-19T00:00:00Z', adjudicated: false, provisional: true, sourceSnapshotId: 'snap_r1' },
      },
    },
    {
      id: 'synthetic_01',
      raw: { placeId: 's1', name: 'Synthetic Generated Lead', address: 'Austin, TX', isSynthetic: true },
      enrichment: { hasWebsite: false, websiteQuality: 'none', sslStatus: 'none', mobileOptimizedHint: false, hasBookingOrPayment: false, detectedSocials: [], signals: [], summary: '' },
      labels: {
        schemaVersion: 2,
        tier: 'synthetic',
        eligibility: 'eligible',
        websiteQuality: 'none',
        buyingIntent: 'high',
        commercialValue: 'high',
        decisionMakerAccess: 'high',
        reachability: 'high',
        overallLeadQuality: 'high_priority',
        scoreRange: { min: 75, max: 95 },
        outreachAngle: { allowed: true, primary: 'Test', prohibitedClaims: [] },
        evidence: [{ field: 'websiteQuality', source: 'operator_observation', observed: 'No site found.', confidence: 'high' }],
        annotation: { reviewerIds: ['generator_provisional_v2'], reviewedAt: '2026-08-19T00:00:00Z', adjudicated: false, provisional: true, sourceSnapshotId: 'snap_s1' },
      },
    },
  ];

  const defaultSubset = getEvaluatableSubset(sampleCorpus, { includeSynthetic: false, includeProvisional: false });
  assert(defaultSubset.length === 0, 'Default evaluation subset excludes provisional records even when tier is incorrectly marked reviewed');

  const smokeTestSubset = getEvaluatableSubset(sampleCorpus, { includeSynthetic: true, includeProvisional: true });
  assert(smokeTestSubset.length === 2, 'Explicit smoke-test mode includes synthetic fixtures for pipeline coverage');

  // TEST 3: Executable Ablation Variants Actually Alter Pipeline Inputs
  console.log('\n3. Testing Executable Ablation Variant Behavioral Alterations...');
  const baseRaw: RawLeadData = {
    placeId: 'test_p1',
    name: 'Metro Dental Studio',
    category: 'Dental Clinics',
    address: '100 Main St, Austin, TX',
    city: 'Austin, TX',
    phone: '+1 512 555 0100',
    website: null,
    discoverySources: ['google_maps', 'web_search', 'social_first'],
    commercialEligibility: 'excluded',
  };

  const baseEnrichment: EnrichmentOutput = {
    hasWebsite: false,
    websiteQuality: 'none',
    sslStatus: 'none',
    mobileOptimizedHint: false,
    hasBookingOrPayment: false,
    detectedSocials: ['Instagram', 'WhatsApp'],
    signals: [
      'Owner managing direct patient intake on WhatsApp',
      'Unindexed search query match verified on web search',
      'Timing urgency high for website setup',
    ],
    summary: 'Test clinic summary',
  };

  // without_buyer_intelligence
  const biAblation = prepareAblationFixtures(baseRaw, baseEnrichment, 'without_buyer_intelligence');
  assert(!biAblation.enrichment.signals.some((s) => /owner|decision maker|timing|urgency/i.test(s)), 'without_buyer_intelligence strips buyer intelligence & timing signals');

  // without_social_enrichment
  const socAblation = prepareAblationFixtures(baseRaw, baseEnrichment, 'without_social_enrichment');
  assert(socAblation.enrichment.detectedSocials.length === 0, 'without_social_enrichment strips detected social profiles');
  assert(!socAblation.enrichment.signals.some((s) => /instagram|whatsapp/i.test(s)), 'without_social_enrichment strips social signals');

  // without_web_search
  const webAblation = prepareAblationFixtures(baseRaw, baseEnrichment, 'without_web_search');
  assert(!webAblation.raw.discoverySources?.includes('web_search'), 'without_web_search removes web_search discovery sources');

  // without_eligibility
  const eligAblation = prepareAblationFixtures(baseRaw, baseEnrichment, 'without_eligibility');
  assert(eligAblation.raw.commercialEligibility === 'excluded', 'without_eligibility preserves observed eligibility evidence while bypassing the gate');

  const dedupeAblation = prepareAblationFixtures(baseRaw, baseEnrichment, 'without_deduplication');
  assert(JSON.stringify(dedupeAblation) === JSON.stringify({ raw: baseRaw, enrichment: baseEnrichment }), 'without_deduplication does not silently rewrite candidate identity data');

  // TEST 4: Deduplication Pair Structure Validation
  console.log('\n4. Testing Deduplication Pair Cohort Structure...');
  const dedupeEntryA: GoldenEntryLike = {
    id: 'dedupe_test_01a',
    raw: { placeId: 'd1', name: 'Highland Dental', address: 'Austin, TX', isSynthetic: true },
    enrichment: { hasWebsite: true, websiteQuality: 'poor', sslStatus: 'https', mobileOptimizedHint: false, hasBookingOrPayment: false, detectedSocials: [], signals: [], summary: '' },
    labels: {
      schemaVersion: 2,
      tier: 'synthetic',
      eligibility: 'eligible',
      websiteQuality: 'poor',
      buyingIntent: 'high',
      commercialValue: 'high',
      decisionMakerAccess: 'high',
      reachability: 'high',
      overallLeadQuality: 'high_priority',
      scoreRange: { min: 75, max: 90 },
      outreachAngle: { allowed: true, primary: 'Test', prohibitedClaims: [] },
      evidence: [{ field: 'websiteQuality', source: 'website_crawl', observed: 'Site found', confidence: 'high' }],
      annotation: { reviewerIds: ['generator_ablation_v2'], reviewedAt: '2026-08-19T00:00:00Z', adjudicated: false, provisional: true, sourceSnapshotId: 'snap_d1' },
      ablationTarget: 'deduplication',
      dedupeInfo: {
        duplicateGroupId: 'group_test_01',
        pairId: 'dedupe_test_01b',
        expectedRelationship: 'exact_duplicate',
        matchEvidence: ['phone_match', 'normalized_address_match'],
        shouldMerge: true,
        canonicalId: 'dedupe_test_01a',
      },
    },
  };

  const dedupeReport = validateGoldenDataset([dedupeEntryA], true);
  assert(dedupeReport.errors.length === 0, 'Deduplication cohort record with structured dedupeInfo passes validation without errors');

  // TEST 5: Telemetry Cost Accounting (Honest unknown reporting when live unmetered)
  console.log('\n5. Testing Honest Telemetry Cost Reporting...');
  const mockResults: EvalResult[] = [
    {
      id: 'res_01',
      name: 'Test Business',
      category: 'Dental',
      city: 'Austin, TX',
      humanScore: 85,
      humanNotes: '',
      scoringScore: 82,
      priority: 'high_priority',
      evidenceConfidence: 85,
      scoringSubscores: { websiteOpportunity: 20, commercialValue: 15, abilityToPay: 15, buyingIntentTiming: 12, reachability: 8, decisionMakerAccess: 8, serviceFit: 4 },
      scoringReasoning: '',
      arbiterAgrees: true,
      arbiterAdjustedScore: null,
      arbiterReasoning: '',
      arithmeticMismatch: false,
      finalAgentScore: 82,
      error: 3,
      thresholdMatch: true,
      scoreInRange: true,
      structuredLabels: true,
      latencyMs: 120,
    },
  ];

  const metrics = computeVariantMetrics(mockResults, 'full');
  assert(metrics.totalTokensUsed === 'unknown', 'Token usage reported as unknown when live telemetry is unavailable');
  assert(metrics.estimatedCostUsd === 'unknown', 'Cost reported as unknown rather than fabricated hardcoded numbers');

  // TEST 6: Dry-Run Offline Lead Evaluation
  console.log('\n6. Testing Offline Dry-Run Evaluation Loop...');
  const dryRunPromise = evaluateLead(sampleCorpus[0] as any, 'without_arbiter', true);
  dryRunPromise.then((res) => {
    assert(res.finalAgentScore === res.scoringScore, 'without_arbiter variant sets finalAgentScore directly to scoringScore');
    assert(res.thresholdMatch === true, 'Dry-run evaluation computes thresholdMatch accurately');
    console.log(`\n========================================================================`);
    console.log(` SCIENTIFIC HARNESS TESTS: ${passed} Passed, ${failed} Failed`);
    console.log(`========================================================================\n`);
  });
}

runTests();
