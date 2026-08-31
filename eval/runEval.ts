import fs from 'fs';
import path from 'path';
import dotenv from 'dotenv';
import { calculateSalesPriority, runScoringAgent } from '../agents/scoring';
import { runArbiterAgent } from '../agents/arbiter';
import { runBuyerIntelligenceAgent } from '../agents/buyerIntelligence';
import { EnrichmentOutput, RawLeadData } from '../src/types';
import { getIndustryProfile } from '../lib/leadEngine/industryProfiles';
import {
  calibrationSummary,
  kendallTauB,
  ndcgAtK,
  pairwiseRankingAgreement,
  pearsonCorrelation,
  precisionAtK,
  recallAtK,
  spearmanCorrelation,
} from '../lib/telemetry/rankingMetrics';
import { AblationVariant, GoldenAblationTarget, GoldenLabels } from './goldenTypes';
import {
  getEvaluatableSubset,
  loadAndValidateGoldenDataset,
  loadGoldenDataset,
  GoldenEntryLike,
} from './validateGoldenDataset';

// Load server environment variables
dotenv.config();

export interface GoldenLeadEntry {
  id: string;
  raw: RawLeadData;
  enrichment: EnrichmentOutput;
  humanScore?: number;
  humanNotes?: string;
  labels?: GoldenLabels;
}

export interface EvalResult {
  id: string;
  name: string;
  category: string;
  city: string;
  humanScore: number;
  humanNotes: string;
  scoringScore: number;
  priority: string;
  evidenceConfidence: number;
  scoringSubscores: {
    websiteOpportunity: number;
    commercialValue: number;
    abilityToPay: number;
    buyingIntentTiming: number;
    reachability: number;
    decisionMakerAccess: number;
    serviceFit: number;
  };
  scoringReasoning: string;
  arbiterAgrees: boolean;
  arbiterAdjustedScore: number | null;
  arbiterFlags?: string[];
  arbiterReasoning: string;
  arithmeticMismatch: boolean;
  finalAgentScore: number;
  error: number;
  thresholdMatch: boolean;
  scoreInRange: boolean | null;
  structuredLabels: boolean;
  latencyMs: number;
  tokensUsed?: number;
}

export interface VariantMetrics {
  variant: AblationVariant;
  sampleCount: number;
  meanAbsoluteError: number;
  thresholdAgreementRate: number;
  pAt5: number;
  pAt10: number;
  pAt20: number;
  rAt10: number;
  rAt20: number;
  top10Ndcg: number | null;
  top20Ndcg: number | null;
  falsePositives: number;
  falseNegatives: number;
  duplicateContaminationRate?: number;
  avgLatencyMs: number;
  totalTokensUsed: number | 'unknown';
  estimatedCostUsd: number | 'unknown';
}

export function leadIsDisqualified(lead: RawLeadData): boolean {
  return (
    lead.commercialEligibility === 'excluded' ||
    ['government_entity', 'public_institution', 'nonprofit', 'directory'].includes(lead.entityType || '') ||
    /government|municipal|county court|public authority|\bministry\b|\bdepartment\b/.test(
      `${lead.name} ${lead.category || ''}`.toLowerCase()
    )
  );
}

// Strip signals for executable ablation variants
export function prepareAblationFixtures(
  raw: RawLeadData,
  enrichment: EnrichmentOutput,
  variant: AblationVariant
): { raw: RawLeadData; enrichment: EnrichmentOutput } {
  const clonedRaw: RawLeadData = JSON.parse(JSON.stringify(raw));
  const clonedEnrichment: EnrichmentOutput = JSON.parse(JSON.stringify(enrichment));

  switch (variant) {
    case 'without_buyer_intelligence': {
      // Omit buyer intelligence / timing / hiring triggers from signals
      clonedEnrichment.signals = (clonedEnrichment.signals || []).filter(
        (s) => !/owner|decision maker|timing|urgency|intake/i.test(s)
      );
      break;
    }
    case 'without_social_enrichment': {
      // Disable social discovery and contact resolution
      clonedRaw.socialDiscovery = undefined;
      clonedRaw.socialProfile = undefined;
      clonedEnrichment.detectedSocials = [];
      clonedEnrichment.signals = (clonedEnrichment.signals || []).filter(
        (s) => !/instagram|whatsapp|facebook|tiktok|social/i.test(s)
      );
      break;
    }
    case 'without_web_search': {
      // Strip unindexed search backfill signals
      clonedRaw.discoverySources = (clonedRaw.discoverySources || []).filter((s) => s !== 'web_search');
      clonedEnrichment.signals = (clonedEnrichment.signals || []).filter((s) => !/search query|unindexed/i.test(s));
      break;
    }
    case 'without_eligibility': {
      // Bypass the eligibility gate without rewriting the observed label.
      // Keeping the original evidence lets the evaluator measure the cost of
      // admitting excluded/ambiguous candidates instead of hiding the effect.
      break;
    }
    default:
      break;
  }

  return { raw: clonedRaw, enrichment: clonedEnrichment };
}

