import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { whatsappAdapter } from '../server/services/outreach/channels/whatsappAdapter';
import { instagramAdapter } from '../server/services/outreach/channels/instagramAdapter';
import { messengerAdapter } from '../server/services/outreach/channels/messengerAdapter';

export async function testWebhookSignature() {
  console.log('Testing Meta HMAC SHA-256 Webhook Signature Verification...');

  const appSecret = 'my_super_secret_meta_app_secret_12345';
  const rawBody = Buffer.from(JSON.stringify({
    object: 'whatsapp_business_account',
    entry: [
      {
        id: '123456789',
        changes: [
          {
            value: {
              messaging_product: 'whatsapp',
              metadata: { display_phone_number: '123', phone_number_id: '456' },
              messages: [{ id: 'wamid.HBg...', from: '923001234567', text: { body: 'Hello' } }],
            },
            field: 'messages',
          },
        ],
      },
    ],
  }));

  // Calculate valid signature
  const validHash = createHmac('sha256', appSecret).update(rawBody).digest('hex');
  const validHeader = `sha256=${validHash}`;

  // 1. WhatsApp adapter verifies valid signature
  assert.equal(whatsappAdapter.verifyWebhookSignature(rawBody, validHeader, appSecret), true);

  // 2. Instagram adapter verifies valid signature
  assert.equal(instagramAdapter.verifyWebhookSignature(rawBody, validHeader, appSecret), true);

  // 3. Messenger adapter verifies valid signature
  assert.equal(messengerAdapter.verifyWebhookSignature(rawBody, validHeader, appSecret), true);

  // 4. Invalid / Tampered signature rejection
  const invalidHeader = `sha256=0000000000000000000000000000000000000000000000000000000000000000`;
  assert.equal(whatsappAdapter.verifyWebhookSignature(rawBody, invalidHeader, appSecret), false);
  assert.equal(instagramAdapter.verifyWebhookSignature(rawBody, invalidHeader, appSecret), false);
  assert.equal(messengerAdapter.verifyWebhookSignature(rawBody, invalidHeader, appSecret), false);

  // 5. Corrupted signature string
  const corruptedHeader = 'not_a_valid_signature';
  assert.equal(whatsappAdapter.verifyWebhookSignature(rawBody, corruptedHeader, appSecret), false);

  // 6. Wrong secret rejection
  const wrongSecret = 'wrong_secret_key';
  assert.equal(whatsappAdapter.verifyWebhookSignature(rawBody, validHeader, wrongSecret), false);

  console.log(' Webhook HMAC SHA-256 signature verification tests passed.');
}

if (import.meta.url === `file://${process.argv[1]}`) {
  testWebhookSignature().catch((err) => {
    console.error('Webhook signature test failed:', err);
    process.exit(1);
  });
}
