import dotenv from 'dotenv';
import fs from 'fs';
import path from 'path';
import { runScoringAgent } from '../agents/scoring';
import { runDraftingAgent } from '../agents/drafting';
import { EnrichmentOutput, RawLeadData } from '../src/types';

dotenv.config();

/**
 * Opt-in model/temperature benchmark. It is deliberately disabled by default
 * because every matrix cell makes live provider calls and may incur cost.
 *
 * Examples:
 * RUN_MODEL_BENCHMARK=true MODEL_BENCHMARK_MODELS=gemini:gemini-3.1-flash-lite,gemini:gemini-2.5-flash MODEL_BENCHMARK_TEMPERATURES=0,0.2,0.5 npx tsx eval/testModelSensitivity.ts
 * Add openai:gpt-4o-mini only when testing the drafting path and an OpenAI key is configured.
 */
async function main() {
  if (process.env.RUN_MODEL_BENCHMARK !== 'true') {
    console.log('Skipped model benchmark. Set RUN_MODEL_BENCHMARK=true to make live provider calls.');
    return;
  }

  process.env.LLM_SINGLE_MODEL = 'true';
  const dataset = JSON.parse(fs.readFileSync(path.resolve(process.cwd(), 'eval/golden-leads.json'), 'utf8'));
  const fixture = dataset[0];
  const lead = fixture.raw as RawLeadData;
  const enrichment = fixture.enrichment as EnrichmentOutput;
  const models = (process.env.MODEL_BENCHMARK_MODELS || 'gemini:gemini-3.1-flash-lite,gemini:gemini-2.5-flash')
    .split(',').map((item) => item.trim()).filter(Boolean);
  const temperatures = (process.env.MODEL_BENCHMARK_TEMPERATURES || '0,0.2,0.5')
    .split(',').map(Number).filter(Number.isFinite);
  const repeats = Math.max(1, Math.min(5, Number(process.env.MODEL_BENCHMARK_REPEATS || 1)));
  const rows: any[] = [];
  const originalGeminiModel = process.env.MODEL_SMART;
  const originalOpenAiModel = process.env.OPENAI_DRAFTING_MODEL;

  try {
    for (const modelSpec of models) {
      const [provider, model] = modelSpec.includes(':') ? modelSpec.split(':', 2) : ['gemini', modelSpec];
      for (const temperature of temperatures) {
        for (let repeat = 1; repeat <= repeats; repeat++) {
          const started = Date.now();
          try {
            if (provider === 'gemini') {
              process.env.MODEL_SMART = model;
              const scoring = await runScoringAgent(lead, enrichment, undefined, undefined, temperature);
              rows.push({ provider, model, temperature, repeat, agent: 'scoring', valid: Number.isFinite(scoring.score), score: scoring.score, humanScore: fixture.humanScore, absoluteError: Math.abs(scoring.score - fixture.humanScore), durationMs: Date.now() - started });
            } else if (provider === 'openai') {
              process.env.OPENAI_DRAFTING_MODEL = model;
              if (!process.env.OPENAI_API_KEY) throw new Error('OPENAI_API_KEY is not configured');
              const draft = await runDraftingAgent(lead, enrichment, fixture.humanScore, 'model benchmark', undefined, 'email', undefined, temperature);
              rows.push({ provider, model, temperature, repeat, agent: 'drafting', valid: Boolean(draft.sequence?.touch1?.message && draft.sequence?.touch2?.message && draft.sequence?.touch3?.message), durationMs: Date.now() - started });
            } else {
              rows.push({ provider, model, temperature, repeat, skipped: true, reason: `Provider '${provider}' is not implemented by LLMClient` });
            }
          } catch (error: any) {
            rows.push({ provider, model, temperature, repeat, valid: false, error: error.message || String(error), durationMs: Date.now() - started });
          }
        }
      }
    }
  } finally {
    if (originalGeminiModel === undefined) delete process.env.MODEL_SMART; else process.env.MODEL_SMART = originalGeminiModel;
    if (originalOpenAiModel === undefined) delete process.env.OPENAI_DRAFTING_MODEL; else process.env.OPENAI_DRAFTING_MODEL = originalOpenAiModel;
  }

  console.table(rows);
  const validRows = rows.filter((row) => row.valid);
  console.log(JSON.stringify({
    totalCells: rows.length,
    validOutputRate: rows.length ? validRows.length / rows.length : null,
    meanLatencyMs: validRows.length ? validRows.reduce((sum, row) => sum + row.durationMs, 0) / validRows.length : null,
    meanAbsoluteError: validRows.filter((row) => typeof row.absoluteError === 'number').length
      ? validRows.filter((row) => typeof row.absoluteError === 'number').reduce((sum, row) => sum + row.absoluteError, 0) / validRows.filter((row) => typeof row.absoluteError === 'number').length
      : null,
    note: 'This benchmark measures a fixed fixture and is not a production accuracy estimate. Run multiple fixtures before selecting a model.',
  }, null, 2));
}

main().catch((error) => {
  console.error('Model benchmark failed:', error);
  process.exit(1);
});
