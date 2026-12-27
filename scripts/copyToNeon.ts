import { spawn } from 'node:child_process';
import { createReadStream, createWriteStream, statSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline/promises';
import { pipeline } from 'node:stream/promises';
import { pathToFileURL } from 'node:url';
import dotenv from 'dotenv';
import pg from 'pg';
import { findTestLeads } from './removeTestLeads';

/**
 * Copies the database from Docker on this computer to an empty one on Neon and
 * compares every row. The database in Docker is only read. It uses the
 * programs of PostgreSQL inside the container, so nothing has to be installed.
 */
const CONTAINER = 'prospera-postgres';

class Stop extends Error {}

function parse(name: string, address: string | undefined): URL {
  if (!address?.trim()) throw new Stop(`${name} is missing in .env.`);
  try {
    const url = new URL(address.trim());
    if (/^postgres(ql)?:$/.test(url.protocol) && url.hostname && url.username && url.pathname.length > 1) return url;
  } catch { /* The message below never shows the address, because the password is in it. */ }
  throw new Stop(`${name} in .env is not a database address. It must start with postgresql:// and hold a user, a host and a database.`);
}

export function readAddresses(env: Record<string, string | undefined>) {
  const source = parse('DATABASE_URL', env.DATABASE_URL || 'postgresql://postgres:postgres@localhost:5432/prospera');
  if (!['localhost', '127.0.0.1'].includes(source.hostname)) throw new Stop('DATABASE_URL does not point to the database on this computer. If you moved already, there is nothing to copy.');
  const target = parse('NEON_DATABASE_URL', env.NEON_DATABASE_URL);
  if (!target.hostname.endsWith('.neon.tech')) throw new Stop('NEON_DATABASE_URL is not an address of Neon. Copy it from "Connect" in the Neon console.');
  // The second address, for many short connections, cannot load a whole database.
  target.hostname = target.hostname.replace('-pooler.', '.');
  // The same check of the certificate as with "require", but without a long warning at every start.
  target.searchParams.set('sslmode', 'verify-full');
  const text = decodeURIComponent;
  return {
    source: { url: source.href, user: text(source.username), database: text(source.pathname.slice(1)) },
    target: {
      url: target.href,
      env: {
        PGHOST: target.hostname, PGPORT: target.port || '5432', PGUSER: text(target.username), PGPASSWORD: text(target.password),
        PGDATABASE: text(target.pathname.slice(1)), PGSSLMODE: 'require',
      } as Record<string, string>,
    },
  };
}

/** Runs a program inside the container. Only the names of the settings stand in the command, never the password. */
async function inContainer(command: string[], { env = {}, from, to }: { env?: Record<string, string>; from?: string; to?: string }): Promise<void> {
  const names = Object.keys(env).flatMap((name) => ['-e', name]);
  const child = spawn('docker', ['exec', '-i', ...names, CONTAINER, ...command], { env: { ...process.env, ...env }, stdio: ['pipe', 'pipe', 'pipe'] });
  let errors = '';
  child.stderr.on('data', (chunk) => { errors += chunk; });
  const ended = new Promise<number | null>((resolve, reject) => { child.on('error', reject); child.on('close', resolve); });
  // When the program ends early, its own message says why, not the broken pipe.
  const input = from ? pipeline(createReadStream(from), child.stdin).catch(() => undefined) : child.stdin.end();
  const output = to ? pipeline(child.stdout, createWriteStream(to, { flags: 'wx', mode: 0o600 })) : child.stdout.resume();
  const [code] = await Promise.all([ended, input, output]).catch((error) => {
    child.kill();
    throw error.code === 'ENOENT' && error.path === 'docker' ? new Stop('Docker was not found on this computer.') : error;
  });
  if (code !== 0) throw new Error(errors.trim().split('\n').slice(-3).join('\n') || `${command[0]} ended with code ${code}`);
}

/** For each table the number of rows and a fingerprint of everything in them. */
async function contentOf(client: pg.Client): Promise<Map<string, { rows: number; fingerprint: string }>> {
  await client.query("SET TIME ZONE 'UTC'");
  const tables = (await client.query<{ name: string }>("SELECT table_name AS name FROM information_schema.tables WHERE table_schema = 'public' AND table_type = 'BASE TABLE'")).rows;
  const content = new Map<string, { rows: number; fingerprint: string }>();
  for (const { name } of tables) {
    const { rows: [row] } = await client.query(
      `SELECT count(*)::int AS rows, COALESCE(md5(string_agg(md5(t::text), '' ORDER BY md5(t::text) COLLATE "C")), '') AS fingerprint FROM public.${client.escapeIdentifier(name)} t`);
    content.set(name, row);
  }
  return content;
}

const versionOf = async (client: pg.Client) => Math.floor(Number((await client.query('SHOW server_version_num')).rows[0].server_version_num) / 10_000);

async function open(url: string, name: string, help: string): Promise<pg.Client> {
  const client = new pg.Client({ connectionString: url, connectionTimeoutMillis: 20_000 });
  client.on('error', () => undefined);
  await client.connect().catch((error) => {
    if (error.code === '28P01') throw new Stop(`${name} did not accept the user or the password. Copy the whole address again into .env.`);
    throw new Stop(`${name} did not answer (${error.code || error.message}). ${help}`);
  });
  return client;
}

async function main(): Promise<void> {
  dotenv.config({ quiet: true });
  const clients: pg.Client[] = [];
  try {
    const { source, target } = readAddresses(process.env);
    const here = await open(source.url, 'The database in Docker', 'Start Docker and try again.');
    clients.push(here);
    const there = await open(target.url, 'Neon', 'Check your internet and the address in .env.');
    clients.push(there);

    const others = (await here.query("SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname = current_database() AND pid <> pg_backend_pid() AND backend_type = 'client backend'")).rows[0].n;
    if (others) throw new Stop('Prospera or another program still uses the database. Stop it first (Ctrl + C), so that nothing changes during the copy.');
    const [versionHere, versionThere] = [await versionOf(here), await versionOf(there)];
    if (versionHere !== versionThere) throw new Stop(`Neon runs PostgreSQL ${versionThere}, but yours is ${versionHere}. Create the Neon project again and choose version ${versionHere}.`);
    if ((await contentOf(there)).size) throw new Stop('The database on Neon is not empty. Create a new, empty project, so that nothing there is mixed or overwritten.');

    const before = await contentOf(here);
    if (!before.get('leads')?.rows) throw new Stop('No leads were found in the database in Docker. Is it the right one?');
    const size = Number((await here.query('SELECT pg_database_size(current_database()) AS size')).rows[0].size) / 1024 ** 2;
    const total = [...before.values()].reduce((sum, table) => sum + table.rows, 0);
    console.log(`\nFound in Docker: ${before.get('leads')!.rows} leads, ${total} rows in ${before.size} tables, ${size.toFixed(0)} MB. The free plan of Neon holds 1024 MB.`);
    const fakes = (await findTestLeads(here)).length;
    if (fakes) console.log(`Note: ${fakes} of these leads are invented test businesses. You can remove them first with: npm run remove-test-leads`);

    const question = createInterface({ input: process.stdin, output: process.stdout });
    const answer = await question.question('\nCopy everything to Neon? The database in Docker stays as it is. Type yes: ');
    question.close();
    if (answer.trim().toLowerCase() !== 'yes') {
      console.log('Nothing was copied.');
      return;
    }

    const backup = path.join(homedir(), `prospera-backup-${new Date().toISOString().slice(0, 19).replace(/[T:]/g, '-')}.dump`);
    console.log('\n1. Making a backup file…');
    await inContainer(['pg_dump', '-U', source.user, '-d', source.database, '-Fc', '--no-owner', '--no-acl'], { to: backup });
    console.log(`   Saved: ${backup} (${(statSync(backup).size / 1024 ** 2).toFixed(1)} MB)`);

    console.log('2. Copying to Neon… This can take some minutes.');
    // One transaction: after an error the database on Neon is empty again. The comments belong to the owner of an extension, who is somebody else on Neon.
    await inContainer(['pg_restore', '-d', target.env.PGDATABASE, '--no-owner', '--no-acl', '--no-comments', '--single-transaction', '--exit-on-error'], { env: target.env, from: backup });

    console.log('3. Comparing every row…');
    const [now, after] = [await contentOf(here), await contentOf(there)];
    const different = [...new Set([...now.keys(), ...after.keys()])].filter((name) => now.get(name)?.fingerprint !== after.get(name)?.fingerprint || now.get(name)?.rows !== after.get(name)?.rows);
    if (different.length) throw new Stop(`The copy is not the same in: ${different.join(', ')}. Keep using the database in Docker and do not change DATABASE_URL.`);
    console.log(`   All ${after.size} tables are the same: ${after.get('leads')!.rows} leads, ${total} rows.`);
    console.log('\nThe copy is complete. To use it, change two lines in .env:');
    console.log('   1. Put # in front of the old line that starts with DATABASE_URL=');
    console.log('   2. Rename NEON_DATABASE_URL to DATABASE_URL');
    console.log('Then start the app. To go back, undo these two changes.');
  } catch (error: any) {
    console.error(`\nStopped. ${error instanceof Stop ? error.message : `The copy did not work: ${error?.message || error}`}`);
    console.error('Your database in Docker was not changed.');
    process.exitCode = 1;
  } finally {
    for (const client of clients) await client.end().catch(() => undefined);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) void main();
