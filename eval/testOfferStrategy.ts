import assert from 'node:assert/strict';
import { runOfferStrategyAgent } from '../agents/offerStrategy';
import { LLMClient } from '../lib/core/llmClient';
import { LeadGenMode } from '../src/types';

const raw: any = { placeId: 'p1', name: 'Fixture', address: 'Lahore', phone: '1', website: 'https://fixture.test', category: 'clinic', city: 'Lahore' };
const enrichment: any = { hasWebsite: true, websiteQuality: 'decent', signals: ['fixture'], summary: 'fixture', socialPlatformCount: 1, bookingDetectionStatus: 'not_detected', featureDetectionConfidence: 1, reviewIntelligence: { rating: 4.5, reviewCount: 50, unansweredNegativeReviewCount: 0, ownerResponseCoverage: 1, themes: [] } };
const lead: any = { id: 'l1', runId: 'r1', status: 'enriched', raw };
const buyer: any = { businessMaturity: 'established' };
const scoring: any = { score: 80 };
const makeHarvest = (signals: any[], mode: LeadGenMode = 'ai_agent') => ({ mode, signals, moneyScore: signals.filter((s: any) => s.kind === 'money').reduce((n: number, s: any) => n + s.weight, 0), painScore: signals.filter((s: any) => s.kind === 'pain').reduce((n: number, s: any) => n + s.weight, 0), stagesCompleted: ['stage0_local'] as Array<'stage0_local'>, skipped: [], harvestedAt: new Date().toISOString() });
const sig = (kind: string, type: string, weight: number) => ({ kind, type, weight, strength: 'strong', detail: `${type} observed`, source: 'operator', sourceUrl: 'https://evidence.test', observedAt: new Date().toISOString(), corroborated: true });
const original = (LLMClient as any).generate;
let calls = 0;
(LLMClient as any).generate = async () => { calls++; return { pitchAngle: 'Unanswered price enquiries are visible.', proofHeadlineFact: 'unanswered_price_comments observed', supportingFacts: ['meta_sustained_ads observed'], reasoning: 'evidence' }; };
try {
  const failing = await runOfferStrategyAgent(lead, enrichment, buyer, scoring, makeHarvest([sig('money', 'hiring_signal', 5)]), { available: false, category: 'clinic', city: 'Lahore', cohortSize: 0, medianRating: null, medianReviewCount: null, topThreeMedianRating: null, topThreeMedianReviewCount: null }, 'ai_agent');
  assert.equal(failing.verdict, 'deprioritize');
  assert.equal(calls, 0);
  const tierC = await runOfferStrategyAgent(lead, enrichment, buyer, scoring, makeHarvest([sig('money', 'meta_sustained_ads', 50), sig('money', 'meta_pixel', 30), sig('pain', 'unanswered_negative_reviews', 30)]), { available: false, category: 'clinic', city: 'Lahore', cohortSize: 0, medianRating: null, medianReviewCount: null, topThreeMedianRating: null, topThreeMedianReviewCount: null }, 'ai_agent');
  assert.equal(tierC.offerTier, 'C');
  const low = await runOfferStrategyAgent({ ...lead, raw: { ...raw, category: 'cafe' } }, enrichment, { ...buyer, businessMaturity: 'new' }, scoring, makeHarvest([sig('money', 'meta_pixel', 30), sig('pain', 'unanswered_negative_reviews', 30)]), { available: false, category: 'cafe', city: 'Lahore', cohortSize: 0, medianRating: null, medianReviewCount: null, topThreeMedianRating: null, topThreeMedianReviewCount: null }, 'ai_agent');
  assert.equal(low.verdict, 'deprioritize');
  const crisisLead = { ...lead, raw: { ...raw, publicReviewSnippets: Array.from({ length: 5 }, (_, index) => ({ rating: 3, publishedAt: `2026-08-${String(20 - index).padStart(2, '0')}`, text: 'service' })) } };
  const crisis = await runOfferStrategyAgent(crisisLead, enrichment, buyer, scoring, makeHarvest([sig('money', 'meta_pixel', 30), sig('pain', 'recent_negative_trend', 40), sig('pain', 'customer_reported_unreachable', 45)], 'reviews'), { available: false, category: 'clinic', city: 'Lahore', cohortSize: 0, medianRating: null, medianReviewCount: null, topThreeMedianRating: null, topThreeMedianReviewCount: null }, 'reviews');
  assert.equal(crisis.offerTier, 'B');
  console.log('Offer strategy eval passed');
} finally { (LLMClient as any).generate = original; }
