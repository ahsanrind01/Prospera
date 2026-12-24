import assert from 'node:assert/strict';
import { computeWilsonScoreLowerBound, recomputeCalibration } from '../server/services/calibration/recomputeCalibration';
import { applyCalibrationReport, getActiveWeights, rejectCalibrationReport } from '../server/services/calibration/weightOverrides';
import { db } from '../server/db/database';

export async function testCalibration() {
  console.log('Testing Calibration Loop & Wilson Score Calculations...');

  // 1. Test Wilson Score Lower Bound properties
  const scoreZero = computeWilsonScoreLowerBound(0, 0);
  assert.equal(scoreZero, 0, 'Wilson score with 0 trials must be 0');

  const scoreZeroOf10 = computeWilsonScoreLowerBound(0, 10);
  assert.equal(scoreZeroOf10, 0, 'Wilson score with 0 successes must be 0');

  const score10Of10 = computeWilsonScoreLowerBound(10, 10);
  const score100Of100 = computeWilsonScoreLowerBound(100, 100);
  assert.ok(score10Of10 > 0.65, '10/10 lower bound should be reasonably high');
  assert.ok(score100Of100 > score10Of10, '100/100 lower bound must be strictly higher than 10/10 due to smaller confidence interval');

  // 2. Test Calibration Recomputation & Operator Approval Gate
  // Create sample lead outcomes
  for (let i = 0; i < 35; i++) {
    const outcomeStatus = i < 15 ? 'won' : 'lost';
    const l = await db.createLead({
      id: `lead_calib_${i}`,
      runId: 'calib_run',
      status: 'scored',
      raw: {
        placeId: `place_calib_${i}`,
        name: `Business ${i}`,
        category: 'Dentist',
        city: 'Islamabad',
        address: 'Islamabad',
        phone: '',
        website: null,
      },
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    });

    await db.updateLead(l.id, {
      salesOutcome: {
        status: outcomeStatus,
        revenueAmount: outcomeStatus === 'won' ? 50000 : undefined,
        updatedAt: new Date().toISOString(),
      },
    });
  }

  const report = await recomputeCalibration();
  assert.ok(report, 'Calibration report must be computed');
  assert.equal(report.status, 'proposed', 'STRICT INVARIANT: Initial report status must always be "proposed" (never auto-applied)');

  // 3. Test Apply Calibration Report (Requires operator name)
  await assert.rejects(
    async () => {
      await applyCalibrationReport(report.id, '');
    },
    /Operator name is required/,
    'Applying report without operator name must fail'
  );

  const appliedReport = await applyCalibrationReport(report.id, 'Ahsan (Lead Operator)');
  assert.equal(appliedReport.status, 'applied');
  assert.equal(appliedReport.appliedBy, 'Ahsan (Lead Operator)');

  const activeOverrides = await getActiveWeights();
  assert.ok(activeOverrides, 'Active weights must be loaded into memory cache');

  console.log('✅ Calibration Loop & Wilson Score tests passed successfully.');
}
