import { LLMClient } from '../../lib/core/llmClient';
import {
  BuyerIntelligenceOutput,
  CohortBenchmark,
  EnrichmentOutput,
  HarvestedSignal,
  LeadGenMode,
  LeadRecord,
  MoneySignalType,
  OfferAssessment,
  OfferTier,
  PainSignalType,
  ProofAssetSpec,
  ScoringOutput,
  SignalHarvestOutput,
} from '../../src/types';
import { getModeDefinition } from '../../lib/leadEngine/leadGenModes';
import { evaluateGates, UNCORROBORATED_REASON } from '../../lib/signals/moneyPainGates';
import { getBaseDealValue, getSaturationLevel, getInquiryPerishability } from '../../lib/leadEngine/industryProfiles';
import { REVIEWS_OFFER_COMPLIANCE, buildReputationScorecard } from '../../lib/leadEngine/reputationScorecard';
import { safePromptData } from '../enrichment/lib/untrustedContent';
import { MATURITY_MULTIPLIER, clamp, AngleOutput } from './types';
import { groundOfferText, buildTemplateAngle } from './grounding';

export async function runOfferStrategyAgent(
  lead: LeadRecord,
  enrichment: EnrichmentOutput,
  buyerIntelligence: BuyerIntelligenceOutput,
  scoring: ScoringOutput,
  harvest: SignalHarvestOutput,
  cohort: CohortBenchmark,
  mode: LeadGenMode
): Promise<OfferAssessment> {
  const modeDefinition = getModeDefinition(mode);
  const raw = lead.raw;
  const category = raw.category || '';
  const signals = harvest.signals;
  const moneyScore = harvest.moneyScore;
  const painScore = harvest.painScore;
  const has = (type: MoneySignalType | PainSignalType): boolean => signals.some((signal) => signal.type === type);
  const assessedAt = new Date().toISOString();

  // ---- Step 1 — deterministic deal value --------------------------------------
  const base = getBaseDealValue(category);
  let dealValue = base;
  dealValue *= MATURITY_MULTIPLIER[buyerIntelligence.businessMaturity] ?? 1.0;
  if (has('meta_sustained_ads')) dealValue *= 1.5;
  else if (has('meta_active_ads')) dealValue *= 1.3;
  if (has('multi_branch')) dealValue *= 1.4;
  if (has('ecommerce_platform')) dealValue *= 1.2;
  dealValue = clamp(dealValue, base * 0.5, base * 4);
  const estimatedDealValue = Math.max(0, Math.round(dealValue / 50) * 50);

  // ---- Step 2 — gates; failing any gate deprioritizes with NO LLM call --------
  const { gateResults, allPassed } = evaluateGates({
    mode,
    signals,
    harvest,
    enrichment,
    raw,
    estimatedDealValue,
    placeBusinessStatus: raw.businessStatus ?? null,
  });

  if (!allPassed) {
    const failing = gateResults.find((gate) => !gate.passed);
    return {
      mode,
      verdict: 'deprioritize',
      offerTier: null,
      primaryOffer: modeDefinition.primaryOfferFamily,
      pitchAngle: '',
      proofAssetSpec: null,
      estimatedDealValue,
      monthlyFeeTarget: modeDefinition.monthlyFeeTarget,
      moneyScore,
      painScore,
      gateResults,
      confidence: 0,
      reasoning: failing ? `Deprioritized at the ${failing.gate} gate: ${failing.reason}` : 'Deprioritized: a qualifying gate did not pass.',
      evidenceUsed: failing ? failing.evidence : [],
      assessedAt,
    };
  }

  const moneyGate = gateResults.find((gate) => gate.gate === 'money');
  const painGate = gateResults.find((gate) => gate.gate === 'pain');

  // ---- Step 3 — deterministic tier (first match wins) -------------------------
  const socialPlatformCount = enrichment.socialPlatformCount ?? 0;
  const maturity = buyerIntelligence.businessMaturity;
  let offerTier: OfferTier;
  if (moneyScore >= 60 && (has('meta_sustained_ads') || has('meta_active_ads')) && (maturity === 'established' || maturity === 'growing') && painScore >= 30) {
    offerTier = 'C';
  } else if (moneyScore >= 30 && (enrichment.hasWebsite === true || socialPlatformCount >= 1) && (enrichment.bookingDetectionStatus !== 'present' || has('no_booking_capability'))) {
    offerTier = 'B';
  } else {
    offerTier = 'A';
  }

  // Reviews override: the reviews offer is a wedge, not a retainer.
  let crisisFlag = false;
  if (mode === 'reviews') {
    const scorecard = buildReputationScorecard({ enrichment, place: null, cohort, reviewSnippets: raw.publicReviewSnippets });
    crisisFlag = scorecard.crisisFlag;
    if (moneyScore >= 60 && has('review_velocity_positive')) offerTier = 'C';
    else offerTier = crisisFlag ? 'B' : 'A';
  }

  // ---- Step 4 — deal-value floor (enforced within evaluateGates above) --------
  const floor = modeDefinition.dealValueFloorMultiple * modeDefinition.monthlyFeeTarget;
  if (estimatedDealValue < floor) {
    return {
      mode,
      verdict: 'deprioritize',
      offerTier: null,
      primaryOffer: modeDefinition.primaryOfferFamily,
      pitchAngle: '',
      proofAssetSpec: null,
      estimatedDealValue,
      monthlyFeeTarget: modeDefinition.monthlyFeeTarget,
      moneyScore,
      painScore,
      gateResults,
      confidence: 0,
      reasoning: `Deprioritized at the deal_value gate: estimatedDealValue ${estimatedDealValue} < floor ${floor}.`,
      evidenceUsed: [`floor=${floor}`, `estimated=${estimatedDealValue}`],
      assessedAt,
    };
  }

  // ---- Step 5 — the LLM writes ONLY the angle ---------------------------------
  const factList = signals
    .map((signal) => `- [${signal.kind}/${signal.type}] ${safePromptData('signal_detail', signal.detail, 300)} (observed ${signal.observedAt})`)
    .join('\n');

  const prompt = `You are the OFFER STRATEGY agent (the Decider) for Prospera. The commercial decision is ALREADY MADE deterministically; you only write the qualitative angle.

FIXED INPUTS (you may not change these):
- Offer family: ${modeDefinition.primaryOfferFamily}
- Assigned tier: ${offerTier}
- Lead-gen mode: ${mode}

SUPPLIED SIGNALS (the ONLY facts you may use):
${factList || '- (no signals supplied)'}

WRITE:
- pitchAngle: at most 60 words. Every sentence must be traceable to a supplied signal above.
- proofHeadlineFact: exactly one of the supplied facts, restated — never a new claim.
- supportingFacts: 2-4 short restatements of supplied facts.
- reasoning: one sentence on why this angle fits the assigned tier.

HARD RULES:
- No claims about revenue or profit. No invented numbers — only numbers that appear in the supplied signals.
- No invented competitor names. No praise. No design opinions.
- Do not recommend the tier or offer family; they are fixed inputs.
- If a fact is not in the supplied signals, you do not know it.`;

  const schema: Record<string, unknown> = {
    type: 'object',
    properties: {
      pitchAngle: { type: 'string', description: 'At most 60 words, every sentence traceable to a supplied signal.' },
      proofHeadlineFact: { type: 'string', description: 'One supplied fact restated, not a new claim.' },
      supportingFacts: { type: 'array', items: { type: 'string' } },
      reasoning: { type: 'string' },
    },
    required: ['pitchAngle', 'proofHeadlineFact', 'supportingFacts', 'reasoning'],
  };

  const systemInstruction = [
    'You are the OFFER STRATEGY agent in Prospera. You phrase an evidence-bound sales angle from a fixed set of facts. Always return valid JSON. Never invent facts, numbers, or names.',
    mode === 'reviews' ? `\n\n${REVIEWS_OFFER_COMPLIANCE}` : '',
  ].join('');

  // ---- Step 6 — validate, retry once, else deterministic template -------------
  let angle: AngleOutput;
  let templateFallback = false;
  try {
    const first = await LLMClient.generate<AngleOutput>('offer_strategy', prompt, schema, { temperature: 0, systemInstruction });
    let candidate = first;
    let grounding = groundOfferText(candidate?.pitchAngle || '', candidate?.proofHeadlineFact || '', signals);
    if (!grounding.ok) {
      const retryPrompt = `${prompt}\n\n[SYSTEM RETRY NOTICE]: Your previous response was rejected because:\n${grounding.feedback}\nReturn strictly valid JSON matching the schema and fix this specific issue.`;
      const second = await LLMClient.generate<AngleOutput>('offer_strategy', retryPrompt, schema, { temperature: 0, systemInstruction });
      candidate = second;
      grounding = groundOfferText(candidate?.pitchAngle || '', candidate?.proofHeadlineFact || '', signals);
    }
    if (!grounding.ok || !candidate?.pitchAngle || !candidate?.proofHeadlineFact) {
      templateFallback = true;
      angle = buildTemplateAngle(signals);
    } else {
      angle = {
        pitchAngle: candidate.pitchAngle,
        proofHeadlineFact: candidate.proofHeadlineFact,
        supportingFacts: Array.isArray(candidate.supportingFacts) ? candidate.supportingFacts : [],
        reasoning: candidate.reasoning || '',
      };
    }
  } catch {
    templateFallback = true;
    angle = buildTemplateAngle(signals);
  }

  // ---- Step 7 — deterministic confidence --------------------------------------
  const moneyCorroborated = Boolean(moneyGate?.passed) && moneyGate?.reason !== UNCORROBORATED_REASON;
  const painCorroborated = Boolean(painGate?.passed) && painGate?.reason !== UNCORROBORATED_REASON;

  let confidence = 50;
  if (moneyCorroborated && painCorroborated) {
    confidence += 20;
  } else if (moneyCorroborated || painCorroborated) {
    confidence += 10;
  } else {
    confidence -= 10;
  }

  if (moneyScore >= 60) {
    confidence += 15;
  } else if (moneyScore >= 30) {
    confidence += 5;
  }

  if (painScore >= 40) {
    confidence += 10;
  } else if (painScore >= 20) {
    confidence += 5;
  }

  if (getSaturationLevel(category) === 'high') {
    // Saturation raises the evidence bar without blocking strong,
    // independently corroborated money and pain evidence.
    const strongEvidence = moneyCorroborated && painCorroborated && moneyScore >= 30 && painScore >= 25;
    confidence -= strongEvidence ? 5 : 10;
  }
  if ((enrichment.featureDetectionConfidence ?? 1) < 0.5) confidence -= 10;
  if (templateFallback) confidence -= 20;
  if (mode === 'ai_agent') {
    const perishability = getInquiryPerishability(category);
    if (perishability === 'delayed' || perishability === 'none') confidence -= 10;
  }
  if (templateFallback) confidence = Math.min(confidence, 40);
  confidence = clamp(Math.round(confidence), 0, 100);

  const verdict: OfferAssessment['verdict'] = confidence < 45 ? 'review' : 'pursue';

  // ---- Step 8 — proof asset spec ----------------------------------------------
  let assetType: ProofAssetSpec['assetType'] = modeDefinition.defaultProofAsset;
  if (mode === 'reviews') assetType = 'reputation_scorecard';
  else if (has('ads_to_weak_landing')) assetType = 'ad_funnel_leak_diagram';
  const requiredSignalTypes = Array.from(new Set(signals.map((signal) => signal.type))) as Array<MoneySignalType | PainSignalType>;
  const proofAssetSpec: ProofAssetSpec = {
    assetType,
    headlineFact: angle.proofHeadlineFact,
    supportingFacts: angle.supportingFacts,
    requiredSignalTypes,
  };

  return {
    mode,
    verdict,
    offerTier,
    primaryOffer: modeDefinition.primaryOfferFamily,
    pitchAngle: angle.pitchAngle,
    proofAssetSpec,
    estimatedDealValue,
    monthlyFeeTarget: modeDefinition.monthlyFeeTarget,
    moneyScore,
    painScore,
    gateResults,
    confidence,
    reasoning: angle.reasoning || `Tier ${offerTier} ${modeDefinition.primaryOfferFamily} pitched on ${signals.length} harvested signal(s).`,
    evidenceUsed: signals.map((signal) => `${signal.type}: ${signal.detail}`),
    assessedAt,
  };
}
