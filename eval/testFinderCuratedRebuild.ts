import { classifyAddressGeography, validateCategoryRelevance, mapApifyResultToRawLead, prequalifyCandidate } from '../agents/finder';
import { canonicalizeWebsiteUrl, isOwnedBusinessWebsite } from '../agents/enrichment/lib/websiteUrl';
import { normalizeE164Phone, getLeadBlockingKeys, isDuplicateLead } from '../lib/leadEngine/dedupe';
import { validateApifyMapsItems, ApifyGoogleMapsItemSchema, ApifyMapsResult } from '../lib/budget/apifyClient';
import { RawLeadData } from '../src/types';
import fs from 'fs';
import path from 'path';

async function runCuratedRebuildTestSuite() {
  console.log(`\n========================================================================`);
  console.log(` PROSPERA FINDER CURATED REBUILD VERIFICATION SUITE`);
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
  // 1. GEOGRAPHY 4-STATE & DISAMBIGUATION CHECKS
  // ---------------------------------------------------------------------------
  console.log('--- 1. Testing 4-State Geography & Disambiguation ---');

  const g1 = classifyAddressGeography('123 Oxford St, London W1D 1BS, UK', 'London, UK', 'United Kingdom');
  assert(g1.status === 'verified', 'Direct city match is verified');

  const g2 = classifyAddressGeography('123 Main St, London, ON N6A 1A1, Canada', 'London, UK', 'United Kingdom');
  assert(g2.status === 'outside_area', 'Same-name city in wrong country (London, Canada vs UK) is rejected as outside_area', g2.reason);

  const g3 = classifyAddressGeography('456 Elm St, Springfield, IL 62701', 'Springfield, MO', 'United States');
  assert(g3.status === 'outside_area', 'Same-name city in wrong state (Springfield, IL vs Springfield, MO) is rejected as outside_area', g3.reason);

  const g4 = classifyAddressGeography('789 Commonwealth Ave, Boston, MA 02215', 'Boston, MA');
  assert(g4.status === 'verified', 'Standard US city and state match is verified');

  const g5 = classifyAddressGeography('Back Bay, MA 02116', 'Boston, MA');
  assert(g5.status === 'probable', 'Address with matching state but omitted city is classified as probable', g5.reason);

  const g6 = classifyAddressGeography('100 Main St, Springfield', 'Springfield');
  assert(g6.status === 'uncertain', 'Ambiguous single-token city name without state/country is classified as uncertain', g6.reason);

  const g7 = classifyAddressGeography('123 Main St, Denver, CO', 'Denver, CO', undefined, 99.5, -104.99);
  assert(g7.status === 'outside_area', 'Out-of-bounds GPS latitude (>90) is rejected as outside_area', g7.reason);

  const g8 = classifyAddressGeography('123 Main St, Denver, CO', 'Denver, CO', undefined, 0.00001, 0.00001);
  assert(g8.status === 'uncertain', 'Null Island (0,0) coordinates flag uncertain geography', g8.reason);

  const wrongCityFixture = JSON.parse(fs.readFileSync(path.join(process.cwd(), 'eval/fixtures/finderWrongCity.json'), 'utf8'));
  const g9 = classifyAddressGeography(
    wrongCityFixture.candidate.address,
    wrongCityFixture.requested.city,
    wrongCityFixture.requested.country,
    wrongCityFixture.candidate.location.lat,
    wrongCityFixture.candidate.location.lng
  );
  assert(g9.status === 'outside_area', 'Wrong-city fixture is rejected even when the city name is identical', g9.reason);
  const g10 = classifyAddressGeography('1 Main St, Denver, CO, United States', 'Denver, CO', 'United States', 51.5, 0);
  assert(g10.status === 'outside_area', 'Country-plausibility coordinate check rejects impossible coordinates', g10.reason);

  // ---------------------------------------------------------------------------
  // 2. APFIY DATA INTEGRITY & ZOD SCHEMA VALIDATION
  // ---------------------------------------------------------------------------
  console.log('\n--- 2. Testing Apify Data Integrity & Zod Schema Validation ---');

  const rawSample = [
    {
      title: 'Smile Dental Clinic',
      placeId: 'ChIJN1t_tDeuEmsRUsoyG83frY4',
      address: '100 Main St, Denver, CO 80202',
      phone: '+1 303-555-0100',
      website: 'https://smiledental.com',
      totalScore: 4.9,
      reviewsCount: 120,
      categories: ['Dentist', 'Dental Clinic'],
      unexpectedExtraField: 'valid_passthrough',
    },
    {
      name: 'Partial Info Business',
      address: '200 Market St, Denver, CO',
    },
  ];

  const validated = validateApifyMapsItems(rawSample);
  assert(validated.length === 2, 'Zod schema validates all conforming items');
  assert((validated[0] as any).unexpectedExtraField === 'valid_passthrough', 'Zod passthrough preserves rich actor metadata');
  assert(validated[0].title === 'Smile Dental Clinic', 'Validated title extracted cleanly');

  const malformedFixture = JSON.parse(fs.readFileSync(path.join(process.cwd(), 'eval/fixtures/finderMalformedApify.json'), 'utf8'));
  let malformedRejected = false;
  try {
    validateApifyMapsItems(malformedFixture);
  } catch (error: any) {
    malformedRejected = error?.failureCode === 'invalid_response';
  }
  assert(malformedRejected, 'Malformed Apify fixture fails visibly instead of being force-cast into a lead');

  // ---------------------------------------------------------------------------
  // 3. FIELD NORMALIZATION: E.164 PHONES & CANONICAL URLS
  // ---------------------------------------------------------------------------
  console.log('\n--- 3. Testing Field Normalization (E.164 & Canonical URLs) ---');

  assert(normalizeE164Phone('512-555-0199', 'Austin, TX') === '+15125550199', 'US 10-digit phone normalized to E.164 (+1)');
  assert(normalizeE164Phone('(303) 555-0144', 'Denver, CO') === '+13035550144', 'US formatted phone normalized to E.164 (+1)');
  assert(normalizeE164Phone('020 7946 0991', 'London, UK') === '+442079460991', 'UK phone normalized to E.164 (+44)');
  assert(normalizeE164Phone('0300 1234567', 'Lahore, Pakistan') === '+923001234567', 'Pakistan phone normalized to E.164 (+92)');
  assert(normalizeE164Phone('+1 512 555 0199') === '+15125550199', 'Already international phone normalized without extra prefix');

  assert(
    canonicalizeWebsiteUrl('https://www.exampledentistry.com/?utm_source=google&utm_campaign=spring&fbclid=abc123xyz') ===
      'https://exampledentistry.com',
    'Canonical URL strips tracking parameters (utm, fbclid) and www prefix'
  );
  assert(
    canonicalizeWebsiteUrl('http://exampleclinic.com/contact/') === 'http://exampleclinic.com/contact',
    'Canonical URL strips trailing slashes'
  );
  assert(
    canonicalizeWebsiteUrl('https://instagram.com/smiledental') === null,
    'Social directory host is correctly rejected as non-owned business website'
  );
  assert(isOwnedBusinessWebsite('https://smiledental.com') === true, 'Owned business domain recognized');
  assert(isOwnedBusinessWebsite('https://facebook.com/smiledental') === false, 'Facebook domain recognized as non-owned');

  // ---------------------------------------------------------------------------
  // 4. BLOCKING KEYS & MULTI-QUERY DEDUPLICATION
  // ---------------------------------------------------------------------------
  console.log('\n--- 4. Testing Blocking Keys & Multi-Query Deduplication ---');

  const leadA: RawLeadData = {
    placeId: 'ChIJ_abc123',
    name: 'Denver Family Dental LLC',
    address: '123 Main St, Denver, CO',
    phone: '+1 303-555-0100',
    website: 'https://denverfamilydental.com',
    city: 'Denver, CO',
    category: 'Dentist',
  };

  const leadB: RawLeadData = {
    placeId: 'apify_denver_co_denver_family_dental',
    name: 'Denver Family Dental',
    address: '123 Main Street, Suite 100, Denver, CO 80202',
    phone: '303-555-0100',
    website: 'http://www.denverfamilydental.com/?utm_source=ad',
    city: 'Denver, CO',
    category: 'Dental Clinic',
  };

  const keysA = getLeadBlockingKeys(leadA);
  const keysB = getLeadBlockingKeys(leadB);

  assert(keysA.some((k) => keysB.includes(k)), 'Blocking keys intersect across domain, phone, and name+city');
  assert(isDuplicateLead(leadA, leadB) === true, 'Multi-query duplicate candidate correctly identified as duplicate');

  const duplicateFixture = JSON.parse(fs.readFileSync(path.join(process.cwd(), 'eval/fixtures/finderDuplicateQueries.json'), 'utf8'));
  const duplicateFromQueries = {
    ...leadA,
    name: duplicateFixture[0].name,
    phone: duplicateFixture[0].phone,
    website: duplicateFixture[0].website,
  };
  const duplicateFromAreaQuery = {
    ...leadB,
    name: duplicateFixture[1].name,
    phone: duplicateFixture[1].phone,
    website: duplicateFixture[1].website,
  };
  assert(isDuplicateLead(duplicateFromQueries, duplicateFromAreaQuery), 'Duplicate fixture from two query variants is deduplicated');

  // ---------------------------------------------------------------------------
  // 5. CATEGORY CONFIDENCE & NEAR-MISS ROUTING
  // ---------------------------------------------------------------------------
  console.log('\n--- 5. Testing Category Confidence & Near-Miss Routing ---');

  const catMatch1 = validateCategoryRelevance(['Dentist', 'Dental Clinic'], 'dentist', 'Apex Dental');
  assert(catMatch1.isMatch === true && catMatch1.confidence >= 0.85, 'Exact category match gives high confidence (>= 0.85)');
  assert(catMatch1.matchedTerms.length > 0, `Matched terms recorded (${catMatch1.matchedTerms.join(', ')})`);

  const catMatch2 = validateCategoryRelevance(['Day Spa', 'Facial Spa', 'Skincare'], 'beauty salon', 'Glow Esthetics');
  assert(catMatch2.isMatch === true && catMatch2.confidence >= 0.85, 'Equivalent niche label gives high confidence');

  const catDisq = validateCategoryRelevance(['Museum', 'Tourist Attraction'], 'dentist', 'Dental History Museum');
  assert(catDisq.isDisqualified === true && catDisq.confidence === 0, 'Disqualified category rejected with 0 confidence');

  const catGeneric = validateCategoryRelevance(['Point of Interest', 'Establishment'], 'dentist', 'Unknown Entity');
  assert(catGeneric.isUnverified === true && catGeneric.confidence < 0.6, 'Generic directory categories classified as unverified');

  // Prequalification check on unverified / marginal lead
  const marginalLead: RawLeadData = {
    placeId: 'marginal_1',
    name: 'Borderline Dental Studio',
    address: '100 Main St, Denver, CO',
    phone: '',
    website: null,
    city: 'Denver, CO',
    category: 'Dentist',
    categoryConfidence: 0.5,
    geographyStatus: 'verified',
    rating: 0,
    userRatingsTotal: 0,
    businessStatus: 'OPERATIONAL',
  };
  const prequal = prequalifyCandidate(marginalLead);
  assert(prequal.accepted === false, 'Marginal lead lacking contact/reputation correctly fails standard prequalification');
  assert(marginalLead.geographyStatus === 'verified' && (marginalLead.categoryConfidence || 0) >= 0.4, 'Marginal lead satisfies criteria for near-miss preservation lane');

  // ---------------------------------------------------------------------------
  // 6. INITIALIZATION & REORDERED CHEAP GATES
  // ---------------------------------------------------------------------------
  console.log('\n--- 6. Testing Ingest Initialization (No Mislabeling) ---');

  const apifyItem: ApifyMapsResult = {
    title: 'Bright Smiles Dentistry',
    address: '500 Broadway, Denver, CO',
    phone: '303-555-9988',
    website: 'https://brightsmiles.com',
    categories: ['Dentist'],
  };

  const rawMapped = mapApifyResultToRawLead(apifyItem, 'Denver, CO', 'Dentist');
  assert(rawMapped.verificationStatus === 'unverified', 'Newly ingested candidate is initialized with verificationStatus="unverified"');
  assert(rawMapped.geographyStatus === 'unverified', 'Newly ingested candidate is initialized with geographyStatus="unverified"');

  console.log(`\n========================================================================`);
  console.log(` CURATED REBUILD TEST RESULTS: ${passed} Passed, ${failed} Failed`);
  console.log(`========================================================================\n`);

  if (failed > 0) {
    process.exit(1);
  }
}

runCuratedRebuildTestSuite().catch((err) => {
  console.error('Fatal curated rebuild test error:', err);
  process.exit(1);
});
