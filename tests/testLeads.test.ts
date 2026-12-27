import assert from 'node:assert';
import { getTableName, is } from 'drizzle-orm';
import { getTableConfig, PgTable } from 'drizzle-orm/pg-core';
import { CLIENT_TABLES, isTestClient, isTestLead } from '../scripts/removeTestLeads';
import * as schema from '../server/db/schema';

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

  // The demo test saved its business under one fixed id.
  const demo = { id: 'lead_demo_test_1', placeId: 'place_demo_test_123', name: 'Apex Dental Care' };
  assert.equal(isTestLead(demo), true);
  assert.equal(isTestLead({ ...demo, placeId: 'ChIJ_real_place' }), false);

  // An invented client has no fixed id, so its name, city and phone number must all fit, and no lead may stand behind it.
  const client = { name: 'Apex Physiotherapy Clinic', city: 'Islamabad', phone: '+923005555555', sourceLeadId: null };
  assert.equal(isTestClient(client), true);
  assert.equal(isTestClient({ ...client, name: 'Karachi Dental Clinic', city: 'Karachi', phone: '+923000000001' }), true);
  assert.equal(isTestClient({ ...client, phone: '+923005555556' }), false);
  assert.equal(isTestClient({ ...client, phone: null }), false);
  assert.equal(isTestClient({ ...client, city: 'Lahore' }), false);
  assert.equal(isTestClient({ ...client, sourceLeadId: 'lead_8f2c' }), false, 'a lead that became a client is real');

  // Every table that belongs to a client is emptied before the client goes, and none before the tables that point to it.
  const tables = (Object.values(schema) as unknown[]).filter((table): table is PgTable => is(table, PgTable));
  const pointsTo = (table: PgTable) => getTableConfig(table).foreignKeys.map((key) => getTableName(key.reference().foreignTable));
  const order = Object.keys(CLIENT_TABLES);
  assert.deepEqual([...order].sort(), tables.filter((table) => pointsTo(table).includes('clients')).map(getTableName).sort());
  for (const table of tables) {
    const name = getTableName(table);
    for (const target of pointsTo(table)) {
      if (order.includes(name) && order.includes(target) && name !== target) assert.ok(order.indexOf(name) < order.indexOf(target), `${name} goes before ${target}`);
    }
  }
}
