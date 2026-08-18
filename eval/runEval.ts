import fs from 'fs';
import path from 'path';
import dotenv from 'dotenv';
import { runScoringAgent } from '../agents/scoring';
import { runArbiterAgent } from '../agents/arbiter';
import { EnrichmentOutput, RawLeadData } from '../src/types';

// Load server environment variables
dotenv.config();

interface GoldenLeadEntry {
  id: string;
  raw: RawLeadData;
  enrichment: EnrichmentOutput;
  humanScore: number;
  humanNotes: string;
}

interface EvalResult {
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
  finalAgentScore: number;
  error: number;
  thresholdMatch: boolean; // qualifying threshold (60) agreement
}

function calculatePrecisionAtK(results: EvalResult[], k: number, threshold: number = 60): number {
  if (results.length < k) k = results.length;
  // Sort by AI score descending
  const topAI = [...results].sort((a, b) => b.finalAgentScore - a.finalAgentScore).slice(0, k);
  const truePositives = topAI.filter((r) => r.humanScore >= threshold).length;
  return (truePositives / k) * 100;
}

async function runEvaluation() {
  const datasetPath = path.resolve(process.cwd(), 'eval/golden-leads.json');
  if (!fs.existsSync(datasetPath)) {
    console.error(`[Eval] Golden dataset file not found at ${datasetPath}`);
    process.exit(1);
  }

  const dataset: GoldenLeadEntry[] = JSON.parse(fs.readFileSync(datasetPath, 'utf-8'));
  console.log(`\n========================================================================`);
  console.log(` PROSPERA ENGINE — 100-POINT SALES OPPORTUNITY EVALUATION HARNESS`);
  console.log(` Evaluating ${dataset.length} reference leads across 7 dimensions...`);
  console.log(` Model: ${process.env.GEMINI_MODEL || 'gemini-3.1-flash-lite'}`);
  console.log(` Qualifying Threshold: 60 / 100`);
  console.log(`========================================================================\n`);

  const results: EvalResult[] = [];

  for (let i = 0; i < dataset.length; i++) {
    const entry = dataset[i];
    const { raw, enrichment, humanScore, humanNotes } = entry;
    process.stdout.write(`[${i + 1}/${dataset.length}] Evaluating: ${raw.name} (${raw.city || raw.address})... `);

    try {
      // 1. Run Scoring Agent
      const scoring = await runScoringAgent(raw, enrichment);

      // 2. Run Arbiter Agent
      const arbiter = await runArbiterAgent(raw, enrichment, scoring);

      const finalAgentScore = !arbiter.agrees && arbiter.adjustedScore !== null ? arbiter.adjustedScore : scoring.score;
      const error = Math.abs(finalAgentScore - humanScore);
      const thresholdMatch = (finalAgentScore >= 60 && humanScore >= 60) || (finalAgentScore < 60 && humanScore < 60);

      results.push({
        id: entry.id,
        name: raw.name,
        category: raw.category || 'Local Business',
        city: raw.city || raw.address,
        humanScore,
        humanNotes,
        scoringScore: scoring.score,
        priority: scoring.priority,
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
        arbiterAgrees: arbiter.agrees,
        arbiterAdjustedScore: arbiter.adjustedScore,
        arbiterFlags: arbiter.flags,
        arbiterReasoning: arbiter.reasoning,
        finalAgentScore,
        error,
        thresholdMatch,
      });

      console.log(`Done. Human: ${humanScore} | Agent: ${finalAgentScore} (Δ ${error} pts, Pri: ${scoring.priority})`);
      // Small pause to respect RPM limits
      await new Promise((r) => setTimeout(r, 600));
    } catch (err: any) {
      console.log(`FAILED (${err.message})`);
    }
  }

  if (results.length === 0) {
    console.error('No leads were evaluated successfully.');
    process.exit(1);
  }

  // Calculate Core Metrics
  const totalError = results.reduce((acc, r) => acc + r.error, 0);
  const meanAbsoluteError = (totalError / results.length).toFixed(2);
  const thresholdMatches = results.filter((r) => r.thresholdMatch).length;
  const thresholdAgreementRate = ((thresholdMatches / results.length) * 100).toFixed(1);

  // Ranking & Precision Metrics
  const pAt5 = calculatePrecisionAtK(results, 5).toFixed(1);
  const pAt10 = calculatePrecisionAtK(results, 10).toFixed(1);
  const pAt20 = calculatePrecisionAtK(results, 20).toFixed(1);

  // False Positives & False Negatives
  const falsePositives = results.filter((r) => r.finalAgentScore >= 60 && r.humanScore < 60);
  const falseNegatives = results.filter((r) => r.finalAgentScore < 60 && r.humanScore >= 60);

  console.log(`\n========================================================================`);
  console.log(` EVALUATION SUMMARY METRICS`);
  console.log(`========================================================================`);
  console.log(` Total Leads Evaluated:         ${results.length}`);
  console.log(` Mean Absolute Error (MAE):     ${meanAbsoluteError} points (on 0-100 scale)`);
  console.log(` Threshold Agreement (>=60):    ${thresholdAgreementRate}% (${thresholdMatches}/${results.length} leads matching qualification)`);
  console.log(` Precision@5 (Top 5 leads):     ${pAt5}%`);
  console.log(` Precision@10 (Top 10 leads):   ${pAt10}%`);
  console.log(` Precision@20 (Top 20 leads):   ${pAt20}%`);
  console.log(` False Positives (AI >=60, Human <60): ${falsePositives.length}`);
  console.log(` False Negatives (AI <60, Human >=60): ${falseNegatives.length}`);
  console.log(`========================================================================\n`);

  // Sort by error descending to display the top 5 worst disagreements
  const sortedByDisagreement = [...results].sort((a, b) => b.error - a.error);
  const topDisagreements = sortedByDisagreement.slice(0, 5);

  console.log(`------------------------------------------------------------------------`);
  console.log(` TOP ${topDisagreements.length} LARGEST EVALUATION DISAGREEMENTS (Audit Trail)`);
  console.log(`------------------------------------------------------------------------`);

  topDisagreements.forEach((d, idx) => {
    console.log(`\n[#${idx + 1}] ${d.name} (${d.category} · ${d.city})`);
    console.log(`    Human Ground Truth:  ${d.humanScore}/100`);
    console.log(`    Scoring Agent:       ${d.scoringScore}/100 [Priority: ${d.priority}, Conf: ${d.evidenceConfidence}%]`);
    console.log(`    7-Dimension Breakdown: Opp: ${d.scoringSubscores.websiteOpportunity}/25, Comm: ${d.scoringSubscores.commercialValue}/20, Pay: ${d.scoringSubscores.abilityToPay}/15, Timing: ${d.scoringSubscores.buyingIntentTiming}/15, Reach: ${d.scoringSubscores.reachability}/10, DM: ${d.scoringSubscores.decisionMakerAccess}/10, Fit: ${d.scoringSubscores.serviceFit}/5`);
    console.log(`    Arbiter Decision:    ${d.arbiterAgrees ? 'Agreed' : `Overturned to ${d.arbiterAdjustedScore}/100`}`);
    if (d.arbiterFlags && d.arbiterFlags.length > 0) {
      console.log(`    Arbiter Flags:       ${d.arbiterFlags.join('; ')}`);
    }
    console.log(`    Final Agent Score:   ${d.finalAgentScore}/100 (Delta Error: ${d.error} pts)`);
    console.log(`    Human Notes:         "${d.humanNotes}"`);
    console.log(`    Scoring Reasoning:   "${d.scoringReasoning}"`);
    if (!d.arbiterAgrees) {
      console.log(`    Arbiter Reasoning:   "${d.arbiterReasoning}"`);
    }
  });

  console.log(`\n========================================================================`);
  console.log(` Evaluation run finished successfully.`);
  console.log(`========================================================================\n`);
}

runEvaluation().catch((err) => {
  console.error('[Eval] Unhandled error:', err);
  process.exit(1);
});
