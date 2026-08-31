import assert from 'node:assert/strict';
import { checkSendPermitted, calculateServiceWindowExpiry, isInsideServiceWindow } from '../server/services/outreach/channels/serviceWindow';
import { MessageRecord } from '../src/types';

export async function testServiceWindow() {
  console.log('Testing Meta 24-hour service window enforcement...');

  const now = new Date();
  const recentInbound = new Date(now.getTime() - 2 * 60 * 60 * 1000).toISOString(); // 2 hours ago
  const oldInbound = new Date(now.getTime() - 26 * 60 * 60 * 1000).toISOString();    // 26 hours ago

  const mockTextMessage = {
    contentType: 'text',
    body: 'Hello!',
  } as MessageRecord;

  const mockTemplateMessage = {
    contentType: 'template',
    body: 'Your appointment is confirmed',
  } as MessageRecord;

  // 1. Within 24h window - all platforms allow free-form text
  assert.equal(isInsideServiceWindow(recentInbound, now), true);
  assert.equal(checkSendPermitted('whatsapp', recentInbound, mockTextMessage, now).permitted, true);
  assert.equal(checkSendPermitted('instagram', recentInbound, mockTextMessage, now).permitted, true);
  assert.equal(checkSendPermitted('facebook', recentInbound, mockTextMessage, now).permitted, true);

  // 2. Outside 24h window - WhatsApp allows template only
  assert.equal(isInsideServiceWindow(oldInbound, now), false);
  const waTemplateCheck = checkSendPermitted('whatsapp', oldInbound, mockTemplateMessage, now);
  assert.equal(waTemplateCheck.permitted, true, 'WhatsApp must permit pre-approved template outside 24h');

  const waTextCheck = checkSendPermitted('whatsapp', oldInbound, mockTextMessage, now);
  assert.equal(waTextCheck.permitted, false, 'WhatsApp must reject free-form text outside 24h');
  assert.equal(waTextCheck.reason, 'outside_24h_window_requires_template');

  // 3. Outside 24h window - Instagram & Facebook Messenger block completely
  const igTextCheck = checkSendPermitted('instagram', oldInbound, mockTextMessage, now);
  assert.equal(igTextCheck.permitted, false, 'Instagram must block outbound message outside 24h');

  const fbTextCheck = checkSendPermitted('facebook', oldInbound, mockTextMessage, now);
  assert.equal(fbTextCheck.permitted, false, 'Facebook Messenger must block outbound message outside 24h');

  // 4. Expiry calculation
  const expiry = calculateServiceWindowExpiry(now.toISOString());
  assert(expiry !== null);
  const expiryDate = new Date(expiry!);
  const diffHours = (expiryDate.getTime() - now.getTime()) / (1000 * 60 * 60);
  assert(Math.abs(diffHours - 24) < 0.01, 'Expiry must be exactly 24 hours from inbound');

  console.log(' Service window policy tests passed.');
}

if (import.meta.url === `file://${process.argv[1]}`) {
  testServiceWindow().catch((err) => {
    console.error('Service window test failed:', err);
    process.exit(1);
  });
}
