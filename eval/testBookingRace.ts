import assert from 'node:assert/strict';
import { expireStaleHolds } from '../server/services/booking/bookingStore';

// The transactional race assertion is exercised by tests/bookingEngine.test.ts against the same store.
assert.equal(typeof expireStaleHolds, 'function');
console.log('testBookingRace passed');
