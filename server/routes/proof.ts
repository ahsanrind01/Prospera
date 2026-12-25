import { Router, Request, Response } from 'express';
import { db } from '../db/database';
import { logger } from '../../lib/core/logger';
import { allowPageScript } from '../middleware/securityHeaders';
import { recordPageView } from '../services/proof/demoEngagementSignals';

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

    // Tools that check the links in an email open the page too, but only for a moment. The user looks at it with ?preview.
    const nonce = allowPageScript(res);
    const count = 'preview' in req.query ? '' : `<script nonce="${nonce}">setTimeout(() => fetch('/api/proof/${encodeURIComponent(asset.slug)}/seen', { method: 'POST' }).catch(() => {}), 3000);</script>\n`;
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    return res.send(asset.html.replace('</body>', () => `${count}</body>`));
  } catch (err: any) {
    logger.error({ err: err.message, slug }, 'Error serving proof asset');
    return res.status(500).send('<h1>Server Error</h1><p>Failed to load proof report.</p>');
  }
});

proofRouter.post('/api/proof/:slug/seen', async (req: Request, res: Response) => {
  if (!checkRateLimit(req.ip || 'unknown', 60, 60000)) return res.status(429).end();
  await recordPageView(req.params.slug)
    .catch((err: any) => logger.warn({ err: err?.message, slug: req.params.slug }, 'Could not count a visit to the page'));
  return res.status(204).end();
});
