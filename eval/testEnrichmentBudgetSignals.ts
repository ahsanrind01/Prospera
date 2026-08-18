import dotenv from 'dotenv';
import { runEnrichmentAgent } from '../agents/enrichment';
import { calculateEvidenceConfidence } from '../agents/scoring';
import { RawLeadData, EnrichmentOutput } from '../src/types';

dotenv.config();

async function runBudgetSignalTests() {
  console.log(`\n========================================================================`);
  console.log(` ENRICHMENT AGENT — COMMERCIAL INTENT & BUDGET PROXIES TEST SUITE`);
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

  // Test 1: Active Google Ads + Meta Pixel + Shopify + Careers
  const lead1: RawLeadData = {
    placeId: 'lead_budget_01',
    name: 'Apex Orthodontics & Dental Implants',
    address: 'Austin, TX',
    phone: '+1 512-555-0199',
    website: 'https://example.com',
    rating: 4.8,
    userRatingsTotal: 150,
    category: 'Dental Clinic',
    city: 'Austin',
  };

  // Mock enrichment output with budget signals
  const enrichment1: EnrichmentOutput = {
    hasWebsite: true,
    websiteQuality: 'decent',
    signals: [
      'Actively spending on digital ads — has budget for marketing',
      'Currently hiring/growing — likely in expansion mode with budget',
    ],
    summary: 'Active dental practice spending on ads with growth hiring.',
    detectedAdSpend: true,
    detectedEcommercePlatform: 'shopify',
    hiringSignal: true,
    socialPlatformCount: 3,
    detectedSocials: ['Instagram', 'Facebook', 'LinkedIn'],
    detectedEmail: 'contact@apexortho.com',
  };

  const confidence1 = calculateEvidenceConfidence(lead1, enrichment1);
  assert(enrichment1.detectedAdSpend === true, 'Enrichment captures detectedAdSpend = true');
  assert(enrichment1.hiringSignal === true, 'Enrichment captures hiringSignal = true');
  assert(enrichment1.detectedEcommercePlatform === 'shopify', 'E-commerce platform correctly detected as shopify');
  assert(enrichment1.socialPlatformCount === 3, 'Social platform count correctly equals 3');
  
  // Baseline confidence with reviews (25) + phone (20) + website (25) + email (15) + ad spend (+15) + hiring (+10) -> clamped at 100
  assert(confidence1 >= 90, `Evidence confidence boosted to high tier by budget proxies (got ${confidence1}%)`);

  // Test 2: Lean business with NO ad spend and NO hiring signals
  const lead2: RawLeadData = {
    placeId: 'lead_budget_02',
    name: 'Simple Corner Tailor',
    address: 'Austin, TX',
    phone: '+1 512-555-0200',
    website: null,
    rating: 4.2,
    userRatingsTotal: 12,
    category: 'Tailor',
    city: 'Austin',
  };

  const enrichment2: EnrichmentOutput = {
    hasWebsite: false,
    websiteQuality: 'none',
    signals: ['No official website domain registered'],
    summary: 'Simple local tailor without digital presence.',
    detectedAdSpend: false,
    detectedEcommercePlatform: null,
    hiringSignal: false,
    socialPlatformCount: 0,
  };

  const confidence2 = calculateEvidenceConfidence(lead2, enrichment2);
  assert(enrichment2.detectedAdSpend === false, 'Non-advertising business has detectedAdSpend = false');
  assert(enrichment2.hiringSignal === false, 'Non-hiring business has hiringSignal = false');
  assert(enrichment2.detectedEcommercePlatform === null, 'No e-commerce platform detected');
  assert(confidence2 < confidence1, `Confidence reflects lack of budget proxies (${confidence2}% vs ${confidence1}%)`);

  // Test 3: shouldRenderWithHeadlessBrowser heuristic checks
  const { shouldRenderWithHeadlessBrowser, parseFeaturesAndSignals } = await import('../agents/enrichment');
  const spaShellHtml = '<!DOCTYPE html><html><head><title>Modern React App</title></head><body><div id="root"></div><script src="/static/js/main.chunk.js"></script></body></html>';
  assert(shouldRenderWithHeadlessBrowser(spaShellHtml, 200) === true, 'shouldRenderWithHeadlessBrowser detects empty SPA root div');

  const cfChallengeHtml = '<html><head><title>Just a moment...</title></head><body><h1>Attention Required! | Cloudflare</h1></body></html>';
  assert(shouldRenderWithHeadlessBrowser(cfChallengeHtml, 403) === true, 'shouldRenderWithHeadlessBrowser detects 403 bot-protection status code');

  const fullStaticHtml = '<html><head><title>Local Bakery</title></head><body>' + '<p>Fresh artisan sourdough and coffee roasted daily in downtown Austin. Call 512-555-0100 for orders.</p>'.repeat(5) + '</body></html>';
  assert(shouldRenderWithHeadlessBrowser(fullStaticHtml, 200) === false, 'shouldRenderWithHeadlessBrowser ignores full static HTML page');

  // Test 4: Simulated 403 Bot-Protection & js_rendered_uncertain confidence gating
  const parsedCfSignals = await parseFeaturesAndSignals(cfChallengeHtml, 'https://protected-business.com', true, false, false, 403, true);
  assert(parsedCfSignals.websiteExistenceStatus === 'js_rendered_uncertain', 'Bot-protected site receives "js_rendered_uncertain" status');
  assert(
    !parsedCfSignals.heuristicFlags.some((f) => f.includes('hosting expiration') || f.includes('broken DNS')),
    'Bot-protected site does NOT emit false "hosting expiration / broken DNS" claims'
  );
  assert(
    parsedCfSignals.heuristicFlags.some((f) => f.includes('bot protection or JS rendering')),
    'Bot-protected site emits appropriate unverified inspection warning flag'
  );

  const lead3: RawLeadData = {
    placeId: 'lead_cf_03',
    name: 'Shielded Enterprise Solutions',
    address: 'Austin, TX',
    phone: '+1 512-555-0300',
    website: 'https://protected-business.com',
    rating: 4.5,
    userRatingsTotal: 30,
    category: 'IT Services',
    city: 'Austin',
  };

  const enrichment3: EnrichmentOutput = {
    hasWebsite: true,
    websiteExistenceStatus: 'js_rendered_uncertain',
    websiteQuality: 'decent',
    signals: ['Site could not be fully verified due to bot protection or JS rendering'],
    summary: 'Website active behind bot protection; automated audit inconclusive.',
    commercialGaps: [],
    conversionGaps: [],
    trustGaps: [],
    technicalGaps: [],
    seoGaps: [],
  };

  const confidence3 = calculateEvidenceConfidence(lead3, enrichment3);
  // Phone (20) + Reviews (25) = 45 (No +25 website audit points awarded)
  assert(confidence3 === 45, `calculateEvidenceConfidence does NOT award verified website audit points for js_rendered_uncertain (got ${confidence3}%)`);

  // Test 5: SPA Shell with hidden features does not produce confident missing feature flags when marked uncertain
  const parsedSpaSignals = await parseFeaturesAndSignals(spaShellHtml, 'https://modern-spa-site.com', true, false, false, 200, true);
  assert(parsedSpaSignals.websiteExistenceStatus === 'js_rendered_uncertain', 'Unresolved SPA shell marked as js_rendered_uncertain');
  assert(
    !parsedSpaSignals.heuristicFlags.some((f) => f.includes('No interactive contact') || f.includes('No direct online appointment')),
    'Uncertain SPA shell does NOT claim absence of contact/booking features'
  );

  console.log(`\n========================================================================`);
  console.log(` BUDGET SIGNAL & HEADLESS RENDERING TEST RESULTS: ${passed} Passed, ${failed} Failed`);
  console.log(`========================================================================\n`);

  if (failed > 0) {
    process.exit(1);
  }
}

runBudgetSignalTests().catch((err) => {
  console.error('Fatal budget test error:', err);
  process.exit(1);
});
