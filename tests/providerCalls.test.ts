import assert from 'node:assert/strict';
import { pickHunterEmail, researchContacts } from '../agents/contactStrategy/lib/contactResearch';
import { mapQuickEmailStatus, mapZeroBounceStatus } from '../agents/contactStrategy/lib/emailCheck';
import { captureBrowserlessScreenshot } from '../lib/budget/browserlessClient';
import { googleMapsContactInput } from '../lib/budget/apifyClient';
import { resetProviderCircuits } from '../lib/budget/providerCircuitBreaker';

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

/** Checks the exact requests sent to paid services, and how answers are read. */
export async function testProviderCalls() {
  const originalFetch = globalThis.fetch;
  const originalEnv = { ...process.env };
  const calls: Array<{ url: URL; body: any }> = [];
  const respondWith = (handler: (url: URL) => Response) => {
    calls.length = 0;
    globalThis.fetch = (async (input: any, init?: any) => {
      const url = new URL(String(input));
      calls.push({ url, body: typeof init?.body === 'string' && init.body.startsWith('{') ? JSON.parse(init.body) : null });
      return handler(url);
    }) as any;
  };
  const hosts = () => calls.map((call) => call.url.hostname);
  const tag = Date.now().toString(36);
  const lead = (name: string, extra: object = {}): any => ({ placeId: name, name, city: 'Austin', website: `https://${name}-${tag}.com`, prequalificationScore: 80, ...extra });

  try {
    for (const key of Object.keys(process.env)) if (/^(BROWSERLESS|HUNTER|QUICKEMAIL|ZEROBOUNCE|TAVILY|FIRECRAWL|SERPAPI|APIFY_(ENABLE|DISABLE))/.test(key)) delete process.env[key];
    resetProviderCircuits();

    // Email check results. info@ is a normal, usable address for a local business.
    assert.equal(mapZeroBounceStatus('invalid', 'mailbox_not_found'), 'invalid');
    assert.equal(mapZeroBounceStatus('do_not_mail', 'role_based'), 'valid');
    assert.equal(mapZeroBounceStatus('do_not_mail', 'role_based_catch_all'), 'catch_all');
    assert.equal(mapZeroBounceStatus('do_not_mail', 'disposable'), 'disposable');
    assert.equal(mapZeroBounceStatus('spamtrap', ''), 'invalid');
    assert.equal(mapZeroBounceStatus('unknown', 'timeout_exceeded'), 'unknown');
    // QuickEmailVerification writes yes and no as text.
    assert.equal(mapQuickEmailStatus({ result: 'valid', accept_all: 'false', disposable: 'false' }), 'valid');
    assert.equal(mapQuickEmailStatus({ result: 'valid', accept_all: 'true', disposable: 'false' }), 'catch_all');
    assert.equal(mapQuickEmailStatus({ result: 'invalid', disposable: 'true' }), 'disposable');

    // The owner first, then the shared inbox, then anyone else; never another domain.
    const emails = [
      { value: 'intern@acme.com', type: 'personal', confidence: 99, position: 'Intern' },
      { value: 'boss@other.com', type: 'personal', confidence: 99, position: 'Owner' },
      { value: 'info@acme.com', type: 'generic', confidence: 80 },
      { value: 'sam@acme.com', type: 'personal', confidence: 90, position: 'Owner', verification: { status: 'valid' } },
    ];
    assert.equal(pickHunterEmail(emails, 'acme.com')?.email, 'sam@acme.com');
    assert.equal(pickHunterEmail(emails, 'acme.com')?.status, 'valid');
    assert.equal(pickHunterEmail(emails.slice(0, 3), 'acme.com')?.email, 'info@acme.com');

    // A Facebook page is not the business's own mail domain.
    const mailServerExists = async () => true;
    process.env.HUNTER_API_KEY = 'h'; process.env.ZEROBOUNCE_API_KEY = 'z';
    respondWith(() => json({ data: { emails: [] } }));
    await researchContacts(lead('gamma', { website: `https://www.facebook.com/gamma${tag}` }), {} as any, mailServerExists);
    assert.ok(!hosts().includes('api.hunter.io'));

    // Out-of-credit answers arrive as HTTP 200; they must not read as "checked".
    resetProviderCircuits();
    respondWith(() => json({ error: 'Invalid API key or your account ran out of credits' }));
    const unchecked = await researchContacts(lead('delta'), { detectedEmail: `info@delta-${tag}.com` } as any, mailServerExists);
    assert.equal(unchecked.records.find((record) => record.provider === 'zerobounce')?.status, 'failed');
    assert.equal(unchecked.emailStatus, 'unknown');
    resetProviderCircuits();

    // Browserless: current address, only fields its API accepts.
    process.env.BROWSERLESS_API_KEY = 'b'; process.env.BROWSERLESS_NAME2_API_TOKEN = 'c';
    respondWith(() => new Response(Buffer.from('png'), { status: 200 }));
    await captureBrowserlessScreenshot('https://example.com', { isMobile: true, viewport: { width: 390, height: 844 }, userAgent: 'Phone' });
    assert.equal(calls[0].url.hostname, 'production-sfo.browserless.io');
    const allowed = new Set(['url', 'viewport', 'options', 'gotoOptions', 'waitForTimeout', 'setExtraHTTPHeaders', 'bestAttempt']);
    assert.deepEqual(Object.keys(calls[0].body).filter((key) => !allowed.has(key)), []);
    assert.equal(calls[0].body.viewport.isMobile, true);
    // A bad request is our mistake; other accounts would refuse it too.
    respondWith(() => new Response('bad', { status: 400 }));
    await assert.rejects(captureBrowserlessScreenshot('https://example.com'));
    assert.equal(calls.length, 1);
    // A used-up account hands over to the next.
    respondWith(() => new Response('limit', { status: calls.length === 1 ? 401 : 200 }));
    await captureBrowserlessScreenshot('https://example.com');
    assert.equal(calls.length, 2);

    // Apify: the only contact switch the Google Maps actor has.
    assert.deepEqual(googleMapsContactInput(), {});
    process.env.APIFY_ENABLE_CONTACT_ENRICHMENT = 'true';
    assert.deepEqual(googleMapsContactInput(), { scrapeContacts: true });
    console.log('✅ Paid provider requests and answers verified.');
  } finally {
    globalThis.fetch = originalFetch;
    for (const key of Object.keys(process.env)) if (!(key in originalEnv)) delete process.env[key];
    Object.assign(process.env, originalEnv);
    resetProviderCircuits();
  }
}
