import assert from 'node:assert';
import { readAddresses } from '../scripts/copyToNeon';

const LOCAL = 'postgresql://postgres:postgres@localhost:5432/prospera';
const NEON = 'postgresql://owner:s3cret%2Fpass@ep-cool-name-123.eu-central-1.aws.neon.tech/neondb?sslmode=require&channel_binding=require';

export async function testCopyToNeon() {
  const { source, target } = readAddresses({ DATABASE_URL: LOCAL, NEON_DATABASE_URL: NEON });
  assert.deepEqual([source.user, source.database], ['postgres', 'prospera']);
  // The programs of PostgreSQL get the password through the environment, so no list of running programs shows it.
  assert.deepEqual(target.env, {
    PGHOST: 'ep-cool-name-123.eu-central-1.aws.neon.tech', PGPORT: '5432', PGUSER: 'owner', PGPASSWORD: 's3cret/pass', PGDATABASE: 'neondb', PGSSLMODE: 'require',
  });
  // Neon offers a second address for many short connections. A copy needs the direct one.
  const pooled = readAddresses({ DATABASE_URL: LOCAL, NEON_DATABASE_URL: NEON.replace('-123.', '-123-pooler.') });
  assert.deepEqual([pooled.target.env, pooled.target.url], [target.env, target.url]);
  assert.equal(readAddresses({ NEON_DATABASE_URL: NEON }).source.database, 'prospera', 'without a setting the app uses the database of Docker');

  const refused = (env: Record<string, string>, reason: RegExp) => assert.throws(() => readAddresses(env), (error: Error) => {
    assert.match(error.message, reason);
    assert.doesNotMatch(error.message, /s3cret/, 'no message shows the password');
    return true;
  });
  refused({ DATABASE_URL: LOCAL }, /NEON_DATABASE_URL is missing/);
  refused({ DATABASE_URL: LOCAL, NEON_DATABASE_URL: 'psql s3cret' }, /not a database address/);
  refused({ DATABASE_URL: LOCAL, NEON_DATABASE_URL: LOCAL }, /not an address of Neon/);
  refused({ DATABASE_URL: NEON, NEON_DATABASE_URL: NEON }, /DATABASE_URL does not point to the database on this computer/);
}
