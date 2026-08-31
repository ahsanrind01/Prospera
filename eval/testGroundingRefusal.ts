import assert from 'node:assert/strict';
import { validateGrounding } from '../server/services/conversation/groundingValidator';

assert.equal(validateGrounding('How much is PKR 5,000?', []).ok, false);
assert.equal(validateGrounding('Our team will check the price.', []).ok, true);
console.log('testGroundingRefusal passed');
