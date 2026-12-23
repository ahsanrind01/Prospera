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
import { testSpecCompliance } from './specCompliance.test';
import { testMetaAdsBudgetSystem } from './metaAdsBudgetSystem.test';
import { testComprehensiveSpecPhases } from './comprehensiveSpecPhases.test';
import { testInquiryPathAudit } from './inquiryPathAudit.test';
import { testMissedInquiryEvidence } from './missedInquiryEvidence.test';
import { testStructuralInquiryLoss } from './structuralInquiryLoss.test';
import { testPainDetectionUpgrades } from './painDetectionUpgrades.test';
import { testServiceStatus } from './serviceStatus.test';
import { testProviderCalls } from './providerCalls.test';
import { testSearchChain } from './searchChain.test';
import { testModelQuota } from './modelQuota.test';
import { testReviewComplaints } from './reviewComplaints.test';
import { testSiteFacts } from './siteFacts.test';
import { testWebsiteReading } from './websiteReading.test';
import { testTrades } from './trades.test';
import { testContactResearch } from './contactResearch.test';
import { testDatabaseSchema } from './databaseSchema.test';
import { db } from '../server/db/database';

async function runAllTests() {
  console.log('================================================================');
  console.log(' PROSPERA ENGINE & OPERATOR SUITE VALIDATION');
  console.log('================================================================\n');

  await db.init();

  const startMs = Date.now();
  let passed = 0;
  let failed = 0;

  const testSuites = [
    { name: 'AI Model Quota & Fallback Chain', fn: testModelQuota },
    { name: 'Best-First Web Search', fn: testSearchChain },
    { name: 'Paid Provider Requests', fn: testProviderCalls },
    { name: 'Service Status & Measured Facts', fn: testServiceStatus },
    { name: 'Real Complaints In Reviews', fn: testReviewComplaints },
    { name: 'Facts Read From Website Text', fn: testSiteFacts },
    { name: 'Website Reading, Emails And Phones', fn: testWebsiteReading },
    { name: 'Trades And Job Values', fn: testTrades },
    { name: 'One Checked Address Per Lead', fn: testContactResearch },
    { name: 'SecretBox AES-256-GCM', fn: testSecretBox },
    { name: 'Meta 24-Hour Service Window Policy', fn: testServiceWindow },
    { name: 'Anti-Hallucination Grounding Validator', fn: testAntiHallucination },
    { name: 'Strict Multi-Tenant Data Isolation', fn: testTenantIsolation },
    { name: 'Booking Engine Holds & Sweeper', fn: testBookingEngine },
    { name: 'Webhook HMAC SHA-256 Signature Verification', fn: testWebhookSignature },
    { name: 'Proof Fact Validator & Trial Demo Agent Builder', fn: testProofAndDemo },
    { name: 'Reviews Engine & Reactivation Campaigns (Bilingual Opt-Out)', fn: testReviewsAndCampaigns },
    { name: 'Calibration Loop, Wilson CI & Operator Approval Gate', fn: testCalibration },
    { name: 'Database tables match the code, and a lead survives a save', fn: testDatabaseSchema },
    { name: 'Locked System Specification Compliance', fn: testSpecCompliance },
    { name: 'Budget-Safe Apify Meta Ads Acquisition System', fn: testMetaAdsBudgetSystem },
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
