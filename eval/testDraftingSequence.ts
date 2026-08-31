import dotenv from 'dotenv';
import { runDraftingAgent } from '../agents/drafting';
import { RawLeadData, EnrichmentOutput, BuyerIntelligenceOutput } from '../src/types';

dotenv.config();

async function runDraftingSequenceTests() {
  console.log(`\n========================================================================`);
  console.log(` DRAFTING AGENT — 4-TOUCH SEQUENCE GENERATION TEST SUITE`);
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

  // 1. Email Sequence Test
  console.log('1. Generating 4-touch Email sequence for Dental Clinic lead...');
  const leadEmail: RawLeadData = {
    placeId: 'place_draft_01',
    name: 'Austin Family Dentistry',
    address: 'Austin, TX',
    phone: '+1 512-555-0144',
    website: 'http://austinfamilydentistry.com',
    rating: 4.8,
    userRatingsTotal: 120,
    category: 'Dentist',
    city: 'Austin',
  };

  const enrichmentEmail: EnrichmentOutput = {
    hasWebsite: true,
    websiteQuality: 'poor',
    sslStatus: 'http_only',
    mobileOptimizedHint: false,
    signals: [
      'Insecure HTTP connection without active SSL certificate',
      'Broken mobile viewport causing text overlap on phones',
      'No online appointment booking form',
    ],
    summary: 'Established dental clinic with insecure HTTP and broken mobile booking.',
    detectedEmail: 'info@austinfamilydentistry.com',
    commercialGaps: ['Patients on mobile devices abandon scheduling due to lack of direct online booking.'],
  };

  const buyerIntelEmail: BuyerIntelligenceOutput = {
    likelyDecisionMakerRole: 'Lead Dentist / Practice Owner',
    decisionMakerConfidence: 85,
    decisionMakerEvidence: ['Single-location dental clinics are managed by owner-dentist'],
    likelyContactChannels: ['email', 'phone'],
    contactChannelConfidence: 85,
    businessMaturity: 'established',
    buyingTriggers: ['insecure_http_warning', 'lost_mobile_bookings'],
    commercialProblems: ['New patient loss to modern clinics with online booking'],
    likelyServiceType: 'redesign_and_booking_funnel',
    websiteOpportunity: 'high',
    estimatedProjectComplexity: 'standard',
    estimatedCommercialPotential: 'high',
    urgency: 'high',
    strongestSalesAngle: 'Secure the site with HTTPS and install an instant mobile booking widget to recapture lost patient flow.',
    recommendedNextAction: 'draft_custom_pitch',
    likelyObjections: ['We get plenty of phone calls already.'],
    objectionResponses: ['50%+ of dental appointments are booked after clinic hours when phones are unanswered.'],
    reasoning: 'Prime candidate for conversion redesign.',
    evidence: [],
  };

  const emailDraft = await runDraftingAgent(
    leadEmail,
    enrichmentEmail,
    88,
    'High opportunity with broken mobile booking and active ad spend.',
    undefined,
    'email',
    buyerIntelEmail
  );

  assert(emailDraft.channel === 'email', 'Draft channel is email');
  assert(emailDraft.sequence !== undefined, 'Draft includes sequence object');
  assert(emailDraft.sequence.touch1 !== undefined, 'Sequence includes touch1');
  assert(emailDraft.sequence.touch2 !== undefined, 'Sequence includes touch2');
  assert(emailDraft.sequence.touch3 !== undefined, 'Sequence includes touch3');
  assert(emailDraft.sequence.touch4 !== undefined, 'Sequence includes touch4');

  // Verify delay days
  assert(emailDraft.sequence.touch1.delayDays === 0, 'Touch 1 delayDays = 0');
  assert(emailDraft.sequence.touch2.delayDays >= 1, 'Touch 2 delayDays >= 1');
  assert(emailDraft.sequence.touch3.delayDays >= 1, 'Touch 3 delayDays >= 1');
  assert(emailDraft.sequence.touch4.delayDays >= 1, 'Touch 4 delayDays >= 1');

  // Verify word counts
  const countWords = (s: string) => s.trim().split(/\s+/).filter(Boolean).length;
  const w1 = countWords(emailDraft.sequence.touch1.message);
  const w2 = countWords(emailDraft.sequence.touch2.message);
  const w3 = countWords(emailDraft.sequence.touch3.message);
  const w4 = countWords(emailDraft.sequence.touch4.message);

  assert(w1 < 100, `Touch 1 obeys email limit (${w1} words)`);
  assert(w2 < 100, `Touch 2 obeys email limit (${w2} words)`);
  assert(w3 < 100, `Touch 3 obeys email limit (${w3} words)`);
  assert(w4 < 100, `Touch 4 obeys email limit (${w4} words)`);

  assert(
    emailDraft.sequence.touch1.message.toLowerCase().includes('booking') ||
      emailDraft.sequence.touch1.message.toLowerCase().includes('mobile') ||
      emailDraft.sequence.touch1.message.toLowerCase().includes('http'),
    'Touch 1 contains a verified specific finding'
  );
  assert(
    emailDraft.sequence.touch1.subject !== null &&
      emailDraft.sequence.touch1.subject.trim().split(/\s+/).length < 7,
    'Email subject is under 7 words'
  );
  assert(
    emailDraft.sequence.touch1.message !== emailDraft.sequence.touch2.message,
    'Touch 2 is not an exact duplicate of Touch 1'
  );

  // Verify non-generic follow-up
  const lowerT2 = emailDraft.sequence.touch2.message.toLowerCase();
  assert(!lowerT2.includes('just checking in') && !lowerT2.includes('just following up'), 'Touch 2 avoids generic "just checking in" opener');

  // Verify permission/breakup close in Touch 4, matching the drafting prompt.
  const lowerT4 = emailDraft.sequence.touch4.message.toLowerCase();
  assert(
    lowerT4.includes('timing') || lowerT4.includes('check back') || lowerT4.includes('mind if') || lowerT4.includes('months') || lowerT4.includes('close'),
    'Touch 4 includes permission-based breakup / soft close'
  );

  console.log(`\n========================================================================`);
  console.log(` DRAFTING TEST RESULTS: ${passed} Passed, ${failed} Failed`);
  console.log(`========================================================================\n`);

  if (failed > 0) {
    process.exit(1);
  }
}

runDraftingSequenceTests().catch((err) => {
  console.error('Fatal drafting sequence test error:', err);
  process.exit(1);
});
