import assert from 'node:assert/strict';
import { db } from '../server/db/database';
import { queueReviewRequest } from '../server/services/reviews/reviewRequestEngine';
import { handleInboundCampaignMessage } from '../server/services/campaigns/reactivationCampaigner';
import { checkSuppression } from '../server/services/outreach/suppressionAndOutcomeStore';

export async function testReviewsAndCampaigns() {
  console.log('Testing Reviews Engine & Reactivation Campaigns...');

  // Create test client
  const client = await db.createClient({
    businessName: 'Royal Auto Spa',
    city: 'Karachi',
    category: 'Auto Detailing',
    channelPlatform: 'meta_whatsapp',
    googleReviewUrl: 'https://g.page/r/royalautospa/review',
    notificationEmail: 'owner@royalautospa.com',
  });

  // 1. Test Anti-Gated Review Request Queueing
  const req = await queueReviewRequest({
    clientId: client.id,
    bookingId: 'bkg_test_completed_1',
    customerName: 'Hamza Khan',
    customerPhone: '+923009988776',
    hoursAfterBooking: 3,
  });

  assert.ok(req, 'Review request must be queued');
  assert.equal(req.status, 'queued');
  assert.ok(req.publicReviewUrl.includes('google.com'), 'Must include public Google review URL');
  assert.ok(req.privateFeedbackUrl.includes(client.id), 'Must include private feedback URL (Anti-gating requirement)');

  // Test duplicate prevention
  const duplicateReq = await queueReviewRequest({
    clientId: client.id,
    bookingId: 'bkg_test_completed_1',
    customerName: 'Hamza Khan',
    customerPhone: '+923009988776',
  });
  assert.equal(duplicateReq, null, 'Cannot double-queue review request for same booking');

  // 2. Test Bilingual Opt-Out Invariant across Reactivation Campaigns
  const optOutKeywords = ['STOP', 'unsubscribe', 'band karo', 'Mat Bhejo', 'rok do', 'no more'];
  for (const kw of optOutKeywords) {
    const testPhone = `+92333000${Math.floor(1000 + Math.random() * 9000)}`;
    const res = await handleInboundCampaignMessage({
      phone: testPhone,
      messageText: kw,
      clientId: client.id,
    });

    assert.equal(res.optedOut, true, `Keyword "${kw}" must trigger opt-out`);
    assert.ok(res.replyMessage, 'Must generate polite acknowledgement message');

    const suppression = await checkSuppression({ phone: testPhone, leadId: 'lead_any' });
    assert.equal(suppression.isSuppressed, true, `Phone ${testPhone} must be globally suppressed after "${kw}"`);
    assert.equal(suppression.doNotContact, true);
  }

  // Non-opt-out text should not opt out
  const normalRes = await handleInboundCampaignMessage({
    phone: '+923339991122',
    messageText: 'What are your rates for ceramic coating?',
    clientId: client.id,
  });
  assert.equal(normalRes.optedOut, false, 'Inquiry text must not trigger opt-out');

  console.log('✅ Reviews Engine & Reactivation Campaigns tests passed successfully.');
}
