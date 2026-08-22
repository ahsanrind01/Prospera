import assert from 'node:assert/strict';
import {
  checkAndRegisterSharedSocialHandle,
  clearSharedSocialHandlesCache,
  detectBusinessStatusSignalInBio,
  checkBioCategoryConsistency,
  profileIdentityAssessment,
} from '../agents/socialEnrichment';
import { RawLeadData } from '../src/types';

function pass(msg: string) {
  console.log(`[PASS] ✅ ${msg}`);
}

async function runSocialEnrichmentHighLeverageTestSuite() {
  console.log('\n========================================================================');
  console.log(' SOCIAL ENRICHMENT HIGH-LEVERAGE UPGRADES TEST SUITE');
  console.log('========================================================================\n');

  let passed = 0;
  let failed = 0;

  function test(description: string, fn: () => void) {
    try {
      fn();
      pass(description);
      passed++;
    } catch (err: any) {
      console.error(`[FAIL] ❌ ${description}\n  Error: ${err.message}`);
      failed++;
    }
  }

  // -------------------------------------------------------------------------
  // 1. SHARED / FRANCHISE SOCIAL HANDLES (Addition 1)
  // -------------------------------------------------------------------------
  console.log('--- 1. Testing Shared / Franchise Social Handle Detection ---');
  clearSharedSocialHandlesCache();

  test('Single lead with unique handle is not marked as shared', () => {
    const res = checkAndRegisterSharedSocialHandle('austin_smiles_clinic', 'lead-1');
    assert.equal(res.isShared, false);
    assert.deepEqual(res.sharedWith, []);
  });

  test('Second lead with identical handle is flagged as shared across leads', () => {
    const res = checkAndRegisterSharedSocialHandle('austin_smiles_clinic', 'lead-2');
    assert.equal(res.isShared, true);
    assert.deepEqual(res.sharedWith, ['lead-1']);
  });

  test('Third branch lead sharing same handle lists all preceding leads', () => {
    const res = checkAndRegisterSharedSocialHandle('@austin_smiles_clinic/', 'lead-3');
    assert.equal(res.isShared, true);
    assert.ok(res.sharedWith.includes('lead-1') && res.sharedWith.includes('lead-2'));
  });

  test('Different handle for another business is not marked as shared', () => {
    const res = checkAndRegisterSharedSocialHandle('downtown_dental_tx', 'lead-4');
    assert.equal(res.isShared, false);
    assert.deepEqual(res.sharedWith, []);
  });

  // -------------------------------------------------------------------------
  // 2. CLOSED / MOVED / NO LONGER OPERATING SIGNALS (Addition 2)
  // -------------------------------------------------------------------------
  console.log('\n--- 2. Testing Bio Closure / Relocation Signal Detection ---');

  test('Detects "permanently closed" in social bio', () => {
    const res = detectBusinessStatusSignalInBio('Austin Downtown Dental — Permanently closed as of Dec 2025. Thank you for 10 great years.');
    assert.equal(res, 'possibly_closed_or_moved');
  });

  test('Detects "we have moved to" in social bio', () => {
    const res = detectBusinessStatusSignalInBio('We have moved to our new flagship facility at 500 Oak St!');
    assert.equal(res, 'possibly_closed_or_moved');
  });

  test('Detects "out of business" in social bio', () => {
    const res = detectBusinessStatusSignalInBio('Account archived. Business is out of business.');
    assert.equal(res, 'possibly_closed_or_moved');
  });

  test('Returns null for active operational bio text', () => {
    const res = detectBusinessStatusSignalInBio('Open Mon-Fri 8am-5pm. Accepting new dental patients. Call (512) 555-0199 or book online!');
    assert.equal(res, null);
  });

  // -------------------------------------------------------------------------
  // 3. CATEGORY-CONSISTENCY CHECK IN BIO (Addition 3)
  // -------------------------------------------------------------------------
  console.log('\n--- 3. Testing Bio Category Consistency Check ---');

  test('Flags mismatch when bio is a hair/nail salon but directory category is Dentist', () => {
    const res = checkBioCategoryConsistency('Dentist', 'Luxury nail salon & hair extension studio in downtown Austin. DM for lash appointments!');
    assert.equal(res.isConsistent, false);
    assert.equal(res.bioCluster, 'salon_beauty');
    assert.ok(res.conflictReason?.includes('Bio describes a salon_beauty business, but directory category is Dentist'));
  });

  test('Flags mismatch when bio is an auto repair mechanic but directory category is Restaurant', () => {
    const res = checkBioCategoryConsistency('Italian Restaurant', 'Full-service auto repair, brake changes, and transmission tune-ups in Austin.');
    assert.equal(res.isConsistent, false);
    assert.equal(res.bioCluster, 'auto_repair');
  });

  test('Confirms consistency when bio contains matching dental keywords', () => {
    const res = checkBioCategoryConsistency('Dentist', 'Gentle family dental care, orthodontic invisalign, and teeth whitening in Austin.');
    assert.equal(res.isConsistent, true);
    assert.equal(res.bioCluster, 'dental');
  });

  test('Returns consistent (no penalty) when bio contains neutral/general text without foreign category keywords', () => {
    const res = checkBioCategoryConsistency('Dentist', 'Serving the Austin community since 2012. Call us today!');
    assert.equal(res.isConsistent, true);
    assert.equal(res.bioCluster, undefined);
  });

  // -------------------------------------------------------------------------
  // 4. INTEGRATED PROFILE IDENTITY ASSESSMENT
  // -------------------------------------------------------------------------
  console.log('\n--- 4. Testing Integrated profileIdentityAssessment ---');

  const sampleLead: RawLeadData = {
    placeId: 'social-enrichment-high-leverage-fixture',
    name: 'Austin Smile Center',
    category: 'Dentist',
    city: 'Austin, TX',
    phone: '+15125550199',
    address: '100 Main St, Austin, TX',
    website: 'https://austinsmilecenter.com',
  };

  test('Penalizes identity assessment when category mismatch occurs in bio', () => {
    const assessment = profileIdentityAssessment(
      sampleLead,
      'austin_smile_center',
      {
        bio: 'Austin Smile Center — Hair styling, nail salon, and lash extensions in Austin.',
        externalUrl: 'https://austinlashes.com',
      },
      'search'
    );
    assert.ok(assessment.conflicts.some((c) => c.includes('Bio describes a salon_beauty business')));
    assert.notEqual(assessment.status, 'matched');
  });

  test('Penalizes identity assessment and records statusSignal when bio indicates closure', () => {
    const assessment = profileIdentityAssessment(
      sampleLead,
      'austin_smile_center',
      {
        bio: 'Austin Smile Center — Permanently closed. All patient records transferred.',
        externalUrl: 'https://austinsmilecenter.com',
      },
      'official_website'
    );
    assert.equal(assessment.statusSignal, 'possibly_closed_or_moved');
    assert.ok(assessment.conflicts.some((c) => c.includes('permanently closed or relocated')));
  });

  test('Scores high confidence and matching status when name, website, and dental bio align', () => {
    const assessment = profileIdentityAssessment(
      sampleLead,
      'austin_smile_center',
      {
        bio: 'Austin Smile Center — Comprehensive family dentist and dental implant clinic in Austin.',
        externalUrl: 'https://austinsmilecenter.com',
      },
      'official_website'
    );
    assert.equal(assessment.status, 'matched');
    assert.equal(assessment.statusSignal, null);
    assert.ok(assessment.confidence >= 75);
    assert.ok(assessment.evidence.some((e) => e.includes('Bio category aligns with target category')));
  });

  console.log('\n========================================================================');
  console.log(` SOCIAL ENRICHMENT TEST RESULTS: ${passed} Passed, ${failed} Failed`);
  console.log('========================================================================\n');

  if (failed > 0) {
    process.exit(1);
  }
}

runSocialEnrichmentHighLeverageTestSuite();
