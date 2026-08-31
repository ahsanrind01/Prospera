import { HarvestedSignal } from '../../src/types';
import { AngleOutput } from './types';

export function tokenize(text: string): Set<string> {
  return new Set((text.toLowerCase().match(/[a-z0-9]+/g) || []).filter((token) => token.length >= 4));
}

export function overlapCount(a: Set<string>, b: Set<string>): number {
  let count = 0;
  for (const token of a) if (b.has(token)) count += 1;
  return count;
}

/** Numbers, tolerant of commas and a trailing percent, normalized for comparison. */
export function extractNumbers(text: string): string[] {
  return (text.match(/\d[\d,]*(?:\.\d+)?%?/g) || []).map((token) => token.replace(/,/g, '').replace(/%$/, ''));
}

/**
 * Deterministic grounding guard. Every number in the pitch/headline must appear
 * in a supplied signal, and the headline fact must restate a supplied signal
 * (not introduce a new claim). Returns feedback for the single retry.
 */
export function groundOfferText(pitchAngle: string, proofHeadlineFact: string, signals: HarvestedSignal[]): { ok: boolean; feedback: string } {
  const supportedText = signals.map((signal) => `${signal.detail} ${signal.value !== undefined ? JSON.stringify(signal.value) : ''}`).join(' ');
  const supportedNumbers = new Set(extractNumbers(supportedText));
  const claimNumbers = [...extractNumbers(pitchAngle), ...extractNumbers(proofHeadlineFact)];
  const inventedNumbers = Array.from(new Set(claimNumbers.filter((number) => !supportedNumbers.has(number))));

  const detailTokenSets = signals.map((signal) => tokenize(signal.detail));
  const headlineTokens = tokenize(proofHeadlineFact);
  const headlineGrounded = signals.length === 0 ? false : detailTokenSets.some((tokens) => overlapCount(tokens, headlineTokens) >= 2);

  const problems: string[] = [];
  if (inventedNumbers.length > 0) {
    problems.push(`These numbers appear in your text but in no supplied signal: ${inventedNumbers.join(', ')}. Remove them or restate only numbers that appear verbatim in the supplied facts.`);
  }
  if (!headlineGrounded) {
    problems.push('proofHeadlineFact must restate one of the supplied signal facts, not introduce a new claim.');
  }
  return { ok: problems.length === 0, feedback: problems.join(' ') };
}

/** Deterministic fallback angle built from the single highest-weight pain signal. */
export function buildTemplateAngle(signals: HarvestedSignal[]): AngleOutput {
  const byWeightDesc = [...signals].sort((a, b) => b.weight - a.weight);
  const topPain = byWeightDesc.find((signal) => signal.kind === 'pain') || byWeightDesc[0];
  const fact = topPain ? topPain.detail : 'A capture gap was identified from the available signals.';
  return {
    pitchAngle: fact,
    proofHeadlineFact: fact,
    supportingFacts: byWeightDesc.slice(0, 3).map((signal) => signal.detail),
    reasoning: 'Deterministic template fallback: the model output could not be grounded in the harvested signals, so the highest-weight pain signal was restated verbatim.',
  };
}
