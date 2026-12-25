import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { getTableColumns, getTableName, is } from 'drizzle-orm';
import { PgTable } from 'drizzle-orm/pg-core';
import * as schema from '../server/db/schema';
import { leadFromRow, leadValues } from '../server/db/leadRow';

/**
 * The app creates its tables with the SQL in database.ts and writes to them
 * through schema.ts. One column that exists only in schema.ts makes every
 * insert into that table fail, so the two must name the same columns.
 */
export function testDatabaseSchema() {
  const sql = readFileSync(new URL('../server/db/database.ts', import.meta.url), 'utf8');
  const missing: string[] = [];
  for (const table of Object.values(schema)) {
    if (!is(table, PgTable)) continue;
    const name = getTableName(table);
    const create = sql.match(new RegExp(`CREATE TABLE IF NOT EXISTS ${name} \\(([\\s\\S]*?)\\n\\s*\\);`))?.[1];
    if (create === undefined) {
      missing.push(name);
      continue;
    }
    const added = [...sql.matchAll(new RegExp(`ALTER TABLE ${name} ADD COLUMN IF NOT EXISTS (\\w+)`, 'g'))].map((match) => match[1]);
    const columns = new Set([...added, ...[...create.matchAll(/^\s*"?(\w+)"?\s/gm)].map((match) => match[1])]);
    for (const column of Object.values(getTableColumns(table))) if (!columns.has(column.name)) missing.push(`${name}.${column.name}`);
  }
  assert.deepEqual(missing, [], 'schema.ts names tables or columns that the app never creates');

  // Everything that a lead carries comes back from the database.
  const strategy = { recommendedChannel: 'phone', decision: 'contact' };
  const lead: any = {
    id: 'l1', runId: 'r1', status: 'scored', raw: { placeId: 'p1', name: 'Smith Tree Care', verificationStatus: 'directory_verified', categoryUnverified: true },
    mode: 'reviews', moneyScore: 40, painScore: 55, signalHarvest: { signals: [{ type: 'call_tracking' }] }, finalScore: 71, disposition: 'warm',
    manualOutreachAsset: { type: 'phone_script' }, outreachBundle: { recommendedChannel: 'phone', strategy }, decisionSummary: { door: 'x' }, visualAudit: { score: 1 },
    nurtureReason: null, createdAt: 'a', updatedAt: 'b',
  };
  const values = leadValues({ ...lead, contactStrategy: strategy, somethingElse: 1 } as any);
  const columns = Object.keys(getTableColumns(schema.leads));
  assert.deepEqual(Object.keys(values).filter((key) => !columns.includes(key)), [], 'a value without a column is dropped without a word');
  const read: any = leadFromRow({ ...Object.fromEntries(columns.map((key) => [key, null])), ...values });
  for (const key of Object.keys(lead)) assert.deepEqual(read[key] ?? null, lead[key] ?? null, key);
  assert.equal(read.placeId, 'p1');
  assert.equal(read.categoryUnverified, true);
  assert.equal(read.verificationStatus, 'directory_verified');
  assert.deepEqual(read.contactStrategy, strategy);
  assert.equal(read.deliveryStatus, 'not_sent');
  // "Clear this field" must reach the database, "not mentioned" must not.
  assert.deepEqual(leadValues({ errorMessage: null, draft: undefined }), { errorMessage: null });
}
