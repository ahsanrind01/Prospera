import dotenv from 'dotenv';
import { runScoringAgent, calculateEvidenceConfidence, calculateSalesPriority, computeEvidenceTier } from '../agents/scoring';
import { adjustEvidenceConfidenceAfterArbitration } from '../orchestrator/runOrchestrator';
import { runArbiterAgent } from '../agents/arbiter';
import { RawLeadData, EnrichmentOutput, ScoringOutput } from '../src/types';
import { getIndustryProfile } from '../lib/leadEngine/industryProfiles';

dotenv.config();

interface TestCase {
  id: string;
  name: string;
  lead: RawLeadData;
  enrichment: EnrichmentOutput;
  assertions: (scoring: ScoringOutput) => { pass: boolean; reason?: string };
}

const testCases: TestCase[] = [
  // 1. Strong high-ticket prospect
  {
    id: 'case_1_high_ticket_dentist',
    name: 'High-Ticket Cosmetic Dental Clinic (300+ reviews, no website, WhatsApp)',
    lead: {
      placeId: 'test_dent_01',
      name: 'Apex Aesthetic Dental Surgery',
      address: 'DHA Phase 5, Lahore, Pakistan',
      phone: '+92 300 5550111',
      website: null,
      rating: 4.9,
      userRatingsTotal: 320,
      category: 'Cosmetic Dentistry',
      city: 'Lahore',
    },
    enrichment: {
      hasWebsite: false,
      websiteQuality: 'none',
      sslStatus: 'none',
      mobileOptimizedHint: false,
      hasBookingOrPayment: false,
      detectedSocials: ['Instagram', 'WhatsApp'],
      signals: [
        'No official website domain despite 320 glowing patient reviews (4.9★)',
        'Active WhatsApp business contact taking patient inquiries manually',
        'High average customer transaction value ($500-$3,000 for veneers and implants)',
      ],
      summary: 'Apex Aesthetic Dental is a premier clinic with 320 reviews but no website. Lead with: automated WhatsApp appointment intake and search visibility.',
      commercialGaps: ['High ticket implant searchers cannot book consultations directly online'],
    },
    assertions: (s) => {
      if (s.score < 75) return { pass: false, reason: `Expected score >= 75, got ${s.score}` };
      if (s.priority !== 'P1') return { pass: false, reason: `Expected priority 'P1', got '${s.priority}'` };
      if (s.evidenceConfidence < 60) return { pass: false, reason: `Expected evidence confidence >= 60, got ${s.evidenceConfidence}` };
      if (s.websiteOpportunityScore < 18) return { pass: false, reason: `Expected web opp >= 18, got ${s.websiteOpportunityScore}` };
      return { pass: true };
    },
  },

  // 2. Outdated website with emergency call loss
  {
    id: 'case_2_outdated_hvac',
    name: 'Outdated Website Business (Emergency HVAC, Stale 2016 HTTP Site)',
    lead: {
      placeId: 'test_hvac_02',
      name: 'Lone Star Climate Pros',
      address: 'Austin, TX',
      phone: '+1 512-555-0222',
      website: 'http://lonestarclimatepros-old.com',
      rating: 4.7,
      userRatingsTotal: 120,
      category: 'HVAC Repair',
      city: 'Austin',
    },
    enrichment: {
      hasWebsite: true,
      websiteQuality: 'poor',
      sslStatus: 'http_only',
      mobileOptimizedHint: false,
      staleYearDetected: 2016,
      hasBookingOrPayment: false,
      detectedSocials: ['Facebook'],
      detectedEmail: 'service@lonestarclimatepros-old.com',
      signals: [
        'Insecure HTTP only connection shows browser warning',
        'Missing viewport tag makes site broken on mobile phones',
        'Stale copyright from 2016',
      ],
      summary: 'Lone Star Climate Pros has a broken 2016 site losing mobile emergency calls. Lead with: browser security warning and dispatch intake.',
      commercialGaps: ['Losing emergency HVAC calls on mobile devices'],
    },
    assertions: (s) => {
      if (s.score < 70) return { pass: false, reason: `Expected score >= 70, got ${s.score}` };
      if (!['P1', 'P2'].includes(s.priority)) return { pass: false, reason: `Expected P1 or P2, got ${s.priority}` };
      if (s.websiteOpportunityScore < 14) return { pass: false, reason: `Expected web opp >= 14, got ${s.websiteOpportunityScore}` };
      return { pass: true };
    },
  },

  // 3. Government organization (Hard Disqualification)
  {
    id: 'case_3_government_court',
    name: 'Government Municipal District Court',
    lead: {
      placeId: 'test_gov_03',
      name: 'Travis County District Court & Municipal Services',
      address: 'Austin, TX',
      phone: '+1 512-555-0333',
      website: 'https://traviscountycourts.gov',
      category: 'Government Office',
      city: 'Austin',
    },
    enrichment: {
      hasWebsite: true,
      websiteQuality: 'decent',
      sslStatus: 'https',
      mobileOptimizedHint: true,
      hasBookingOrPayment: true,
      signals: ['Official government entity subject to public procurement rules'],
      summary: 'Travis County Court is a government entity. Non-target prospect.',
    },
    assertions: (s) => {
      if (s.score > 25) return { pass: false, reason: `Expected government score <= 25, got ${s.score}` };
      if (s.priority !== 'REJECT') return { pass: false, reason: `Expected priority 'REJECT', got '${s.priority}'` };
      return { pass: true };
    },
  },

  // 4. Modern excellent website
  {
    id: 'case_4_modern_ecommerce',
    name: 'Modern Excellent Website (Luxury Shopify Brand)',
    lead: {
      placeId: 'test_shop_04',
      name: 'Luxe Leather Goods Austin',
      address: 'South Congress, Austin, TX',
      phone: '+1 512-555-0444',
      website: 'https://luxeleatheraustin.com',
      rating: 4.8,
      userRatingsTotal: 85,
      category: 'Boutique Retail',
      city: 'Austin',
    },
    enrichment: {
      hasWebsite: true,
      websiteQuality: 'good',
      sslStatus: 'https',
      mobileOptimizedHint: true,
      hasBookingOrPayment: true,
      detectedSocials: ['Instagram', 'TikTok'],
      detectedEmail: 'concierge@luxeleatheraustin.com',
      signals: [
        'Modern responsive Shopify store with Apple Pay and 2026 copyright',
        'Active SSL certificate and fast page load',
      ],
      summary: 'Luxe Leather Goods has a modern e-commerce site. Lead with: minimal need for web rebuild.',
    },
    assertions: (s) => {
      if (s.score > 40) return { pass: false, reason: `Expected score <= 40 for already modern site, got ${s.score}` };
      if (s.websiteOpportunityScore > 8) return { pass: false, reason: `Expected website opp <= 8, got ${s.websiteOpportunityScore}` };
      return { pass: true };
    },
  },

  // 5. Unverified / Dormant Lead
  {
    id: 'case_5_dormant_lead',
    name: 'Dormant Unverified Trading Stub',
    lead: {
      placeId: 'test_dormant_05',
      name: 'Quick Star General Trading',
      address: 'Springfield, IL',
      phone: '000-000-0000',
      website: null,
      category: 'Trading',
      city: 'Springfield',
    },
    enrichment: {
      hasWebsite: false,
      websiteQuality: 'none',
      signals: ['Invalid phone number', 'Zero directory reviews or trading signals'],
      summary: 'Dormant unverified placeholder.',
    },
    assertions: (s) => {
      if (s.evidenceConfidence > 45) return { pass: false, reason: `Expected confidence <= 45 for unverified lead, got ${s.evidenceConfidence}` };
      if (s.priority === 'P1') return { pass: false, reason: 'Dormant lead must not be P1' };
      return { pass: true };
    },
  },
];

