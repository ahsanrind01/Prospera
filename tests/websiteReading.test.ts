import assert from 'node:assert/strict';
import { fetchPublicPage, guardBrowserRequest } from '../agents/enrichment/crawler';
import { inspectWebsiteUncached } from '../agents/enrichment/inspector';

// Reserved documentation addresses: public by rule, and no DNS lookup is needed.
const SITE = 'https://203.0.113.10/';
const WWW = 'https://203.0.113.11/';
const HOME = `<html><head><title>Smith Tree Service</title><meta name="viewport" content="width=device-width"></head><body><h1>Smith Tree Service</h1>
  <p>We are the best and the service is great. Contact us about services in Austin. ${'Trees are trimmed and removed by a careful crew. '.repeat(6)}</p></body></html>`;

function fakeRoute(url: string, type = 'document') {
  const calls: any[] = [];
  const route: any = {
    request: () => ({ url: () => url, resourceType: () => type, headers: () => ({}) }),
    continue: async (options?: unknown) => { calls.push(['continue', options]); },
    abort: async () => { calls.push(['abort']); },
  };
  return { route, calls };
}

type Reply = { status?: number; location?: string; body?: string } | Error;
async function withFetch<T>(replies: Record<string, Reply>, run: () => Promise<T>): Promise<T> {
  const original = globalThis.fetch;
  globalThis.fetch = (async (input: any) => {
    const url = String(input?.url || input);
    const reply = replies[url] ?? { status: 404, body: 'not found' };
    if (reply instanceof Error) throw reply;
    return new Response(reply.body ?? '', { status: reply.status ?? 200, headers: { 'content-type': 'text/html', ...(reply.location ? { location: reply.location } : {}) } });
  }) as any;
  try { return await run(); } finally { globalThis.fetch = original; }
}

/** A healthy website must be read as healthy. Everything about a lead depends on it. */
export async function testWebsiteReading() {
  // The browser must ask for the site by name. A certificate never matches a bare IP address.
  const open = fakeRoute(SITE);
  const seen = new Set<string>();
  await guardBrowserRequest(open.route, seen);
  assert.deepEqual(open.calls, [['continue', undefined]], 'the address of a public site must not be changed');
  assert.deepEqual([...seen], [SITE]);
  for (const [url, type] of [['http://127.0.0.1/admin', 'document'], ['http://169.254.169.254/latest', 'xhr'], [`${SITE}logo.png`, 'image']]) {
    const blocked = fakeRoute(url, type);
    await guardBrowserRequest(blocked.route, seen);
    assert.deepEqual(blocked.calls, [['abort']], url);
  }

  // Redirects are followed, and every hop is checked.
  await withFetch({ [SITE]: { status: 301, location: WWW }, [WWW]: { body: HOME } }, async () => {
    const page = await fetchPublicPage(SITE);
    assert.equal(page.status, 200);
    assert.equal(page.url, WWW);
  });
  await withFetch({ [SITE]: { status: 302, location: 'http://127.0.0.1/' } }, async () => {
    await assert.rejects(fetchPublicPage(SITE), /not allowed|private/);
  });

  const noBrowser = async (url: string) => ({ html: '', finalUrl: url });

  // A complete page is not "uncertain" only because the browser was not available.
  await withFetch({ [SITE]: { status: 301, location: WWW }, [WWW]: { body: HOME } }, async () => {
    const result = await inspectWebsiteUncached(SITE, noBrowser);
    assert.equal(result.websiteExistenceStatus, 'exists');
    assert.equal(result.sslStatus, 'https');
    assert.equal(result.bookingDetectionStatus, 'not_detected');
  });

  // Tools added by scripts are seen in the requests the browser makes.
  await withFetch({ [SITE]: { body: HOME } }, async () => {
    const result = await inspectWebsiteUncached(SITE, async (url) => ({ html: HOME, finalUrl: url, requestedUrls: ['https://connect.podium.com/widget.js', 'https://www.facebook.com/tr/?id=1&ev=PageView'] }));
    assert.deepEqual(result.siteTools, [{ name: 'Podium', kind: 'text_back' }]);
    assert.equal(result.detectedAdSpend, true);
  });

  // The browser can read a site that blocks or drops the plain request.
  for (const reply of [{ status: 403, body: 'blocked' }, new TypeError('fetch failed')]) {
    await withFetch({ [SITE]: reply }, async () => {
      const result = await inspectWebsiteUncached(SITE, async (url) => ({ html: HOME, finalUrl: url }));
      assert.equal(result.websiteExistenceStatus, 'exists');
    });
  }

  // Real problems are still reported, each by its own name.
  await withFetch({ [SITE]: { status: 404, body: 'gone' } }, async () => {
    assert.equal((await inspectWebsiteUncached(SITE, noBrowser)).websiteExistenceStatus, 'inaccessible');
  });
  await withFetch({ [SITE]: { status: 403, body: 'blocked' } }, async () => {
    const result = await inspectWebsiteUncached(SITE, noBrowser);
    assert.equal(result.websiteExistenceStatus, 'js_rendered_uncertain');
    assert.equal(result.sslStatus, 'https');
  });
  await withFetch({ [SITE]: new TypeError('fetch failed') }, async () => {
    const result = await inspectWebsiteUncached(SITE, async (url) => ({ html: '', finalUrl: url, tlsError: true }));
    assert.equal(result.websiteExistenceStatus, 'inaccessible');
    assert.equal(result.sslStatus, 'https_invalid_certificate');
  });
}
