import assert from 'node:assert/strict';
import { LLMClient } from '../lib/core/llmClient';
import {
  ModelQuotaManager,
  LlmQuotaExhaustedError,
  classifyModelError,
  nextPacificMidnight,
} from '../lib/core/modelQuota';
import { getModelChain } from '../lib/models';

/** Shapes copied from the Gemini API's real 429 body (error.details[]). */
function gemini429(quotaId: string, retryDelay?: string) {
  const err: any = new Error(JSON.stringify({
    error: {
      code: 429,
      status: 'RESOURCE_EXHAUSTED',
      message: 'You exceeded your current quota, please check your plan and billing details.',
      details: [
        { '@type': 'type.googleapis.com/google.rpc.QuotaFailure', violations: [{ quotaId, quotaValue: '20' }] },
        ...(retryDelay ? [{ '@type': 'type.googleapis.com/google.rpc.RetryInfo', retryDelay }] : []),
      ],
    },
  }));
  err.status = 429;
  return err;
}
const DAILY = 'GenerateRequestsPerDayPerProjectPerModel-FreeTier';
const MINUTE = 'GenerateRequestsPerMinutePerProjectPerModel-FreeTier';

type Call = { model: string; config: any; contents: any };
function fakeGemini(handler: (call: Call, n: number) => any) {
  const calls: Call[] = [];
  return {
    calls,
    client: {
      models: {
        generateContent: async (req: any) => {
          calls.push(req);
          return handler(req, calls.length);
        },
        embedContent: async (req: any) => {
          calls.push(req);
          return handler(req, calls.length);
        },
      },
    },
  };
}
const json = (value: unknown) => ({ text: JSON.stringify(value), candidates: [{ finishReason: 'STOP' }], usageMetadata: {} });

const ENV_KEYS = ['GEMINI_MODEL', 'MODEL_SMART', 'MODEL_CHEAP', 'MODEL_WRITER', 'GEMINI_BILLING', 'GROQ_API_KEY', 'OPENAI_API_KEY', 'LLM_FALLBACK_ENABLED', 'LLM_MODEL_LIMITS', 'GEMINI_RPM_LIMIT', 'EMBEDDING_MODEL', 'EMBEDDING_DIMENSIONS'];

