import assert from 'node:assert/strict';
import { mapZeroBounceStatus, pickHunterEmail, researchContacts } from '../agents/contactStrategy/lib/contactResearch';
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
    for (const key of Object.keys(process.env)) if (/^(BROWSERLESS|HUNTER|SNOV|ZEROBOUNCE|VERIPHONE|TWILIO|TAVILY|FIRECRAWL|SERPAPI|APIFY_(ENABLE|DISABLE))/.test(key)) delete process.env[key];
    resetProviderCircuits();

    // Email check results. info@ is a normal, usable address for a local business.
    assert.equal(mapZeroBounceStatus('invalid', 'mailbox_not_found'), 'invalid');
    assert.equal(mapZeroBounceStatus('do_not_mail', 'role_based'), 'valid');
    assert.equal(mapZeroBounceStatus('do_not_mail', 'role_based_catch_all'), 'catch_all');
    assert.equal(mapZeroBounceStatus('do_not_mail', 'disposable'), 'disposable');
    assert.equal(mapZeroBounceStatus('spamtrap', ''), 'invalid');
    assert.equal(mapZeroBounceStatus('unknown', 'timeout_exceeded'), 'unknown');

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

    // Hunter goes before Snov, and an address Hunter already checked is not paid for twice.
    process.env.HUNTER_API_KEY = 'h'; process.env.SNOV_API_USER_ID = 's'; process.env.SNOV_API_SECRET = 's'; process.env.ZEROBOUNCE_API_KEY = 'z';
    const acme = lead('acme');
    respondWith(() => json({ data: { emails: [{ value: `sam@acme-${tag}.com`, type: 'personal', confidence: 95, position: 'Owner', verification: { status: 'valid' } }] } }));
    let result = await researchContacts(acme, {} as any, 80);
    assert.deepEqual(hosts(), ['api.hunter.io']);
    assert.equal(result.emailStatus, 'valid');

    // A dead address from the website is replaced instead of being mailed.
    const beta = lead('beta');
    respondWith((url) => url.hostname === 'api.zerobounce.net'
      ? json(url.searchParams.get('email')!.startsWith('old@') ? { status: 'invalid', sub_status: 'mailbox_not_found' } : { status: 'do_not_mail', sub_status: 'role_based' })
      : json({ data: { emails: [{ value: `info@beta-${tag}.com`, type: 'generic', confidence: 90 }] } }));
    result = await researchContacts(beta, { detectedEmail: `old@beta-${tag}.com` } as any, 80);
    assert.equal(result.email, `info@beta-${tag}.com`);
    assert.equal(result.emailStatus, 'valid');

    // A Facebook page is not the business's own mail domain.
    respondWith(() => json({ data: { emails: [] } }));
    await researchContacts(lead('gamma', { website: `https://www.facebook.com/gamma${tag}` }), {} as any, 80);
    assert.ok(!calls.some((call) => call.url.hostname === 'api.hunter.io'));

    // Out-of-credit answers arrive as HTTP 200; they must not read as "checked".
    resetProviderCircuits();
    respondWith(() => json({ error: 'Invalid API key or your account ran out of credits' }));
    result = await researchContacts(lead('delta'), { detectedEmail: `info@delta-${tag}.com` } as any, 80);
    assert.equal(result.records.find((record) => record.provider === 'zerobounce')?.status, 'failed');

    // One phone check is enough when it gives a clear answer.
    resetProviderCircuits();
    process.env.VERIPHONE_API_KEY = 'v'; process.env.TWILIO_ACCOUNT_SID = 't'; process.env.TWILIO_AUTH_TOKEN = 't';
    delete process.env.HUNTER_API_KEY; delete process.env.SNOV_API_USER_ID; delete process.env.ZEROBOUNCE_API_KEY;
    const digits = String(Date.now()).slice(-7);
    respondWith(() => json({ status: 'success', phone_valid: true, phone_type: 'mobile', e164: `+1512${digits}` }));
    result = await researchContacts(lead('epsilon', { phone: `+1512${digits}` }), {} as any, 80);
    assert.deepEqual(hosts(), ['api.veriphone.io']);
    assert.equal(result.phoneLineType, 'mobile');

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
