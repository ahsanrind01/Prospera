import assert from 'node:assert/strict';
import { assertSendAllowed, computeServiceWindowExpiry } from '../server/services/outreach/channels/serviceWindow';

const conversation: any = { lastInboundAt: new Date(Date.now() - 25 * 60 * 60 * 1000).toISOString() };
assert.equal(assertSendAllowed({ conversation, adapter: { platform: 'whatsapp' }, kind: 'freeform' }).allowed, false);
assert.equal(assertSendAllowed({ conversation, adapter: { platform: 'whatsapp' }, kind: 'template' }).allowed, true);
assert.equal(assertSendAllowed({ conversation, adapter: { platform: 'instagram' }, kind: 'template' }).allowed, false);
assert.equal(new Date(computeServiceWindowExpiry(new Date().toISOString())).getTime() > Date.now(), true);
console.log('testServiceWindow passed');