export async function testModelQuota() {
  const runTag = `${Date.now()}-${Math.random()}`; // keeps the on-disk response cache out of the way
  const saved = Object.fromEntries(ENV_KEYS.map((k) => [k, process.env[k]]));
  for (const k of ENV_KEYS) delete process.env[k];
  const originalFetch = globalThis.fetch;
  try {
    // 1. A daily 429 and a per-minute 429 are different problems.
    assert.equal(classifyModelError(gemini429(DAILY)).kind, 'daily_quota');
    const minute = classifyModelError(gemini429(MINUTE, '34s'));
    assert.equal(minute.kind, 'minute_quota');
    assert.equal(minute.retryAfterMs, 34_000);
    assert.equal(classifyModelError(Object.assign(new Error('model overloaded'), { status: 503 })).kind, 'unavailable');
    assert.equal(classifyModelError(Object.assign(new Error('not found'), { status: 404 })).kind, 'model_missing');
    assert.equal(classifyModelError(Object.assign(new Error('API key not valid'), { status: 400 })).kind, 'auth');
    assert.equal(classifyModelError(new Error('Unexpected token')).kind, 'other');

    // 2. Google resets at midnight Pacific, in summer and in winter.
    assert.equal(new Date(nextPacificMidnight(Date.parse('2026-12-22T20:00:00Z'))).toISOString(), '2026-12-23T08:00:00.000Z');
    assert.equal(new Date(nextPacificMidnight(Date.parse('2026-07-01T20:00:00Z'))).toISOString(), '2026-07-02T07:00:00.000Z');

    // 3. Each model has its own bucket; a used-up day refuses instantly and comes back after reset.
    let now = Date.parse('2026-12-22T20:00:00Z');
    const quota = new ModelQuotaManager({ now: () => now, persist: false, limits: { a: { rpm: 100, tpm: 1e6, rpd: 2 }, b: { rpm: 100, tpm: 1e6, rpd: 2 } } });
    assert.equal((await quota.reserve('a', 10)).ok, true);
    assert.equal((await quota.reserve('a', 10)).ok, true);
    const refused = await quota.reserve('a', 10);
    assert.equal(refused.ok, false);
    assert.equal(refused.reason, 'daily');
    assert.equal((await quota.reserve('b', 10)).ok, true);
    now = Date.parse('2026-12-23T08:00:01Z');
    assert.equal((await quota.reserve('a', 10)).ok, true);

    // 4. Token budget and share reserved for scoring.
    const small = new ModelQuotaManager({ now: () => now, persist: false, limits: { a: { rpm: 100, tpm: 8000, rpd: 10 } } });
    assert.equal((await small.reserve('a', 9000)).reason, 'too_large');
    for (let i = 0; i < 4; i++) assert.equal((await small.reserve('a', 1, { dailyShare: 0.4 })).ok, true);
    assert.equal((await small.reserve('a', 1, { dailyShare: 0.4 })).ok, false);
    assert.equal((await small.reserve('a', 1)).ok, true);

    // 5. Default chains: high-quota model first for volume and scoring; best writer first for drafts.
    assert.equal(getModelChain('CHEAP')[0].model, 'gemini-3.5-flash-lite');
    assert.equal(getModelChain('SMART')[0].model, 'gemini-3.5-flash-lite');
    assert.equal(getModelChain('SMART')[0].thinking, 'HIGH');
    assert.equal(getModelChain('WRITER')[0].model, 'gemini-3.8-flash');
    assert(!getModelChain('SMART').some((m) => m.provider !== 'gemini'), 'other providers need a key');
    process.env.GROQ_API_KEY = 'gsk_test';
    assert(getModelChain('SMART').some((m) => m.provider === 'groq'));
    assert(!getModelChain('SMART', { needs: 'vision' }).some((m) => m.provider !== 'gemini'));
    delete process.env.GROQ_API_KEY;
    process.env.MODEL_SMART = 'gemini-3.6-flash';
    assert.equal(getModelChain('SMART')[0].model, 'gemini-3.6-flash');
    assert(getModelChain('SMART').length > 1, 'an operator override must still have fallbacks');
    delete process.env.MODEL_SMART;

    // 6. generate(): daily 429 on the first model is tried ONCE, then the next model answers.
    LLMClient.resetForTests();
    const first = getModelChain('SMART')[0].model;
    const second = getModelChain('SMART')[1].model;
    let fake = fakeGemini((call) => { if (call.model === first) throw gemini429(DAILY); return json({ from: call.model }); });
    LLMClient.setGeminiClientForTests(fake.client);
    let out = await LLMClient.generate('scoring', `prompt one ${runTag}`, undefined, { tier: 'SMART' });
    assert.equal(out.from, second);
    assert.deepEqual(fake.calls.map((c) => c.model), [first, second]);
    // ...and the next request does not touch the exhausted model at all.
    out = await LLMClient.generate('scoring', `prompt two ${runTag}`, undefined, { tier: 'SMART' });
    assert.deepEqual(fake.calls.map((c) => c.model), [first, second, second]);
    assert.equal(fake.calls[0].config.thinkingConfig.thinkingLevel, 'HIGH');
    assert.equal('temperature' in fake.calls[0].config, false, 'ignored/deprecated on current Gemini');

    // 7. Everything used up: a clear, typed error, not a raw provider dump.
    LLMClient.resetForTests();
    fake = fakeGemini(() => { throw gemini429(DAILY); });
    LLMClient.setGeminiClientForTests(fake.client);
    await assert.rejects(LLMClient.generate('scoring', `prompt three ${runTag}`, undefined, { tier: 'SMART' }), (err: any) => {
      assert(err instanceof LlmQuotaExhaustedError);
      assert.match(err.message, /quota/i);
      return true;
    });
    assert.equal(fake.calls.length, getModelChain('SMART').length);

    // 8. A bad key is reported, not hidden behind four more failing calls.
    LLMClient.resetForTests();
    fake = fakeGemini(() => { throw Object.assign(new Error('API key not valid. Please pass a valid API key.'), { status: 400 }); });
    LLMClient.setGeminiClientForTests(fake.client);
    await assert.rejects(LLMClient.generate('scoring', `prompt four ${runTag}`, undefined, { tier: 'SMART' }), /API key not valid/);
    assert.equal(fake.calls.length, 1);

    // 9. Gemma gets JSON-schema mode (it ignores responseSchema) and leaked reasoning is stripped.
    LLMClient.resetForTests();
    fake = fakeGemini((call) => call.model.startsWith('gemma') ? { text: '* thinking about {braces}\n{"ok":true}', candidates: [{ finishReason: 'STOP' }] } : (() => { throw gemini429(DAILY); })());
    LLMClient.setGeminiClientForTests(fake.client);
    out = await LLMClient.generate('scoring', `prompt five ${runTag}`, { type: 'OBJECT', properties: { ok: { type: 'BOOLEAN' } } }, { tier: 'SMART' });
    assert.equal(out.ok, true);
    const gemma = fake.calls.find((c) => c.model.startsWith('gemma'))!;
    assert.equal(gemma.config.responseJsonSchema.type, 'object');
    assert.equal(gemma.config.responseSchema, undefined);

    // 10. Groq is used when Gemini is empty and a key exists.
    LLMClient.resetForTests();
    process.env.GROQ_API_KEY = 'gsk_test';
    LLMClient.setGeminiClientForTests(fakeGemini(() => { throw gemini429(DAILY); }).client);
    const urls: string[] = [];
    globalThis.fetch = (async (url: any) => { urls.push(String(url)); return new Response(JSON.stringify({ choices: [{ message: { content: '{"via":"groq"}' }, finish_reason: 'stop' }] }), { status: 200 }); }) as any;
    out = await LLMClient.generate('scoring', `prompt six ${runTag}`, undefined, { tier: 'SMART' });
    assert.equal(out.via, 'groq');
    assert.match(urls[0], /^https:\/\/api\.groq\.com\/openai\/v1\/chat\/completions$/);
    delete process.env.GROQ_API_KEY;
    globalThis.fetch = originalFetch;

    // 11. Tool conversations hand Gemini 3 its thought signature and call id back.
    LLMClient.resetForTests();
    fake = fakeGemini((_call, n) => n === 1
      ? { candidates: [{ finishReason: 'STOP', content: { role: 'model', parts: [{ functionCall: { id: 'c1', name: 'price', args: {} }, thoughtSignature: 'SIG' }] } }], functionCalls: [{ id: 'c1', name: 'price', args: {} }] }
      : { text: 'Rs 500', candidates: [{ finishReason: 'STOP' }] });
    LLMClient.setGeminiClientForTests(fake.client);
    const chat = await LLMClient.generateWithTools('conversation_agent', {
      systemInstruction: 's', history: [], userMessage: 'price?', tools: [{ name: 'price', description: 'd', parameters: { type: 'OBJECT', properties: {} } }], executeTool: async () => ({ rs: 500 }),
    });
    assert.equal(chat.text, 'Rs 500');
    const replay = fake.calls[1].contents;
    assert.equal(replay[1].parts[0].thoughtSignature, 'SIG');
    assert.equal(replay[2].parts[0].functionResponse.id, 'c1');

    // 12. Embeddings: live model, 768 numbers, current response shape.
    LLMClient.resetForTests();
    fake = fakeGemini(() => ({ embeddings: [{ values: Array(768).fill(0.1) }] }));
    LLMClient.setGeminiClientForTests(fake.client);
    const vectors = await LLMClient.embed('knowledge', [`opening hours ${Math.random()}`], 'document');
    assert.equal(vectors[0].length, 768);
    assert.equal(fake.calls[0].model, 'gemini-embedding-2');
    assert.equal((fake.calls[0] as any).config.outputDimensionality, 768);
  } finally {
    LLMClient.resetForTests();
    globalThis.fetch = originalFetch;
    for (const k of ENV_KEYS) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; }
  }
  console.log('✅ Model quota, fallback chain, tool signatures and embeddings verified.');
}
