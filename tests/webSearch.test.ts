import assert from 'node:assert/strict';
import { providerCircuitOpen, recordProviderFailure, recordProviderResponse, resetProviderCircuits } from '../lib/budget/providerCircuitBreaker';
import { clearWebSearchCache, readDuckDuckGo, searchWeb } from '../lib/search/webSearch';

const KEYS = ['TAVILY_API_KEY', 'FIRECRAWL_API_KEY', 'SERPAPI_KEY', 'SERPAPI_API_KEY', 'TAVILY_ENABLED', 'FIRECRAWL_ENABLED'];
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

// The structure html.duckduckgo.com really returns: several classes on the
// block, nested divs, and result links wrapped in a redirect.
const DDG_HTML = `<html><body><div id="links" class="results">${'<!-- padding -->'.repeat(40)}
<div class="result results_links results_links_deep web-result "><div class="links_main links_deep result__body">
<h2 class="result__title"><a rel="nofollow" class="result__a" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Facmedental.com%2Fcontact&amp;rut=abc">Acme Dental &amp; Co</a></h2>
<div class="result__extras"><div class="result__extras__url"><a class="result__url" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Facmedental.com%2Fcontact&amp;rut=abc">acmedental.com/contact</a></div></div>
<a class="result__snippet" href="//duckduckgo.com/l/?uddg=x">Family <b>dentist</b> in Austin</a></div></div></div></body></html>`;

/** One web search: best service first, and a failure is never taken for "nothing found". */
export async function testWebSearch() {
  const originalFetch = globalThis.fetch;
  const originalEnv = Object.fromEntries(KEYS.map((key) => [key, process.env[key]]));
  const calls: Array<{ host: string; body: any }> = [];
  const respondWith = (handlers: Record<string, () => Response>) => {
    calls.length = 0;
    globalThis.fetch = (async (input: any, init?: any) => {
      const host = new URL(String(input)).hostname;
      calls.push({ host, body: init?.body ? JSON.parse(init.body) : null });
      if (!handlers[host]) throw new Error(`Unexpected request to ${host}`);
      return handlers[host]();
    }) as any;
  };
  const hosts = () => calls.map((call) => call.host);
  const fresh = () => { clearWebSearchCache(); resetProviderCircuits(); };
  const tavilyHit = () => json({ results: [{ title: 'Acme Dental', url: 'https://acmedental.com', content: 'Austin dentist' }], usage: { credits: 1 } });
  const firecrawlHit = () => json({ data: { web: [{ title: 'Acme Dental', url: 'https://acmedental.com', description: 'Austin dentist' }] }, creditsUsed: 2 });
  const serpHit = () => json({ organic_results: [{ title: 'Acme Dental', link: 'https://acmedental.com', snippet: 'Austin dentist' }] });

  try {
    for (const key of KEYS) delete process.env[key];
    Object.assign(process.env, { TAVILY_API_KEY: 'tvly-test', FIRECRAWL_API_KEY: 'fc-test', SERPAPI_API_KEY: 'serp-test' });

    assert.deepEqual(readDuckDuckGo(DDG_HTML), [{ title: 'Acme Dental & Co', url: 'https://acmedental.com/contact', snippet: 'Family dentist in Austin' }]);

    // The service with the most free searches goes first, and its answer is kept for an hour.
    fresh();
    respondWith({ 'api.tavily.com': tavilyHit });
    const first = await searchWeb('Acme Dental contact');
    assert.deepEqual([first.provider, first.results[0].snippet, hosts()], ['tavily', 'Austin dentist', ['api.tavily.com']]);
    assert.equal(calls[0].body.include_usage, true);
    await searchWeb('Acme Dental contact');
    assert.equal(calls.length, 1);

    // A used-up plan (Tavily answers 432) moves on, and that service is not asked again.
    fresh();
    respondWith({ 'api.tavily.com': () => json({ detail: 'limit' }, 432), 'api.firecrawl.dev': firecrawlHit });
    assert.equal((await searchWeb('query one')).provider, 'firecrawl');
    assert.equal(providerCircuitOpen('tavily'), true);
    await searchWeb('query two');
    assert.deepEqual(hosts(), ['api.tavily.com', 'api.firecrawl.dev', 'api.firecrawl.dev']);

    // An empty answer: the next service may know more. The searches that find businesses are used last.
    fresh();
    respondWith({ 'api.tavily.com': () => json({ results: [] }), 'api.firecrawl.dev': () => json({ data: { web: [] } }), 'serpapi.com': serpHit });
    assert.equal((await searchWeb('Acme Dental')).provider, 'serpapi');
    assert.deepEqual(hosts(), ['api.tavily.com', 'api.firecrawl.dev', 'serpapi.com']);

    // Nobody answers: that is not remembered as "nothing found".
    fresh();
    const down = () => json({}, 500);
    respondWith({ 'api.tavily.com': down, 'api.firecrawl.dev': down, 'serpapi.com': down, 'html.duckduckgo.com': down });
    assert.deepEqual(await searchWeb('Beta'), { results: [], provider: null });
    respondWith({ 'api.tavily.com': tavilyHit });
    assert.equal((await searchWeb('Beta')).provider, 'tavily');

    // A service that failed gets one try after a while, and an answer opens it again.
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
  } finally {
    globalThis.fetch = originalFetch;
    for (const key of KEYS) if (originalEnv[key] === undefined) delete process.env[key]; else process.env[key] = originalEnv[key];
    fresh();
  }
}
