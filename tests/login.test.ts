import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import { createApp } from '../server/app';
import { missingInProduction } from '../server/middleware/auth';

type Layer = { regexp: RegExp; handle: { stack?: Layer[] }; route?: { path: string; methods: Record<string, boolean> } };

/** Every address that the app answers, such as "GET /api/leads/:id". */
function addressesOf(layers: Layer[], prefix = ''): string[] {
  return layers.flatMap((layer) => {
    if (layer.route) return Object.keys(layer.route.methods).map((method) => `${method.toUpperCase()} ${prefix}${layer.route!.path === '/' ? '' : layer.route!.path}`);
    const mounted = layer.regexp.source.replace(/^\^/, '').replace('\\/?(?=\\/|$)', '').replace(/\\\//g, '/');
    return layer.handle.stack ? addressesOf(layer.handle.stack, prefix + mounted) : [];
  });
}

/** What strangers must be able to open: the pages in the emails, Meta's messages, and the tools on a client's website. */
const OPEN = [
  'GET /robots.txt', 'GET /api/health', 'GET /api/auth/session', 'POST /api/auth/session',
  'GET /proof/:slug', 'POST /api/proof/:slug/seen', 'GET /demo/:slug', 'POST /api/demo/:slug/seen', 'POST /api/demo/:slug/message',
  'GET /webhooks/meta/:platform', 'POST /webhooks/meta/:platform', 'GET /api/webhooks/:platform', 'POST /api/webhooks/:platform',
  'POST /api/delivery/missed-call', 'POST /api/delivery/chat-message', 'POST /api/delivery/after-hours',
];

export async function testLogin() {
  const env = { ...process.env };
  const app = createApp();
  const server = app.listen(0);
  const ask = (method: string, path: string, cookie = '', body?: unknown) => fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}${path}`, {
    method, headers: { cookie, ...(body ? { 'content-type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined,
  });

  try {
    const addresses = addressesOf((app as unknown as { _router: { stack: Layer[] } })._router.stack);
    assert.ok(addresses.length > 80, `the list of addresses is complete (${addresses.length})`);
    assert.deepEqual(OPEN.filter((address) => !addresses.includes(address)), [], 'the open addresses exist');

    // 1. Without a password everything works as before. That is right on your own computer.
    delete process.env.APP_PASSWORD;
    delete process.env.APP_ACCESS_TOKEN;
    assert.equal((await ask('GET', '/api/leads')).status, 200);
    assert.deepEqual(await (await ask('GET', '/api/auth/session')).json(), { loggedIn: true });

    // 2. With a password a stranger gets nothing else than the open addresses, also from routes that are added later.
    process.env.APP_PASSWORD = 'a long sentence with spaces';
    const answered: string[] = [];
    for (const address of addresses.filter((address) => !OPEN.includes(address))) {
      const [method, path] = address.split(' ');
      const answer = await ask(method, path.replace(/:\w+/g, 'x'));
      if (answer.status !== 401) answered.push(`${address} → ${answer.status}`);
    }
    assert.deepEqual(answered, [], 'these addresses answer a stranger');
    assert.deepEqual(await (await ask('GET', '/api/auth/session')).json(), { loggedIn: false });
    assert.equal((await ask('GET', '/api/health')).status, 200);
    assert.equal((await ask('GET', '/proof/unknown')).status, 404, 'the pages in the emails stay open');

    // 3. The right password opens the app, a wrong or a made-up ticket does not.
    const wrong = await ask('POST', '/api/auth/session', '', { password: 'a guess' });
    assert.deepEqual([wrong.status, wrong.headers.get('set-cookie')], [401, null]);
    const right = await ask('POST', '/api/auth/session', '', { password: 'a long sentence with spaces' });
    const cookie = right.headers.get('set-cookie')!.split(';')[0];
    assert.match(right.headers.get('set-cookie')!, /HttpOnly/);
    assert.equal((await ask('GET', '/api/leads', cookie)).status, 200);
    const [name, ticket] = cookie.split('=');
    const [ends, signature] = decodeURIComponent(ticket).split('.');
    for (const made of [`${name}=${Number(ends) + 1}.${signature}`, `${name}=${ends}.`, `${name}=1.${signature}`, `${name}=x`]) assert.equal((await ask('GET', '/api/leads', made)).status, 401, made);

    // 4. A new password ends the sessions that were opened with the old one.
    process.env.APP_PASSWORD = 'another sentence';
    assert.equal((await ask('GET', '/api/leads', cookie)).status, 401);

    // 5. An .env file from the version before had another name for it. That app must not stand open after an update.
    delete process.env.APP_PASSWORD;
    process.env.APP_ACCESS_TOKEN = 'the token from before';
    assert.equal((await ask('GET', '/api/leads')).status, 401);
    assert.equal((await ask('POST', '/api/auth/session', '', { password: 'the token from before' })).status, 200);
    process.env.APP_ACCESS_TOKEN = 'your_application_access_token_here';
    assert.equal((await ask('GET', '/api/leads')).status, 200, 'the example text in the file is no password');

    // 6. "npm start" is for a server that others can reach. Without a password or a database it does not start.
    delete process.env.APP_ACCESS_TOKEN;
    delete process.env.DATABASE_URL;
    assert.deepEqual(missingInProduction(), ['DATABASE_URL', 'APP_PASSWORD']);
    Object.assign(process.env, { DATABASE_URL: 'postgresql://user@db.example.com/prospera', APP_PASSWORD: 'a long sentence' });
    assert.deepEqual(missingInProduction(), []);
  } finally {
    for (const key of ['APP_PASSWORD', 'APP_ACCESS_TOKEN', 'DATABASE_URL']) if (env[key] === undefined) delete process.env[key]; else process.env[key] = env[key];
    server.close();
  }
}
