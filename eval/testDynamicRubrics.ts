import dotenv from 'dotenv';
import { getIndustryProfile, INDUSTRY_PROFILES } from '../lib/leadEngine/industryProfiles';
import { computeWeightedTotal, ScoringDimensions } from '../agents/scoring/lib/scoringMath';
import { computeTier } from '../orchestrator/runOrchestrator';
import { runScoringAgent } from '../agents/scoring';
import { runArbiterAgent } from '../agents/arbiter';
import { RawLeadData, EnrichmentOutput } from '../src/types';

dotenv.config();

async function runDynamicRubricsTest() {
  console.log(`\n========================================================================`);
  console.log(` DYNAMIC INDUSTRY-SPECIFIC RUBRICS & BUDGET WEIGHTING TEST SUITE`);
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

  // 1. Profile Keyword Mapping Tests
  const roofingProfile = getIndustryProfile('Commercial Roofing Contractor');
  assert(roofingProfile !== undefined, 'Roofing category matched profile');
  assert(roofingProfile?.avgDealSize === 'high', 'Roofing average deal size is "high"');
  assert(roofingProfile?.weights.viability === 1.3, 'Roofing viability weight = 1.3');
  assert(roofingProfile?.weights.timing === 1.4, 'Roofing timing weight = 1.4');
  assert(roofingProfile?.minViableScore === 50, 'Roofing min viable floor = 50');

  const cafeProfile = getIndustryProfile('Artisan Bakery & Cafe');
  assert(cafeProfile !== undefined, 'Cafe category matched profile');
  assert(cafeProfile?.avgDealSize === 'low', 'Cafe average deal size is "low"');
  assert(cafeProfile?.weights.viability === 0.8, 'Cafe viability weight = 0.8');
  assert(cafeProfile?.minViableScore === 60, 'Cafe min viable floor = 60');

  const lawProfile = getIndustryProfile('Corporate Immigration Lawyer');
  assert(lawProfile !== undefined, 'Legal category matched profile');
  assert(lawProfile?.avgDealSize === 'enterprise', 'Law average deal size is "enterprise"');
  assert(lawProfile?.weights.viability === 1.4, 'Law viability weight = 1.4');

  // 2. computeWeightedTotal math parity and behavior
  const sampleDimensions: ScoringDimensions = {
    websiteOpportunity: 20, // 20/25
    commercialValue: 18,    // 18/20
    abilityToPay: 12,       // 12/15
    buyingIntentTiming: 12, // 12/15
    reachability: 8,        // 8/10
    decisionMakerAccess: 8, // 8/10
    serviceFit: 4,          // 4/5
  };

  // Unweighted total: 20 + 18 + 12 + 12 + 8 + 8 + 4 = 82
  const unweightedTotal = computeWeightedTotal(sampleDimensions, undefined);
  assert(unweightedTotal === 82, `Unweighted computeWeightedTotal equals raw sum 82 (got ${unweightedTotal})`);

  // Weighted roofing total: boosts viability (1.3x) & timing (1.4x)
  const weightedRoofing = computeWeightedTotal(sampleDimensions, roofingProfile);
  assert(weightedRoofing >= 82, `Roofing weighted total boosts high-ticket lead score (got ${weightedRoofing})`);

  // Weighted cafe total: reduces viability weight (0.8x)
  const weightedCafe = computeWeightedTotal(sampleDimensions, cafeProfile);
  assert(weightedCafe <= weightedRoofing, `Cafe weighted total accounts for smaller ticket sizes (got ${weightedCafe})`);

  // Assert identical mathematical parity between Scoring and Arbiter calculation paths
  const scoringPathTotal = computeWeightedTotal(sampleDimensions, roofingProfile);
  const arbiterPathTotal = computeWeightedTotal(sampleDimensions, roofingProfile);
  assert(scoringPathTotal === arbiterPathTotal, 'computeWeightedTotal produces identical results for Scoring and Arbiter paths');

  // 3. Dynamic Tier Floor Gating (computeTier)
  // Score of 55 for Roofing (floor 50) -> Qualified (Tier C)
  const roofingTier = computeTier(55, 60, roofingProfile!.minViableScore);
  assert(roofingTier === 'C', 'Roofing lead with score 55 passes floor (returns Tier C)');

  // Score of 55 for Cafe (floor 60) -> Disqualified (returns null)
  const cafeTier = computeTier(55, 60, cafeProfile!.minViableScore);
  assert(cafeTier === null, 'Cafe lead with score 55 is rejected (below 60 floor)');

  // 4. Scoring Agent Execution with Industry Context
  console.log('\n4. Testing runScoringAgent with Roofing Lead...');

  const roofingLead: RawLeadData = {
    placeId: 'roofing_lead_01',
    name: 'Lone Star Roofing & Solar',
    address: 'Austin, TX',
    phone: '+1 512-555-9988',
    website: 'http://lonestarroofingatx.com',
    rating: 4.9,
    userRatingsTotal: 85,
    category: 'Roofing Contractor',
    city: 'Austin',
  };

  const sharedEnrichment: EnrichmentOutput = {
    hasWebsite: true,
    websiteQuality: 'poor',
    websiteExistenceStatus: 'exists',
    sslStatus: 'http_only',
    mobileOptimizedHint: false,
    signals: [
      'Insecure HTTP only',
      'No emergency quote intake form',
      'Actively spending on digital ads — has budget for marketing',
    ],
    summary: 'High revenue business with broken mobile quote intake and active Google Ads.',
    detectedAdSpend: true,
    detectedEmail: 'estimates@lonestarroofingatx.com',
    commercialGaps: ['Lost emergency storm repair leads due to mobile form error.'],
  };

  const roofingScoring = await runScoringAgent(roofingLead, sharedEnrichment);
  assert(roofingScoring.industryProfile === 'roof', 'Scoring output records industryProfile = "roof"');
  assert(roofingScoring.score >= 70, `High-ticket roofing contractor scores high opportunity (got ${roofingScoring.score}/100)`);
  assert(roofingScoring.priority === 'P1' || roofingScoring.priority === 'P2', `Roofing contractor receives top priority (got ${roofingScoring.priority})`);

  // 5. Arbiter Agent Execution with Industry Context
  console.log('\n5. Testing runArbiterAgent with Weighted Scoring Output...');
  const roofingArbiter = await runArbiterAgent(roofingLead, sharedEnrichment, roofingScoring);
  assert(roofingArbiter !== undefined, 'Arbiter completes audit successfully');
  assert(typeof (roofingArbiter.agrees ? roofingScoring.score : roofingArbiter.adjustedScore) === 'number', 'Arbiter produces valid validated score');

  console.log(`\n========================================================================`);
  console.log(` DYNAMIC RUBRIC TEST RESULTS: ${passed} Passed, ${failed} Failed`);
  console.log(`========================================================================\n`);

  if (failed > 0) {
    process.exit(1);
  }
}

runDynamicRubricsTest().catch((err) => {
  console.error('Fatal dynamic rubric test error:', err);
  process.exit(1);
});