export async function evaluateLead(
  entry: GoldenLeadEntry,
  variant: AblationVariant = 'full',
  dryRun = false
): Promise<EvalResult> {
  const startTime = Date.now();
  const { raw: rawInput, enrichment: enrichmentInput, humanNotes } = entry;
  const referenceScore = entry.labels
    ? (entry.labels.scoreRange.min + entry.labels.scoreRange.max) / 2
    : entry.humanScore ?? 50;

  const { raw, enrichment } = prepareAblationFixtures(rawInput, enrichmentInput, variant);

  if (dryRun) {
    // Deterministic mock evaluation for offline testing
    const baseScore = entry.humanScore ?? (entry.labels ? (entry.labels.scoreRange.min + entry.labels.scoreRange.max) / 2 : 50);
    const mockScoringScore = Math.max(0, Math.min(100, Math.round(baseScore + (entry.raw.placeId?.length || 0) % 5 - 2)));
    const mockArbiterScore =
      variant === 'without_arbiter'
        ? mockScoringScore
        : entry.labels?.overallLeadQuality === 'reject'
        ? Math.min(mockScoringScore, 20)
        : mockScoringScore;

    const finalAgentScore = mockArbiterScore;
    const scoreInRange = entry.labels
      ? finalAgentScore >= entry.labels.scoreRange.min && finalAgentScore <= entry.labels.scoreRange.max
      : null;
    const error = entry.labels
      ? scoreInRange
        ? 0
        : Math.min(Math.abs(finalAgentScore - entry.labels.scoreRange.min), Math.abs(finalAgentScore - entry.labels.scoreRange.max))
      : Math.abs(finalAgentScore - referenceScore);
    const referenceQualified = entry.labels
      ? entry.labels.scoreRange.min >= 60
        ? true
        : entry.labels.scoreRange.max < 60
        ? false
        : null
      : referenceScore >= 60;
    const thresholdMatch = referenceQualified === null ? false : (finalAgentScore >= 60) === referenceQualified;

    return {
      id: entry.id,
      name: raw.name,
      category: raw.category || 'Local Business',
      city: raw.city || raw.address,
      humanScore: referenceScore,
      humanNotes: humanNotes || '',
      scoringScore: mockScoringScore,
      priority: calculateSalesPriority(finalAgentScore, 85, leadIsDisqualified(raw), getIndustryProfile(raw.category || '')?.minViableScore ?? Number(process.env.REJECT_BELOW_SCORE ?? 45)),
      evidenceConfidence: 85,
      scoringSubscores: {
        websiteOpportunity: 20,
        commercialValue: 15,
        abilityToPay: 12,
        buyingIntentTiming: 12,
        reachability: 8,
        decisionMakerAccess: 8,
        serviceFit: 5,
      },
      scoringReasoning: 'Dry-run offline mock scoring reasoning.',
      arbiterAgrees: mockArbiterScore === mockScoringScore,
      arbiterAdjustedScore: mockArbiterScore === mockScoringScore ? null : mockArbiterScore,
      arbiterFlags: [],
      arbiterReasoning: 'Dry-run offline arbiter reasoning.',
      arithmeticMismatch: false,
      finalAgentScore,
      error,
      thresholdMatch,
      scoreInRange,
      structuredLabels: Boolean(entry.labels),
      latencyMs: Date.now() - startTime,
    };
  }

  // Live Multi-Agent Evaluation. Buyer Intelligence is part of the full
  // pipeline and must be explicitly omitted in its ablation; otherwise the
  // comparison would measure two identical scoring calls.
  const buyerIntelligence = variant === 'without_buyer_intelligence'
    ? undefined
    : await runBuyerIntelligenceAgent(raw, enrichment);
  const scoring = await runScoringAgent(raw, enrichment, buyerIntelligence);
  let finalAgentScore = scoring.score;
  let arbiterAgrees = true;
  let arbiterAdjustedScore: number | null = null;
  let arbiterFlags: string[] | undefined;
  let arbiterReasoning = 'Arbiter bypassed in without_arbiter variant.';

  if (variant !== 'without_arbiter') {
    const arbiter = await runArbiterAgent(raw, enrichment, scoring);
    arbiterAgrees = arbiter.agrees;
    arbiterAdjustedScore = arbiter.adjustedScore;
    arbiterFlags = arbiter.flags;
    arbiterReasoning = arbiter.reasoning;
    finalAgentScore = !arbiter.agrees && arbiter.adjustedScore !== null ? arbiter.adjustedScore : scoring.score;
  }

  const scoreInRange = entry.labels
    ? finalAgentScore >= entry.labels.scoreRange.min && finalAgentScore <= entry.labels.scoreRange.max
    : null;
  const error = entry.labels
    ? scoreInRange
      ? 0
      : Math.min(Math.abs(finalAgentScore - entry.labels.scoreRange.min), Math.abs(finalAgentScore - entry.labels.scoreRange.max))
    : Math.abs(finalAgentScore - referenceScore);
  const referenceQualified = entry.labels
    ? entry.labels.scoreRange.min >= 60
      ? true
      : entry.labels.scoreRange.max < 60
      ? false
      : null
    : referenceScore >= 60;
  const thresholdMatch = referenceQualified === null ? false : (finalAgentScore >= 60) === referenceQualified;

  const disqualified = leadIsDisqualified(raw);

  return {
    id: entry.id,
    name: raw.name,
    category: raw.category || 'Local Business',
    city: raw.city || raw.address,
    humanScore: referenceScore,
    humanNotes: humanNotes || '',
    scoringScore: scoring.score,
    priority: calculateSalesPriority(finalAgentScore, scoring.evidenceConfidence, disqualified, getIndustryProfile(raw.category || '')?.minViableScore ?? Number(process.env.REJECT_BELOW_SCORE ?? 45)),
    evidenceConfidence: scoring.evidenceConfidence,
    scoringSubscores: {
      websiteOpportunity: scoring.websiteOpportunityScore ?? scoring.needScore,
      commercialValue: scoring.commercialValueScore ?? 10,
      abilityToPay: scoring.abilityToPayScore ?? scoring.viabilityScore,
      buyingIntentTiming: scoring.buyingIntentTimingScore ?? scoring.timingScore,
      reachability: scoring.directReachabilityScore ?? 8,
      decisionMakerAccess: scoring.decisionMakerAccessScore ?? 8,
      serviceFit: scoring.serviceFitScore ?? 5,
    },
    scoringReasoning: scoring.reasoning,
    arbiterAgrees,
    arbiterAdjustedScore,
    arbiterFlags,
    arbiterReasoning,
    arithmeticMismatch: false,
    finalAgentScore,
    error,
    thresholdMatch,
    scoreInRange,
    structuredLabels: Boolean(entry.labels),
    latencyMs: Date.now() - startTime,
  };
}

