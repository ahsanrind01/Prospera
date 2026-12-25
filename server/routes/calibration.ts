import { Router, Request, Response } from 'express';
import { db } from '../db/database';
import { recomputeCalibration } from '../services/calibration/recomputeCalibration';
import { applyReport, rejectCalibrationReport, ReportDecidedError, undoAdjustment } from '../services/calibration/weightOverrides';
import {
  proposeSnippetsFromMetrics,
  approveCaseStudySnippet,
  toggleCaseStudySnippet,
} from '../../agents/drafting';
import { logger } from '../../lib/core/logger';

export const calibrationRouter = Router();

// --- Learning from the answers ---

/** The newest first. */
calibrationRouter.get('/calibration/reports', async (_req: Request, res: Response) => res.json(await db.listCalibrationReports()));

calibrationRouter.post('/calibration/recompute', async (_req: Request, res: Response) => res.status(201).json(await recomputeCalibration()));

/** Nothing changes without a name and at least one picked change. */
calibrationRouter.post('/calibration/reports/:id/apply', async (req: Request, res: Response) => {
  const { appliedBy, acceptedSignalTypes } = req.body || {};
  if (typeof appliedBy !== 'string' || !appliedBy.trim()) return res.status(400).json({ error: 'Enter your name first.' });
  if (!Array.isArray(acceptedSignalTypes) || !acceptedSignalTypes.length) return res.status(400).json({ error: 'Pick at least one change.' });
  try {
    const report = await applyReport({ reportId: req.params.id, appliedBy: appliedBy.trim(), acceptedSignalTypes });
    return report ? res.json(report) : res.status(404).json({ error: 'Report not found' });
  } catch (error) {
    if (error instanceof ReportDecidedError) return res.status(409).json({ error: error.message });
    throw error;
  }
});

calibrationRouter.post('/calibration/reports/:id/reject', async (req: Request, res: Response) => {
  const report = await rejectCalibrationReport(req.params.id, String(req.body?.rejectedBy || 'operator'));
  return report ? res.json(report) : res.status(404).json({ error: 'Report not found' });
});

/** The changes that are in use now, and the way back. */
calibrationRouter.get('/calibration/adjustments', async (_req: Request, res: Response) => {
  const rows = await db.getActiveSignalWeightOverrides();
  res.json(rows.map((row) => ({ signalType: row.signalType, points: row.weight, appliedBy: row.appliedBy, appliedAt: row.appliedAt })));
});

calibrationRouter.delete('/calibration/adjustments/:signalType', async (req: Request, res: Response) => {
  await undoAdjustment(req.params.signalType);
  res.json({ ok: true });
});

// --- Case Study Snippets ---

calibrationRouter.get('/case-studies', async (req: Request, res: Response) => {
  const { category, city, activeOnly } = req.query;
  try {
    const list = await db.listCaseStudySnippets({
      category: category as string | undefined,
      city: city as string | undefined,
      activeOnly: activeOnly === 'true',
    });
    return res.json(list);
  } catch (err: any) {
    logger.error({ err: err.message }, 'Failed to list case study snippets');
    return res.status(500).json({ error: 'Failed to list case study snippets' });
  }
});

calibrationRouter.post('/case-studies/generate', async (req: Request, res: Response) => {
  try {
    const proposed = await proposeSnippetsFromMetrics({ clientId: req.body?.clientId, from: req.body?.from, to: req.body?.to });
    return res.status(201).json(proposed);
  } catch (err: any) {
    logger.error({ err: err.message }, 'Failed to generate case study snippets');
    return res.status(500).json({ error: err.message || 'Failed to generate case study snippets' });
  }
});

calibrationRouter.post('/case-studies/:id/approve', async (req: Request, res: Response) => {
  const { id } = req.params;
  const { approvedBy } = req.body;
  if (typeof approvedBy !== 'string' || !approvedBy.trim()) return res.status(400).json({ error: 'approvedBy is required' });

  try {
    const updated = await approveCaseStudySnippet(id, approvedBy);
    if (!updated) return res.status(404).json({ error: 'Case study snippet not found' });
    return res.json(updated);
  } catch (err: any) {
    logger.error({ err: err.message, id }, 'Failed to approve case study snippet');
    return res.status(500).json({ error: 'Failed to approve case study snippet' });
  }
});

calibrationRouter.post('/case-studies/:id/toggle', async (req: Request, res: Response) => {
  const { id } = req.params;
  const { isActive } = req.body;

  try {
    const updated = await toggleCaseStudySnippet(id, Boolean(isActive));
    if (!updated) return res.status(404).json({ error: 'Case study snippet not found' });
    return res.json(updated);
  } catch (err: any) {
    logger.error({ err: err.message, id }, 'Failed to toggle case study snippet');
    return res.status(500).json({ error: 'Failed to toggle case study snippet' });
  }
});
