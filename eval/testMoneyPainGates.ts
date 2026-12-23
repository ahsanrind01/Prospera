import assert from 'node:assert/strict';
import { evaluateGates } from '../lib/signals/moneyPainGates';
import { reviewsNeededForTarget } from '../lib/signals/reviewSignals';
import { HarvestedSignal, SignalHarvestOutput } from '../src/types';

const signal = (kind: 'money' | 'pain', type: any, weight: number, corroborated = true): HarvestedSignal => ({
  kind, type, weight, strength: 'strong', detail: `${type} observed`, source: 'operator', sourceUrl: 'https://evidence.test', observedAt: new Date().toISOString(), corroborated,
});
const base = { hasWebsite: false, websiteQuality: 'none', signals: ['fixture'], summary: 'fixture', bookingDetectionStatus: 'not_detected' } as any;
const raw = { placeId: 'p1', name: 'Fixture', address: 'Lahore', phone: '1', website: null, category: 'salon', city: 'Lahore' } as any;
const harvest = (signals: HarvestedSignal[]): SignalHarvestOutput => ({ mode: 'reviews', signals, moneyScore: 0, painScore: 0, stagesCompleted: ['stage0_local'], skipped: [], harvestedAt: new Date().toISOString() });

for (const mode of ['website', 'ai_agent', 'instagram', 'facebook', 'reviews'] as const) {
  const result = evaluateGates({ mode, signals: [signal('money', 'hiring_signal', 5)], harvest: harvest([]), enrichment: base, raw, estimatedDealValue: 1_000_000 });
  assert.equal(result.allPassed, false, `A lead that is only hiring must fail ${mode}`);
}
const reviewSignals = [signal('money', 'meta_pixel', 30), signal('pain', 'unanswered_negative_reviews', 30)];
assert.equal(evaluateGates({ mode: 'reviews', signals: reviewSignals, harvest: harvest(reviewSignals), enrichment: base, raw, estimatedDealValue: 100_000 }).allPassed, true);
assert.equal(evaluateGates({ mode: 'reviews', signals: [], harvest: harvest([]), enrichment: base, raw: { ...raw, businessStatus: 'CLOSED_PERMANENTLY' }, estimatedDealValue: 1_000_000 }).allPassed, false);
const uncorroborated = evaluateGates({ mode: 'reviews', signals: reviewSignals.map((s) => ({ ...s, corroborated: false })), harvest: harvest(reviewSignals), enrichment: base, raw, estimatedDealValue: 100_000 });
assert.ok(uncorroborated.gateResults.some((gate) => gate.reason === 'single_uncorroborated_source'));
assert.equal(reviewsNeededForTarget(60, 3.9, 4.0), 6);
console.log('Money/pain gate eval passed');
