import { logger } from '../../../lib/core/logger';
import type { CalibrationReport } from '../../../src/types';
import { db } from '../../db/database';

/**
 * The points that the user accepted, by signal. They are added to the signal's
 * own points, so the levels of a signal stay apart: a business with 400
 * reviews still counts for more than one with 60.
 */
let known: { points: Record<string, number>; until: number } | null = null;
const KEEP_MS = 60_000;

export async function getActiveAdjustments(): Promise<Record<string, number>> {
  if (known && Date.now() < known.until) return known.points;
  try {
    const points = Object.fromEntries((await db.getActiveSignalWeightOverrides()).map((row) => [row.signalType, row.weight]));
    known = { points, until: Date.now() + KEEP_MS };
    return points;
  } catch (err: any) {
    logger.warn({ err: err.message }, 'Could not load the accepted scoring changes, so the standard points are used');
    return {};
  }
}

export class ReportDecidedError extends Error {}

/** Puts the picked changes of one report into use. Nothing is ever applied without a name and a choice. */
export async function applyReport(input: { reportId: string; appliedBy: string; acceptedSignalTypes: string[] }): Promise<CalibrationReport | null> {
  const report = await db.getCalibrationReport(input.reportId);
  if (!report) return null;
  if (report.status !== 'proposed') throw new ReportDecidedError('This report was already decided. Press "Check again" for a new one.');
  const picked = report.proposals.filter((proposal) => input.acceptedSignalTypes.includes(proposal.signalType));
  const before = Object.fromEntries((await db.getActiveSignalWeightOverrides()).map((row) => [row.signalType, row.weight]));
  await db.replaceSignalWeightOverrides(picked.map((proposal) => ({
    signalType: proposal.signalType, weight: (before[proposal.signalType] || 0) + proposal.proposedWeight - proposal.currentWeight,
    sourceReportId: report.id, appliedBy: input.appliedBy,
  })));
  known = null;
  const decided = await db.updateCalibrationReport(report.id, { status: 'applied', appliedAt: new Date().toISOString(), appliedBy: input.appliedBy });
  logger.info({ reportId: report.id, signals: picked.map((proposal) => proposal.signalType) }, 'The user accepted scoring changes');
  return decided;
}

/** Back to the signal's own points. */
export async function undoAdjustment(signalType: string): Promise<void> {
  await db.deactivateSignalWeightOverrides([signalType]);
  known = null;
}

export async function rejectCalibrationReport(reportId: string, rejectedBy: string): Promise<CalibrationReport | null> {
  return db.updateCalibrationReport(reportId, { status: 'rejected', appliedBy: rejectedBy, appliedAt: new Date().toISOString() });
}