export function computeVariantMetrics(results: EvalResult[], variant: AblationVariant): VariantMetrics {
  const totalError = results.reduce((acc, r) => acc + r.error, 0);
  const meanAbsoluteError = Number((totalError / (results.length || 1)).toFixed(2));
  const thresholdMatches = results.filter((r) => r.thresholdMatch).length;
  const thresholdAgreementRate = Number(((thresholdMatches / (results.length || 1)) * 100).toFixed(1));

  const relevant = (r: EvalResult) => r.humanScore >= 60;
  const scoreOf = (r: EvalResult) => r.finalAgentScore;
  const relevanceOf = (r: EvalResult) => r.humanScore;

  const pAt5 = Number(((precisionAtK(results, 5, scoreOf, relevant) || 0) * 100).toFixed(1));
  const pAt10 = Number(((precisionAtK(results, 10, scoreOf, relevant) || 0) * 100).toFixed(1));
  const pAt20 = Number(((precisionAtK(results, 20, scoreOf, relevant) || 0) * 100).toFixed(1));
  const rAt10 = Number(((recallAtK(results, 10, scoreOf, relevant) || 0) * 100).toFixed(1));
  const rAt20 = Number(((recallAtK(results, 20, scoreOf, relevant) || 0) * 100).toFixed(1));

  const top10Ndcg = ndcgAtK(results, 10, scoreOf, relevanceOf);
  const top20Ndcg = ndcgAtK(results, 20, scoreOf, relevanceOf);

  const falsePositives = results.filter((r) => r.finalAgentScore >= 60 && r.humanScore < 60).length;
  const falseNegatives = results.filter((r) => r.finalAgentScore < 60 && r.humanScore >= 60).length;

  const avgLatency = Math.round(results.reduce((acc, r) => acc + r.latencyMs, 0) / (results.length || 1));

  return {
    variant,
    sampleCount: results.length,
    meanAbsoluteError,
    thresholdAgreementRate,
    pAt5,
    pAt10,
    pAt20,
    rAt10,
    rAt20,
    top10Ndcg,
    top20Ndcg,
    falsePositives,
    falseNegatives,
    avgLatencyMs: avgLatency,
    totalTokensUsed: 'unknown', // Reported as unknown unless provider live telemetry is provided
    estimatedCostUsd: 'unknown',
  };
}

