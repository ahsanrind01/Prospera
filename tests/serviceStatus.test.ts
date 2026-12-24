import assert from 'node:assert/strict';
import { modelQuota } from '../lib/core/modelQuota';
import { getModelChain } from '../lib/models';
import { pauseProvider, resetProviderCircuits } from '../lib/budget/providerCircuitBreaker';
import { aiUnavailableUntil, getServiceStatus } from '../lib/telemetry/serviceStatus';
import { fetchPageSpeed } from '../lib/signals/pageSpeed';

/** Settings must show what really works. */
export async function testServiceStatus() {
  const originalFetch = globalThis.fetch;
  const originalEnv = { ...process.env };
  try {
    for (const key of Object.keys(process.env)) if (/^(MODEL_|GEMINI_|GROQ_|OPENAI_|LLM_|PAGESPEED|SERPAPI|LOBSTR)/.test(key)) delete process.env[key];
    process.env.GEMINI_API_KEY = 'test-key';
    process.env.SERPAPI_KEY = 'test-key';
    modelQuota.reset();
    resetProviderCircuits();

    const steps = (job: string) => getServiceStatus().services.find((group) => group.job === job)!.steps;
    assert.deepEqual(getServiceStatus().warnings.filter((text) => !text.includes('playwright')), []);
    assert.deepEqual(steps('Reading a website').map((step) => step.name), ['Built-in browser', 'Plain request', 'Firecrawl']);
    pauseProvider('serpapi', 60_000, 'Plan limit reached');
    assert.deepEqual(steps('Looking up one business')[0], { name: 'SerpAPI', state: 'paused', detail: 'Plan limit reached' });

    delete process.env.QUICKEMAILVERIFICATION_API_KEY;
    assert.deepEqual(steps('Checking an email').map((step) => step.state).slice(0, 2), ['ready', 'not_set']);
    process.env.QUICKEMAILVERIFICATION_API_KEY = 'test-key';
    assert.equal(steps('Checking an email')[1].state, 'ready');

    process.env.MODEL_SMART = 'gemini-3.6-flash';
    assert.match(getServiceStatus().warnings.join(' '), /MODEL_SMART/);
    delete process.env.MODEL_SMART;

    // Work stops only when the whole list is out, not when the first model is.
    const chain = getModelChain('SMART').map((choice) => choice.model);
    modelQuota.markDailyExhausted(chain[0]);
    assert.equal(aiUnavailableUntil(), null);
    chain.forEach((model) => modelQuota.markDailyExhausted(model));
    assert.ok(Date.parse(aiUnavailableUntil()!) > Date.now());
    modelQuota.reset();
    chain.forEach((model) => modelQuota.block(model, 30_000, 'Per-minute limit reached'));
    assert.equal(aiUnavailableUntil(), null);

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
    console.log('✅ Service status and AI stop verified.');
  } finally {
    globalThis.fetch = originalFetch;
    for (const key of Object.keys(process.env)) if (!(key in originalEnv)) delete process.env[key];
    Object.assign(process.env, originalEnv);
    modelQuota.reset();
    resetProviderCircuits();
  }
}
