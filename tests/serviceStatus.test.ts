import assert from 'node:assert/strict';
import fs from 'node:fs';
import { modelQuota } from '../lib/core/modelQuota';
import { pauseProvider, resetProviderCircuits } from '../lib/budget/providerCircuitBreaker';
import { getServiceStatus } from '../lib/telemetry/serviceStatus';
import { fetchPageSpeed } from '../lib/signals/pageSpeed';

/** Settings must show what really works. */
export async function testServiceStatus() {
  const originalFetch = globalThis.fetch;
  const originalEnv = { ...process.env };
  try {
    for (const key of Object.keys(process.env)) if (/^(MODEL_|GEMINI_|GROQ_|LLM_|PAGESPEED|SERPAPI|TAVILY|APIFY_|OUTREACH_|PUBLIC_BASE_URL)/.test(key)) delete process.env[key];
    process.env.GEMINI_API_KEY = 'test-key';
    modelQuota.reset();
    resetProviderCircuits();

    const steps = (job: string) => getServiceStatus().services.find((group) => group.job === job)!.steps;
    const warnings = () => getServiceStatus().warnings.filter((text) => !text.includes('playwright')).join('\n');

    // What stands in the way of a first lead is said in words.
    assert.match(warnings(), /No service can search Google Maps yet/);
    assert.match(warnings(), /Your name is missing/);
    assert.match(warnings(), /postal address is missing/);
    process.env.SERPAPI_KEY = 'test-key';
    process.env.TAVILY_API_KEY = 'test-key';
    assert.match(warnings(), /Without APIFY_API_TOKEN the reviews/);
    process.env.APIFY_API_TOKEN = 'test-token';
    delete process.env.SERPAPI_KEY;
    assert.match(warnings(), /Without SERPAPI_KEY the app cannot see who pays Google/);
    Object.assign(process.env, { SERPAPI_KEY: 'test-key', OUTREACH_SENDER_MODE: 'personal', OUTREACH_PERSONAL_NAME: 'Test Sender', OUTREACH_POSTAL_ADDRESS: '1 Test Street, Austin, TX 78701' });
    assert.equal(warnings(), '');
    process.env.PUBLIC_BASE_URL = 'https://leads.example.com';
    assert.match(warnings(), /the app has no password/);
    process.env.APP_PASSWORD = 'a long sentence';
    assert.doesNotMatch(warnings(), /the app has no password/);
    delete process.env.APP_PASSWORD;
    delete process.env.PUBLIC_BASE_URL;
    // Values from the old .env.example that still do harm in an existing .env.
    Object.assign(process.env, { PIPELINE_LEAD_CONCURRENCY: '1', APIFY_MAPS_DISCOVERY_MONTHLY_BUDGET_USD: '20' });
    assert.match(warnings(), /PIPELINE_LEAD_CONCURRENCY=1 makes every search slow[\s\S]*use up your whole Apify credit/);
    delete process.env.PIPELINE_LEAD_CONCURRENCY;
    delete process.env.APIFY_MAPS_DISCOVERY_MONTHLY_BUDGET_USD;

    // Best first, and the free credit of Apify is shown in money.
    assert.deepEqual(steps('Finding businesses').map((step) => [step.name, step.state]), [['SerpAPI (Google Maps)', 'ready'], ['Apify Google Maps', 'ready']]);
    assert.match(steps('Reading their reviews')[0].detail!, /^\$\d+\.\d\d of \$\d+\.\d\d this month$/);
    assert.deepEqual([steps('Reading their reviews')[1].state, steps('Seeing who pays Google')[0].state], ['ready', 'ready']);
    assert.deepEqual(steps('Looking up one business').map((step) => step.name), ['Tavily', 'Firecrawl', 'SerpAPI', 'DuckDuckGo']);
    assert.deepEqual(steps('Reading a website').map((step) => step.name), ['Built-in browser', 'Plain request', 'Firecrawl']);
    pauseProvider('tavily', 60_000, 'Plan limit reached');
    assert.deepEqual(steps('Looking up one business')[0], { name: 'Tavily', state: 'paused', detail: 'Plan limit reached' });

    delete process.env.QUICKEMAILVERIFICATION_API_KEY;
    assert.deepEqual(steps('Checking an email').map((step) => step.state).slice(0, 2), ['ready', 'not_set']);
    process.env.QUICKEMAILVERIFICATION_API_KEY = 'test-key';
    assert.equal(steps('Checking an email')[1].state, 'ready');

    // Speed test: either key name works, and all four scores are requested.
    let requested: URL | null = null;
    globalThis.fetch = (async (input: any) => {
      requested = new URL(String(input));
      return new Response(JSON.stringify({ lighthouseResult: { categories: { performance: { score: 0.71 }, accessibility: { score: 0.9 } } } }));
    }) as any;
    assert.equal(await fetchPageSpeed('example.com'), undefined);
    process.env.PAGESPEED_API_KEY = 'test-key';
    const measured = await fetchPageSpeed('example.com');
    assert.equal(measured?.performanceScore, 71);
    assert.equal(measured?.accessibilityScore, 90);
    assert.equal(requested!.searchParams.getAll('category').length, 4);

    // The settings file lists only what the app reads, so nobody fills in a line that does nothing.
    const code = ['server.ts', 'agents', 'lib', 'orchestrator', 'server'].flatMap((place) => fs.statSync(place).isFile() ? [place]
      : fs.readdirSync(place, { recursive: true, encoding: 'utf8' }).filter((name) => name.endsWith('.ts')).map((name) => `${place}/${name}`))
      .map((file) => fs.readFileSync(file, 'utf8')).join('\n');
    const settings = [...fs.readFileSync('.env.example', 'utf8').matchAll(/^([A-Z][A-Z0-9_]*)=/gm)].map(([, name]) => name);
    assert.deepEqual(settings.filter((name) => !name.endsWith('_MONTHLY_CREDIT_CAP') && !new RegExp(`\\b${name}\\b`).test(code)), []);
    assert.equal(new Set(settings).size, settings.length, 'a setting must stand in the file only once');
    console.log('✅ Service status and its warnings verified.');
  } finally {
    globalThis.fetch = originalFetch;
    for (const key of Object.keys(process.env)) if (!(key in originalEnv)) delete process.env[key];
    Object.assign(process.env, originalEnv);
    modelQuota.reset();
    resetProviderCircuits();
  }
}
