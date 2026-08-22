import assert from 'node:assert/strict';
import {
  generateVerificationQuestion,
  buildStrongestSalesAngle,
  runBuyerIntelligenceAgent,
} from '../agents/buyerIntelligence';
import { EnrichmentOutput, RawLeadData } from '../src/types';

function pass(msg: string) {
  console.log(`[PASS] ✅ ${msg}`);
}

async function runBuyerIntelligenceHighLeverageTestSuite() {
  console.log('\n========================================================================');
  console.log(' BUYER INTELLIGENCE HIGH-LEVERAGE ADDITIONS TEST SUITE');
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
  // 1. TARGETED VERIFICATION QUESTIONS (Addition 1)
  // -------------------------------------------------------------------------
  console.log('--- 1. Testing Targeted Verification Questions ---');

  const baseLead: RawLeadData = {
    placeId: 'buyer-intelligence-high-leverage-fixture',
    name: 'Austin Smile Dental',
    city: 'Austin, TX',
    category: 'Dentist',
    phone: '+15125550199',
    address: '100 Main St, Austin, TX',
    website: null,
  };

  const baseEnrichment: EnrichmentOutput = {
    hasWebsite: true,
    websiteQuality: 'poor',
    signals: [],
    summary: 'Enrichment summary',
    websiteQualityStatus: 'measured',
  };

  test('Generates question for uncertain social identity', () => {
    const enrichment: EnrichmentOutput = {
      ...baseEnrichment,
      socialAudit: {
        identityStatus: 'uncertain',
        identityConfidence: 40,
        commercialSignals: [],
        evidence: [],
      },
    };
    const question = generateVerificationQuestion(
      baseLead,
      enrichment,
      { role: 'dentist/clinic owner', confidence: 20 },
      { channels: ['phone'], confidence: 45 },
      20
    );
    assert.ok(question, 'Expected question');
    assert.ok(question.includes('social account is officially managed by the business owner'));
  });

  test('Generates question for JS-rendered / uncertain website status', () => {
    const enrichment: EnrichmentOutput = {
      ...baseEnrichment,
      websiteExistenceStatus: 'js_rendered_uncertain',
    };
    const question = generateVerificationQuestion(
      baseLead,
      enrichment,
      { role: 'owner/founder', confidence: 50 },
      { channels: ['phone'], confidence: 60 },
      50
    );
    assert.ok(question, 'Expected question');
    assert.ok(question.includes('actively maintaining their current website'));
  });

  test('Generates category-specific question for dental clinic when role is inferred', () => {
    const question = generateVerificationQuestion(
      baseLead,
      baseEnrichment,
      { role: 'dentist/clinic owner', confidence: 20 },
      { channels: ['phone'], confidence: 45 },
      20
    );
    assert.ok(question, 'Expected question');
    assert.ok(question.includes('principal dentist or practice manager'));
  });

  test('Generates category-specific question for restaurant when role is inferred', () => {
    const restLead: RawLeadData = {
      ...baseLead,
      name: 'Austin Bistro',
      category: 'Italian Restaurant',
    };
    const question = generateVerificationQuestion(
      restLead,
      baseEnrichment,
      { role: 'owner/founder', confidence: 20 },
      { channels: ['phone'], confidence: 45 },
      20
    );
    assert.ok(question, 'Expected question');
    assert.ok(question.includes('owner or general manager who oversees reservations'));
  });

  test('Returns null when decision maker is verified with high confidence (>=65) and strong channel', () => {
    const verifiedLead: RawLeadData = {
      ...baseLead,
      decisionMakerResearch: {
        name: 'Dr. Sarah Jenkins',
        role: 'Owner & Head Dentist',
        confidence: 85,
        evidence: 'Listed on State Dental Board registration',
        sourceUrl: 'https://registry.state.gov/123',
        observedAt: new Date().toISOString(),
      },
    };
    const question = generateVerificationQuestion(
      verifiedLead,
      baseEnrichment,
      { role: 'dentist/clinic owner', confidence: 85 },
      { channels: ['phone', 'email', 'whatsapp'], confidence: 85 },
      85
    );
    assert.equal(question, null);
  });

  test('Returns null for excluded non-commercial entities', () => {
    const govLead: RawLeadData = {
      ...baseLead,
      name: 'Austin Municipal District Court',
      commercialEligibility: 'excluded',
      entityType: 'government_entity',
    };
    const question = generateVerificationQuestion(
      govLead,
      baseEnrichment,
      { role: 'unknown', confidence: 0 },
      { channels: ['phone'], confidence: 25 },
      0
    );
    assert.equal(question, null);
  });

  // -------------------------------------------------------------------------
  // 2. REVIEW-GROUNDED SALES ANGLE (Addition 2)
  // -------------------------------------------------------------------------
  console.log('\n--- 2. Testing Review-Grounded Sales Angle ---');

  test('buildStrongestSalesAngle grounds in booking_friction review theme with quote', () => {
    const enrichmentWithReviews: EnrichmentOutput = {
      ...baseEnrichment,
      reviewIntelligence: {
        rating: 3.9,
        reviewCount: 50,
        analyzedReviewCount: 15,
        themes: [
          {
            theme: 'booking_friction',
            count: 3,
            confidence: 0.85,
            examples: ['Impossible to get through on the phone to book an appointment'],
            evidenceUrls: [],
            linkedOpportunityTypes: ['online_booking'],
          },
        ],
        injectionWarnings: 0,
        observedAt: new Date().toISOString(),
        source: 'google_reviews',
        languageCoverage: 'english',
        coverageConfidence: 0.85,
        negativeReviewCount: 4,
        ownerResponseCoverage: 0.2,
        unansweredNegativeReviewCount: 3,
        ownerResponseEvidence: [],
        categoryMismatchCount: 0,
        entityMatchConfidence: 90,
      },
    };

    const angle = buildStrongestSalesAngle(baseLead, enrichmentWithReviews, ['no_booking_or_ordering'], false);
    assert.ok(angle.includes('appointment booking friction'), `Angle should mention booking friction, got: ${angle}`);
    assert.ok(angle.includes('Impossible to get through on the phone'), `Angle should include quote snippet, got: ${angle}`);
    assert.ok(angle.includes('24/7 direct online scheduling'), `Angle should propose scheduling solution, got: ${angle}`);
  });

  test('buildStrongestSalesAngle grounds in unanswered_phone review theme', () => {
    const enrichmentWithPhoneReviews: EnrichmentOutput = {
      ...baseEnrichment,
      reviewIntelligence: {
        rating: 4.1,
        reviewCount: 30,
        analyzedReviewCount: 10,
        themes: [
          {
            theme: 'unanswered_phone',
            count: 2,
            confidence: 0.8,
            examples: ['Left 3 voicemails and never received a call back'],
            evidenceUrls: [],
            linkedOpportunityTypes: ['social_to_website_funnel'],
          },
        ],
        injectionWarnings: 0,
        observedAt: new Date().toISOString(),
        source: 'google_reviews',
        languageCoverage: 'english',
        coverageConfidence: 0.8,
        negativeReviewCount: 2,
        ownerResponseCoverage: 0,
        unansweredNegativeReviewCount: 2,
        ownerResponseEvidence: [],
        categoryMismatchCount: 0,
        entityMatchConfidence: 95,
      },
    };

    const angle = buildStrongestSalesAngle(baseLead, enrichmentWithPhoneReviews, ['heavy_dependence_on_whatsapp'], false);
    assert.ok(angle.includes('missed calls'), `Angle should mention missed calls, got: ${angle}`);
    assert.ok(angle.includes('automated WhatsApp enquiry capture'), `Angle should propose WhatsApp capture, got: ${angle}`);
  });

  test('buildStrongestSalesAngle falls back to trigger-based angle when review themes are absent', () => {
    const angle = buildStrongestSalesAngle(baseLead, baseEnrichment, ['no_website'], false);
    assert.ok(angle.includes('Discuss an owned digital presence based on the verified absence of an accessible website.'));
  });

  // -------------------------------------------------------------------------
  // 3. END-TO-END AGENT INTEGRATION
  // -------------------------------------------------------------------------
  console.log('\n--- 3. Testing runBuyerIntelligenceAgent Integration ---');

  await (async () => {
    const output = await runBuyerIntelligenceAgent(baseLead, baseEnrichment);
    test('runBuyerIntelligenceAgent returns verificationQuestion and strongestSalesAngle', () => {
      assert.ok(output.verificationQuestion, 'Expected verificationQuestion to be populated');
      assert.ok(output.strongestSalesAngle, 'Expected strongestSalesAngle to be populated');
      assert.equal(typeof output.verificationQuestion, 'string');
    });
  })();

  console.log('\n========================================================================');
  console.log(` BUYER INTELLIGENCE TEST RESULTS: ${passed} Passed, ${failed} Failed`);
  console.log('========================================================================\n');

  if (failed > 0) {
    process.exit(1);
  }
}

runBuyerIntelligenceHighLeverageTestSuite().catch((err) => {
  console.error('Test runner failed:', err);
  process.exit(1);
});
