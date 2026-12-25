import { logger } from '../../../lib/core/logger';
import { isSample, wasContacted } from '../../../lib/leadEngine/leadStateMachine';
import { adjustedWeight } from '../../../lib/signals/signalClusters';
import { rateRange, resultsBy, type Results } from '../../../lib/telemetry/results';
import type { CalibrationReport, CalibrationStat, HarvestedSignal, LeadRecord, WeightProposal } from '../../../src/types';
import { db } from '../../db/database';

/**
 * Learns from the answers which signals should count more or less. It only
 * suggests: the user picks each change on the "Improve scoring" page.
 *
 * It compares businesses that we wrote to, never all that were found, and it
 * counts good answers, not sales: two sales in a month can teach nothing.
 */

const DAY = 86_400_000;
/** The fourth message goes out on day 15. Until some days after it, no answer means nothing. */
const DAYS_TO_ANSWER = 21;
/** Fewer good answers than this can be luck, whatever the percentages say. */
const LEAST_GOOD_ANSWERS = 5;
/** A changed signal is left alone for this long. Otherwise the same answers would raise it again every day. */
const DAYS_BETWEEN_CHANGES = 60;

const contactedAt = (lead: LeadRecord) => Date.parse(lead.sentAt || lead.salesOutcome?.contactedAt || lead.createdAt);
/** The facts that we knew before the first message. Using the demo is a result of that message. */
const reasonsToWrite = (lead: LeadRecord): HarvestedSignal[] =>
  (lead.signalHarvest?.signals || []).filter((signal) => signal.kind === 'pain' || signal.kind === 'money');

export async function recomputeCalibration({ windowDays = 60, now = Date.now() }: { windowDays?: number; now?: number } = {}): Promise<CalibrationReport> {
  const to = now - DAYS_TO_ANSWER * DAY;
  const from = to - windowDays * DAY;
  const leads = (await db.listLeads()).filter((lead) => !isSample(lead) && wasContacted(lead) && contactedAt(lead) >= from && contactedAt(lead) <= to);
  const leastLeads = Number(process.env.CALIBRATION_MIN_SAMPLE) || 30;

  const statOf = (dimension: CalibrationStat['dimension'], row: Results): CalibrationStat => {
    const range = rateRange(row.good, row.contacted);
    return {
      dimension, key: row.key, contacted: row.contacted, replied: row.good, won: row.won,
      replyRate: row.contacted ? row.good / row.contacted : null, replyRateLowerBound: range.low, replyRateUpperBound: range.high,
      sufficientSample: row.contacted >= leastLeads,
    };
  };
  const [all] = resultsBy(leads, () => ['all']);
  const signals = resultsBy(leads, (lead) => reasonsToWrite(lead).map((signal) => signal.type)).map((row) => statOf('signal_type', row));
  const average = all ? all.good / all.contacted : 0;
  const changes = new Map((await db.getActiveSignalWeightOverrides()).map((row) => [row.signalType, row]));

  const proposals: WeightProposal[] = [];
  for (const stat of signals) {
    const change = changes.get(stat.key);
    if (!average || !stat.sufficientSample || (change && now - Date.parse(change.appliedAt) < DAYS_BETWEEN_CHANGES * DAY)) continue;
    const better = stat.replyRateLowerBound! > average && stat.replied >= LEAST_GOOD_ANSWERS;
    const worse = stat.replyRateUpperBound! < average;
    const lift = stat.replyRate! / average - 1;
    if ((!better && !worse) || Math.abs(lift) <= 0.2) continue;

    const weights = leads.flatMap(reasonsToWrite).filter((signal) => signal.type === stat.key).map((signal) => signal.weight);
    const typical = Math.round(weights.reduce((sum, weight) => sum + weight, 0) / weights.length);
    const points = (better ? 1 : -1) * (Math.abs(lift) > 0.4 ? 15 : 10);
    const currentWeight = adjustedWeight(typical, change?.weight);
    const proposedWeight = adjustedWeight(currentWeight, points);
    if (proposedWeight === currentWeight) continue;
    proposals.push({
      signalType: stat.key as WeightProposal['signalType'], currentWeight, proposedWeight, supportingSample: stat.contacted, liftVsBaseline: Number(lift.toFixed(3)),
      rationale: `${stat.replied} of ${stat.contacted} businesses with this signal gave a good answer (${(stat.replyRate! * 100).toFixed(1)}%). The average is ${(average * 100).toFixed(1)}%.`,
    });
  }

  const report = await db.createCalibrationReport({
    generatedAt: new Date(now).toISOString(), windowStart: new Date(from).toISOString(), windowEnd: new Date(to).toISOString(),
    stats: [...(all ? [statOf('all', all)] : []), ...signals], proposals, status: 'proposed', appliedAt: null, appliedBy: null,
  });
  logger.info({ reportId: report.id, contacted: all?.contacted || 0, goodAnswers: all?.good || 0, proposals: proposals.length }, 'Checked which signals bring good answers');
  return report;
}
