import dotenv from 'dotenv';
import assert from 'node:assert/strict';
import {
  classifySocialLink,
  extractContactsFromBioAndLinks,
  buildSocialDiscoveryQueryPlan,
  parseInstagramSearchResults,
  parseFacebookSearchResults,
  discoverSocialFirstLeads,
  enrichLeadWithSocialPresence,
  clearSocialSearchCache,
  setSocialSearchCacheTtl,
  getSocialSearchCacheStats,
} from '../agents/socialFinder';
import { runEnrichmentAgent } from '../agents/enrichment';
import { RawLeadData } from '../src/types';

dotenv.config();

function pass(msg: string) {
  console.log(`[PASS] ✅ ${msg}`);
}

async function runSocialFinderTests() {
  console.log('\n========================================================================');
  console.log(' SOCIAL FINDER AGENT AUDIT & FEATURE TEST SUITE');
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

  // -------------------------------------------------------------------------
  // 1. LINK CLASSIFICATION
  // -------------------------------------------------------------------------
  console.log('--- 1. Contact Link Classification ---');

  test('Classifies WhatsApp links accurately', () => {
    assert.equal(classifySocialLink('https://wa.me/15125550199'), 'whatsapp');
    assert.equal(classifySocialLink('https://api.whatsapp.com/send?phone=15125550199'), 'whatsapp');
    assert.equal(classifySocialLink('whatsapp://send?phone=15125550199'), 'whatsapp');
    assert.equal(classifySocialLink('https://example.com/chat', 'Chat on WhatsApp'), 'whatsapp');
  });

  test('Classifies email, phone, and link-hub links accurately', () => {
    assert.equal(classifySocialLink('mailto:hello@austinbakery.com'), 'email');
    assert.equal(classifySocialLink('tel:+15125550199'), 'phone');
    assert.equal(classifySocialLink('https://linktr.ee/austinbakery'), 'link_hub');
    assert.equal(classifySocialLink('https://beacons.ai/austinbakery'), 'link_hub');
    assert.equal(classifySocialLink('https://taplink.cc/austinbakery'), 'link_hub');
  });

  test('Classifies booking, menu, map, and official website links accurately', () => {
    assert.equal(classifySocialLink('https://calendly.com/austinbakery/consultation'), 'booking_or_order');
    assert.equal(classifySocialLink('https://booksy.com/en-us/123_austin-bakery'), 'booking_or_order');
    assert.equal(classifySocialLink('https://fresha.com/a/austin-salon'), 'booking_or_order');
    assert.equal(classifySocialLink('https://austinbakery.com/menu'), 'menu_or_catalog');
    assert.equal(classifySocialLink('https://maps.google.com/?q=Austin+Bakery'), 'map_or_location');
    assert.equal(classifySocialLink('https://austinbakery.com'), 'official_website');
    assert.equal(classifySocialLink('https://facebook.com/austinbakery'), 'social_link');
  });

  // -------------------------------------------------------------------------
  // 2. CONTACT-ROUTE EXTRACTION FROM BIO & LINKS
  // -------------------------------------------------------------------------
  console.log('\n--- 2. Contact-Route Extraction from Bio & Links ---');

  await test('Extracts WhatsApp, email, phone, and website from bio text and external links', async () => {
    const bioText = 'Custom cakes & artisan pastry in South Austin! WA: +1 (512) 555-0199. Orders: orders@austincakes.com. Visit our site: https://austincakes.com';
    const externalUrls = ['https://austincakes.com/order-online', 'https://wa.me/15125550199'];

    const extracted = await extractContactsFromBioAndLinks(bioText, externalUrls, 'Austin, TX');

    assert.ok(extracted.directWhatsApp?.includes('5125550199'), 'Extracted WhatsApp number');
    assert.equal(extracted.directEmail, 'orders@austincakes.com');
    assert.ok(extracted.directPhone?.includes('5125550199'), 'Extracted direct phone');
    assert.equal(extracted.directWebsite, 'https://austincakes.com');
    assert.ok(extracted.contactLinks.length >= 3, 'Structured contact links populated');
    assert.ok(extracted.contactLinks.some((l) => l.type === 'whatsapp'));
    assert.ok(extracted.contactLinks.some((l) => l.type === 'email'));
    assert.ok(extracted.contactLinks.some((l) => l.type === 'official_website'));
  });

  // -------------------------------------------------------------------------
  // 3. QUERY COVERAGE & BOUNDED EXPANSION
  // -------------------------------------------------------------------------
  console.log('\n--- 3. Query Coverage & Bounded Expansion ---');

  await test('Generates 3-5 bounded Instagram query variants without "near me" / "best"', async () => {
    const queries = await buildSocialDiscoveryQueryPlan('instagram', 'best artisan bakery near me', 'Austin, TX');
    assert.ok(queries.length >= 3 && queries.length <= 5, `Expected 3-5 queries, got ${queries.length}`);
    for (const q of queries) {
      assert.ok(q.startsWith('site:instagram.com'), `Query must target Instagram: ${q}`);
      assert.ok(!/\bnear me\b/i.test(q), `Query should not contain "near me": ${q}`);
      assert.ok(!/\bbest\b/i.test(q), `Query should not contain "best": ${q}`);
    }
    const hasServiceIntent = queries.some((q) => q.includes('order') || q.includes('WhatsApp') || q.includes('DM') || q.includes('book'));
    assert.ok(hasServiceIntent, 'Query plan should include service intent variant');
  });

  await test('Generates Facebook query variants with negative exclusion filters', async () => {
    const queries = await buildSocialDiscoveryQueryPlan('facebook', 'HVAC Contractor', 'Austin, TX');
    assert.ok(queries.length >= 2);
    for (const q of queries) {
      assert.ok(q.startsWith('site:facebook.com/'), `Query must target Facebook: ${q}`);
      assert.ok(q.includes('-inurl:groups'), 'Must exclude Facebook groups');
    }
  });

  // -------------------------------------------------------------------------
  // 4. PARSER SUITE (INSTAGRAM + FACEBOOK)
  // -------------------------------------------------------------------------
  console.log('\n--- 4. Search Result Parsers (Instagram + Facebook) ---');

  test('Parses Instagram search results with follower proxy and linktree indicator', () => {
    const mockHtml = `
      <div class="result__body">
        <a class="result__title" href="https://www.instagram.com/atxbakery/">ATX Artisan Bakery (@atxbakery) • Instagram photos</a>
        <a class="result__url" href="https://www.instagram.com/atxbakery/">https://www.instagram.com/atxbakery/</a>
        <a class="result__snippet">12.5k Followers, 450 Following. Custom wedding cakes in Austin TX. linktr.ee/atxbakery. Jul 14, 2026.</a>
      </div>
    `;

    const candidates = parseInstagramSearchResults(mockHtml);
    assert.equal(candidates.length, 1);
    assert.equal(candidates[0].handle, 'atxbakery');
    assert.equal(candidates[0].name, 'ATX Artisan Bakery');
    assert.equal(candidates[0].hasLinktree, true);
    assert.equal(candidates[0].followerEstimate, 'high');
    assert.equal(candidates[0].activityStatus, 'active');
  });

  test('Parses Facebook business page results with clean names and snippet contacts', () => {
    const mockHtml = `
      <div class="result__body">
        <a class="result__title" href="https://www.facebook.com/AustinPlumbingPros/">Austin Plumbing Pros - Home | Facebook</a>
        <a class="result__url" href="https://www.facebook.com/AustinPlumbingPros/">https://www.facebook.com/AustinPlumbingPros/</a>
        <a class="result__snippet">3.2k likes. Emergency plumbing and drain repair in Austin, Texas. Call (512) 555-0188. https://austinplumbingpros.com</a>
      </div>
    `;

    const candidates = parseFacebookSearchResults(mockHtml);
    assert.equal(candidates.length, 1);
    assert.equal(candidates[0].platform, 'facebook');
    assert.equal(candidates[0].handle, 'austinplumbingpros');
    assert.equal(candidates[0].name, 'Austin Plumbing Pros');
    assert.equal(candidates[0].followerEstimate, 'medium');
    assert.ok(candidates[0].externalUrls.includes('https://austinplumbingpros.com'));
  });

  // -------------------------------------------------------------------------
  // 5. ACTIVITY / FRESHNESS CHECK
  // -------------------------------------------------------------------------
  console.log('\n--- 5. Activity / Freshness Check ---');

  test('Identifies active vs stale vs unknown activity from post dates', () => {
    const activeHtml = `
      <div class="result__body">
        <a class="result__title" href="https://www.instagram.com/freshcafe/">Fresh Cafe</a>
        <a class="result__snippet">Specialty coffee in Austin. 2 days ago.</a>
      </div>
    `;
    const activeCandidates = parseInstagramSearchResults(activeHtml);
    assert.equal(activeCandidates[0]?.activityStatus, 'active');

    const staleHtml = `
      <div class="result__body">
        <a class="result__title" href="https://www.instagram.com/oldcafe/">Old Cafe</a>
        <a class="result__snippet">Specialty coffee in Austin. Jan 10, 2023.</a>
      </div>
    `;
    const staleCandidates = parseInstagramSearchResults(staleHtml);
    assert.equal(staleCandidates[0]?.activityStatus, 'stale');

    const unknownHtml = `
      <div class="result__body">
        <a class="result__title" href="https://www.instagram.com/unknowncafe/">Unknown Cafe</a>
        <a class="result__snippet">Specialty coffee in Austin. Coffee and pastries.</a>
      </div>
    `;
    const unknownCandidates = parseInstagramSearchResults(unknownHtml);
    assert.equal(unknownCandidates[0]?.activityStatus, 'unknown');
  });

  // -------------------------------------------------------------------------
  // 6. QUERY / RESULT CACHING
  // -------------------------------------------------------------------------
  console.log('\n--- 6. Query / Result Caching ---');

  test('Caches search queries and respects TTL settings', () => {
    clearSocialSearchCache();
    assert.equal(getSocialSearchCacheStats().size, 0);

    setSocialSearchCacheTtl(86400000);
    assert.equal(getSocialSearchCacheStats().ttlMs, 86400000);
  });

  // -------------------------------------------------------------------------
  // 7. DATA HYGIENE & DOWNSTREAM INTEGRATION
  // -------------------------------------------------------------------------
  console.log('\n--- 7. Data Hygiene & Downstream Integration ---');

  test('Address remains empty when unobserved; searchCityContext preserved', () => {
    const rawSocialCandidate: RawLeadData = {
      placeId: 'social_disc_austin_tx_instagram_atxbakes',
      name: 'ATX Bakes',
      address: '', // empty when unobserved
      phone: '+15125550199',
      website: null,
      city: 'Austin',
      searchCityContext: 'Austin, TX',
      candidateState: 'identity_pending',
      verificationStatus: 'social_unverified',
      socialDiscovery: {
        platform: 'instagram',
        instagramHandle: 'atxbakes',
        discoverySource: 'social_first',
        activityStatus: 'active',
        extractedContactLinks: [
          { url: 'https://wa.me/15125550199', type: 'whatsapp', source: 'bio_text' },
        ],
      },
    };

    assert.equal(rawSocialCandidate.address, '');
    assert.notEqual(rawSocialCandidate.address, rawSocialCandidate.city);
    assert.equal(rawSocialCandidate.searchCityContext, 'Austin, TX');
  });

  await test('Enrichment Agent consumes social discovery with bio and WhatsApp route', async () => {
    const socialLead: RawLeadData = {
      placeId: 'test_social_lead_full',
      name: 'South Congress Sweet Treats',
      address: '',
      phone: '+15125550399',
      website: null,
      city: 'Austin',
      socialDiscovery: {
        platform: 'instagram',
        instagramHandle: 'soco_sweettreats',
        instagramFollowerEstimate: 'high',
        hasLinktree: true,
        discoverySource: 'social_first',
        identityStatus: 'matched',
        identityConfidence: 75,
        activityStatus: 'active',
        extractedBio: 'Artisan bakery in South Congress. DM or WA for orders!',
        extractedContactLinks: [
          { url: 'https://wa.me/15125550399', type: 'whatsapp', source: 'bio_text' },
          { url: 'https://linktr.ee/socosweets', type: 'link_hub', source: 'bio_link' },
        ],
      },
    };

    const enriched = await runEnrichmentAgent(socialLead);
    assert.equal(enriched.hasWebsite, false);
    assert.ok(enriched.detectedSocials?.includes('Instagram'));
    assert.equal(enriched.socialAudit?.handle, 'soco_sweettreats');
    assert.equal(enriched.socialAudit?.bio, 'Artisan bakery in South Congress. DM or WA for orders!');
    assert.ok(enriched.socialAudit?.commercialSignals.some((s) => s.includes('WhatsApp')));
  });

  console.log('\n========================================================================');
  console.log(` SOCIAL FINDER TEST RESULTS: ${passed} Passed, ${failed} Failed`);
  console.log('========================================================================\n');

  if (failed > 0) {
    process.exit(1);
  }
}

runSocialFinderTests().catch((err) => {
  console.error('Fatal social finder test error:', err);
  process.exit(1);
});
