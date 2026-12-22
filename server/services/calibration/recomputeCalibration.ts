import { operational } from '../../../lib/telemetry/operationalLead';
import { db } from '../../db/database';
import {
  CalibrationReport,
  CalibrationStat,
  LeadRecord,
  MoneySignalType,
  PainSignalType,
  WeightProposal,
} from '../../../src/types';
import { logger } from '../../../lib/core/logger';
import { getActiveWeights } from './weightOverrides';

export function computeWilsonScoreLowerBound(k: number, n: number, z = 1.96): number {
  if (n <= 0) return 0;
  const p = k / n;
  const z2 = z * z;
  const denominator = 1 + z2 / n;
  const numerator = p + z2 / (2 * n) - z * Math.sqrt((p * (1 - p) + z2 / (4 * n)) / n);
  return Math.max(0, Math.min(1, numerator / denominator));
}

export function clampCalibrationWeight(currentWeight: number, proposedWeight: number): number {
  return Math.max(5, Math.min(60, Math.max(currentWeight - 15, Math.min(currentWeight + 15, proposedWeight))));
}

export interface RecomputeCalibrationOptions {
  windowDays?: number;
  windowStart?: string;
  windowEnd?: string;
}

/**
 * Closed-loop calibration: Evaluates actual conversion outcomes across modes,
 * offer tiers, and harvested signal types to compute Wilson-calibrated conversion
 * rates, deal value MAE, and proposed signal weight updates.
 *
 * Invariant: Produces a report in 'proposed' status. Automatic application is forbidden.
 */
export async function recomputeCalibration(options: RecomputeCalibrationOptions = {}): Promise<CalibrationReport> {
  const { windowDays = 60 } = options;
  const now = new Date();
  const windowStart = options.windowStart || new Date(now.getTime() - windowDays * 24 * 60 * 60 * 1000).toISOString();
  const windowEnd = options.windowEnd || now.toISOString();

  const leads = (await db.listLeads()).filter(operational);
  const activeClients = await db.listClients({ includeDemo: false });

  // Filter leads within window
  const windowLeads = leads.filter((l) => l.createdAt >= windowStart && l.createdAt <= windowEnd);

  // Dimension aggregator
  const buckets = new Map<
    string,
    { dimension: 'mode' | 'offer_tier' | 'signal_type' | 'category'; key: string; contacted: number; replied: number; won: number }
  >();

  function recordStat(
    dimension: 'mode' | 'offer_tier' | 'signal_type' | 'category',
    key: string,
    outcome?: string
  ) {
    if (!key) return;
    const bucketKey = `${dimension}:${key}`;
    let item = buckets.get(bucketKey);
    if (!item) {
      item = { dimension, key, contacted: 0, replied: 0, won: 0 };
      buckets.set(bucketKey, item);
    }
    item.contacted++;
    if (outcome === 'replied' || outcome === 'engaged' || outcome === 'won') {
      item.replied++;
    }
    if (outcome === 'won') {
      item.won++;
    }
  }

  let totalWonValueDiff = 0;
  let wonCount = 0;

  for (const lead of windowLeads) {
    const outcome = lead.salesOutcome?.status;
    const mode = (lead.mode as string) || 'website';
    const tier = lead.offerAssessment?.offerTier || 'Tier B';
    const category = lead.raw.category || 'General';

    recordStat('mode', mode, outcome);
    recordStat('offer_tier', tier, outcome);
    recordStat('category', category, outcome);

    // Record signals
    if (lead.signalHarvest?.signals) {
      for (const sig of lead.signalHarvest.signals) {
        recordStat('signal_type', sig.type, outcome);
      }
    }

    // Compute MAE on won leads
    if (outcome === 'won') {
      const estimatedValue = lead.offerAssessment?.estimatedDealValue || 700;
      const clientMatch = activeClients.find((c) => c.sourceLeadId === lead.id);
      const actualAnnualValue = clientMatch?.monthlyFee ? clientMatch.monthlyFee * 12 : estimatedValue;

      totalWonValueDiff += Math.abs(estimatedValue - actualAnnualValue);
      wonCount++;
    }
  }

  const stats: CalibrationStat[] = [];
  for (const b of buckets.values()) {
    const replyRate = b.contacted > 0 ? b.replied / b.contacted : null;
    const winRate = b.contacted > 0 ? b.won / b.contacted : null;
    const replyRateLowerBound = b.contacted > 0 ? computeWilsonScoreLowerBound(b.replied, b.contacted) : null;
    const winRateLowerBound = b.contacted > 0 ? computeWilsonScoreLowerBound(b.won, b.contacted) : null;
    const sufficientSample = b.contacted >= Number(process.env.CALIBRATION_MIN_SAMPLE || 30);

    stats.push({
      dimension: b.dimension,
      key: b.key,
      contacted: b.contacted,
      replied: b.replied,
      won: b.won,
      replyRate,
      winRate,
      replyRateLowerBound,
      winRateLowerBound,
      sufficientSample,
    });
  }

  // Calculate baseline win rate across all contacted
  const totalContacted = windowLeads.length;
  const totalWon = windowLeads.filter((l) => l.salesOutcome?.status === 'won').length;
  const baselineWinRate = totalContacted > 0 ? totalWon / totalContacted : 0;
  const baselineLowerBound = totalContacted > 0 ? computeWilsonScoreLowerBound(totalWon, totalContacted) : 0;
  const activeWeights = await getActiveWeights();

  // Generate weight proposals (clamped ±15 and [5, 60], min sample 30)
  const proposals: WeightProposal[] = [];
  for (const s of stats.filter((st) => st.dimension === 'signal_type' && st.sufficientSample)) {
    const sourceSignal = windowLeads.flatMap((lead) => lead.signalHarvest?.signals || []).find((signal) => signal.type === s.key);
    const currentWeight = activeWeights[s.key] ?? sourceSignal?.weight ?? 20;
    const winRate = s.winRate ?? 0;
    const lift = baselineWinRate > 0 ? (winRate - baselineWinRate) / baselineWinRate : 0;
    const clearsBaseline = (s.winRateLowerBound ?? 0) > baselineLowerBound;

    let delta = 0;
    if (clearsBaseline && lift > 0.2) delta = lift > 0.4 ? 15 : 10;
    else if (lift < -0.2 && (s.winRateLowerBound ?? 0) < baselineLowerBound) delta = lift < -0.4 ? -15 : -10;

    if (delta !== 0) {
      const proposedWeight = clampCalibrationWeight(currentWeight, currentWeight + delta);
      proposals.push({
        signalType: s.key as MoneySignalType | PainSignalType,
        currentWeight,
        proposedWeight,
        rationale: `Signal "${s.key}" demonstrated a ${(lift * 100).toFixed(1)}% conversion lift vs cohort baseline (n=${s.contacted}, lower bound ${(s.winRateLowerBound! * 100).toFixed(1)}%).`,
        supportingSample: s.contacted,
        liftVsBaseline: Number(lift.toFixed(3)),
      });
    }
  }

  const dealValueMae = wonCount > 0 ? totalWonValueDiff / wonCount : null;

  const report = await db.createCalibrationReport({
    generatedAt: now.toISOString(),
    windowStart,
    windowEnd,
    stats,
    proposals,
    dealValueMae,
    status: 'proposed',
    appliedAt: null,
    appliedBy: null,
  });

  logger.info({ reportId: report.id, statsCount: stats.length, proposalCount: proposals.length }, 'Generated calibration report');
  return report;
}
