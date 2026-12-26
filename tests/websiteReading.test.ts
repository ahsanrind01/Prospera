import assert from 'node:assert/strict';
import dns from 'node:dns/promises';
import { fetchPublicPage, guardBrowserRequest } from '../agents/enrichment/crawler';
import { parseFeaturesAndSignals } from '../agents/enrichment/featureParser';
import { crawlWebsiteWithFirecrawl } from '../agents/enrichment/lib/websiteCrawl';
import { inspectWebsiteUncached } from '../agents/enrichment/inspector';
import { buildWebsiteAuditScore, deriveWebsiteQuality } from '../agents/enrichment/qualityAudit';
import { canonicalizeWebsiteUrl, isOwnedBusinessWebsite, pageOwner, websiteHost } from '../agents/enrichment/lib/websiteUrl';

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

  // Firecrawl reads the sites that turn us away. Its cleaned page has no head and no scripts, so
  // a site made for phones would look old, and its chat and its ads would be missed.
  const original = globalThis.fetch;
  const key = process.env.FIRECRAWL_API_KEY;
  process.env.FIRECRAWL_API_KEY = 'fc-test';
  globalThis.fetch = (async (_url: any, options: any) => {
    const page: Record<string, unknown> = {
      rawHtml: HOME.replace('</body>', '<script src="https://embed.tawk.to/abc/default"></script></body>'),
      html: HOME.replace(/<head>.*<\/head>/, ''), links: [],
    };
    const data = Object.fromEntries((JSON.parse(options.body).formats as string[]).map((format) => [format, page[format]]));
    return Response.json({ success: true, data: { ...data, metadata: { sourceURL: SITE } } });
  }) as any;
  try {
    const crawl = await crawlWebsiteWithFirecrawl(SITE);
    const site = await parseFeaturesAndSignals(crawl!.html, crawl!.finalUrl, true, false, false);
    assert.equal(site.features.isMobileResponsive, true, 'a site made for phones is read as one');
    assert.deepEqual(site.siteTools!.map((tool) => tool.name), ['tawk.to']);
  } finally {
    globalThis.fetch = original;
    if (key === undefined) delete process.env.FIRECRAWL_API_KEY; else process.env.FIRECRAWL_API_KEY = key;
  }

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

  // Some sites answer at "www." only. The bare name must not turn them into a dead website.
  const { lookup } = dns;
  (dns as any).lookup = async (host: string) => {
    if (host === 'www.oldtown.example') return [{ address: '203.0.113.12', family: 4 }];
    throw Object.assign(new Error(`getaddrinfo ENOTFOUND ${host}`), { code: 'ENOTFOUND' });
  };
  try {
    await withFetch({ 'https://www.oldtown.example/': { body: HOME } }, async () => {
      assert.equal((await inspectWebsiteUncached('https://oldtown.example', noBrowser)).websiteExistenceStatus, 'exists');
      assert.equal((await inspectWebsiteUncached('https://nobody.example', noBrowser)).unreadReason, 'gone');
    });
  } finally { (dns as any).lookup = lookup; }

  // What kind of page does the listing name as the website?
  const kinds = {
    'https://www.smithtree.com/?utm_source=google&fbclid=1': 'own', 'https://smithtree.com/book?via=booksy.com': 'own', 'https://smithtree.wixsite.com/home': 'free_builder', 'https://sites.google.com/view/smith-tree': 'free_builder',
    'https://m.facebook.com/smithtree': 'social', 'https://linktr.ee/smithtree': 'link_page', 'https://booksy.com/en-us/1_smith': 'booking', 'https://www.fresha.com/a/smith': 'booking', 'https://www.yell.com/biz/smith-1/': 'directory',
    'https://www.checkatrade.com/trades/smith': 'directory', 'https://smith.business.site/': 'none', 'https://www.google.com/maps/place/1': 'none', 'not a link': 'none', '': 'none',
  };
  for (const [url, kind] of Object.entries(kinds)) assert.equal(pageOwner(url), kind, url);
  assert.equal(canonicalizeWebsiteUrl('https://www.SmithTree.com/?utm_source=google&fbclid=1&page=2'), 'https://www.smithtree.com?page=2');
  assert.equal(canonicalizeWebsiteUrl('smithtree.com/contact/'), 'https://smithtree.com/contact');
  assert.equal(canonicalizeWebsiteUrl('https://smithtree.wixsite.com/home'), 'https://smithtree.wixsite.com/home', 'a free website is still a website');
  assert.equal(canonicalizeWebsiteUrl('https://booksy.com/en-us/1_smith'), null);
  assert.equal(isOwnedBusinessWebsite('https://smithtree.wixsite.com/home'), false, 'the domain says nothing about its email addresses');
  assert.equal(websiteHost('https://www.smithtree.com/x'), 'smithtree.com');

  // Real problems are still reported, each by its own name.
  const quality = (site: Awaited<ReturnType<typeof inspectWebsiteUncached>>) => deriveWebsiteQuality(site, buildWebsiteAuditScore(site)).quality;
  await withFetch({ [SITE]: { status: 404, body: 'gone' } }, async () => {
    const result = await inspectWebsiteUncached(SITE, noBrowser);
    assert.deepEqual([result.websiteExistenceStatus, quality(result)], ['inaccessible', 'none'], 'a dead site is no "decent website"');
  });
  await withFetch({ [SITE]: { status: 403, body: 'blocked' } }, async () => {
    const result = await inspectWebsiteUncached(SITE, noBrowser);
    assert.deepEqual([result.websiteExistenceStatus, quality(result)], ['js_rendered_uncertain', 'unknown'], 'nobody knows how good a site is that could not be read');
    assert.equal(result.sslStatus, 'https');
  });
  await withFetch({ [SITE]: new TypeError('fetch failed') }, async () => {
    const result = await inspectWebsiteUncached(SITE, async (url) => ({ html: '', finalUrl: url, tlsError: true }));
    assert.equal(result.websiteExistenceStatus, 'inaccessible');
    assert.equal(result.sslStatus, 'https_invalid_certificate');
  });
}
