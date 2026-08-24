import { Router, Request, Response } from 'express';
import { db } from '../db/database';
import { recomputeCalibration } from '../../lib/calibration/recomputeCalibration';
import { applyReport, getActiveWeights, rejectCalibrationReport } from '../../lib/calibration/weightOverrides';
import {
  proposeSnippetsFromMetrics,
  approveCaseStudySnippet,
  toggleCaseStudySnippet,
} from '../../lib/caseStudies/caseStudyLibrary';
import { logger } from '../../lib/logger';

export const calibrationRouter = Router();

// --- Calibration Reports ---

calibrationRouter.get('/api/calibration/reports', async (req: Request, res: Response) => {
  try {
    const { status } = req.query;
    const reports = await db.listCalibrationReports(status as string | undefined);
    return res.json(reports);
  } catch (err: any) {
    logger.error({ err: err.message }, 'Failed to list calibration reports');
    return res.status(500).json({ error: 'Failed to list calibration reports' });
  }
});

calibrationRouter.post('/api/calibration/recompute', async (req: Request, res: Response) => {
  try {
    const { windowDays, windowStart, windowEnd } = req.body;
    const report = await recomputeCalibration({
      windowDays: windowDays ? Number(windowDays) : 60,
      windowStart: typeof windowStart === 'string' ? windowStart : undefined,
      windowEnd: typeof windowEnd === 'string' ? windowEnd : undefined,
    });
    return res.status(201).json(report);
  } catch (err: any) {
    logger.error({ err: err.message }, 'Failed to recompute calibration');
    return res.status(500).json({ error: err.message || 'Failed to recompute calibration' });
  }
});

calibrationRouter.get('/api/calibration/reports/:id', async (req: Request, res: Response) => {
  try {
    const report = await db.getCalibrationReport(req.params.id);
    if (!report) return res.status(404).json({ error: 'Calibration report not found' });
    return res.json(report);
  } catch (err: any) {
    logger.error({ err: err.message, id: req.params.id }, 'Failed to get calibration report');
    return res.status(500).json({ error: 'Failed to get calibration report' });
  }
});

calibrationRouter.post('/api/calibration/reports/:id/apply', async (req: Request, res: Response) => {
  const { id } = req.params;
  const { appliedBy, acceptedSignalTypes } = req.body;

  try {
    if (typeof appliedBy !== 'string' || !appliedBy.trim() || !Array.isArray(acceptedSignalTypes)) {
      return res.status(400).json({ error: 'appliedBy and acceptedSignalTypes are required' });
    }
    await applyReport({ reportId: id, appliedBy, acceptedSignalTypes });
    return res.json(await db.getCalibrationReport(id));
  } catch (err: any) {
    logger.error({ err: err.message, id }, 'Failed to apply calibration report');
    return res.status(500).json({ error: err.message || 'Failed to apply calibration report' });
  }
});

calibrationRouter.post('/api/calibration/reports/:id/reject', async (req: Request, res: Response) => {
  const { id } = req.params;
  const { rejectedBy = 'operator' } = req.body;

  try {
    const report = await rejectCalibrationReport(id, rejectedBy);
    return res.json(report);
  } catch (err: any) {
    logger.error({ err: err.message, id }, 'Failed to reject calibration report');
    return res.status(500).json({ error: 'Failed to reject calibration report' });
  }
});

calibrationRouter.get('/api/calibration/weights', async (req: Request, res: Response) => {
  try {
    const weights = await getActiveWeights();
    return res.json(weights);
  } catch (err: any) {
    logger.error({ err: err.message }, 'Failed to get active weights');
    return res.status(500).json({ error: 'Failed to get active weights' });
  }
});

// --- Case Study Snippets ---

calibrationRouter.get('/api/case-studies', async (req: Request, res: Response) => {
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

calibrationRouter.post('/api/case-studies/generate', async (req: Request, res: Response) => {
  try {
    const proposed = await proposeSnippetsFromMetrics({ clientId: req.body?.clientId, from: req.body?.from, to: req.body?.to });
    return res.status(201).json(proposed);
  } catch (err: any) {
    logger.error({ err: err.message }, 'Failed to generate case study snippets');
    return res.status(500).json({ error: err.message || 'Failed to generate case study snippets' });
  }
});

calibrationRouter.post('/api/case-studies/:id/approve', async (req: Request, res: Response) => {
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

calibrationRouter.post('/api/case-studies/:id/toggle', async (req: Request, res: Response) => {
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
