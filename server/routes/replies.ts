import { Router, Request, Response } from 'express';
import { db } from '../db/database';
import { processInboundReply } from '../../agents/replyClassifier';
import { logger } from '../../lib/core/logger';

export const repliesRouter = Router();

/**
 * POST /api/replies/classify
 * Ingests an inbound reply, classifies it, persists the record, and triggers routing/suppression.
 */
repliesRouter.post('/classify', async (req: Request, res: Response): Promise<void> => {
  try {
    const { leadId, runId, messageText, channel, senderContact } = req.body;
    if (!messageText || typeof messageText !== 'string') {
      res.status(400).json({ error: 'messageText string is required' });
      return;
    }

    const reply = await processInboundReply({
      leadId,
      runId,
      messageText,
      channel: channel || 'email',
      senderContact,
    });

    res.status(201).json({ success: true, reply });
  } catch (error: any) {
    logger.error({ err: error?.message }, 'Failed to process inbound reply');
    res.status(500).json({ error: error?.message || 'Inbound reply processing failed' });
  }
});

/**
 * GET /api/replies/queue
 * Returns pending operator SLA queue items sorted by target SLA timestamp.
 */
repliesRouter.get('/queue', async (req: Request, res: Response): Promise<void> => {
  try {
    const status = req.query.status ? String(req.query.status) : 'pending';
    const requiresHuman = req.query.requiresHuman !== undefined ? req.query.requiresHuman === 'true' : true;
    const replies = await db.listInboundReplies({
      status,
      requiresHumanReview: requiresHuman,
      leadId: req.query.leadId ? String(req.query.leadId) : undefined,
    });

    res.json({
      success: true,
      count: replies.length,
      queue: replies,
    });
  } catch (error: any) {
    logger.error({ err: error?.message }, 'Failed to list SLA queue');
    res.status(500).json({ error: error?.message || 'Failed to list SLA queue' });
  }
});

/**
 * GET /api/replies/:id
 * Fetches a single inbound reply by ID.
 */
repliesRouter.get('/:id', async (req: Request, res: Response): Promise<void> => {
  try {
    const reply = await db.getInboundReply(req.params.id);
    if (!reply) {
      res.status(404).json({ error: 'Reply not found' });
      return;
    }
    res.json({ success: true, reply });
  } catch (error: any) {
    res.status(500).json({ error: error?.message || 'Failed to get reply' });
  }
});

/**
 * POST /api/replies/:id/resolve
 * Operator marks a reply as resolved with the action taken.
 */
repliesRouter.post('/:id/resolve', async (req: Request, res: Response): Promise<void> => {
  try {
    const { handledBy, actionTaken, notes } = req.body;
    if (!handledBy || !actionTaken) {
      res.status(400).json({ error: 'handledBy and actionTaken are required' });
      return;
    }

    const resolved = await db.resolveInboundReply(req.params.id, {
      handledBy: String(handledBy),
      actionTaken: String(actionTaken),
      notes: notes ? String(notes) : undefined,
    });

    if (!resolved) {
      res.status(404).json({ error: 'Reply not found' });
      return;
    }

    res.json({ success: true, reply: resolved });
  } catch (error: any) {
    logger.error({ err: error?.message }, 'Failed to resolve reply');
    res.status(500).json({ error: error?.message || 'Failed to resolve reply' });
  }
});
