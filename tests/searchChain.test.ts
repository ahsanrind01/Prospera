import assert from 'node:assert/strict';
import { clearWebSearchCache, parseOrganicSearchResults, searchWeb } from '../agents/webSearchFinder';
import { clearSocialSearchCache, executeSocialSearch } from '../agents/socialFinder';
import { providerCircuitOpen, recordProviderFailure, recordProviderResponse, resetProviderCircuits } from '../lib/budget/providerCircuitBreaker';

const KEYS = ['TAVILY_API_KEY', 'FIRECRAWL_API_KEY', 'SERPAPI_KEY', 'SERPAPI_API_KEY', 'TAVILY_ENABLED', 'FIRECRAWL_ENABLED'];
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

// The structure html.duckduckgo.com really returns: several classes on the
// block, nested divs, and result links wrapped in a redirect.
const DDG_HTML = `<html><body><div id="links" class="results">${'<!-- padding -->'.repeat(40)}
<div class="result results_links results_links_deep web-result "><div class="links_main links_deep result__body">
<h2 class="result__title"><a rel="nofollow" class="result__a" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Facmedental.com%2Fcontact&amp;rut=abc">Acme Dental &amp; Co</a></h2>
<div class="result__extras"><div class="result__extras__url"><a class="result__url" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Facmedental.com%2Fcontact&amp;rut=abc">acmedental.com/contact</a></div></div>
<a class="result__snippet" href="//duckduckgo.com/l/?uddg=x">Family <b>dentist</b> in Austin</a></div></div></div></body></html>`;

