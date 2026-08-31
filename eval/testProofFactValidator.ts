import assert from 'node:assert/strict';
import { validateProofFacts } from '../server/services/proof/proofFactValidator';
import { ProofFact, SignalHarvestOutput } from '../src/types';

const now = new Date().toISOString();
const harvest = { mode: 'website', signals: [{ type: 'meta_active_ads', kind: 'money', strength: 'strong', weight: 40, detail: 'verified', source: 'operator', corroborated: true, observedAt: now }], moneyScore: 40, painScore: 0, stagesCompleted: [], skipped: [], harvestedAt: now } as SignalHarvestOutput;
const fact = (derivedFrom: string, estimate = false, assumption?: string): ProofFact => ({ label: 'Fact', value: '40', derivedFrom, isEstimate: estimate, assumption, observedAt: now });

assert.equal(validateProofFacts([fact('missing_signal')], harvest).ok, false);
assert.equal(validateProofFacts([fact('meta_active_ads', true)], harvest).ok, false);
assert.equal(validateProofFacts([fact('meta_active_ads')], harvest).ok, true);
assert.equal(validateProofFacts([fact('reviewsNeededForTarget', true, 'Assumes every new review is five stars.')], harvest).ok, true);
console.log('testProofFactValidator passed');
