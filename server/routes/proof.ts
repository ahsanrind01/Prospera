import { Router, Request, Response } from 'express';
import { db } from '../db/database';
import { renderProofAsset } from '../services/proof/proofAssetRenderer';
import { logger } from '../../lib/core/logger';
import { wasContacted } from '../../lib/leadEngine/leadStateMachine';

export const proofRouter = Router();

const ipRequestTimestamps = new Map<string, number[]>();

function checkRateLimit(ip: string, maxReq = 30, windowMs = 60000): boolean {
  const now = Date.now();
  let timestamps = ipRequestTimestamps.get(ip) || [];
  timestamps = timestamps.filter((t) => now - t < windowMs);
  if (timestamps.length >= maxReq) {
    ipRequestTimestamps.set(ip, timestamps);
    return false;
  }
  timestamps.push(now);
  ipRequestTimestamps.set(ip, timestamps);
  return true;
}

// ----------------------------------------------------------------------------
// Public Viewer
// ----------------------------------------------------------------------------

proofRouter.get('/proof/:slug', async (req: Request, res: Response) => {
  const { slug } = req.params;
  const ip = req.ip || 'unknown';

  if (!checkRateLimit(ip, 60, 60000)) {
    return res.status(429).send('<h1>Too Many Requests</h1><p>Please wait a moment and refresh.</p>');
  }

  res.setHeader('X-Robots-Tag', 'noindex, nofollow');

  try {
    const asset = await db.getProofAssetBySlug(slug);
    const nowIso = new Date().toISOString();
    if (!asset || asset.status !== 'published' || asset.expiresAt <= nowIso) {
      return res.status(404).send('Not found.');
    }

    // The business gets the link with the first message. A visit before that is the user who checks the page.
    const lead = await db.getLead(asset.leadId);
    if (lead && wasContacted(lead)) {
      await db.updateProofAsset(asset.id, {
        viewCount: (asset.viewCount || 0) + 1,
        firstViewedAt: asset.firstViewedAt || nowIso,
        lastViewedAt: nowIso,
      });
    }

    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    return res.send(asset.html);
  } catch (err: any) {
    logger.error({ err: err.message, slug }, 'Error serving proof asset');
    return res.status(500).send('<h1>Server Error</h1><p>Failed to load proof report.</p>');
  }
});

// ----------------------------------------------------------------------------
// Admin Endpoints
// ----------------------------------------------------------------------------

proofRouter.post('/api/admin/proof/generate', async (req: Request, res: Response) => {
  const { leadId, expiresInDays } = req.body;
  if (!leadId) {
    return res.status(400).json({ error: 'leadId is required.' });
  }

  try {
    const record = await renderProofAsset({ leadId, expiresInDays });
    return res.status(201).json(record);
  } catch (err: any) {
    logger.error({ err: err.message, leadId }, 'Failed to generate proof asset');
    return res.status(500).json({ error: err.message || 'Failed to generate proof asset' });
  }
});

proofRouter.get('/api/admin/proof/lead/:leadId', async (req: Request, res: Response) => {
  try {
    const assets = await db.getProofAssetsByLeadId(req.params.leadId);
    return res.json(assets);
  } catch (err: any) {
    logger.error({ err: err.message, leadId: req.params.leadId }, 'Failed to list proof assets for lead');
    return res.status(500).json({ error: 'Failed to list proof assets' });
  }
});

proofRouter.post('/api/admin/proof/:id/status', async (req: Request, res: Response) => {
  const { id } = req.params;
  const { status } = req.body;

  if (!status || !['published', 'revoked', 'expired'].includes(status)) {
    return res.status(400).json({ error: 'Valid status required: published, revoked, expired' });
  }

  try {
    const updated = await db.updateProofAsset(id, { status });
    if (!updated) {
      return res.status(404).json({ error: 'Proof asset not found' });
    }
    return res.json(updated);
  } catch (err: any) {
    logger.error({ err: err.message, id }, 'Failed to update proof asset status');
    return res.status(500).json({ error: 'Failed to update status' });
  }
});
