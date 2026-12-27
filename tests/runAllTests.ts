// Ensure required test environment variables
process.env.CHANNEL_CRED_KEY =
  process.env.CHANNEL_CRED_KEY || '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
process.env.NODE_ENV = 'test';
process.env.USE_MEMORY_DB = 'true';

import { testSecretBox } from './secretBox.test';
import { testServiceWindow } from './serviceWindow.test';
import { testAntiHallucination } from './antiHallucination.test';
import { testTenantIsolation } from './tenantIsolation.test';
import { testBookingEngine } from './bookingEngine.test';
import { testWebhookSignature } from './webhookSignature.test';
import { testProofAndDemo } from './proofAndDemo.test';
import { testReviewsAndCampaigns } from './reviewsAndCampaigns.test';
import { testCalibration } from './calibration.test';
import { testApifyBudget } from './apifyBudget.test';
import { testComprehensiveSpecPhases } from './comprehensiveSpecPhases.test';
import { testInquiryPathAudit } from './inquiryPathAudit.test';
import { testMissedInquiryEvidence } from './missedInquiryEvidence.test';
import { testStructuralInquiryLoss } from './structuralInquiryLoss.test';
import { testPainDetectionUpgrades } from './painDetectionUpgrades.test';
import { testServiceStatus } from './serviceStatus.test';
import { testProviderCalls } from './providerCalls.test';
import { testWebSearch } from './webSearch.test';
import { testPlaceSearch } from './placeSearch.test';
import { testFoundBusinesses } from './foundBusinesses.test';
import { testGoogleAds } from './googleAds.test';
import { testGoogleReviews } from './googleReviews.test';
import { testModelQuota } from './modelQuota.test';
import { testReviewComplaints } from './reviewComplaints.test';
import { testSiteFacts } from './siteFacts.test';
import { testWebsiteReading } from './websiteReading.test';
import { testTrades } from './trades.test';
import { testContactResearch } from './contactResearch.test';
import { testDatabaseSchema } from './databaseSchema.test';
import { testProsperaFixes } from './prosperaFixes.test';
import { testLeadFacts } from './leadFacts.test';
import { testBoardFilters } from './boardFilters.test';
import { testServiceMatch } from './serviceMatch.test';
import { testLeadDecision } from './leadDecision.test';
import { testResearch } from './research.test';
import { testOutreachWriter } from './outreachWriter.test';
import { testOutreachRules } from './outreachRules.test';
import { testReplies } from './replies.test';
import { testSendingEmail } from './sendingEmail.test';
import { testSentEmails } from './sentEmails.test';
import { testTestLeads } from './testLeads.test';
import { testCopyToNeon } from './copyToNeon.test';
import { testLeadChecks } from './leadChecks.test';
import { testLeadProcessor } from './leadProcessor.test';
import { testUntrustedPages } from './untrustedPages.test';
import { testRecords } from './records.test';
import { testRequestErrors } from './requestErrors.test';
import { testLeadNews } from './leadNews.test';
import { testLogin } from './login.test';
import { db } from '../server/db/database';

// The .env file holds the real keys. A test must never use up free credits or send anything out.
for (const name of Object.keys(process.env)) if (/_(?:KEY|TOKEN|SID)$/.test(name) && name !== 'CHANNEL_CRED_KEY') delete process.env[name];
const realFetch = globalThis.fetch;
globalThis.fetch = (async (input: any, init?: any) => {
  const { hostname } = new URL(typeof input === 'string' ? input : input.url || String(input));
  if (hostname === 'localhost' || hostname === '127.0.0.1') return realFetch(input, init);
  throw new Error(`Tests do not use the network (${hostname}).`);
}) as typeof fetch;

