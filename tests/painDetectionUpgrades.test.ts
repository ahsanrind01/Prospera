import { strict as assert } from 'node:assert';
import { clusterPainSignals, scoreSignals } from '../lib/signals/signalClusters';
import { freshnessForAgeDays, ageDaysFromTimestamp } from '../lib/signals/recency';
import { HarvestedSignal } from '../src/types';

function pain(type: string, weight: number, extra: Partial<HarvestedSignal> = {}): HarvestedSignal {
  return { kind: 'pain', type, strength: 'strong', weight, detail: type, source: 'local_html', observedAt: new Date().toISOString(), corroborated: false, ...extra } as HarvestedSignal;
}

export async function testPainDetectionUpgrades() {
  // R4/W5 — cause clustering: three signals about the SAME cause should not
  // sum; the cluster contributes the MAX weight only.
  {
    const signals = [
      pain('no_online_booking_appointment_trade', 40),
      pain('phone_only_no_digital_capture', 25),
      pain('no_booking_capability', 20),
    ];
    const { total, breakdown } = clusterPainSignals(signals);
    assert.equal(total, 40, 'correlated no_digital_capture signals must cluster to the max (40), not sum (85)');
    assert.equal(breakdown.length, 1, 'all three collapse into one cause cluster');
    assert.equal(breakdown[0].cause, 'no_digital_capture');
  }

  // Independent causes still sum across clusters.
  {
    const signals = [
      pain('no_online_booking_appointment_trade', 40), // no_digital_capture
      pain('recent_negative_trend', 40),                // reputation_decline
    ];
    const { total, breakdown } = clusterPainSignals(signals);
    assert.equal(total, 80, 'independent causes compound');
    assert.equal(breakdown.length, 2);
  }

  // scoreSignals exposes clusters and uses clustered pain.
  {
    const scored = scoreSignals([
      pain('no_online_booking_appointment_trade', 40),
      pain('phone_only_no_digital_capture', 25),
    ]);
    assert.equal(scored.painScore, 40);
    assert.ok(Array.isArray(scored.painClusters) && scored.painClusters.length === 1);
  }

  // R7/W9 — recency decays a stale signal's contribution.
  {
    assert.equal(freshnessForAgeDays(0), 1);
    assert.equal(freshnessForAgeDays(30, { graceDays: 90 }), 1);
    assert.ok(freshnessForAgeDays(1000, { graceDays: 90, decayDays: 540 }) < 0.5);
    assert.ok(freshnessForAgeDays(1000) >= 0.4, 'never below floor');
    const fresh = clusterPainSignals([pain('recent_negative_trend', 40, { freshness: 1 })]).total;
    const stale = clusterPainSignals([pain('recent_negative_trend', 40, { freshness: 0.4 })]).total;
    assert.equal(fresh, 40);
    assert.equal(stale, 16, 'stale evidence decays: 40 * 0.4');
    assert.ok(ageDaysFromTimestamp('2 years ago')! > 700);
  }

  console.log('  painDetectionUpgrades: all assertions passed');
}
