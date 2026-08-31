import { BuyerIntelligenceOutput, DecisionSummary, EnrichmentOutput, HarvestedSignal, RawLeadData, ScoringOutput, SignalHarvestOutput } from '../../src/types';

function quoteFromSignal(signal?: HarvestedSignal): string | null {
  const value = signal?.value as any;
  const quote = value?.topQuote || value?.quotes?.[0]?.quotedText;
  return typeof quote === 'string' && quote.trim() ? quote.trim() : null;
}

function cleanQuote(value: string): string {
  const text = value.replace(/\s+/g, ' ').trim();
  return text.length > 180 ? `${text.slice(0, 177)}...` : text;
}

/** Builds the operator fact sheet from deterministic evidence, not LLM prose. */
export function buildDecisionSummary(input: {
  raw: RawLeadData;
  enrichment?: EnrichmentOutput;
  harvest?: SignalHarvestOutput;
  scoring?: ScoringOutput;
  buyerIntelligence?: BuyerIntelligenceOutput;
  contactability?: string | null;
  estimatedDealValue?: number;
  monthlyFee?: number;
}): DecisionSummary {
  const signals = input.harvest?.signals || [];
  const painSignal = signals.filter((signal) => signal.kind === 'pain').sort((a, b) => b.weight - a.weight)[0];
  const moneySignal = signals.filter((signal) => signal.kind === 'money').sort((a, b) => b.weight - a.weight)[0];
  const reviewQuote = quoteFromSignal(painSignal) || (input.raw.publicReviewSnippets || [])
    .filter((review) => (review.rating || 5) <= 3 && review.text?.trim())
    .map((review) => review.text.trim())[0];
  const dealValue = Math.max(1, input.estimatedDealValue || 0);
  const monthlyFee = Math.max(1, input.monthlyFee || 0);
  const latestReviewAt = input.raw.reviewMonitoring?.latestReviewAt;
  const parsedLatestReviewAt = latestReviewAt ? Date.parse(latestReviewAt) : NaN;
  const daysSinceReview = Number.isFinite(parsedLatestReviewAt)
    ? Math.max(0, Math.floor((Date.now() - parsedLatestReviewAt) / 86400000))
    : null;
  const changeSignal = signals.filter((signal) => signal.kind === 'change').sort((a, b) => b.weight - a.weight)[0];
  const contactability = input.contactability || 'C0';

  return {
    door: painSignal?.type || 'no_current_inquiry_loss_door',
    doorQuote: reviewQuote ? `"${cleanQuote(reviewQuote)}"` : painSignal?.detail || 'No quote-level pain evidence collected.',
    moneyProof: moneySignal
      ? `${moneySignal.type}: ${moneySignal.detail}`
      : 'No direct money proof observed; commercial fit remains unconfirmed.',
    painEvidence: painSignal ? `${painSignal.type}: ${painSignal.detail}` : 'No qualifying pain signal observed.',
    contactabilityRung: contactability,
    whyNow: changeSignal
      ? `${changeSignal.type} is active${changeSignal.expiresAt ? ` until ${new Date(changeSignal.expiresAt).toLocaleDateString()}` : ''}.`
      : daysSinceReview !== null
      ? `Latest observed review activity was ${daysSinceReview} day${daysSinceReview === 1 ? '' : 's'} ago.`
      : 'No time-sensitive trigger observed.',
    oneExtraCustomerMath: `At an estimated customer value of $${Math.round(dealValue).toLocaleString()}, one customer covers approximately ${Math.max(1, Math.round(dealValue / monthlyFee))} month${Math.round(dealValue / monthlyFee) === 1 ? '' : 's'} of the $${Math.round(monthlyFee).toLocaleString()}/month fee.`,
  };
}
