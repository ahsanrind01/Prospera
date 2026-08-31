import { db } from '../../db/database';
import { CalibrationReport, MoneySignalType, PainSignalType } from '../../../src/types';
import { logger } from '../../../lib/core/logger';

let cachedWeights: Record<string, number> | null = null;
let cacheExpiresAt = 0;
const CACHE_TTL_MS = 60_000;

export async function getActiveWeights(): Promise<Record<string, number>> {
  const now = Date.now();
  if (cachedWeights && now < cacheExpiresAt) {
    return cachedWeights;
  }

  try {
    const rows = await db.getActiveSignalWeightOverrides();
    const map: Record<string, number> = {};
    for (const r of rows) {
      map[r.signalType] = r.weight;
    }
    cachedWeights = map;
    cacheExpiresAt = now + CACHE_TTL_MS;
    return map;
  } catch (err: any) {
    logger.warn({ err: err.message }, 'Failed to fetch signal weight overrides; using defaults');
    return {};
  }
}

export function invalidateWeightCache(): void {
  cachedWeights = null;
  cacheExpiresAt = 0;
}

/**
 * Applies proposed weight overrides from an operator-approved calibration report.
 * Invariant: Must never auto-apply; explicit operator identity is required.
 */
export async function applyReport(input: {
  reportId: string;
  appliedBy: string;
  acceptedSignalTypes: Array<MoneySignalType | PainSignalType>;
}): Promise<void> {
  const { reportId, appliedBy, acceptedSignalTypes } = input;
  if (!appliedBy || typeof appliedBy !== 'string' || appliedBy.trim().length === 0) {
    throw new Error('Operator name is required to approve and apply calibration weights.');
  }

  const report = await db.getCalibrationReport(reportId);
  if (!report) {
    throw new Error(`Calibration report ${reportId} not found.`);
  }

  if (report.status === 'applied') return;
  if (!Array.isArray(acceptedSignalTypes)) throw new Error('An explicit acceptedSignalTypes list is required.');
  if (acceptedSignalTypes.length === 0) {
    logger.info({ reportId, appliedBy }, 'Calibration apply skipped because no proposals were selected');
    return;
  }

  const accepted = new Set(acceptedSignalTypes);
  const proposals = (report.proposals || []).filter((proposal) => accepted.has(proposal.signalType));
  if (proposals.length > 0) {
    const signalTypes = proposals.map((p) => p.signalType);
    await db.deactivateSignalWeightOverrides(signalTypes);

    const version = Date.now();
    for (const p of proposals) {
      await db.createSignalWeightOverride({
        signalType: p.signalType as MoneySignalType | PainSignalType,
        weight: p.proposedWeight,
        version,
        sourceReportId: report.id,
        appliedBy,
      });
    }
  }

  const now = new Date().toISOString();
  await db.updateCalibrationReport(reportId, {
    status: 'applied',
    appliedAt: now,
    appliedBy,
  });

  invalidateWeightCache();
  logger.info({ reportId, appliedBy, count: proposals.length }, 'Applied calibration report weights');
}

/** Backward-compatible helper for existing internal callers; new callers must
 * use applyReport so an operator explicitly selects each proposal. */
export async function applyCalibrationReport(reportId: string, appliedBy: string): Promise<CalibrationReport> {
  if (!appliedBy || !appliedBy.trim()) throw new Error('Operator name is required to approve and apply calibration weights.');
  const report = await db.getCalibrationReport(reportId);
  if (!report) throw new Error(`Calibration report ${reportId} not found.`);
  if ((report.proposals || []).length === 0) {
    const now = new Date().toISOString();
    return (await db.updateCalibrationReport(reportId, { status: 'applied', appliedAt: now, appliedBy })) || report;
  }
  await applyReport({ reportId, appliedBy, acceptedSignalTypes: (report.proposals || []).map((p) => p.signalType) });
  return (await db.getCalibrationReport(reportId)) || report;
}

export async function rejectCalibrationReport(reportId: string, rejectedBy: string): Promise<CalibrationReport> {
  const updated = await db.updateCalibrationReport(reportId, {
    status: 'rejected',
    appliedBy: rejectedBy,
    appliedAt: new Date().toISOString(),
  });
  return updated!;
}
