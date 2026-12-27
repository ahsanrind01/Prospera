import { createInterface } from 'node:readline/promises';
import { pathToFileURL } from 'node:url';
import dotenv from 'dotenv';
import pg from 'pg';

/**
 * Old tests saved invented businesses and clients in the real database. This
 * finds them, shows them, and deletes them after a "yes".
 */
const TEST_LEADS = [
  { id: /^lead_test_legacy_\d+$/, placeId: 'place_legacy_01', name: 'Old Town Antiques' },
  { id: /^lead_test_modern_\d+$/, placeId: 'place_modern_01', name: 'Summit Cosmetic Surgery' },
  { id: /^lead_test_lost_\d+$/, placeId: 'place_lost_01', name: 'Budget Oil Change' },
  { id: /^lead_demo_test_1$/, placeId: 'place_demo_test_123', name: 'Apex Dental Care' },
];
const TEST_CLIENTS = [
  { name: 'Apex Physiotherapy Clinic', city: 'Islamabad', phone: '+923005555555' },
  { name: 'Karachi Dental Clinic', city: 'Karachi', phone: '+923000000001' },
  { name: 'Lahore Auto Spa', city: 'Lahore', phone: '+923000000002' },
  { name: 'Luxe Salon & Spa', city: 'Lahore', phone: '+923001234567' },
];

/** The tables that belong to a client, with the column that names it. A table comes before the tables it points to. */
export const CLIENT_TABLES: Record<string, string> = {
  campaign_recipients: 'client_id', review_requests: 'client_id', review_responses: 'client_id', case_study_snippets: 'client_id', campaigns: 'client_id',
  escalations: 'client_id', bookings: 'client_id', messages: 'client_id', conversations: 'client_id', client_knowledge: 'client_id',
  client_resources: 'client_id', client_services: 'client_id', client_channels: 'client_id', demo_agents: 'demo_client_id',
};

interface FoundLead { id: string; placeId: string | null; name: string | null; status: string; createdAt: string }
interface FoundClient { id: string; name: string; city: string; phone: string | null; sourceLeadId: string | null; createdAt: string }

/** All three marks must belong to the same entry, because a real business can have the same name. */
export function isTestLead(lead: Pick<FoundLead, 'id' | 'placeId' | 'name'>): boolean {
  return TEST_LEADS.some((test) => test.id.test(lead.id) && test.placeId === lead.placeId && test.name === lead.name);
}

/** The app gives every client a random id, so the name, the city and the phone number must fit. A client that came from a lead is real. */
export function isTestClient(client: Pick<FoundClient, 'name' | 'city' | 'phone' | 'sourceLeadId'>): boolean {
  return !client.sourceLeadId && TEST_CLIENTS.some((test) => test.name === client.name && test.city === client.city && test.phone === client.phone);
}

export async function findTestClients(client: pg.ClientBase): Promise<FoundClient[]> {
  const { rows } = await client.query<FoundClient>(
    `SELECT id, business_name AS name, city, escalation_phone AS phone, source_lead_id AS "sourceLeadId", created_at::text AS "createdAt"
     FROM clients WHERE NOT is_demo ORDER BY business_name, id`);
  return rows.filter(isTestClient);
}

export async function findTestLeads(client: pg.ClientBase): Promise<FoundLead[]> {
  const { rows } = await client.query<FoundLead>(
    `SELECT id, raw->>'placeId' AS "placeId", raw->>'name' AS name, status, created_at::text AS "createdAt"
     FROM leads WHERE id LIKE 'lead\\_test\\_%' OR id LIKE 'lead\\_demo\\_test\\_%' ORDER BY id`);
  return rows.filter(isTestLead);
}

/** Deletes these leads and clients and what was saved about them, all of it or nothing. */
export async function deleteTestEntries(client: pg.ClientBase, ids: string[], clientIds: string[]): Promise<void> {
  await client.query('BEGIN');
  try {
    // The demo chat of a lead is a client of its own.
    const { rows: demos } = await client.query<{ id: string }>('SELECT id FROM clients WHERE is_demo AND source_lead_id = ANY($1)', [ids]);
    const allClients = [...clientIds, ...demos.map((demo) => demo.id)];
    for (const [table, column] of Object.entries(CLIENT_TABLES)) await client.query(`DELETE FROM ${table} WHERE ${column} = ANY($1)`, [allClients]);
    const { rowCount: gone } = await client.query('DELETE FROM clients WHERE id = ANY($1)', [allClients]);
    if (gone !== allClients.length) throw new Error(`${gone} instead of ${allClients.length} clients would have been deleted`);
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
    const leads = await findTestLeads(client);
    const clients = await findTestClients(client);
    const count = async (what: string) => Number((await client.query(`SELECT count(*) FROM ${what}`)).rows[0].count);
    const realClients = 'clients WHERE NOT is_demo';
    if (!leads.length && !clients.length) {
      console.log('No test entries found. Nothing was changed.');
      return;
    }
    if (leads.length) console.log(`\nInvented businesses among your leads: ${leads.length}\n`);
    for (const lead of leads) console.log(`  - ${lead.name} (${lead.status}, saved on ${lead.createdAt.slice(0, 10)})`);
    if (clients.length) console.log(`\nInvented clients: ${clients.length}\n`);
    for (const item of clients) console.log(`  - ${item.name} (${item.city}, ${item.phone}, saved on ${item.createdAt.slice(0, 10)})`);
    console.log(`\nEverything else stays as it is: ${await count('leads') - leads.length} leads, clients: ${await count(realClients) - clients.length}.\n`);
    const question = createInterface({ input: process.stdin, output: process.stdout });
    const answer = await question.question(`Delete these ${leads.length + clients.length} for good? Type yes: `);
    question.close();
    if (answer.trim().toLowerCase() !== 'yes') {
      console.log('Nothing was changed.');
      return;
    }
    await deleteTestEntries(client, leads.map((lead) => lead.id), clients.map((item) => item.id));
    console.log(`Done. ${leads.length + clients.length} test entries are deleted. Left: ${await count('leads')} leads, clients: ${await count(realClients)}. Reload the page in your browser.`);
  } catch (error: any) {
    console.error(`Nothing was deleted. The reason: ${error?.message || error?.code || error}`);
    process.exitCode = 1;
  } finally {
    await client.end().catch(() => undefined);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) void main();
