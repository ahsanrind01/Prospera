import assert from 'node:assert/strict';
import { clampCalibrationWeight, computeWilsonScoreLowerBound } from '../server/services/calibration/recomputeCalibration';
import { scoreSignals } from '../lib/signals/moneyPainGates';

assert.equal(computeWilsonScoreLowerBound(0, 10), 0);
assert.ok(Math.abs(computeWilsonScoreLowerBound(5, 10) - 0.2365895936) < 1e-6);
assert.equal(clampCalibrationWeight(20, 100), 35);
assert.equal(clampCalibrationWeight(50, 0), 35);
const signals = [{ kind: 'money', type: 'meta_active_ads', strength: 'strong', weight: 40, detail: 'x', source: 'operator', corroborated: true, observedAt: new Date().toISOString() }] as any;
const scored = scoreSignals(signals);
assert.equal(scored.moneyScore, 40);
assert.equal(scored.painScore, 0);
assert.deepEqual(scored.painClusters, []);
console.log('testCalibrationSampling passed');