async function runAllTests() {
  console.log('================================================================');
  console.log(' PROSPERA ENGINE & OPERATOR SUITE VALIDATION');
  console.log('================================================================\n');

  await (db as any).init();

  const startMs = Date.now();
  let passed = 0;
  let failed = 0;

  const testSuites = [
    { name: 'AI Model Quota & Fallback Chain', fn: testModelQuota },
    { name: 'Best-First Web Search', fn: testWebSearch },
    { name: 'Finding Businesses On Google Maps', fn: testPlaceSearch },
    { name: 'Keeping Every Found Business', fn: testFoundBusinesses },
    { name: 'Who Pays Google To Be Found', fn: testGoogleAds },
    { name: 'Google Reviews From Two Sources', fn: testGoogleReviews },
    { name: 'Provider Requests', fn: testProviderCalls },
    { name: 'Apify Budget Per Account And Purpose', fn: testApifyBudget },
    { name: 'Service Status & Measured Facts', fn: testServiceStatus },
    { name: 'Real Complaints In Reviews', fn: testReviewComplaints },
    { name: 'Facts Read From Website Text', fn: testSiteFacts },
    { name: 'Website Reading, Emails And Phones', fn: testWebsiteReading },
    { name: 'Trades And Job Values', fn: testTrades },
    { name: 'One Checked Address Per Lead', fn: testContactResearch },
    { name: 'Deciding A Lead From Facts', fn: testLeadDecision },
    { name: 'Every Clue Leads To The Right Service', fn: testServiceMatch },
    { name: 'Facts, Company Register And One Search Per Lead', fn: testResearch },
    { name: 'Writing The Emails', fn: testOutreachWriter },
    { name: 'Rules For Contacting', fn: testOutreachRules },
    { name: 'What Happens When Somebody Answers', fn: testReplies },
    { name: 'Sending The Approved Emails', fn: testSendingEmail },
    { name: 'What Became Of The Sent Emails', fn: testSentEmails },
    { name: 'Finding The Old Test Leads', fn: testTestLeads },
    { name: 'The Addresses For The Move To Neon', fn: testCopyToNeon },
    { name: 'Reviews, Changes And The Next Check', fn: testLeadChecks },
    { name: 'One Lead From Start To End', fn: testLeadProcessor },
    { name: 'Pages That Block Us Or Give Orders To The AI', fn: testUntrustedPages },
    { name: 'Statuses, Reports And Words On The Screens', fn: testRecords },
    { name: 'What The Lead Window Says About Facts', fn: testLeadFacts },
    { name: 'Columns And Filters Of The Board', fn: testBoardFilters },
    { name: 'A Failed Request Does Not Stop The App', fn: testRequestErrors },
    { name: 'Only What Is New Goes to the Screens', fn: testLeadNews },
    { name: 'Nobody Opens The App Without The Password', fn: testLogin },
    { name: 'Older Faults Stay Fixed', fn: testProsperaFixes },
    { name: 'SecretBox AES-256-GCM', fn: testSecretBox },
    { name: 'Meta 24-Hour Service Window Policy', fn: testServiceWindow },
    { name: 'Anti-Hallucination Grounding Validator', fn: testAntiHallucination },
    { name: 'Strict Multi-Tenant Data Isolation', fn: testTenantIsolation },
    { name: 'Booking Engine Holds & Sweeper', fn: testBookingEngine },
    { name: 'Webhook HMAC SHA-256 Signature Verification', fn: testWebhookSignature },
    { name: 'Proof Page & Trial Demo Agent', fn: testProofAndDemo },
    { name: 'Reviews Engine & Reactivation Campaigns (Bilingual Opt-Out)', fn: testReviewsAndCampaigns },
    { name: 'Calibration Loop, Wilson CI & Operator Approval Gate', fn: testCalibration },
    { name: 'Database tables match the code, and a lead survives a save', fn: testDatabaseSchema },
    { name: 'Comprehensive System & Technical Spec Implementation (Phases 1-11)', fn: testComprehensiveSpecPhases },
    { name: 'Functional Inquiry Path Audit', fn: testInquiryPathAudit },
    { name: 'Missed-Inquiry Evidence Gates', fn: testMissedInquiryEvidence },
    { name: 'Structural Inquiry-Loss Pain Signals', fn: testStructuralInquiryLoss },
    { name: 'Pain Detection Upgrades (clusters, recency, capture-proxy, gate override)', fn: testPainDetectionUpgrades },
  ];

  for (const suite of testSuites) {
    try {
      console.log(`\n--- Running [${suite.name}] ---`);
      await suite.fn();
      passed++;
    } catch (err: any) {
      console.error(`❌ Suite [${suite.name}] FAILED:`, err?.message || err);
      failed++;
    }
  }

  const durationMs = Date.now() - startMs;
  console.log('\n================================================================');
  console.log(`TEST SUMMARY: ${passed} passed, ${failed} failed (${durationMs}ms)`);
  console.log('================================================================');

  if (failed > 0) {
    process.exit(1);
  }
}

runAllTests().catch((err) => {
  console.error('Fatal error running test suite:', err);
  process.exit(1);
});
