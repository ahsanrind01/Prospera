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

function assert(condition: boolean, message: string): void {
  if (!condition) throw new Error(message);
  console.log(`[PASS] ${message}`);
}

const rows = [
  { id: 'a', predicted: 95, actual: 100 },
  { id: 'b', predicted: 80, actual: 75 },
  { id: 'c', predicted: 60, actual: 55 },
  { id: 'd', predicted: 20, actual: 10 },
];

assert(pearsonCorrelation(rows) !== null && pearsonCorrelation(rows)! > 0.99, 'Pearson detects strong score agreement');
assert(spearmanCorrelation(rows) !== null && spearmanCorrelation(rows)! > 0.99, 'Spearman detects identical ordering');
assert(kendallTauB(rows) !== null && kendallTauB(rows)! > 0.99, 'Kendall detects identical ordering');
assert(pairwiseRankingAgreement(rows).agreement === 1, 'Pairwise ranking agreement reaches 100% for identical ordering');
assert(precisionAtK(rows, 2, (row) => row.predicted, (row) => row.actual >= 60) === 1, 'Precision@2 is correct');
assert(recallAtK(rows, 2, (row) => row.predicted, (row) => row.actual >= 60) === 1, 'Recall@2 is correct');
assert(ndcgAtK(rows, 3, (row) => row.predicted, (row) => row.actual) !== null && ndcgAtK(rows, 3, (row) => row.predicted, (row) => row.actual)! > 0.99, 'NDCG rewards the correct graded ordering');
const calibration = calibrationSummary(rows, 20);
assert(calibration.sampleSize === 4, 'Calibration records the sample size');
assert(calibration.monotonicityViolations === 0, 'Calibration detects monotonic score bands');
console.log('Ranking metric tests passed.');
