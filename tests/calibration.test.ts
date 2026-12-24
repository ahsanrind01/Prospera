import assert from 'node:assert/strict';
import express from 'express';
import type { AddressInfo } from 'node:net';
import { scoreSignals } from '../lib/signals/signalClusters';
import { rateRange, resultsBy } from '../lib/telemetry/results';
import { db } from '../server/db/database';
import { calibrationRouter } from '../server/routes/calibration';
import { recomputeCalibration } from '../server/services/calibration/recomputeCalibration';
import { getActiveAdjustments } from '../server/services/calibration/weightOverrides';
import type { CalibrationReport, LeadRecord } from '../src/types';

const DAY = 86_400_000;
const at = (daysAgo: number) => new Date(Date.now() - daysAgo * DAY).toISOString();
const signal = (type: string, weight = 25, kind = 'pain') => ({ type, kind, weight, strength: 'moderate', detail: type, source: 'local_html', observedAt: at(30) });

/** The app may only learn from businesses that it wrote to, and never from luck. */
export async function testCalibration() {
  // 1. How sure is a rate? Ten of ten prove less than a hundred of a hundred, and nothing of thirty proves almost nothing.
  assert.deepEqual(rateRange(0, 0), { low: 0, high: 1 });
  assert.ok(rateRange(10, 10).low > 0.65 && rateRange(100, 100).low > rateRange(10, 10).low);
  assert.equal(rateRange(0, 30).low, 0);
  assert.ok(rateRange(0, 30).high > 0.1, 'no answer from 30 businesses does not prove a bad signal');

  let next = 0;
  const run = async (id: string) => db.createRun({ id, category: 'Plumber', city: 'Austin', country: 'US', mode: 'reviews', limit: 5, status: 'completed', totalLeadsFound: 0, leadsProcessed: 0, startedAt: at(40) } as any);
  const lead = async (runId: string, extra: Partial<LeadRecord>, signals: object[] = [], reason?: string): Promise<LeadRecord> => {
    const id = `${runId}_${next++}`;
    return db.createLead({
      id, runId, mode: 'reviews', status: 'sent', createdAt: at(41), updatedAt: at(1), sentAt: at(40),
      raw: { placeId: id, name: `Business ${id}`, category: 'Plumber', city: 'Austin', address: '', phone: '', website: null },
      signalHarvest: { mode: 'reviews', signals, moneyScore: 0, painScore: 0, stagesCompleted: [], skipped: [], harvestedAt: at(41) },
      ...(reason ? { decisionSummary: { door: reason } } : {}), ...extra,
    } as any);
  };
  const outcome = (status: LeadRecord['status'], extra: object = {}) => ({ status, salesOutcome: { status, updatedAt: at(1), ...extra } }) as Partial<LeadRecord>;
  const allOf = (report: CalibrationReport) => report.stats.find((stat) => stat.dimension === 'all')!;
  const statOf = (report: CalibrationReport, type: string) => report.stats.find((stat) => stat.key === type);

  // 2. Pure chance: 300 contacted, 9 good answers, and no signal that makes a difference. The 300 that were never contacted say nothing.
  await run('run_luck');
  for (let index = 0; index < 600; index++) {
    const contacted = index < 300;
    const signals = [index % 2 ? null : signal('no_booking_capability'), index % 3 ? null : signal('unanswered_negative_reviews'), index % 5 ? null : signal('closed_evenings_evening_demand'), index % 10 ? null : signal('call_tracking', 35, 'money')];
    await lead('run_luck', !contacted ? { status: 'nurture', sentAt: null } : index % 33 === 7 ? outcome('interested', { repliedAt: at(30) }) : {}, signals.filter(Boolean) as object[]);
  }
  const luck = await recomputeCalibration();
  assert.deepEqual([allOf(luck).contacted, allOf(luck).replied], [300, 9], 'only businesses that we wrote to count, and "interested" is an answer');
  assert.deepEqual(luck.proposals, [], 'luck changes nothing');
  assert.equal(luck.status, 'proposed');

  // 3. What is not an answer yet, or not a cause, does not count.
  await run('run_young');
  for (let index = 0; index < 40; index++) await lead('run_young', { sentAt: at(5) }, [signal('google_ads_active', 45, 'money'), signal('demo_viewed', 35, 'engagement')]);
  await lead('run_young', { ...outcome('interested', { repliedAt: at(20) }) }, [signal('demo_booking_intent', 60, 'engagement')]);
  const young = await recomputeCalibration();
  assert.equal(statOf(young, 'google_ads_active'), undefined, 'their follow-ups are still running');
  assert.equal(statOf(young, 'demo_booking_intent'), undefined, 'using the demo is a result of our email, not a reason for it');
  assert.equal(allOf(young).contacted, 301);

  // 4. A real difference is seen, in both directions. An interested owner who was lost later was still a good answer, and a plain no is not.
  await run('run_real');
  for (let index = 0; index < 60; index++) {
    const levels = [15, 30, 40][index % 3];
    await lead('run_real', index < 14 ? outcome('lost', { repliedAt: at(30) }) : index < 20 ? outcome('not_interested') : {}, [signal('high_review_volume', levels, 'money')]);
  }
  for (let index = 0; index < 400; index++) await lead('run_real', {}, [signal('rating_below_threshold', 30)]);
  const real = await recomputeCalibration();
  assert.deepEqual([statOf(real, 'high_review_volume')!.contacted, statOf(real, 'high_review_volume')!.replied], [60, 14]);
  const up = real.proposals.find((proposal) => proposal.signalType === 'high_review_volume')!;
  const down = real.proposals.find((proposal) => proposal.signalType === 'rating_below_threshold')!;
  assert.deepEqual([up?.currentWeight, up?.proposedWeight, down?.currentWeight, down?.proposedWeight], [28, 43, 30, 15]);
  assert.equal(real.proposals.length, 2, JSON.stringify(real.proposals.map((proposal) => proposal.signalType)));
  assert.match(up.rationale, /14 of 60 businesses .+ gave a good answer/);

  // 5. Nothing changes until the user picks it, by name, and it can be taken back.
  const app = express();
  app.use(express.json());
  app.use('/api', calibrationRouter);
  const server = app.listen(0);
  const ask = async (method: string, path: string, body?: object) => {
    const response = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/api/calibration${path}`, {
      method, ...(body ? { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } : {}),
    });
    return { status: response.status, body: await response.json() as any };
  };
  try {
    assert.deepEqual(await getActiveAdjustments(), {});
    assert.equal((await ask('POST', `/reports/${real.id}/apply`, { appliedBy: '', acceptedSignalTypes: ['high_review_volume'] })).status, 400, 'a name is needed');
    assert.equal((await ask('POST', `/reports/${real.id}/apply`, { appliedBy: 'Sample Name', acceptedSignalTypes: [] })).status, 400, 'at least one change is needed');
    const applied = await ask('POST', `/reports/${real.id}/apply`, { appliedBy: 'Sample Name', acceptedSignalTypes: ['high_review_volume'] });
    assert.deepEqual([applied.status, applied.body.status, applied.body.appliedBy], [200, 'applied', 'Sample Name'], JSON.stringify(applied.body));
    assert.deepEqual(await getActiveAdjustments(), { high_review_volume: 15 }, 'only what the user picked');
    assert.equal((await db.getActiveSignalWeightOverrides()).length, 1, 'it is stored');
    assert.equal((await ask('POST', `/reports/${real.id}/apply`, { appliedBy: 'Sample Name', acceptedSignalTypes: ['rating_below_threshold'] })).status, 409, 'a report is decided once');

    // The levels of a signal stay apart, and no signal can grow without end.
    const points = (weight: number, adjustments = { high_review_volume: 15 }) => scoreSignals([signal('high_review_volume', weight, 'money')] as any, adjustments).moneyScore;
    assert.deepEqual([15, 30, 40].map((weight) => points(weight)), [30, 45, 55]);
    assert.deepEqual([points(40, { high_review_volume: 45 }), points(15, { high_review_volume: -30 })], [60, 5]);

    // The same answers do not raise it again the next day. Two months later a second change adds to the first.
    assert.ok(!(await recomputeCalibration()).proposals.some((proposal) => proposal.signalType === 'high_review_volume'));
    const later = await recomputeCalibration({ windowDays: 120, now: Date.now() + 61 * DAY });
    const again = later.proposals.find((proposal) => proposal.signalType === 'high_review_volume')!;
    assert.deepEqual([again.currentWeight, again.proposedWeight], [43, 58]);
    await ask('POST', `/reports/${later.id}/apply`, { appliedBy: 'Sample Name', acceptedSignalTypes: ['high_review_volume'] });
    assert.deepEqual(await getActiveAdjustments(), { high_review_volume: 30 });

    const active = await ask('GET', '/adjustments');
    assert.deepEqual(active.body.map((item: any) => [item.signalType, item.points, item.appliedBy]), [['high_review_volume', 30, 'Sample Name']]);
    assert.equal((await ask('DELETE', '/adjustments/high_review_volume')).status, 200);
    assert.deepEqual(await getActiveAdjustments(), {}, 'taken back');
  } finally {
    server.close();
  }

  // 6. Every report counts in the same way: "sent" is contacted, a no is an answer but not a good one.
  await run('run_reasons');
  const reasons = [
    await lead('run_reasons', {}, [], 'Nobody answers'), await lead('run_reasons', outcome('not_interested'), [], 'Nobody answers'),
    await lead('run_reasons', outcome('won', { repliedAt: at(30), meetingAt: at(25) }), [], 'Nobody answers'),
    await lead('run_reasons', { status: 'awaiting_approval', sentAt: null }, [], 'Nobody answers'), await lead('run_reasons', {}, [], 'No online booking'),
  ];
  assert.deepEqual(resultsBy(reasons, (item) => [item.decisionSummary!.door]), [
    { key: 'Nobody answers', leads: 4, contacted: 3, answered: 2, good: 1, meetings: 1, won: 1 },
    { key: 'No online booking', leads: 1, contacted: 1, answered: 0, good: 0, meetings: 0, won: 0 },
  ]);
}
