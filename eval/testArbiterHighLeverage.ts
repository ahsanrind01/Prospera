import assert from 'node:assert/strict';
import { applyEvidenceQualityCeilings, runArbiterAgent } from '../agents/arbiter';
import { EnrichmentOutput, RawLeadData, ScoringOutput } from '../src/types';

function pass(msg: string) {
  console.log(`[PASS] ✅ ${msg}`);
}

async function runArbiterHighLeverageTestSuite() {
  console.log('\n========================================================================');
  console.log(' ARBITER HIGH-LEVERAGE QUALITY ADDITIONS TEST SUITE');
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
  // 1. EVIDENCE-QUALITY CEILINGS (Addition 1)
  // -------------------------------------------------------------------------
  console.log('--- 1. Testing Evidence-Quality Ceilings ---');

  const baseScores = {
    websiteOpportunity: 24,
    commercialValue: 18,
    abilityToPay: 12,
    buyingIntentTiming: 14,
    reachability: 9,
    decisionMakerAccess: 8,
    serviceFit: 5,
  };

  test('Provisional website quality caps websiteOpportunity at 15/25', () => {
    const enrichment: EnrichmentOutput = {
      hasWebsite: true,
      websiteQuality: 'poor',
      signals: [],
      summary: 'Provisional audit',
      websiteQualityStatus: 'provisional',
      websiteExistenceStatus: 'js_rendered_uncertain',
    };

    const res = applyEvidenceQualityCeilings(enrichment, baseScores);
    assert.equal(res.scores.websiteOpportunity, 15);
    assert.ok(res.ceilingsApplied.some((c) => c.includes('Provisional website quality ceiling')));
  });

  test('Uncertain social identity caps buyingIntentTiming at 8/15', () => {
    const enrichment: EnrichmentOutput = {
      hasWebsite: true,
      websiteQuality: 'good',
      signals: [],
      summary: 'Social audit',
      websiteQualityStatus: 'measured',
      socialAudit: {
        identityStatus: 'uncertain',
        identityConfidence: 45,
        commercialSignals: [],
        evidence: [],
      },
    };

    const res = applyEvidenceQualityCeilings(enrichment, baseScores);
    assert.equal(res.scores.buyingIntentTiming, 8);
    assert.ok(res.ceilingsApplied.some((c) => c.includes('Uncertain social identity ceiling')));
  });

  test('Low feature detection confidence (<0.7) caps websiteOpportunity and buyingIntentTiming', () => {
    const enrichment: EnrichmentOutput = {
      hasWebsite: true,
      websiteQuality: 'decent',
      signals: [],
      summary: 'Non-english page',
      websiteQualityStatus: 'measured',
      featureDetectionConfidence: 0.55,
    };

    const res = applyEvidenceQualityCeilings(enrichment, baseScores);
    assert.equal(res.scores.websiteOpportunity, 16);
    assert.equal(res.scores.buyingIntentTiming, 10);
    assert.ok(res.ceilingsApplied.some((c) => c.includes('Low feature-detection confidence ceiling')));
  });

  test('Low website audit coverage (<50%) caps websiteOpportunity', () => {
    const enrichment: EnrichmentOutput = {
      hasWebsite: true,
      websiteQuality: 'poor',
      signals: [],
      summary: 'Thin crawl',
      websiteQualityStatus: 'measured',
      websiteAudit: {
        score: 45,
        max: 100,
        coverage: 30,
        dimensions: {} as any,
        deficiencies: [],
        evidence: [],
        scoredAt: new Date().toISOString(),
      },
    };

    const res = applyEvidenceQualityCeilings(enrichment, baseScores);
    assert.ok(res.scores.websiteOpportunity <= 15, 'Expected websiteOpportunity to be capped under low coverage');
    assert.ok(res.ceilingsApplied.some((c) => c.includes('Low website audit coverage')));
  });

  // -------------------------------------------------------------------------
  // 2. "NEEDS MANUAL REVIEW" OUTCOME FLAG (Addition 2)
  // -------------------------------------------------------------------------
  console.log('\n--- 2. Testing Manual Review Recommended Outcome Flag ---');

  const lead: RawLeadData = {
    placeId: 'arbiter-manual-review-fixture',
    name: 'Austin Family Dental',
    address: 'Austin, TX',
    city: 'Austin, TX',
    category: 'Dentist',
    phone: '+15125550199',
    website: 'https://austinfamilydental.com',
  };

  const provisionalEnrichment: EnrichmentOutput = {
    hasWebsite: true,
    websiteQuality: 'poor',
    signals: ['JS rendered page'],
    summary: 'Provisional website audit',
    websiteQualityStatus: 'provisional',
    websiteExistenceStatus: 'js_rendered_uncertain',
    socialAudit: {
      identityStatus: 'uncertain',
      identityConfidence: 30,
      commercialSignals: [],
      evidence: [],
    },
  };

  const scoring: ScoringOutput = {
    score: 68,
    priority: 'P2',
    evidenceConfidence: 55, // Low evidence confidence
    reasoning: 'Scored high based on provisional indications',
    websiteOpportunityScore: 20,
    commercialValueScore: 16,
    abilityToPayScore: 10,
    buyingIntentTimingScore: 12,
    directReachabilityScore: 6,
    decisionMakerAccessScore: 4,
    serviceFitScore: 5,
    needScore: 20,
    viabilityScore: 15,
    reachabilityScore: 9,
    fitScore: 8,
    timingScore: 12,
  };

  await (async () => {
    const arbiterRes = await runArbiterAgent(lead, provisionalEnrichment, scoring);

    test('Arbiter emits manual_review_recommended flag when multiple ceilings trigger or evidence confidence is low', () => {
      assert.ok(arbiterRes.flags.includes('manual_review_recommended'), 'Expected manual_review_recommended flag');
      assert.ok(arbiterRes.reasoning.includes('[Manual Review Recommended]'));
    });

    test('Arbiter includes specific ceiling descriptions in flags', () => {
      assert.ok(arbiterRes.flags.some((f) => f.includes('Provisional website quality ceiling')));
    });
  })();

  console.log('\n========================================================================');
  console.log(` ARBITER HIGH-LEVERAGE TEST RESULTS: ${passed} Passed, ${failed} Failed`);
  console.log('========================================================================\n');

  if (failed > 0) {
    process.exit(1);
  }
}

runArbiterHighLeverageTestSuite().catch((err) => {
  console.error('Test runner failed:', err);
  process.exit(1);
});
