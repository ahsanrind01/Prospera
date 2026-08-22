import assert from 'node:assert/strict';
import {
  assessCommercialEligibility,
} from '../agents/finder';
import {
  canPursueLead,
  runEligibilityAgent,
} from '../agents/eligibility';
import { RawLeadData, EligibilityAssessment } from '../src/types';

function pass(msg: string) {
  console.log(`[PASS] ✅ ${msg}`);
}

async function runEligibilityTestSuite() {
  console.log('\n========================================================================');
  console.log(' PROSPERA COMMERCIAL ELIGIBILITY UPGRADES TEST SUITE');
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
  // 1. DIRECTORY DISCOVERY PROVENANCE VS DIRECTORY ENTITY
  // -------------------------------------------------------------------------
  console.log('--- 1. Directory Discovery Provenance vs Directory Entity ---');

  await test('Real business discovered through directory source is commercial_business (eligible)', () => {
    const res = assessCommercialEligibility(
      'Austin Smile Dental',
      '100 Main St, Austin, TX',
      'Dentist',
      ['dentist', 'health'],
      'https://austinsmiledental.com',
      { phone: '+15125550199', businessStatus: 'OPERATIONAL', userRatingsTotal: 25, rating: 4.8 }
    );
    assert.equal(res.entityType, 'commercial_business');
    assert.equal(res.commercialEligibility, 'eligible');
    assert.equal(res.decision, 'pursue');
    assert.equal(res.procurementModel, 'local_owner');
    assert.ok(res.structuredEvidence && res.structuredEvidence.length >= 2);
  });

  await test('Actual directory / aggregator entity is excluded and suppressed', () => {
    const res = assessCommercialEligibility(
      'Austin Local Business Directory & Yellow Pages',
      '100 Main St, Austin, TX',
      'Business Directory',
      ['directory', 'listing_service'],
      'https://austindirectory.com'
    );
    assert.equal(res.entityType, 'directory');
    assert.equal(res.commercialEligibility, 'excluded');
    assert.equal(res.decision, 'suppress');
    assert.ok(res.reasonCodes?.includes('DIRECTORY_AGGREGATOR_ENTITY'));
  });

  // -------------------------------------------------------------------------
  // 2. OPERATING STATUS & CLOSURE PRESERVATION
  // -------------------------------------------------------------------------
  console.log('\n--- 2. Operating Status & Closure Preservation ---');

  await test('Temporary closure is routed to wait/review, NEVER permanently excluded', () => {
    const res = assessCommercialEligibility(
      'Downtown Cafe',
      '200 Congress Ave, Austin, TX',
      'Cafe',
      ['restaurant', 'cafe'],
      'https://downtowncafe.com',
      { phone: '+15125550122', businessStatus: 'CLOSED_TEMPORARILY', userRatingsTotal: 50, rating: 4.5 }
    );
    assert.equal(res.operatingStatus, 'temporarily_closed');
    assert.equal(res.decision, 'wait');
    assert.notEqual(res.commercialEligibility, 'excluded');
  });

  await test('Stale permanent closure (>30 days) is routed to review for verification', async () => {
    const staleLead: RawLeadData = {
      placeId: 'lead-stale-closed',
      name: 'Old Town Bakery',
      address: '300 6th St, Austin, TX',
      phone: '+15125550188',
      website: 'https://oldtownbakery.com',
      category: 'Bakery',
      businessStatus: 'CLOSED_PERMANENTLY',
      sourceObservations: [
        {
          sourceKind: 'directory',
          provider: 'apify',
          observedAt: new Date(Date.now() - 45 * 86400000).toISOString(), // 45 days old (stale)
        },
      ],
    };

    const res = await runEligibilityAgent(staleLead);
    assert.equal(res.commercialEligibility, 'needs_review');
    assert.equal(res.decision, 'review');
    assert.ok(res.missingEvidence?.some((m) => m.includes('operating-status')));
  });

  await test('Fresh permanent closure (<=30 days) is suppressed', async () => {
    const freshLead: RawLeadData = {
      placeId: 'lead-fresh-closed',
      name: 'Defunct Fitness',
      address: '400 4th St, Austin, TX',
      phone: '+15125550177',
      website: 'https://defunctfitness.com',
      category: 'Gym',
      businessStatus: 'CLOSED_PERMANENTLY',
      sourceObservations: [
        {
          sourceKind: 'directory',
          provider: 'apify',
          observedAt: new Date(Date.now() - 5 * 86400000).toISOString(), // 5 days old (fresh)
        },
      ],
    };

    const res = await runEligibilityAgent(freshLead);
    assert.equal(res.commercialEligibility, 'excluded');
    assert.equal(res.decision, 'suppress');
    assert.equal(res.operatingStatus, 'permanently_closed');
  });

  // -------------------------------------------------------------------------
  // 3. EDUCATION-SPECIFIC CLASSIFICATION
  // -------------------------------------------------------------------------
  console.log('\n--- 3. Education-Specific Classification ---');

  await test('Explicit private academy/tutoring is private_education (eligible / pursue)', () => {
    const res = assessCommercialEligibility(
      'Austin Elite Tutoring Academy',
      '500 West Ave, Austin, TX',
      'Tutoring Service',
      ['tutoring', 'education'],
      'https://austinelitetutoring.com',
      { phone: '+15125550166', businessStatus: 'OPERATIONAL', userRatingsTotal: 15, rating: 4.9 }
    );
    assert.equal(res.entityType, 'private_education');
    assert.equal(res.commercialEligibility, 'eligible');
    assert.equal(res.decision, 'pursue');
    assert.ok(res.reasonCodes?.includes('PRIVATE_EDUCATION_ELIGIBLE'));
  });

  await test('Explicit public school / university is public_institution (excluded / suppress)', () => {
    const res = assessCommercialEligibility(
      'Austin Independent School District High School',
      '600 School Rd, Austin, TX',
      'Public School',
      ['school', 'public_service'],
      'https://austinisd.edu'
    );
    assert.equal(res.entityType, 'public_institution');
    assert.equal(res.commercialEligibility, 'excluded');
    assert.equal(res.decision, 'suppress');
    assert.ok(res.reasonCodes?.includes('PUBLIC_EDUCATION_EXCLUDED'));
  });

  await test('Ambiguous education institution without private/public proof is needs_review', () => {
    const res = assessCommercialEligibility(
      'Austin Institute of Technology',
      '700 Tech Blvd, Austin, TX',
      'Educational Institute',
      ['school', 'education'],
      'https://austintechinstitute.org'
    );
    assert.equal(res.entityType, 'unknown');
    assert.equal(res.commercialEligibility, 'needs_review');
    assert.equal(res.decision, 'review');
    assert.ok(res.missingEvidence?.some((m) => m.includes('private or public')));
  });

  // -------------------------------------------------------------------------
  // 4. COMMERCIAL FRANCHISE VS CENTRALIZED PROCUREMENT
  // -------------------------------------------------------------------------
  console.log('\n--- 4. Commercial Franchise vs Centralized Procurement ---');

  await test('Franchise/chain is commercial_business with franchise procurementModel', () => {
    const res = assessCommercialEligibility(
      'Supercuts Franchise Austin Central',
      '800 Lamar Blvd, Austin, TX',
      'Hair Salon',
      ['hair_salon', 'beauty'],
      'https://supercuts.com',
      { phone: '+15125550155', businessStatus: 'OPERATIONAL', userRatingsTotal: 40, rating: 4.2 }
    );
    assert.equal(res.entityType, 'commercial_business');
    assert.equal(res.procurementModel, 'franchise');
    assert.equal(res.commercialEligibility, 'needs_review');
    assert.equal(res.decision, 'review');
    assert.ok(res.missingEvidence?.some((m) => m.includes('procurement')));
  });

  // -------------------------------------------------------------------------
  // 5. DETERMINISTIC AUTHORITATIVE PASS (NO LLM OVERRIDE)
  // -------------------------------------------------------------------------
  console.log('\n--- 5. Deterministic Authoritative Pass ---');

  await test('Strong deterministic result (confidence >= 70) returns without LLM override', async () => {
    const strongLead: RawLeadData = {
      placeId: 'lead-strong-dentist',
      name: 'Barton Springs Dental Care',
      address: '900 Barton Springs Rd, Austin, TX',
      phone: '+15125550144',
      website: 'https://bartonspringsdental.com',
      category: 'Dentist',
      businessStatus: 'OPERATIONAL',
      userRatingsTotal: 35,
      rating: 4.7,
      commercialEligibility: 'eligible',
      entityType: 'commercial_business',
      eligibilityConfidence: 85,
      eligibilityEvidence: ['Valid phone', 'Owned website', '35 reviews'],
    };

    const res = await runEligibilityAgent(strongLead);
    assert.equal(res.entityType, 'commercial_business');
    assert.equal(res.commercialEligibility, 'eligible');
    assert.equal(res.decision, 'pursue');
    assert.ok(res.confidence >= 70);
  });

  // -------------------------------------------------------------------------
  // 6. SHARED PURSUIT POLICY FUNCTION (canPursueLead)
  // -------------------------------------------------------------------------
  console.log('\n--- 6. Shared Pursuit Policy (canPursueLead) ---');

  test('canPursueLead allows operational eligible commercial lead', () => {
    const lead: RawLeadData = {
      placeId: 'lead-1',
      name: 'Austin Plumbers',
      address: '100 Main St',
      phone: '+15125550111',
      website: 'https://austinplumbers.com',
      commercialEligibility: 'eligible',
      entityType: 'commercial_business',
      businessStatus: 'OPERATIONAL',
      eligibilityConfidence: 85,
      eligibilityEvidence: ['Operational business listing', 'Business website observed'],
    };
    const res = canPursueLead(lead);
    assert.equal(res.allowed, true);
    assert.equal(res.decision, 'pursue');
  });

  test('canPursueLead suppresses government or excluded entity', () => {
    const lead: RawLeadData = {
      placeId: 'lead-2',
      name: 'Austin City Hall',
      address: '301 W 2nd St',
      phone: '+15125550100',
      website: 'https://austintexas.gov',
      commercialEligibility: 'excluded',
      entityType: 'government_entity',
    };
    const res = canPursueLead(lead);
    assert.equal(res.allowed, false);
    assert.equal(res.decision, 'suppress');
  });

  test('canPursueLead pauses temporarily closed business with wait decision', () => {
    const lead: RawLeadData = {
      placeId: 'lead-3',
      name: 'Seasonal Sno-Cone Stand',
      address: '400 River Rd',
      phone: '+15125550199',
      website: 'https://snocone.com',
      commercialEligibility: 'eligible',
      businessStatus: 'CLOSED_TEMPORARILY',
    };
    const res = canPursueLead(lead);
    assert.equal(res.allowed, false);
    assert.equal(res.decision, 'wait');
  });

  test('canPursueLead requires review for centralized procurement without verified DM', () => {
    const lead: RawLeadData = {
      placeId: 'lead-4',
      name: 'National Bank Austin Branch',
      address: '500 Congress Ave',
      phone: '+15125550188',
      website: 'https://nationalbank.com',
      commercialEligibility: 'needs_review',
      procurementModel: 'centralized',
    };
    const res = canPursueLead(lead);
    assert.equal(res.allowed, false);
    assert.equal(res.decision, 'review');
  });

  // -------------------------------------------------------------------------
  // 7. MINIMUM EVIDENCE AND CONFLICT HANDLING
  // -------------------------------------------------------------------------
  console.log('\n--- 7. Minimum Evidence & Conflict Handling ---');

  await test('Insufficient commercial signals (< 2) returns needs_review with missingEvidence', () => {
    const res = assessCommercialEligibility(
      'Unknown Trade',
      '',
      'Business',
      [],
      null,
      { phone: undefined, businessStatus: undefined }
    );
    assert.equal(res.commercialEligibility, 'needs_review');
    assert.equal(res.decision, 'review');
    assert.ok(res.reasonCodes?.includes('INSUFFICIENT_POSITIVE_SIGNALS'));
    assert.ok(res.missingEvidence?.some((m) => m.includes('minimum 2 positive commercial signals')));
  });

  console.log('\n========================================================================');
  console.log(` ELIGIBILITY TEST RESULTS: ${passed} Passed, ${failed} Failed`);
  console.log('========================================================================\n');

  if (failed > 0) {
    process.exit(1);
  }
}

runEligibilityTestSuite().catch((err) => {
  console.error('Test runner failed:', err);
  process.exit(1);
});