export async function runEvaluation() {
  const datasetPath = path.resolve(process.cwd(), 'eval/golden-leads.json');
  if (!fs.existsSync(datasetPath)) {
    console.error(`[Eval] Golden dataset file not found at ${datasetPath}`);
    process.exit(1);
  }

  const allDataset = loadGoldenDataset(datasetPath) as unknown as GoldenLeadEntry[];
  const validation = loadAndValidateGoldenDataset(datasetPath);

  const args = process.argv.slice(2);
  const isSmokeTest = args.includes('--include-synthetic') || args.includes('--smoke-test');
  const isDryRun = args.includes('--dry-run');
  const variantArg = (args.find((a) => a.startsWith('--variant='))?.split('=')[1] as AblationVariant) || 'full';

  console.log(`\n========================================================================`);
  console.log(` PROSPERA ENGINE — SCIENTIFIC EVALUATION & ABLATION HARNESS`);
  console.log(`========================================================================`);
  console.log(
    ` Dataset Provenance: ${validation.tiers.adjudicated} Adjudicated | ${validation.tiers.reviewed} Reviewed | ${validation.tiers.provisional} Provisional | ${validation.tiers.synthetic} Synthetic | Total: ${validation.total}`
  );

  // Default evaluation strictly uses Reviewed / Adjudicated records!
  const targetDataset = isSmokeTest
    ? allDataset
    : getEvaluatableSubset(allDataset, { includeProvisional: false, includeSynthetic: false }) as unknown as GoldenLeadEntry[];

  if (targetDataset.length === 0) {
    throw new Error(
      'No reviewed/adjudicated evaluation records are available. Evaluation is fail-closed; add human-reviewed data or run an explicit smoke test.'
    );
  }

  if (targetDataset.length < 300 && !isSmokeTest) {
    console.warn(
      `\n⚠️  WARNING: Reviewed/Adjudicated cohort currently contains ${targetDataset.length} records (<300 target).`
    );
    console.warn(
      `   Headline metrics reflect only verified human-reviewed data. Synthetic/provisional records are excluded.`
    );
    console.warn(`   Run with '--include-synthetic' for pipeline smoke testing across all 700 records.\n`);
  }

  console.log(` Evaluating ${targetDataset.length} leads under Variant: '${variantArg}' (DryRun: ${isDryRun})...\n`);

  const results: EvalResult[] = [];
  for (let i = 0; i < targetDataset.length; i++) {
    const entry = targetDataset[i];
    process.stdout.write(`[${i + 1}/${targetDataset.length}] Evaluating: ${entry.raw.name}... `);
    try {
      const res = await evaluateLead(entry, variantArg, isDryRun);
      results.push(res);
      console.log(`Done. Ref: ${res.humanScore} | AI: ${res.finalAgentScore} (Δ ${res.error} pts)`);
      if (!isDryRun) await new Promise((r) => setTimeout(r, 600));
    } catch (err: any) {
      console.log(`FAILED (${err.message})`);
    }
  }

  const metrics = computeVariantMetrics(results, variantArg);

  if (results.length === 0) {
    throw new Error('No evaluation cases completed successfully; refusing to publish empty metrics.');
  }

  console.log(`\n========================================================================`);
  console.log(` EVALUATION SUMMARY METRICS [Variant: ${variantArg}]`);
  console.log(`========================================================================`);
  console.log(` Leads Evaluated:              ${metrics.sampleCount}`);
  console.log(` Mean Absolute Error (MAE):     ${metrics.meanAbsoluteError} points (0-100 scale)`);
  console.log(` Threshold Agreement (>=60):    ${metrics.thresholdAgreementRate}%`);
  console.log(` Precision@5 / @10 / @20:       ${metrics.pAt5}% / ${metrics.pAt10}% / ${metrics.pAt20}%`);
  console.log(` Recall@10 / @20:               ${metrics.rAt10}% / ${metrics.rAt20}%`);
  console.log(
    ` NDCG@10 / @20:                 ${metrics.top10Ndcg ? metrics.top10Ndcg.toFixed(3) : 'n/a'} / ${
      metrics.top20Ndcg ? metrics.top20Ndcg.toFixed(3) : 'n/a'
    }`
  );
  console.log(` False Positives / Negatives:   ${metrics.falsePositives} / ${metrics.falseNegatives}`);
  console.log(` Average Agent Latency:         ${metrics.avgLatencyMs} ms`);
  console.log(
    ` Telemetry Token Usage:         ${metrics.totalTokensUsed} (Provider telemetry absent in standard mode)`
  );
  console.log(
    ` Telemetry Estimated Cost:      ${metrics.estimatedCostUsd} (Provider cost reported as unknown when unmetered)`
  );
  console.log(`========================================================================\n`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname)) {
  runEvaluation().catch((err) => {
    console.error('[Eval] Unhandled error:', err);
    process.exit(1);
  });
}
