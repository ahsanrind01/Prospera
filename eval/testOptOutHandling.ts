import assert from 'node:assert/strict';
import { clearSuppressionStoreForTesting, checkSuppression } from '../server/services/outreach/suppressionAndOutcomeStore';
import { handleInboundCampaignMessage } from '../server/services/campaigns/reactivationCampaigner';

clearSuppressionStoreForTesting();
await handleInboundCampaignMessage({ phone: '+923001234567', messageText: 'STOP' });
assert.equal((await checkSuppression({ phone: '+923001234567' })).doNotContact, true);
clearSuppressionStoreForTesting();
await handleInboundCampaignMessage({ phone: '+923001234568', messageText: 'band karo' });
assert.equal((await checkSuppression({ phone: '+923001234568' })).doNotContact, true);
console.log('testOptOutHandling passed');
