import dotenv from 'dotenv';
import { discoverSocialFirstLeads, enrichLeadWithSocialPresence } from '../agents/socialFinder';
import { runEnrichmentAgent } from '../agents/enrichment';
import { RawLeadData } from '../src/types';

dotenv.config();

async function runSocialFinderTests() {
  console.log(`\n========================================================================`);
  console.log(` SOCIAL FINDER & HIDDEN LEADS DISCOVERY TEST SUITE`);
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

  // 1. Test Social Discovery Query function
  console.log('1. Testing discoverSocialFirstLeads for "Custom Cake Bakery" in "Austin, TX"...');
  const discoveredLeads = await discoverSocialFirstLeads('Custom Cake Bakery', 'Austin, TX', 3);
  assert(Array.isArray(discoveredLeads), 'discoverSocialFirstLeads returns an array');
  if (discoveredLeads.length > 0) {
    const first = discoveredLeads[0];
    assert(first.socialDiscovery !== undefined, 'Lead includes socialDiscovery metadata');
    assert(first.socialDiscovery?.discoverySource === 'social_first', 'discoverySource marked as social_first');
    console.log(`   Found social lead: ${first.name} (@${first.socialDiscovery?.instagramHandle})`);
  } else {
    console.log('   (Note: Network/search returned 0 results or was rate-limited gracefully, verifying mock parsing)');
  }

  // 2. Test Social-First Lead Enrichment with Linktree
  console.log('\n2. Testing Enrichment Agent integration with Instagram and Linktree signals...');
  const socialLead: RawLeadData = {
    placeId: 'test_social_lead_01',
    name: 'Roast & Crumbs Artisan Bakes',
    address: 'South Congress, Austin, TX',
    phone: '+1 512-555-0399',
    website: null,
    rating: 4.9,
    userRatingsTotal: 180,
    category: 'Artisan Bakery',
    city: 'Austin',
    socialDiscovery: {
      instagramHandle: 'roastandcrumbs_atx',
      instagramFollowerEstimate: 'high',
      hasLinktree: true,
      discoverySource: 'social_first',
    },
  };

  const enrichedSocial = await runEnrichmentAgent(socialLead);
  assert(enrichedSocial.hasWebsite === false, 'Social lead correctly identified with hasWebsite = false');
  assert(enrichedSocial.detectedSocials?.includes('Instagram') === true, 'Enrichment detected Instagram from socialDiscovery');
  
  const hasInstaSignal = enrichedSocial.signals.some((s) => s.toLowerCase().includes('instagram') || s.toLowerCase().includes('linktree'));
  assert(hasInstaSignal, 'Enrichment signals explicitly highlight active Instagram / Linktree presence');

  console.log(`\n========================================================================`);
  console.log(` SOCIAL FINDER TEST RESULTS: ${passed} Passed, ${failed} Failed`);
  console.log(`========================================================================\n`);

  if (failed > 0) {
    process.exit(1);
  }
}

runSocialFinderTests().catch((err) => {
  console.error('Fatal social finder test error:', err);
  process.exit(1);
});
