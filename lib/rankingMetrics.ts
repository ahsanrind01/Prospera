export interface RankedMetricRow {
  predicted: number;
  actual: number;
}

export interface CalibrationBin {
  lower: number;
  upper: number;
  count: number;
  averagePredicted: number;
  averageActual: number;
  absoluteGap: number;
}

function finitePairs(rows: RankedMetricRow[]): RankedMetricRow[] {
  return rows.filter((row) => Number.isFinite(row.predicted) && Number.isFinite(row.actual));
}

function averageRank(values: number[]): number[] {
  const indexed = values.map((value, index) => ({ value, index })).sort((a, b) => a.value - b.value);
  const ranks = new Array<number>(values.length);
  let cursor = 0;
  while (cursor < indexed.length) {
    let end = cursor + 1;
    while (end < indexed.length && indexed[end].value === indexed[cursor].value) end++;
    const rank = (cursor + 1 + end) / 2;
    for (let i = cursor; i < end; i++) ranks[indexed[i].index] = rank;
    cursor = end;
  }
  return ranks;
}

export function pearsonCorrelation(rows: RankedMetricRow[]): number | null {
  const data = finitePairs(rows);
  if (data.length < 2) return null;
  const x = data.map((row) => row.predicted);
  const y = data.map((row) => row.actual);
  const xMean = x.reduce((a, b) => a + b, 0) / x.length;
  const yMean = y.reduce((a, b) => a + b, 0) / y.length;
  const numerator = x.reduce((sum, value, index) => sum + (value - xMean) * (y[index] - yMean), 0);
  const xDenominator = Math.sqrt(x.reduce((sum, value) => sum + (value - xMean) ** 2, 0));
  const yDenominator = Math.sqrt(y.reduce((sum, value) => sum + (value - yMean) ** 2, 0));
  return xDenominator === 0 || yDenominator === 0 ? null : numerator / (xDenominator * yDenominator);
}

export function spearmanCorrelation(rows: RankedMetricRow[]): number | null {
  const data = finitePairs(rows);
  if (data.length < 2) return null;
  return pearsonCorrelation(data.map((row, index) => ({
    predicted: averageRank(data.map((item) => item.predicted))[index],
    actual: averageRank(data.map((item) => item.actual))[index],
  })));
}

export function kendallTauB(rows: RankedMetricRow[]): number | null {
  const data = finitePairs(rows);
  if (data.length < 2) return null;
  let concordant = 0;
  let discordant = 0;
  let tiesPredicted = 0;
  let tiesActual = 0;
  for (let i = 0; i < data.length; i++) {
    for (let j = i + 1; j < data.length; j++) {
      const dx = data[i].predicted - data[j].predicted;
      const dy = data[i].actual - data[j].actual;
      if (dx === 0 && dy === 0) continue;
      if (dx === 0) tiesPredicted++;
      else if (dy === 0) tiesActual++;
      else if (dx * dy > 0) concordant++;
      else discordant++;
    }
  }
  const denominator = Math.sqrt((concordant + discordant + tiesPredicted) * (concordant + discordant + tiesActual));
  return denominator === 0 ? null : (concordant - discordant) / denominator;
}

export function pairwiseRankingAgreement(rows: RankedMetricRow[]): { agreement: number | null; comparablePairs: number; correctPairs: number } {
  const data = finitePairs(rows);
  let comparablePairs = 0;
  let correctPairs = 0;
  for (let i = 0; i < data.length; i++) {
    for (let j = i + 1; j < data.length; j++) {
      const actualDirection = Math.sign(data[i].actual - data[j].actual);
      if (actualDirection === 0) continue;
      comparablePairs++;
      if (Math.sign(data[i].predicted - data[j].predicted) === actualDirection) correctPairs++;
    }
  }
  return { agreement: comparablePairs ? correctPairs / comparablePairs : null, comparablePairs, correctPairs };
}

export function precisionAtK<T>(rows: T[], k: number, score: (row: T) => number, relevant: (row: T) => boolean): number | null {
  if (!rows.length || k <= 0) return null;
  const top = [...rows].sort((a, b) => score(b) - score(a)).slice(0, Math.min(k, rows.length));
  return top.length ? top.filter(relevant).length / top.length : null;
}

export function recallAtK<T>(rows: T[], k: number, score: (row: T) => number, relevant: (row: T) => boolean): number | null {
  if (!rows.length || k <= 0) return null;
  const totalRelevant = rows.filter(relevant).length;
  if (!totalRelevant) return null;
  const top = [...rows].sort((a, b) => score(b) - score(a)).slice(0, Math.min(k, rows.length));
  return top.filter(relevant).length / totalRelevant;
}

function discountedGain(relevance: number[]): number {
  return relevance.reduce((sum, value, index) => sum + (2 ** Math.max(0, value) - 1) / Math.log2(index + 2), 0);
}

export function ndcgAtK<T>(rows: T[], k: number, score: (row: T) => number, relevance: (row: T) => number): number | null {
  if (!rows.length || k <= 0) return null;
  const predicted = [...rows].sort((a, b) => score(b) - score(a)).slice(0, Math.min(k, rows.length)).map(relevance);
  const ideal = [...rows].sort((a, b) => relevance(b) - relevance(a)).slice(0, Math.min(k, rows.length)).map(relevance);
  const idealGain = discountedGain(ideal);
  return idealGain === 0 ? null : discountedGain(predicted) / idealGain;
}

export function calibrationBins(rows: RankedMetricRow[], binSize: number = 10): CalibrationBin[] {
  const data = finitePairs(rows);
  const bins: CalibrationBin[] = [];
  for (let lower = 0; lower < 100; lower += binSize) {
    const upper = Math.min(100, lower + binSize);
    const selected = data.filter((row) => row.predicted >= lower && (row.predicted < upper || (upper === 100 && row.predicted <= upper)));
    if (!selected.length) continue;
    const averagePredicted = selected.reduce((sum, row) => sum + row.predicted, 0) / selected.length;
    const averageActual = selected.reduce((sum, row) => sum + row.actual, 0) / selected.length;
    bins.push({ lower, upper, count: selected.length, averagePredicted, averageActual, absoluteGap: Math.abs(averagePredicted - averageActual) });
  }
  return bins;
}

export function calibrationSummary(rows: RankedMetricRow[], binSize: number = 10) {
  const data = finitePairs(rows);
  const bins = calibrationBins(data, binSize);
  const total = data.length || 1;
  const meanAbsoluteCalibrationError = bins.reduce((sum, bin) => sum + bin.absoluteGap * bin.count, 0) / total;
  let monotonicityViolations = 0;
  for (let i = 1; i < bins.length; i++) if (bins[i].averageActual < bins[i - 1].averageActual) monotonicityViolations++;
  return { bins, meanAbsoluteCalibrationError, monotonicityViolations, sampleSize: data.length };
}
