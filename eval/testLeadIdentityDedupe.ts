import dotenv from 'dotenv';
import { calculateHaversineDistance, isDuplicateLead, normalizeAddress, normalizeName } from '../lib/leadEngine/dedupe';
import { db } from '../server/db/database';
import { RawLeadData } from '../src/types';

dotenv.config();

async function runLeadIdentityDedupeTests() {
  console.log(`\n========================================================================`);
  console.log(` LEAD IDENTITY RESOLUTION & HAVERSINE DEDUPLICATION TEST SUITE`);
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

  // 1. Test Haversine Distance Helper
  console.log('1. Testing calculateHaversineDistance...');
  // Austin City Hall (30.2647, -97.7473) to Austin Public Library (30.2662, -97.7516) ~ 440 meters
  const distNearby = calculateHaversineDistance(30.2647, -97.7473, 30.2662, -97.7516);
  assert(distNearby > 400 && distNearby < 500, `Haversine computes accurate distance (~440m, got ${Math.round(distNearby)}m)`);

  // Two coordinates ~50 meters apart
  const distVeryClose = calculateHaversineDistance(30.2672, -97.7431, 30.2674, -97.7435);
  assert(distVeryClose < 150, `Coordinates within 150m threshold correctly detected (~${Math.round(distVeryClose)}m)`);

  // 2. Test isDuplicateLead rules
  console.log('\n2. Testing isDuplicateLead function logic...');
  
  // Case A: Same name, nearby GPS coordinates (< 150m) -> Duplicate
  const leadA: RawLeadData = {
    placeId: 'apify_place_101',
    name: 'Austin Family Dental Care',
    address: '100 Congress Ave, Austin, TX',
    phone: '+1 512-555-0101',
    website: 'https://austinfamilydental.com',
    city: 'Austin',
    lat: 30.2672,
    lon: -97.7431,
  };

  const leadB_nearby: RawLeadData = {
    placeId: 'web_search_austin_austinfamilydental_123',
    name: 'Austin Family Dental Care!',
    address: '100 Congress Avenue, Suite 200, Austin',
    phone: '+1 512-555-0101',
    website: 'https://austinfamilydental.com',
    city: 'Austin',
    lat: 30.2674,
    lon: -97.7435,
  };

  assert(isDuplicateLead(leadA, leadB_nearby) === true, 'Same name + GPS distance < 150m recognized as duplicate');

  // Case B: Same name, different city/far GPS -> NOT duplicate (different branches/clinics)
  const leadB_farBranch: RawLeadData = {
    placeId: 'apify_place_102',
    name: 'Austin Family Dental Care',
    address: '12000 North Mopac, Austin, TX',
    phone: '+1 512-555-0999',
    website: 'https://austinfamilydental.com/north',
    city: 'Austin',
    lat: 30.4120, // ~16km North
    lon: -97.7010,
  };

  assert(isDuplicateLead(leadA, leadB_farBranch) === false, 'Same name + GPS distance > 150m recognized as separate physical locations');

  // Case C: Same name, missing GPS, same city -> Duplicate
  const leadC_noGps1: RawLeadData = {
    placeId: 'social_disc_austin_sweet_treats_1',
    name: 'Sweet Treats Bakery',
    address: 'Austin, TX',
    phone: '',
    website: null,
    city: 'Austin',
  };

  const leadC_noGps2: RawLeadData = {
    placeId: 'web_search_austin_sweettreats_2',
    name: 'Sweet Treats Bakery, LLC',
    address: 'Austin, Texas',
    phone: '+1 512-555-0322',
    website: 'https://sweettreatsbakery.com',
    city: 'Austin',
  };

  assert(isDuplicateLead(leadC_noGps1, leadC_noGps2) === false, 'Matching name and city without GPS remains unresolved rather than auto-merged');

  // Case D: normalization handles legal suffixes and punctuation, but still
  // requires corroboration when coordinates are unavailable.
  assert(normalizeName('The Bright & Bold Clinic, LLC') === 'brightandboldclinic', 'Name normalization removes legal and punctuation variants');
  assert(normalizeAddress('12 Main Street, Suite 4') === normalizeAddress('12 Main Street'), 'Address normalization ignores unit designators');
  const sameAddressA = { ...leadC_noGps1, name: 'Sweet Treats Bakery' };
  const sameAddressB = { ...leadC_noGps2, name: 'Sweet Treats Bakery, Ltd', address: 'Austin, TX' };
  assert(isDuplicateLead(sameAddressA, sameAddressB) === true, 'Same normalized name and address are a confirmed duplicate without GPS');

  // Case E: a shared social identity can bridge a rebrand, while same-name
  // branches remain separate when GPS shows different physical locations.
  const socialA: RawLeadData = { ...leadA, name: 'Oak Dental', socialProfile: { platform: 'instagram', handle: 'oakdental', dataSource: 'web_search_estimate' } };
  const socialB: RawLeadData = { ...leadA, name: 'Oak Dental Studio', placeId: 'web_search_oak_1', phone: '', website: null, socialProfile: { platform: 'instagram', handle: 'oakdental', dataSource: 'web_search_estimate' } };
  delete socialB.lat;
  delete socialB.lon;
  assert(isDuplicateLead(socialA, socialB) === true, 'Shared social handle identifies a rebranded business');
  const otherCity = { ...leadB_farBranch, city: 'Dallas, TX' };
  assert(isDuplicateLead(leadA, otherCity) === false, 'Same name and identity-like data in another city stays separate');

  // 3. Test db.findExistingLeadIdentity and cross-run deduplication...
  console.log('\n3. Testing db.findExistingLeadIdentity and cross-run deduplication...');

  // Clear data or test identity lifecycle
  const businessName = 'Benchmark Roofing & Solar Specialists';
  const targetCity = 'Denver, CO';

  // Step 1: Discover via Apify Maps in Run 1
  const identity1 = await db.upsertLeadIdentity(
    businessName,
    targetCity,
    'apify_real_roofing_999',
    'Roofing Contractor',
    39.7392,
    -104.9903,
    false
  );

  assert(identity1 !== null, 'Created initial lead identity for Apify discovery');
  assert(identity1.allKnownPlaceIds.includes('apify_real_roofing_999'), 'First seen placeId stored in allKnownPlaceIds');

  // Step 2: Discover via Web Search in Run 2 with synthetic place ID
  const searchMatch = await db.findExistingLeadIdentity(
    'Benchmark Roofing & Solar Specialists, Inc.',
    targetCity,
    39.7394, // 25 meters away
    -104.9904,
    'web_search_denver_benchmark_1723456_0'
  );

  assert(searchMatch !== null, 'findExistingLeadIdentity finds existing identity from previous run');
  assert(searchMatch?.matchType === 'confident_geo', 'matchType is classified as confident_geo');

  // Step 3: Upsert with new placeId from web search
  const identity2 = await db.upsertLeadIdentity(
    businessName,
    targetCity,
    'web_search_denver_benchmark_1723456_0',
    'Roofing Contractor',
    39.7394,
    -104.9904,
    false
  );

  assert(identity2.allKnownPlaceIds.length >= 2, 'allKnownPlaceIds contains both Apify and Web Search place IDs');
  assert(identity2.allKnownPlaceIds.includes('web_search_denver_benchmark_1723456_0'), 'Appended second channel placeId');

  // Step 4: Test Uncertain duplicate resolution (same name & city but no lat/lon)
  const uncertainName = 'Lone Star Auto Detailing';
  const uncertainCity = 'Houston, TX';

  const uncertainIdent1 = await db.upsertLeadIdentity(
    uncertainName,
    uncertainCity,
    'social_disc_houston_lonestar_1',
    'Auto Detailing',
    null,
    null,
    false
  );

  const uncertainMatch = await db.findExistingLeadIdentity(
    uncertainName,
    uncertainCity,
    null,
    null,
    'web_search_houston_lonestar_2'
  );

  assert(uncertainMatch !== null, 'Uncertain lead match found for identical name+city without GPS');
  assert(uncertainMatch?.matchType === 'uncertain_name_city', 'matchType is correctly flagged as uncertain_name_city');

  const uncertainIdent2 = await db.upsertLeadIdentity(
    uncertainName,
    uncertainCity,
    'web_search_houston_lonestar_2',
    'Auto Detailing',
    null,
    null,
    true // isUncertainDuplicate = true
  );

  assert(uncertainIdent2.possibleDuplicateUnresolved === true, 'possibleDuplicateUnresolved flag persisted on identity');

  console.log(`\n========================================================================`);
  console.log(` LEAD IDENTITY & DEDUPLICATION TEST RESULTS: ${passed} Passed, ${failed} Failed`);
  console.log(`========================================================================\n`);

  if (failed > 0) {
    process.exit(1);
  }
}

runLeadIdentityDedupeTests().catch((err) => {
  console.error('Fatal lead identity dedupe test error:', err);
  process.exit(1);
});
