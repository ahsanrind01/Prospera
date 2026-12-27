import { createInterface } from 'node:readline/promises';
import { pathToFileURL } from 'node:url';
import dotenv from 'dotenv';
import pg from 'pg';

/**
 * An old test script saved three invented businesses in the real database each
 * time it ran. This finds them, shows them, and deletes them after a "yes".
 */
const TEST_LEADS = [
  { id: /^lead_test_legacy_\d+$/, placeId: 'place_legacy_01', name: 'Old Town Antiques' },
  { id: /^lead_test_modern_\d+$/, placeId: 'place_modern_01', name: 'Summit Cosmetic Surgery' },
  { id: /^lead_test_lost_\d+$/, placeId: 'place_lost_01', name: 'Budget Oil Change' },
];

interface FoundLead { id: string; placeId: string | null; name: string | null; status: string; createdAt: string }

/** All three marks must belong to the same entry, because a real business can have the same name. */
export function isTestLead(lead: Pick<FoundLead, 'id' | 'placeId' | 'name'>): boolean {
  return TEST_LEADS.some((test) => test.id.test(lead.id) && test.placeId === lead.placeId && test.name === lead.name);
}

export async function findTestLeads(client: pg.ClientBase): Promise<FoundLead[]> {
  const { rows } = await client.query<FoundLead>(
    `SELECT id, raw->>'placeId' AS "placeId", raw->>'name' AS name, status, created_at::text AS "createdAt"
     FROM leads WHERE id LIKE 'lead\\_test\\_%' ORDER BY id`);
  return rows.filter(isTestLead);
}

/** Deletes these leads and what was saved about them, all of it or nothing. */
export async function deleteLeads(client: pg.ClientBase, ids: string[]): Promise<void> {
  await client.query('BEGIN');
  try {
    // Money that was spent stays in the costs. It only loses the link to the lead.
    await client.query('UPDATE cost_ledger SET lead_id = NULL WHERE lead_id = ANY($1)', [ids]);
    const { rows: tables } = await client.query<{ name: string }>(
      `SELECT quote_ident(c.table_name) AS name FROM information_schema.columns c
       JOIN information_schema.tables t ON t.table_schema = c.table_schema AND t.table_name = c.table_name AND t.table_type = 'BASE TABLE'
       WHERE c.table_schema = current_schema() AND c.column_name = 'lead_id' AND c.table_name <> 'cost_ledger'`);
    for (const { name } of tables) await client.query(`DELETE FROM ${name} WHERE lead_id = ANY($1)`, [ids]);
    const { rowCount } = await client.query('DELETE FROM leads WHERE id = ANY($1)', [ids]);
    if (rowCount !== ids.length) throw new Error(`${rowCount} instead of ${ids.length} leads would have been deleted`);
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  }
}

async function main(): Promise<void> {
  dotenv.config({ quiet: true });
  const client = new pg.Client({
    connectionString: process.env.DATABASE_URL || 'postgresql://postgres:postgres@localhost:5432/prospera', connectionTimeoutMillis: 10_000,
  });
  try {
    await client.connect();
    const found = await findTestLeads(client);
    const count = async () => Number((await client.query('SELECT count(*) FROM leads')).rows[0].count);
    if (!found.length) {
      console.log('No test businesses found. Nothing was changed.');
      return;
    }
    console.log(`\nThese ${found.length} invented test businesses were found:\n`);
    for (const lead of found) console.log(`  - ${lead.name} (${lead.status}, saved on ${lead.createdAt.slice(0, 10)})`);
    console.log(`\nYour other ${await count() - found.length} leads stay as they are.\n`);
    const question = createInterface({ input: process.stdin, output: process.stdout });
    const answer = await question.question(`Delete these ${found.length} for good? Type yes: `);
    question.close();
    if (answer.trim().toLowerCase() !== 'yes') {
      console.log('Nothing was changed.');
      return;
    }
    await deleteLeads(client, found.map((lead) => lead.id));
    console.log(`Done. ${found.length} test businesses are deleted, ${await count()} leads are left. Reload the page in your browser.`);
  } catch (error: any) {
    console.error(`Nothing was deleted. The reason: ${error?.message || error?.code || error}`);
    process.exitCode = 1;
  } finally {
    await client.end().catch(() => undefined);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) void main();
