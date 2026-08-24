import { Router, Request, Response } from 'express';
import { db } from '../db/database';
import {
  createCampaignSegment,
  runCampaignDryRun,
  approveAndLaunchCampaign,
  pauseCampaign,
  dispatchCampaignBatch,
} from '../../lib/campaigns/reactivationCampaigner';
import { logger } from '../../lib/logger';

export const campaignsRouter = Router();

campaignsRouter.get('/api/clients/:clientId/campaigns', async (req: Request, res: Response) => {
  const { clientId } = req.params;
  try {
    const list = await db.listCampaigns(clientId);
    return res.json(list);
  } catch (err: any) {
    logger.error({ err: err.message, clientId }, 'Failed to list campaigns');
    return res.status(500).json({ error: 'Failed to list campaigns' });
  }
});

campaignsRouter.post('/api/clients/:clientId/campaigns', async (req: Request, res: Response) => {
  const { clientId } = req.params;
  const { name, kind, templateName, templateLanguage, templateVariables, segmentDefinition, dailySendCap } = req.body;

  if (!name || !templateName) {
    return res.status(400).json({ error: 'name and templateName are required' });
  }

  try {
    const campaign = await createCampaignSegment({
      clientId,
      name,
      kind,
      templateName,
      templateLanguage,
      templateVariables,
      segmentDefinition,
      dailySendCap: dailySendCap ? Number(dailySendCap) : 100,
    });
    return res.status(201).json(campaign);
  } catch (err: any) {
    logger.error({ err: err.message, clientId }, 'Failed to create campaign');
    return res.status(500).json({ error: err.message || 'Failed to create campaign' });
  }
});

campaignsRouter.get('/api/clients/:clientId/campaigns/:id', async (req: Request, res: Response) => {
  const { clientId, id } = req.params;
  try {
    const campaign = await db.getCampaign(clientId, id);
    if (!campaign) return res.status(404).json({ error: 'Campaign not found' });
    const recipients = await db.listCampaignRecipients(clientId, id);
    return res.json({ campaign, recipients });
  } catch (err: any) {
    logger.error({ err: err.message, clientId, id }, 'Failed to get campaign');
    return res.status(500).json({ error: 'Failed to get campaign' });
  }
});

campaignsRouter.post('/api/clients/:clientId/campaigns/:id/dry-run', async (req: Request, res: Response) => {
  const { clientId, id } = req.params;
  try {
    const preview = await runCampaignDryRun(clientId, id);
    return res.json(preview);
  } catch (err: any) {
    logger.error({ err: err.message, clientId, id }, 'Failed to dry-run campaign');
    return res.status(500).json({ error: err.message || 'Failed to dry-run campaign' });
  }
});

campaignsRouter.post('/api/clients/:clientId/campaigns/:id/approve', async (req: Request, res: Response) => {
  const { clientId, id } = req.params;
  const { approvedBy } = req.body;
  if (typeof approvedBy !== 'string' || !approvedBy.trim()) return res.status(400).json({ error: 'approvedBy is required' });

  try {
    const updated = await approveAndLaunchCampaign(clientId, id, approvedBy);
    return res.json(updated);
  } catch (err: any) {
    logger.error({ err: err.message, clientId, id }, 'Failed to approve campaign');
    return res.status(500).json({ error: err.message || 'Failed to approve campaign' });
  }
});

campaignsRouter.post('/api/clients/:clientId/campaigns/:id/pause', async (req: Request, res: Response) => {
  const { clientId, id } = req.params;
  try {
    const updated = await pauseCampaign(clientId, id);
    return res.json(updated);
  } catch (err: any) {
    logger.error({ err: err.message, clientId, id }, 'Failed to pause campaign');
    return res.status(500).json({ error: 'Failed to pause campaign' });
  }
});

campaignsRouter.post('/api/clients/:clientId/campaigns/:id/dispatch', async (req: Request, res: Response) => {
  const { clientId, id } = req.params;
  const { batchSize = 25 } = req.body;

  try {
    const result = await dispatchCampaignBatch(clientId, id, Number(batchSize));
    return res.json(result);
  } catch (err: any) {
    logger.error({ err: err.message, clientId, id }, 'Failed to dispatch campaign batch');
    return res.status(500).json({ error: err.message || 'Failed to dispatch campaign batch' });
  }
});
