import dotenv from 'dotenv';
import { discoverWebSearchLeads } from '../agents/webSearchFinder';
import { runFinderAgent } from '../agents/finder';
import { runEnrichmentAgent } from '../agents/enrichment';
import { normalizeName } from '../lib/dedupe';
import { RawLeadData } from '../src/types';

dotenv.config();

async function runWebSearchFinderTests() {
  console.log(`\n========================================================================`);
  console.log(` WEB SEARCH FINDER & MULTI-SOURCE DISCOVERY TEST SUITE`);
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

  // 1. Test Shared Dedupe Logic
  console.log('1. Testing shared normalizeName deduplication logic...');
  assert(normalizeName('The Coffee House, LLC') === 'thecoffeehousellc', 'normalizeName strips punctuation & lowercase');
  assert(normalizeName('  Austin Roofing & Solar!  ') === 'austinroofingsolar', 'normalizeName cleans spaces & symbols');
  assert(normalizeName('') === '', 'normalizeName handles empty string');

  // 2. Test discoverWebSearchLeads function
  console.log('\n2. Testing discoverWebSearchLeads for "Emergency Plumber" in "Austin, TX"...');
  const webLeads = await discoverWebSearchLeads('Emergency Plumber', 'Austin, TX', 3);
  assert(Array.isArray(webLeads), 'discoverWebSearchLeads returns an array');
  
  if (webLeads.length > 0) {
    const first = webLeads[0];
    assert(typeof first.name === 'string' && first.name.length > 0, 'Lead has valid business name');
    assert(first.isSynthetic === false, 'Lead is marked isSynthetic = false');
    assert(first.socialDiscovery !== undefined, 'Lead includes socialDiscovery metadata');
    assert(first.socialDiscovery?.discoverySource === 'web_search', 'discoverySource is marked as "web_search"');
    assert(typeof first.placeId === 'string' && first.placeId.startsWith('web_search_'), 'placeId starts with web_search_ prefix');
    console.log(`   Found web search lead: "${first.name}" | Website: ${first.website || 'None'} | Source: ${first.socialDiscovery?.discoverySource}`);
  } else {
    console.log('   (Note: Network/search returned 0 results or was rate-limited gracefully)');
  }

  // 3. Test Full Multi-Source Discovery Pipeline via runFinderAgent
  console.log('\n3. Testing runFinderAgent multi-source discovery aggregation...');
  const finderResults = await runFinderAgent({
    category: 'Commercial Roofing Contractor',
    city: 'Denver, CO',
    limit: 2,
  });

  assert(Array.isArray(finderResults), 'runFinderAgent returns an array of RawLeadData');
  assert(finderResults.length > 0, `runFinderAgent returned ${finderResults.length} leads`);
  
  const sources = new Set(finderResults.map((l) => l.socialDiscovery?.discoverySource).filter(Boolean));
  console.log(`   Sources represented in candidate pool: ${Array.from(sources).join(', ')}`);

  // 4. Test Enrichment of a Web Search Discovered Lead
  console.log('\n4. Testing runEnrichmentAgent on a web search lead...');
  const sampleWebLead: RawLeadData = {
    placeId: 'web_search_denver_apex_roofing_123',
    name: 'Apex Mountain Roofing',
    address: 'Denver, CO',
    phone: '+1 303-555-4822',
    website: 'http://apexmountainroofing-co.com',
    category: 'Roofing Contractor',
    city: 'Denver',
    isSynthetic: false,
    socialDiscovery: {
      discoverySource: 'web_search',
    },
  };

  const enriched = await runEnrichmentAgent(sampleWebLead);
  assert(typeof enriched.hasWebsite === 'boolean', 'Enrichment successfully evaluated web search lead website');
  assert(Array.isArray(enriched.signals), 'Enrichment generated signals array');

  // 5. Test LLM Category Classification & Caching
  console.log('\n5. Testing LLM Category Classification & Taxonomy Caching...');
  const { mapCategoryToGeoapify, categoryClassificationCache } = await import('../agents/finder');
  
  // Fast path check
  const dentistCategory = await mapCategoryToGeoapify('Cosmetic Dentistry');
  assert(dentistCategory.includes('healthcare.dentist'), 'Fast path maps dentist category correctly');

  // Unmatched category triggering LLM classification
  const photoCategory = await mapCategoryToGeoapify('Photography Studio');
  assert(typeof photoCategory === 'string' && photoCategory.length > 0, 'Unmatched category returns classified Geoapify taxonomy');
  assert(categoryClassificationCache.has('photography studio'), 'Classified category is cached in-memory');
  assert(!photoCategory.includes('entertainment,tourism') || photoCategory.includes('service.photography') || photoCategory.includes('commercial'), 'Specific taxonomy selected instead of raw catch-all');

  // 6. Test DuckDuckGo Blocking / CAPTCHA Detection
  console.log('\n6. Testing Search Blocking & CAPTCHA Detection...');
  const { isSearchResponseBlocked } = await import('../agents/webSearchFinder');
  assert(isSearchResponseBlocked('<html><body><h1>Attention Required! | Cloudflare</h1></body></html>', 403) === true, 'isSearchResponseBlocked detects 403 status');
  assert(isSearchResponseBlocked('<html><body>Please complete the captcha to continue</body></html>', 200) === true, 'isSearchResponseBlocked detects CAPTCHA text');
  assert(isSearchResponseBlocked('<html><body>' + '<div class="result__body"><a class="result__title">Real Result</a></div>'.repeat(3) + '</body></html>', 200) === false, 'isSearchResponseBlocked ignores valid search result HTML');

  // 7. Test calculateEvidenceConfidence Heuristic Cap (+10 max)
  console.log('\n7. Testing calculateEvidenceConfidence for heuristic leads...');
  const { calculateEvidenceConfidence } = await import('../agents/scoring');
  
  const heuristicLead: RawLeadData = {
    placeId: 'lead_heur_01',
    name: 'Viral Social Bakery',
    address: 'Austin, TX',
    phone: '+1 512-555-0199',
    website: null,
    rating: 4.9,
    userRatingsTotal: 250,
    estimatedPopularity: 85, // Fabricated "high" bucket
    isEstimatedFromHeuristic: true, // Marked as heuristic
  };

  const minimalEnrichment = {
    hasWebsite: false,
    websiteQuality: 'none' as const,
    signals: [],
    summary: 'No website.',
  };

  const confidenceHeuristic = calculateEvidenceConfidence(heuristicLead, minimalEnrichment);
  // Phone (20) + Heuristic directory cap (10) = 30 pts (instead of 20 + 25 = 45 pts)
  assert(confidenceHeuristic === 30, `Heuristic popularity is capped at +10 confidence (got ${confidenceHeuristic}%)`);

  console.log(`\n========================================================================`);
  console.log(` WEB SEARCH FINDER TEST RESULTS: ${passed} Passed, ${failed} Failed`);
  console.log(`========================================================================\n`);

  if (failed > 0) {
    process.exit(1);
  }
}

runWebSearchFinderTests().catch((err) => {
  console.error('Fatal web search finder test error:', err);
  process.exit(1);
});
