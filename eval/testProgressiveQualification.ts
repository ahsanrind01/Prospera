import dotenv from 'dotenv';
import assert from 'node:assert/strict';
import {
  evaluateCandidateYield,
  shouldPerformDeepVisualAudit,
  canDraftLead,
} from '../agents/finder/lib/progressiveQualification';
import {
  RawLeadData,
  EnrichmentOutput,
  ContactStrategyOutput,
  ScoringOutput,
} from '../src/types';

dotenv.config();

function pass(msg: string) {
  console.log(`[PASS] ✅ ${msg}`);
}

async function runProgressiveQualificationTests() {
  console.log('\n========================================================================');
  console.log(' PROGRESSIVE LEAD QUALIFICATION & YIELD-BASED SCHEDULING TEST SUITE');
  console.log('========================================================================\n');

  let passed = 0;
  let failed = 0;

  function test(description: string, fn: () => void | Promise<void>) {
    try {
      const res = fn();
      if (res && typeof (res as any).then === 'function') {
        return (res as Promise<void>)
          .then(() => {
            pass(description);
            passed++;
          })
          .catch((err) => {
            console.error(`[FAIL] ❌ ${description}\n  Error: ${err.message}`);
            failed++;
          });
      }
      pass(description);
      passed++;
    } catch (err: any) {
      console.error(`[FAIL] ❌ ${description}\n  Error: ${err.message}`);
      failed++;
    }
  }

  // -------------------------------------------------------------------------
  // 1. DETERMINISTIC CANDIDATE YIELD EVALUATION & BANDS
  // -------------------------------------------------------------------------
  console.log('--- 1. Candidate Yield Assessment & Bands ---');

  test('Marks suppressed / non-commercial candidates as unviable with 0 yieldScore', () => {
    const govEntity: RawLeadData = {
      placeId: 'test-gov-austin-court',
      name: 'City of Austin Municipal Court',
      category: 'City courthouse',
      address: '700 E 7th St, Austin, TX',
      phone: '+15129744800',
      website: 'https://austintexas.gov/court',
      commercialEligibility: 'needs_review',
      entityType: 'government_entity',
      eligibilityReasons: ['Public-sector government organization'],
    };

    const yieldRes = evaluateCandidateYield(govEntity, { category: 'Legal', city: 'Austin' });
    assert.equal(yieldRes.yieldBand, 'unviable');
    assert.equal(yieldRes.yieldScore, 0);
    assert.ok(yieldRes.disqualificationReason && yieldRes.disqualificationReason.length > 0);
  });

  test('Marks out-of-area candidates as unviable', () => {
    const outOfArea: RawLeadData = {
      placeId: 'test-dallas-roofing',
      name: 'Dallas Roofing Experts',
      category: 'Roofing contractor',
      address: '100 Main St, Dallas, TX',
      phone: '+12145550100',
      website: 'https://dallasroofing.com',
      geographyStatus: 'outside_area',
    };

    const yieldRes = evaluateCandidateYield(outOfArea, { category: 'Roofing', city: 'Austin' });
    assert.equal(yieldRes.yieldBand, 'unviable');
    assert.equal(yieldRes.yieldScore, 0);
  });

  test('Classifies high-yield candidate with multiple verified contact pathways', () => {
    const highYieldCandidate: RawLeadData = {
      placeId: 'test-austin-dental',
      name: 'Austin Family Dental Care',
      category: 'Dentist',
      address: '123 Congress Ave, Austin, TX',
      city: 'Austin',
      phone: '+15125550123',
      website: 'https://austinfamilydental.com',
      geographyStatus: 'verified',
      verificationStatus: 'directory_verified',
      commercialEligibility: 'eligible',
      rating: 4.8,
      userRatingsTotal: 45,
    };

    const yieldRes = evaluateCandidateYield(highYieldCandidate, { category: 'Dentist', city: 'Austin' });
    assert.equal(yieldRes.yieldBand, 'high');
    assert.ok(yieldRes.yieldScore >= 70, `Expected yieldScore >= 70, got ${yieldRes.yieldScore}`);
    assert.ok(yieldRes.hasConfirmedGeography);
    assert.ok(yieldRes.hasConfirmedCategory);
    assert.ok(yieldRes.availableRoutes.includes('website'));
    assert.ok(yieldRes.availableRoutes.includes('phone'));
  });

  test('Classifies near-miss candidate (valid business lacking website/verified channels)', () => {
    const nearMissCandidate: RawLeadData = {
      placeId: 'test-austin-handyman',
      name: 'Bob Handyman Services',
      category: 'Handyman',
      address: '456 Oak Ln, Austin, TX',
      city: 'Austin',
      phone: '+15125550999',
      website: null,
      geographyStatus: 'verified',
      verificationStatus: 'unverified',
    };

    const yieldRes = evaluateCandidateYield(nearMissCandidate, { category: 'Handyman', city: 'Austin' });
    assert.equal(yieldRes.yieldBand, 'near_miss');
    assert.ok(yieldRes.yieldScore < 70 && yieldRes.yieldScore >= 20);
  });

  // -------------------------------------------------------------------------
  // 2. YIELD-BASED SCHEDULING & QUEUE PRIORITIZATION
  // -------------------------------------------------------------------------
  console.log('\n--- 2. Yield-Based Scheduling & Queue Prioritization ---');

  test('Prioritizes high-yield candidates ahead of near-misses in scheduling order', () => {
    const candidates: RawLeadData[] = [
      {
        placeId: 'test-near-plumbing',
        name: 'Near Miss Plumbing',
        category: 'Plumber',
        address: '100 1st St, Austin, TX',
        city: 'Austin',
        phone: '+15125550001',
        website: null,
      },
      {
        placeId: 'test-top-dental',
        name: 'Top Tier Dental Group',
        category: 'Dentist',
        address: '200 2nd St, Austin, TX',
        city: 'Austin',
        phone: '+15125550002',
        website: 'https://toptierdental.com',
        geographyStatus: 'verified',
        verificationStatus: 'directory_verified',
        commercialEligibility: 'eligible',
        rating: 4.9,
        userRatingsTotal: 88,
      },
      {
        placeId: 'test-mid-hvac',
        name: 'Mid-Tier HVAC Care',
        category: 'HVAC',
        address: '300 3rd St, Austin, TX',
        city: 'Austin',
        phone: '+15125550003',
        website: 'https://midtierhvac.com',
        geographyStatus: 'verified',
      },
    ];

    const evaluated = candidates.map((c) => {
      const assessment = evaluateCandidateYield(c, { city: 'Austin' });
      return { ...c, yieldAssessment: assessment };
    });

    const activeQueue = evaluated
      .filter((c) => c.yieldAssessment?.yieldBand === 'high' || c.yieldAssessment?.yieldBand === 'medium')
      .sort((a, b) => (b.yieldAssessment?.priorityRank || 0) - (a.yieldAssessment?.priorityRank || 0));

    const nearMissQueue = evaluated
      .filter((c) => c.yieldAssessment?.yieldBand === 'near_miss')
      .sort((a, b) => (b.yieldAssessment?.priorityRank || 0) - (a.yieldAssessment?.priorityRank || 0));

    const finalProcessingOrder = [...activeQueue, ...nearMissQueue];

    assert.equal(finalProcessingOrder[0].name, 'Top Tier Dental Group');
    assert.equal(finalProcessingOrder[finalProcessingOrder.length - 1].name, 'Near Miss Plumbing');
  });

  // -------------------------------------------------------------------------
  // 3. SELECTIVE DEEP VISUAL AUDIT TRIGGERING
  // -------------------------------------------------------------------------
  console.log('\n--- 3. Selective Deep Visual Audit Heuristics ---');

  test('Skips visual audit when website is missing, inaccessible, or has prompt injection', () => {
    const raw: RawLeadData = {
      placeId: 'test-no-site',
      name: 'No Site Co',
      phone: '',
      website: null,
      address: 'Austin, TX',
    };
    const enrichment: EnrichmentOutput = {
      summary: 'No website',
      hasWebsite: false,
      websiteQuality: 'none',
      signals: [],
    };
    assert.equal(shouldPerformDeepVisualAudit(raw, enrichment), false);

    const injectionEnrichment: EnrichmentOutput = {
      summary: 'Hacked site',
      hasWebsite: true,
      websiteQuality: 'good',
      promptInjectionDetected: true,
      signals: [],
    };
    const siteRaw: RawLeadData = {
      placeId: 'test-hacked-site',
      name: 'Hacked Co',
      phone: '',
      website: 'https://hackedexample.com',
      address: 'Austin, TX',
    };
    assert.equal(shouldPerformDeepVisualAudit(siteRaw, injectionEnrichment), false);
  });

  test('Selectively triggers visual audit for high-yield or ambiguous/dated websites', () => {
    const highTicketRaw: RawLeadData = {
      placeId: 'test-premier-dental',
      name: 'Premier Dental Implants',
      phone: '+15125550111',
      category: 'Dentist',
      website: 'https://premierdental.com',
      address: 'Austin, TX',
      yieldAssessment: {
        yieldScore: 85,
        yieldBand: 'high',
        reasons: [],
        hasConfirmedGeography: true,
        hasConfirmedCategory: true,
        hasConfirmedIdentity: true,
        availableRoutes: ['website', 'phone'],
        expectedContactReadiness: 0.85,
        priorityRank: 85,
      },
    };
    const enrichment: EnrichmentOutput = {
      summary: 'Dental website',
      hasWebsite: true,
      websiteQuality: 'decent',
      signals: [],
    };

    assert.equal(shouldPerformDeepVisualAudit(highTicketRaw, enrichment), true);
  });

  // -------------------------------------------------------------------------
  // 4. INDEPENDENT CAN-DRAFT VERIFICATION GATE
  // -------------------------------------------------------------------------
  console.log('\n--- 4. Independent canDraft Verification Gate ---');

  test('Blocks drafting when contactStrategy decides avoid_outreach, wait, or research_further', () => {
    const raw: RawLeadData = {
      placeId: 'test-hold-bakery',
      name: 'Hold Off Bakery',
      address: 'Austin, TX',
      phone: '+15125550123',
      website: 'https://holdoffbakery.com',
    };
    const enrichment: EnrichmentOutput = {
      summary: 'Bakery website',
      hasWebsite: true,
      websiteQuality: 'good',
      signals: [],
    };
    const scoring: ScoringOutput = {
      score: 75,
      needScore: 18,
      viabilityScore: 20,
      reachabilityScore: 10,
      fitScore: 12,
      timingScore: 15,
      priority: 'P2',
      evidenceConfidence: 80,
      reasoning: 'Good opportunity',
      websiteOpportunityScore: 18,
      commercialValueScore: 16,
      abilityToPayScore: 12,
      buyingIntentTimingScore: 12,
      directReachabilityScore: 8,
      decisionMakerAccessScore: 7,
      serviceFitScore: 4,
      breakdown: {} as any,
    };
    const strategy: ContactStrategyOutput = {
      targetRole: 'Owner',
      targetIdentityConfidence: 80,
      recommendedChannel: 'email',
      alternativeChannels: [],
      channelConfidence: 80,
      senderMode: 'personal',
      senderIdentity: 'Alex',
      approach: 'Direct',
      strongestAngle: 'Improve online ordering',
      reason: 'Avoid outreach due to active do_not_contact request',
      decision: 'avoid_outreach',
      researchNeeded: [],
      risks: [],
    };

    const check = canDraftLead(raw, enrichment, strategy, scoring);
    assert.equal(check.allowed, false);
    assert.ok(check.reason?.includes('avoid_outreach'));
  });

  test('Allows drafting when all eligibility, channel verification, and confidence criteria are satisfied', () => {
    const raw: RawLeadData = {
      placeId: 'test-valid-law',
      name: 'Valid Law Office',
      category: 'Lawyer',
      address: 'Austin, TX',
      phone: '+15125550777',
      website: 'https://validlawoffice.com',
      contactVerification: {
        email: 'provider_verified',
        phone: 'provider_verified',
        whatsapp: 'missing',
        hasUsablePath: true,
        hasActuallyVerifiedPath: true,
        reason: 'Provider verified email and phone',
      },
    };
    const enrichment: EnrichmentOutput = {
      summary: 'Law office website',
      hasWebsite: true,
      websiteQuality: 'good',
      detectedEmail: 'contact@validlawoffice.com',
      signals: [],
    };
    const scoring: ScoringOutput = {
      score: 82,
      needScore: 20,
      viabilityScore: 22,
      reachabilityScore: 10,
      fitScore: 15,
      timingScore: 15,
      priority: 'P1',
      evidenceConfidence: 90,
      reasoning: 'Strong legal prospect',
      websiteOpportunityScore: 20,
      commercialValueScore: 17,
      abilityToPayScore: 13,
      buyingIntentTimingScore: 13,
      directReachabilityScore: 9,
      decisionMakerAccessScore: 8,
      serviceFitScore: 5,
      breakdown: {} as any,
    };
    const strategy: ContactStrategyOutput = {
      targetRole: 'Managing Partner',
      targetIdentityConfidence: 85,
      recommendedChannel: 'email',
      draftingChannel: 'email',
      alternativeChannels: ['phone'],
      channelConfidence: 90,
      senderMode: 'personal',
      senderIdentity: 'Alex',
      approach: 'Direct consultation',
      strongestAngle: 'Modernize intake funnel',
      reason: 'Verified managing partner email available',
      decision: 'contact',
      researchNeeded: [],
      risks: [],
    };

    const check = canDraftLead(raw, enrichment, strategy, scoring);
    assert.equal(check.allowed, true);
  });

  console.log('\n========================================================================');
  console.log(` TEST RESULTS: ${passed} Passed, ${failed} Failed`);
  console.log('========================================================================\n');

  if (failed > 0) {
    process.exit(1);
  }
}

runProgressiveQualificationTests().catch((err) => {
  console.error('Fatal test error:', err);
  process.exit(1);
});
