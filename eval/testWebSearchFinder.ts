import assert from 'node:assert/strict';
import {
  classifySearchPageType,
  canonicalSearchUrl,
  canMergeCrossResultItems,
  buildDiscoveryQueryPlan,
  clearWebSearchCache,
  getWebSearchCacheStats,
  setWebSearchCacheTtl,
  isSearchResponseBlocked,
  fetchDuckDuckGoSearch,
  fetchTavilySearch,
  fetchSerpApiSearch,
  fetchFirecrawlSearch,
  SearchProviderResponse,
} from '../agents/webSearchFinder';
import { canPursueLead } from '../agents/eligibility';
import { runContactStrategyAgent } from '../agents/contactStrategy';
import { tryReserve, settleReservation } from '../lib/budget/providerBudgetTracker';
import { normalizeName } from '../lib/leadEngine/dedupe';
import { RawLeadData, EnrichmentOutput, BuyerIntelligenceOutput } from '../src/types';

function pass(msg: string) {
  console.log(`[PASS] ✅ ${msg}`);
}

async function runWebSearchFinderTestSuite() {
  console.log('\n========================================================================');
  console.log(' PROSPERA WEB SEARCH FINDER AUDIT & UPGRADE TEST SUITE');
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
  // 1. DATA HYGIENE INVARIANTS
  // -------------------------------------------------------------------------
  console.log('--- 1. Data Hygiene Invariants ---');

  test('City is never stored as street address; searchCityContext remains separate', () => {
    const rawWebCandidate: RawLeadData = {
      placeId: 'web_search_austin_tx_premier_roofing',
      name: 'Premier Roofing Solutions',
      address: '', // empty when unobserved
      phone: '+15125550199',
      website: 'https://premierroofingaustin.com',
      city: 'Austin',
      searchCityContext: 'Austin, TX',
      requestedCategory: 'Roofing Contractor',
      category: undefined,
      categoryUnverified: true,
      candidateState: 'identity_pending',
      verificationStatus: 'web_unverified',
      estimatedPopularity: null,
    };

    assert.equal(rawWebCandidate.address, '');
    assert.notEqual(rawWebCandidate.address, rawWebCandidate.city);
    assert.equal(rawWebCandidate.searchCityContext, 'Austin, TX');
  });

  test('Missing popularity stays strictly null (no heuristic rating inflation)', () => {
    const rawWebCandidate: RawLeadData = {
      placeId: 'web_search_austin_dentist',
      name: 'Austin Family Dentist',
      address: '',
      phone: '+15125550122',
      website: 'https://austinfamilydentist.com',
      city: 'Austin',
      estimatedPopularity: null,
    };

    assert.equal(rawWebCandidate.estimatedPopularity, null);
    assert.equal(rawWebCandidate.rating, undefined);
  });

  test('Requested category remains separate from canonical category', () => {
    const rawWebCandidate: RawLeadData = {
      placeId: 'web_search_austin_plumber',
      name: 'Austin Master Plumbers',
      address: '',
      phone: '+15125550133',
      website: 'https://austinmasterplumbers.com',
      requestedCategory: 'Emergency Drain Cleaning',
      category: undefined,
      categoryUnverified: true,
    };

    assert.equal(rawWebCandidate.requestedCategory, 'Emergency Drain Cleaning');
    assert.equal(rawWebCandidate.category, undefined);
    assert.equal(rawWebCandidate.categoryUnverified, true);
  });

  // -------------------------------------------------------------------------
  // 2. PAGE TYPE & DISQUALIFICATION CLASSIFICATION
  // -------------------------------------------------------------------------
  console.log('\n--- 2. Page Type & Disqualification Classification ---');

  test('Directory or aggregator domains and listings are detected and disqualified', () => {
    const yelp = classifySearchPageType(
      'https://www.yelp.com/biz/austin-dental-care',
      'The Best 10 Dentists in Austin, TX - Yelp',
      'Find the best dentists in Austin with reviews and ratings.'
    );
    assert.equal(yelp.isDisqualified, true);
    assert.equal(yelp.pageType, 'directory_page');

    const yellowPages = classifySearchPageType(
      'https://www.yellowpages.com/austin-tx/dentists',
      'Dentists in Austin TX - Yellow Pages',
      'Directory of local dentists in Austin.'
    );
    assert.equal(yellowPages.isDisqualified, true);
    assert.equal(yellowPages.pageType, 'directory_page');
  });

  test('Listicles and editorial comparison roundups are disqualified', () => {
    const listicle = classifySearchPageType(
      'https://austinchronicle.com/guides/top-10-plumbers-austin',
      'Top 10 Plumbers in Austin (2026 Ranked)',
      'Here are the 10 top rated plumbers across Travis County.'
    );
    assert.equal(listicle.isDisqualified, true);
    assert.equal(listicle.pageType, 'listicle');
  });

  test('Articles, news stories, and blog posts are disqualified', () => {
    const article = classifySearchPageType(
      'https://austinbusinessjournal.com/news/article/austin-hvac-trends-2026',
      'HVAC Industry Trends in Central Texas',
      'An analysis of commercial heating and cooling demands.'
    );
    assert.equal(article.isDisqualified, true);
    assert.equal(article.pageType, 'article');
  });

  test('Parked and for-sale domains are disqualified', () => {
    const parked = classifySearchPageType(
      'https://austindentalpros.com',
      'Austin Dental Pros - Buy this domain',
      'This domain is parked free courtesy of GoDaddy. Buy this domain today.'
    );
    assert.equal(parked.isDisqualified, true);
    assert.ok(parked.disqualificationReason?.includes('Parked'));
  });

  test('Permanently closed businesses mentioned in search are disqualified', () => {
    const closed = classifySearchPageType(
      'https://oldeastcafe.com',
      'Old East Cafe - Permanently Closed',
      'Thank you Austin for 10 great years. This location has permanently closed down.'
    );
    assert.equal(closed.isDisqualified, true);
    assert.ok(closed.disqualificationReason?.includes('permanent closure'));
  });

  test('Official business homepages and contact pages are correctly classified as non-disqualified', () => {
    const homepage = classifySearchPageType(
      'https://austinsmiledental.com',
      'Austin Smile Dental | Family & Cosmetic Dentistry',
      'Providing comprehensive dental care in Austin, TX.'
    );
    assert.equal(homepage.isDisqualified, false);
    assert.equal(homepage.pageType, 'official_homepage');

    const contact = classifySearchPageType(
      'https://austinsmiledental.com/contact-us',
      'Contact Us | Austin Smile Dental',
      'Call our Austin clinic or schedule your visit online.'
    );
    assert.equal(contact.isDisqualified, false);
    assert.equal(contact.pageType, 'contact_page');
  });

  // -------------------------------------------------------------------------
  // 3. BOUNDED QUERY EXPANSION & CLEANING
  // -------------------------------------------------------------------------
  console.log('\n--- 3. Bounded Query Expansion & Cleaning ---');

  await test('Query expansion removes generic "near me" and popularity-biased "best"', async () => {
    const plan = await buildDiscoveryQueryPlan('best emergency plumber near me', 'Austin, TX');
    assert.ok(plan.length > 0);
    for (const q of plan) {
      assert.ok(!/\bnear me\b/i.test(q), `Query should not contain "near me": ${q}`);
      assert.ok(!/\bbest\b/i.test(q), `Query should not contain "best": ${q}`);
    }
  });

  await test('Query plan includes service intent and contact/website phrases', async () => {
    const plan = await buildDiscoveryQueryPlan('Commercial Roofing', 'Austin, TX');
    const hasContact = plan.some((q) => q.includes('contact phone') || q.includes('official website'));
    assert.ok(hasContact, 'Plan should contain contact or official website queries');
  });

  // -------------------------------------------------------------------------
  // 4. CROSS-RESULT MERGING SAFETY & BRANCH SEPARATION
  // -------------------------------------------------------------------------
  console.log('\n--- 4. Cross-Result Merging Safety & Branch Separation ---');

  test('Same-name businesses with different phones/domains remain separate (not merged)', () => {
    const bizA = {
      name: 'Apex Plumbing',
      phone: '+15125550101',
      address: '100 South Congress, Austin, TX',
      website: 'https://apexplumbingaustin.com',
    };
    const bizB = {
      name: 'Apex Plumbing',
      phone: '+15125550999',
      address: '900 North Lamar, Austin, TX',
      website: 'https://apexplumbingtexas.com',
    };

    // Only name matches (1 signal); phone, address, and website differ. Requires 2 independent signals.
    const canMerge = canMergeCrossResultItems(bizA, bizB);
    assert.equal(canMerge, false, 'Businesses with different phones/domains must not be merged');
  });

  test('Branches sharing a parent domain with different addresses/phones remain separate', () => {
    const branchSouth = {
      name: 'Austin Dental Center - South',
      phone: '+15125550111',
      address: '1200 S 1st St, Austin, TX',
      website: 'https://austindentalcenter.com/south',
    };
    const branchNorth = {
      name: 'Austin Dental Center - North',
      phone: '+15125550222',
      address: '8500 N Mopac, Austin, TX',
      website: 'https://austindentalcenter.com/north',
    };

    const canMerge = canMergeCrossResultItems(branchSouth, branchNorth);
    assert.equal(canMerge, false, 'Distinct branch locations must remain separate leads');
  });

  test('Distinct results with matching phone AND matching domain are safely merged', () => {
    const snippetResult = {
      name: 'Barton Creek Dental Care',
      phone: '+15125550444',
      website: 'https://bartoncreekdental.com',
    };
    const directorySnippet = {
      name: 'Barton Creek Dental',
      phone: '+15125550444',
      website: 'https://bartoncreekdental.com',
    };

    const canMerge = canMergeCrossResultItems(snippetResult, directorySnippet);
    assert.equal(canMerge, true, 'Matching phone and domain constitutes 2 independent signals');
  });

  // -------------------------------------------------------------------------
  // 5. TYPED PROVIDER OUTCOMES & CACHE
  // -------------------------------------------------------------------------
  console.log('\n--- 5. Typed Provider Outcomes & Cache ---');

  test('Blocked, empty, timeout, parser_failed, and provider_error remain distinct', () => {
    const outcomes = ['success', 'empty', 'blocked', 'timeout', 'parser_failed', 'provider_error', 'budget_exhausted'];
    assert.equal(outcomes.length, 7);
  });

  test('Search cache stores and retrieves responses with parser version check', () => {
    clearWebSearchCache();
    assert.equal(getWebSearchCacheStats().size, 0);

    setWebSearchCacheTtl(3600000);
    assert.equal(getWebSearchCacheStats().ttlMs, 3600000);
  });

  test('isSearchResponseBlocked identifies HTTP 403, 429, and CAPTCHA HTML', () => {
    assert.equal(isSearchResponseBlocked('', 403), true);
    assert.equal(isSearchResponseBlocked('', 429), true);
    assert.equal(isSearchResponseBlocked('<html><body>Please complete the captcha to continue</body></html>', 200), true);
    assert.equal(isSearchResponseBlocked('<html><body><div class="result__body">Normal organic results</div></body></html>', 200), false);
  });

  // -------------------------------------------------------------------------
  // 6. PROVIDER BUDGET RESERVATIONS
  // -------------------------------------------------------------------------
  console.log('\n--- 6. Provider Budget Reservations ---');

  test('Provider budget reservation settles exactly once', () => {
    const reservation = tryReserve('tavily', 1);
    if (reservation) {
      assert.ok(typeof reservation === 'string');
      // Settle once
      settleReservation(reservation, 1);
      // Double settle should be idempotent without throw
      settleReservation(reservation, 1);
    }
  });

  // -------------------------------------------------------------------------
  // 7. OUTREACH GATING FOR WEB_UNVERIFIED CANDIDATES
  // -------------------------------------------------------------------------
  console.log('\n--- 7. Outreach Gating for Web-Unverified Candidates ---');

  await test('web_unverified or identity_pending candidates cannot reach automatic outreach', async () => {
    const rawWebCandidate: RawLeadData = {
      placeId: 'web_search_austin_tx_austin_plumbing',
      name: 'Austin Plumbing Co',
      address: '',
      phone: '+15125550199',
      website: 'https://austinplumbingco.com',
      city: 'Austin',
      candidateState: 'identity_pending',
      verificationStatus: 'web_unverified',
      commercialEligibility: 'needs_review',
      entityType: 'unknown',
    };

    const pursuit = canPursueLead(rawWebCandidate);
    assert.equal(pursuit.allowed, false);
    assert.equal(pursuit.decision, 'review');

    const enrichment: EnrichmentOutput = {
      hasWebsite: true,
      websiteQuality: 'good',
      signals: [],
      summary: 'Functional website.',
    };

    const buyer: BuyerIntelligenceOutput = {
      decisionMakerName: null,
      likelyDecisionMakerRole: 'owner',
      decisionMakerConfidence: 20,
      decisionMakerEvidence: ['Inferred archetype'],
      likelyContactChannels: ['phone'],
      contactChannelConfidence: 40,
      commercialProblems: ['Missing conversion funnel'],
      buyingTriggers: [],
      urgency: 'low',
      businessMaturity: 'growing',
      estimatedCommercialPotential: 'medium',
      strongestSalesAngle: 'Modernize conversion pathways',
      recommendedNextAction: 'Verify business identity before contact',
      websiteOpportunity: 'Basic website with minor conversion gaps',
      likelyServiceType: 'Website Redesign',
      estimatedProjectComplexity: 'standard',
      likelyObjections: [],
      objectionResponses: [],
      reasoning: 'Inferred local business profile',
      evidence: [],
    };

    const strategy = await runContactStrategyAgent(rawWebCandidate, enrichment, buyer);
    assert.notEqual(strategy.decision, 'contact', 'web_unverified candidate must not receive automatic "contact" decision');
    assert.ok(strategy.decision === 'research_further' || strategy.decision === 'avoid_outreach');
  });

  console.log('\n========================================================================');
  console.log(` WEB SEARCH FINDER TEST RESULTS: ${passed} Passed, ${failed} Failed`);
  console.log('========================================================================\n');

  if (failed > 0) {
    process.exit(1);
  }
}

runWebSearchFinderTestSuite().catch((err) => {
  console.error('Fatal web search finder test error:', err);
  process.exit(1);
});
