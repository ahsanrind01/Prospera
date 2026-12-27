import assert from 'node:assert';
import { isTestLead } from '../scripts/removeTestLeads';

/** The cleanup deletes for good, so it may only find what the old test script wrote. */
export async function testTestLeads() {
  const won = { id: 'lead_test_modern_1755500000000', placeId: 'place_modern_01', name: 'Summit Cosmetic Surgery' };
  assert.equal(isTestLead(won), true);
  assert.equal(isTestLead({ id: 'lead_test_lost_1755500000001', placeId: 'place_lost_01', name: 'Budget Oil Change' }), true);
  assert.equal(isTestLead({ id: 'lead_test_legacy_1755500000002', placeId: 'place_legacy_01', name: 'Old Town Antiques' }), true);

  // A real business can have the same name. Every mark must fit.
  assert.equal(isTestLead({ ...won, id: 'lead_8f2c' }), false);
  assert.equal(isTestLead({ ...won, placeId: 'ChIJ_real_place' }), false);
  assert.equal(isTestLead({ ...won, placeId: null }), false);
  assert.equal(isTestLead({ ...won, name: 'Summit Cosmetic Surgery Center' }), false);
  assert.equal(isTestLead({ ...won, name: 'Budget Oil Change' }), false, 'the marks of two different entries do not fit together');
  assert.equal(isTestLead({ ...won, id: 'lead_test_modern_1755500000000_copy' }), false);
}