export async function testSearchChain() {
  const originalFetch = globalThis.fetch;
  const originalEnv = Object.fromEntries(KEYS.map((key) => [key, process.env[key]]));
  const calls: Array<{ host: string; url: string; body: any }> = [];
  const respondWith = (handlers: Record<string, () => Response>) => {
    calls.length = 0;
    globalThis.fetch = (async (input: any, init?: any) => {
      const url = String(input);
      const host = new URL(url).hostname;
      calls.push({ host, url, body: init?.body ? JSON.parse(init.body) : null });
      const handler = handlers[host];
      if (!handler) throw new Error(`Unexpected request to ${host}`);
      return handler();
    }) as any;
  };
  const fresh = () => { clearWebSearchCache(); clearSocialSearchCache(); resetProviderCircuits(); };
  const tavilyHit = () => json({ results: [{ title: 'Acme Dental', url: 'https://acmedental.com', content: 'Austin dentist' }], usage: { credits: 1 } });
  const firecrawlHit = () => json({ data: { web: [{ title: 'Acme Dental', url: 'https://acmedental.com', description: 'Austin dentist' }] }, creditsUsed: 2 });
  const serpHit = () => json({ organic_results: [{ title: 'Acme Dental', link: 'https://acmedental.com', snippet: 'Austin dentist' }] });

  try {
    for (const key of KEYS) delete process.env[key];
    process.env.TAVILY_API_KEY = 'tvly-test';
    process.env.FIRECRAWL_API_KEY = 'fc-test';
    process.env.SERPAPI_API_KEY = 'serp-test'; // the name the status screen used

    // DuckDuckGo results are readable again.
    const parsed = parseOrganicSearchResults(DDG_HTML, 'q');
    assert.equal(parsed.length, 1);
    assert.equal(parsed[0].title, 'Acme Dental & Co');
    assert.equal(parsed[0].url, 'https://acmedental.com/contact');
    assert.equal(parsed[0].snippet, 'Family dentist in Austin');

    // Broad discovery starts on Tavily and stops as soon as it has enough.
    fresh();
    respondWith({ 'api.tavily.com': tavilyHit });
    let result = await searchWeb('dentists austin', { purpose: 'discover' });
    assert.equal(result.provider, 'tavily');
    assert.deepEqual(calls.map((c) => c.host), ['api.tavily.com']);
    assert.equal(calls[0].body.include_usage, true);

    // Finding one exact page starts on real Google results.
    fresh();
    respondWith({ 'serpapi.com': serpHit });
    result = await searchWeb('Acme Dental official website', { purpose: 'lookup' });
    assert.equal(result.provider, 'serpapi');

    // A used-up plan (Tavily 432) moves on, and is not asked again.
    fresh();
    respondWith({ 'api.tavily.com': () => json({ detail: 'limit' }, 432), 'api.firecrawl.dev': firecrawlHit });
    result = await searchWeb('query one', { purpose: 'discover' });
    assert.equal(result.provider, 'firecrawl');
    assert.equal(providerCircuitOpen('tavily'), true);
    await searchWeb('query two', { purpose: 'discover' });
    assert.deepEqual(calls.map((c) => c.host), ['api.tavily.com', 'api.firecrawl.dev', 'api.firecrawl.dev']);

    // Results nobody can use do not count as success.
    fresh();
    respondWith({ 'api.tavily.com': tavilyHit, 'api.firecrawl.dev': () => json({ data: { web: [{ title: 'Real', url: 'https://real.com', description: 'x' }] }, creditsUsed: 2 }) });
    result = await searchWeb('needs filter', { purpose: 'discover', isUseful: (r) => r.url.includes('real.com') });
    assert.equal(result.provider, 'firecrawl');
    assert.equal(result.results.length, 2, 'earlier results are kept');

    // Tavily takes domains as a field, not as a site: operator.
    fresh();
    process.env.FIRECRAWL_ENABLED = 'false';
    respondWith({
      'serpapi.com': () => json({}, 500),
      'api.tavily.com': () => json({ results: [{ title: 'Acme Dental (@acmedental) • Instagram photos', url: 'https://www.instagram.com/acmedental/', content: '1,200 followers' }], usage: { credits: 1 } }),
    });
    const profiles = await executeSocialSearch('site:instagram.com "Acme Dental" "Austin" -inurl:p/ -inurl:reel/', 'instagram', 'lookup');
    assert.equal(profiles[0].handle, 'acmedental');
    const tavilyCall = calls.find((c) => c.host === 'api.tavily.com')!;
    assert.deepEqual(tavilyCall.body.include_domains, ['instagram.com']);
    assert.ok(!/site:|inurl:/.test(tavilyCall.body.query));
    delete process.env.FIRECRAWL_ENABLED;

    // When every provider fails, the failure is not remembered as "no profile".
    fresh();
    const down = () => json({}, 500);
    respondWith({ 'serpapi.com': down, 'api.tavily.com': down, 'api.firecrawl.dev': down, 'html.duckduckgo.com': down });
    assert.deepEqual(await executeSocialSearch('site:instagram.com "Beta"', 'instagram', 'lookup'), []);
    respondWith({ 'serpapi.com': () => json({ organic_results: [{ title: 'Beta', link: 'https://www.instagram.com/betashop/', snippet: '' }] }) });
    assert.equal((await executeSocialSearch('site:instagram.com "Beta"', 'instagram', 'lookup'))[0]?.handle, 'betashop');

    // A rejected key after the cool-down must not lock the provider out forever.
    fresh();
    const realNow = Date.now;
    try {
      for (let i = 0; i < 3; i += 1) recordProviderFailure('hunter');
      Date.now = () => realNow() + 60 * 60 * 1000;
      assert.equal(providerCircuitOpen('hunter'), false, 'one probe is allowed');
      recordProviderResponse('hunter', 404);
      assert.equal(providerCircuitOpen('hunter'), false, 'an answered probe closes the breaker');
    } finally {
      Date.now = realNow;
    }
    console.log('✅ Best-first search chain, provider limits and DuckDuckGo parsing verified.');
  } finally {
    globalThis.fetch = originalFetch;
    for (const key of KEYS) if (originalEnv[key] === undefined) delete process.env[key]; else process.env[key] = originalEnv[key];
    fresh();
  }
}
