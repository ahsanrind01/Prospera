import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { whatsappAdapter } from '../server/services/outreach/channels/whatsappAdapter';

const body = Buffer.from(JSON.stringify({ entry: [] }));
const signature = `sha256=${createHmac('sha256', 'test-secret').update(body).digest('hex')}`;
assert.equal(whatsappAdapter.verifyWebhookSignature(body, signature, 'test-secret'), true);
assert.equal(whatsappAdapter.verifyWebhookSignature(Buffer.from('{}'), signature, 'test-secret'), false);
console.log('testWebhookIdempotency passed');
