/**
 * These tests use mocked Apify responses by default and consume ZERO API credits.
 * Live verification tests exist but are gated behind RUN_LIVE_APIFY_TESTS=true
 * and must never run automatically or in CI.
 */

import dotenv from 'dotenv';
import { runFinderAgent } from '../agents/finder';
import { apifyBudgetTracker } from '../lib/budget/apifyBudgetTracker';
import { runGoogleMapsActor } from '../lib/budget/apifyClient';

dotenv.config();

async function runApifyIntegrationTests() {
  console.log(`\n========================================================================`);
  console.log(` APIFY GOOGLE MAPS SCRAPER INTEGRATION TEST SUITE (MOCKED BY DEFAULT)`);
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

  // ---------------------------------------------------------------------------
  // TEST 1: Default Mocked Apify Discovery Run ($0 cost)
  // ---------------------------------------------------------------------------
  console.log('1. Testing Apify Google Maps Scraper discovery path with mocked responses ($0 cost)...');
  process.env.APIFY_USE_MOCKS = 'true';
  process.env.APIFY_ACCOUNT_MONTHLY_BUDGET_USD = '50';
  process.env.APIFY_NAME1_MONTHLY_BUDGET_USD = '50';
  process.env.APIFY_MONTHLY_BUDGET_USD = '100';
  process.env.APIFY_MAX_RESULTS_PER_QUERY = '3';
  process.env.APIFY_MAX_QUERIES_PER_CATEGORY = '2';

  try {
    const initialSpend = apifyBudgetTracker.getCurrentMonthSpend();
    console.log(`   Initial Month Spend: $${initialSpend.toFixed(4)} USD`);

    const leads = await runFinderAgent({ category: 'Dentist', city: 'Denver, CO', country: 'United States', limit: 3 });

    assert(Array.isArray(leads), 'runFinderAgent returns an array of leads');
    assert(leads.length > 0, `Discovered ${leads.length} leads via mocked Apify flow`);

    if (leads.length > 0) {
      const first = leads[0];
      assert(first.discoverySource === 'apify_google_maps', 'discoverySource is set to "apify_google_maps"');
      assert(first.isEstimatedFromHeuristic === false, 'isEstimatedFromHeuristic is set to false');
      assert(Boolean(first.placeId), `placeId present (${first.placeId})`);
      assert(Boolean(first.name), `business name present (${first.name})`);
      assert(Boolean(first.address), `address present (${first.address})`);

      const hasRichFields =
        first.openingHours !== undefined ||
        first.businessStatus !== undefined ||
        first.googleMapsUrl !== undefined;

      assert(hasRichFields, 'Rich Google Maps fields from step 5 are present on Apify lead');
    }

    const updatedSpend = apifyBudgetTracker.getCurrentMonthSpend();
    console.log(`   Updated Month Spend: $${updatedSpend.toFixed(4)} USD`);
    assert(updatedSpend === initialSpend, 'Mocked test consumed ZERO dollars ($0 spend)');
  } catch (err: any) {
    assert(false, 'Mocked Apify discovery path completed without throwing', err.message || String(err));
  }

  // ---------------------------------------------------------------------------
  // TEST 2: Fallback to Web/Social Discovery when Apify is unset
  // ---------------------------------------------------------------------------
  console.log('\n2. Testing automatic fallback to Web & Social discovery when Apify tokens are unset...');
  const savedTokens: Record<string, string | undefined> = {};
  const tokenKeys = Object.keys(process.env).filter((k) => k.startsWith('APIFY_') && (k.endsWith('_API_TOKEN') || k.endsWith('_TOKEN')));
  for (const k of tokenKeys) {
    savedTokens[k] = process.env[k];
    delete process.env[k];
  }
  delete process.env.APIFY_USE_MOCKS;
  try {
    const fallbackLeads = await runFinderAgent({ category: 'Dentist', city: 'Denver, CO', country: 'United States', limit: 2 });

    assert(Array.isArray(fallbackLeads), 'Fallback runFinderAgent returns an array');
    assert(fallbackLeads.length >= 0, `Fallback returned ${fallbackLeads.length} leads without error`);
    assert(fallbackLeads.every((lead) => lead.discoverySource !== 'apify_google_maps'), 'Fallback does not label non-Apify results as Apify discoveries');
  } catch (err: any) {
    assert(false, 'Fallback discovery completed without throwing', err.message || String(err));
  } finally {
    for (const k of tokenKeys) {
      if (savedTokens[k]) process.env[k] = savedTokens[k];
    }
  }

  // ---------------------------------------------------------------------------
  // TEST 3: Gated Live Verification Test (OPT-IN ONLY: RUN_LIVE_APIFY_TESTS=true)
  // ---------------------------------------------------------------------------
  console.log('\n3. Testing Gated Live Apify Google Maps Verification...');
  if (process.env.RUN_LIVE_APIFY_TESTS !== 'true') {
    console.log(
      '   Skipping live Apify test — set RUN_LIVE_APIFY_TESTS=true to run against the real API and incur real cost'
    );
  } else {
    console.log('   RUN_LIVE_APIFY_TESTS=true detected. Executing minimal live verification test (maxResults = 1)...');
    const estimatedCost = apifyBudgetTracker.estimateCost(1);
    console.log(`   Estimated cost for live test: $${estimatedCost.toFixed(4)} USD`);

    if (estimatedCost >= 0.05) {
      assert(false, 'Live test setup failed: estimated cost exceeds maximum safety cap of $0.05 USD');
    } else {
      try {
        const liveRes = await runGoogleMapsActor('Dentist', 'Denver, CO', 1);
        assert(Array.isArray(liveRes.results), 'Live Google Maps actor call returned results array');
        assert(liveRes.results.length > 0, 'Live Google Maps actor returned at least 1 real place');
      } catch (liveErr: any) {
        assert(false, 'Live Google Maps actor execution failed', liveErr.message || String(liveErr));
      }
    }
  }

  console.log(`\n========================================================================`);
  console.log(` APIFY INTEGRATION TEST RESULTS: ${passed} Passed, ${failed} Failed`);
  console.log(`========================================================================\n`);

  if (failed > 0) {
    process.exit(1);
  }
}

runApifyIntegrationTests().catch((err) => {
  console.error('Fatal Apify integration test error:', err);
  process.exit(1);
});
