import assert from 'node:assert/strict';
import { modelQuota } from '../lib/core/modelQuota';
import { getModelChain } from '../lib/models';
import { pauseProvider, resetProviderCircuits } from '../lib/budget/providerCircuitBreaker';
import { aiUnavailableUntil, getServiceStatus } from '../lib/telemetry/serviceStatus';
import { fetchPageSpeed } from '../lib/signals/pageSpeed';
import { buildProofFacts } from '../server/services/proof/proofAssetRenderer';
import { validateProofFacts } from '../server/services/proof/proofFactValidator';

/** Settings must show what really works, and proof pages only what was measured. */
export async function testServiceStatus() {
  const originalFetch = globalThis.fetch;
  const originalEnv = { ...process.env };
  try {
    for (const key of Object.keys(process.env)) if (/^(MODEL_|GEMINI_|GROQ_|OPENAI_|LLM_|PAGESPEED|SERPAPI|SCREENSHOT|LOBSTR|APIFY_META)/.test(key)) delete process.env[key];
    process.env.GEMINI_API_KEY = 'test-key';
    process.env.SERPAPI_KEY = 'test-key';
    modelQuota.reset();
    resetProviderCircuits();

    const steps = (job: string) => getServiceStatus().services.find((group) => group.job === job)!.steps;
    assert.deepEqual(getServiceStatus().warnings.filter((text) => !text.includes('playwright')), []);
    assert.equal(steps('Website screenshots')[0].name, 'Built-in browser');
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

    // Proof pages: nothing measured means nothing shown.
    const raw: any = { name: 'Acme', category: 'Dentist', city: 'Austin' };
    for (const type of ['annotated_site_audit', 'reputation_scorecard', 'ad_funnel_leak_diagram', 'missed_enquiry_estimate'] as const) {
      assert.deepEqual(buildProofFacts({ raw, enrichment: {} as any, signalHarvest: null } as any, type).facts, []);
    }
    const site = buildProofFacts({ raw, enrichment: { pageSpeed: measured } as any, signalHarvest: null } as any, 'annotated_site_audit').facts;
    assert.deepEqual(site.map((fact) => fact.value), ['71 / 100']);
    const reviews = buildProofFacts({ raw: { ...raw, rating: 4.4, userRatingsTotal: 50 }, enrichment: {} as any, signalHarvest: null } as any, 'reputation_scorecard').facts;
    assert.deepEqual(reviews.map((fact) => fact.value), ['4.4 ★', '50', '100']);
    assert.deepEqual(validateProofFacts(reviews, null).violations, []);
    console.log('✅ Service status, AI stop and measured proof facts verified.');
  } finally {
    globalThis.fetch = originalFetch;
    for (const key of Object.keys(process.env)) if (!(key in originalEnv)) delete process.env[key];
    Object.assign(process.env, originalEnv);
    modelQuota.reset();
    resetProviderCircuits();
  }
}