async function runScoringOpportunityTestSuite() {
  console.log(`\n========================================================================`);
  console.log(` 100-POINT SALES OPPORTUNITY MODEL — UNIT & ARBITER TEST SUITE`);
  console.log(` Running ${testCases.length} targeted test scenarios...`);
  console.log(`========================================================================\n`);

  // Deterministic regression checks for the priority/evidence contracts.
  if (calculateSalesPriority(65, 49) !== 'P3') throw new Error('Low-confidence score must not enter P2');
  if (calculateSalesPriority(65, 50) !== 'P2') throw new Error('Confidence threshold should permit an evidenced P2');
  const noEvidenceLead: RawLeadData = { placeId: 'no-evidence', name: 'Unknown', address: '', phone: '', website: null };
  const noEvidence = calculateEvidenceConfidence(noEvidenceLead, { hasWebsite: false, websiteQuality: 'none', signals: [], summary: 'Unknown' });
  if (noEvidence !== 0) throw new Error(`No-evidence confidence must be 0, got ${noEvidence}`);
  if (getIndustryProfile('medical spa')?.displayName !== 'Healthcare & Clinics') throw new Error('Specific medical spa profile was not selected');
  if (computeEvidenceTier(0) !== 'unknown' || computeEvidenceTier(45) !== 'thin' || computeEvidenceTier(60) !== 'supported' || computeEvidenceTier(80) !== 'verified') throw new Error('Evidence-tier thresholds are incorrect');
  if (adjustEvidenceConfidenceAfterArbitration(80, { agrees: false, arithmeticMismatch: true, flags: ['Arithmetic correction'], reasoning: 'Score arithmetic differed.' }) !== 80) throw new Error('Arithmetic correction must not lower evidence confidence');
  if (adjustEvidenceConfidenceAfterArbitration(80, { agrees: false, arithmeticMismatch: false, flags: ['Unsupported ability-to-pay evidence'], reasoning: 'The score relied on unverified evidence.' }) !== 40) throw new Error('Evidence-related arbitration must cap confidence');

  let passed = 0;
  let failed = 0;

  for (let i = 0; i < testCases.length; i++) {
    const tc = testCases[i];
    process.stdout.write(`[Test ${i + 1}/${testCases.length}] ${tc.name}... `);

    try {
      const scoring = await runScoringAgent(tc.lead, tc.enrichment);
      const arbiter = await runArbiterAgent(tc.lead, tc.enrichment, scoring);

      const assertion = tc.assertions(scoring);

      if (assertion.pass) {
        console.log(`PASSED ✅`);
        console.log(`    Total Score: ${scoring.score}/100 | Priority: [${scoring.priority}] | Confidence: ${scoring.evidenceConfidence}%`);
        console.log(`    Breakdown: Opp: ${scoring.websiteOpportunityScore}/25, Comm: ${scoring.commercialValueScore}/20, Pay: ${scoring.abilityToPayScore}/15, Timing: ${scoring.buyingIntentTimingScore}/15, Reach: ${scoring.directReachabilityScore}/10, DM: ${scoring.decisionMakerAccessScore}/10, Fit: ${scoring.serviceFitScore}/5`);
        console.log(`    Arbiter Verdict: ${arbiter.agrees ? 'Agreed' : `Adjusted to ${arbiter.adjustedScore}`} (${arbiter.reasoning})`);
        passed++;
      } else {
        console.log(`FAILED ❌: ${assertion.reason}`);
        failed++;
      }

      await new Promise((r) => setTimeout(r, 600));
    } catch (err: any) {
      console.log(`ERROR ❌ (${err.message})`);
      failed++;
    }
  }

  console.log(`\n========================================================================`);
  console.log(` TEST RESULTS SUMMARY: ${passed}/${testCases.length} Passed (${failed} Failed)`);
  console.log(`========================================================================\n`);

  if (failed > 0) {
    process.exit(1);
  }
}

runScoringOpportunityTestSuite().catch((err) => {
  console.error('Fatal test runner error:', err);
  process.exit(1);
});
