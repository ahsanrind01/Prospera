import { strict as assert } from 'node:assert';
import { clusterPainSignals } from '../lib/signals/signalClusters';
import { freshnessForAgeDays, ageDaysFromTimestamp } from '../lib/signals/recency';
import { detectCaptureFailureSignals, gradeResponsiveness } from '../lib/signals/captureFailureSignals';
import { fuzzyMatchThemes } from '../server/services/reviews/fuzzyThemeMatcher';
import { evaluateGates, scoreSignals } from '../lib/signals/moneyPainGates';
import { EnrichmentOutput, HarvestedSignal, RawLeadData, SignalHarvestOutput } from '../src/types';

function pain(type: string, weight: number, extra: Partial<HarvestedSignal> = {}): HarvestedSignal {
  return { kind: 'pain', type, strength: 'strong', weight, detail: type, source: 'local_html', observedAt: new Date().toISOString(), corroborated: false, ...extra } as HarvestedSignal;
}
function money(type: string, weight: number, extra: Partial<HarvestedSignal> = {}): HarvestedSignal {
  return { kind: 'money', type, strength: 'strong', weight, detail: type, source: 'local_html', observedAt: new Date().toISOString(), corroborated: true, ...extra } as HarvestedSignal;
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

  // R5/W6 — strong pain cannot bypass the money gate without demand proof.
  {
    const enrichment = { websiteExistenceStatus: 'exists' } as EnrichmentOutput;
    const raw = { name: 'X', category: 'Dentist' } as RawLeadData;
    const harvest = {} as SignalHarvestOutput;

    // Broken path (weight 45) but NO money evidence → money gate must NOT pass.
    const noDemand = evaluateGates({
      mode: 'website',
      signals: [pain('booking_path_broken', 45)],
      harvest, enrichment, raw, estimatedDealValue: 5000, placeBusinessStatus: 'OPERATIONAL',
    });
    const moneyGateNoDemand = noDemand.gateResults.find((g) => g.gate === 'money');
    assert.equal(moneyGateNoDemand?.passed, false, 'strong pain alone (no demand proof) must not pass money gate');

    // Same broken path WITH a demand-proof money signal → override allowed.
    const withDemand = evaluateGates({
      mode: 'website',
      signals: [pain('no_online_booking_appointment_trade', 40), money('high_review_volume', 40)],
      harvest, enrichment, raw, estimatedDealValue: 5000, placeBusinessStatus: 'OPERATIONAL',
    });
    const moneyGateWithDemand = withDemand.gateResults.find((g) => g.gate === 'money');
    assert.equal(moneyGateWithDemand?.passed, true, 'strong pain + demand proof passes money gate');

    // ads_to_weak_landing is itself demand-proof → override allowed with no other money.
    const adLeak = evaluateGates({
      mode: 'website',
      signals: [pain('ads_to_weak_landing', 40)],
      harvest, enrichment, raw, estimatedDealValue: 5000, placeBusinessStatus: 'OPERATIONAL',
    });
    const moneyGateAdLeak = adLeak.gateResults.find((g) => g.gate === 'money');
    assert.equal(moneyGateAdLeak?.passed, true, 'ads_to_weak_landing is self-demand-proof');
  }

  // R1/W1 — capture-failure proxies.
  {
    assert.equal(gradeResponsiveness('Typically replies within a day', true), 'fast');
    assert.equal(gradeResponsiveness('Usually responds in a few days', true), 'slow');
    assert.equal(gradeResponsiveness(null, false), 'absent');

    // measured_capture_failure from a broken live probe.
    const enrichment = {
      websiteExistenceStatus: 'exists',
      inquiryPathAudit: { bookingStatus: 'broken', formStatus: 'missing', quoteStatus: 'missing', phoneStatus: 'working', whatsappStatus: 'missing', mobileStatus: 'usable', overallStatus: 'broken', failureReasons: ['HTTP 500'], safeToClaimFailure: true, checks: [], checkedAt: '', checksAttempted: 1, evidence: [] },
    } as unknown as EnrichmentOutput;
    const raw = { name: 'X', category: 'Salon', website: 'https://x.example' } as RawLeadData;
    const capture = detectCaptureFailureSignals(enrichment, raw);
    assert.ok(capture.some((s) => s.type === 'measured_capture_failure'), 'broken probe → measured_capture_failure');

    // unanswered_public_questions.
    const rawQ = { name: 'X', category: 'Salon', questionsAndAnswers: [
      { question: 'Do you take walk-ins?', answered: false },
      { question: 'Price?', ownerAnswered: false, answers: [] },
    ] } as unknown as RawLeadData;
    const q = detectCaptureFailureSignals({ websiteExistenceStatus: 'none' } as EnrichmentOutput, rawQ);
    assert.ok(q.some((s) => s.type === 'unanswered_public_questions'), 'two unanswered questions → signal');
  }

  // R2/W2/W8 — fuzzy matcher catches paraphrases the fixed regex misses.
  {
    const m1 = fuzzyMatchThemes('I called three times and nobody ever picked up the phone');
    assert.ok(m1.some((m) => m.theme === 'customer_reported_unreachable'), 'paraphrase of unreachable is caught');

    const m2 = fuzzyMatchThemes('the food was great and the staff were wonderful, loved it');
    assert.ok(!m2.some((m) => m.theme === 'customer_reported_unreachable'), 'praise does not trip a complaint theme');

    const m3 = fuzzyMatchThemes('impossible to shedule an apointment online'); // typos
    assert.ok(m3.some((m) => m.theme === 'booking_friction'), 'typos still match via edit distance');
  }

  console.log('  painDetectionUpgrades: all assertions passed');
}
