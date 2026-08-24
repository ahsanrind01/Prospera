import { Router, Request, Response } from 'express';
import { db } from '../db/database';
import { queueReviewRequest } from '../../lib/reviews/reviewRequestEngine';
import { draftReviewResponse, approveReviewResponse, rejectReviewResponse } from '../../lib/reviews/reviewResponseDrafter';
import { logger } from '../../lib/logger';

export const reviewsRouter = Router();

// --- Review Requests ---

reviewsRouter.get('/api/clients/:clientId/reviews/requests', async (req: Request, res: Response) => {
  const { clientId } = req.params;
  try {
    const list = await db.listReviewRequests(clientId);
    return res.json(list);
  } catch (err: any) {
    logger.error({ err: err.message, clientId }, 'Failed to list review requests');
    return res.status(500).json({ error: 'Failed to list review requests' });
  }
});

reviewsRouter.post('/api/clients/:clientId/reviews/requests/trigger', async (req: Request, res: Response) => {
  const { clientId } = req.params;
  const { bookingId, customerPhone, customerName } = req.body;

  if (!customerPhone) {
    return res.status(400).json({ error: 'customerPhone is required' });
  }

  try {
    const record = await queueReviewRequest({
      clientId,
      bookingId,
      customerPhone,
      customerName,
    });
    if (!record) {
      return res.status(200).json({ message: 'Suppressed due to recent contact cooldown' });
    }
    return res.status(201).json(record);
  } catch (err: any) {
    logger.error({ err: err.message, clientId }, 'Failed to trigger review request');
    return res.status(500).json({ error: err.message || 'Failed to trigger review request' });
  }
});

// --- Review Responses ---

reviewsRouter.get('/api/clients/:clientId/reviews/responses', async (req: Request, res: Response) => {
  const { clientId } = req.params;
  const { status } = req.query;
  try {
    const list = await db.listReviewResponses(clientId, status as string | undefined);
    return res.json(list);
  } catch (err: any) {
    logger.error({ err: err.message, clientId }, 'Failed to list review responses');
    return res.status(500).json({ error: 'Failed to list review responses' });
  }
});

reviewsRouter.post('/api/clients/:clientId/reviews/responses/draft', async (req: Request, res: Response) => {
  const { clientId } = req.params;
  const { reviewRating, reviewText, externalReviewId } = req.body;

  if (!reviewRating || !reviewText) {
    return res.status(400).json({ error: 'reviewRating and reviewText are required' });
  }

  try {
    const record = await draftReviewResponse({
      clientId,
      reviewRating: Number(reviewRating),
      reviewText,
      externalReviewId,
    });
    return res.status(201).json(record);
  } catch (err: any) {
    logger.error({ err: err.message, clientId }, 'Failed to draft review response');
    return res.status(500).json({ error: err.message || 'Failed to draft review response' });
  }
});

reviewsRouter.post('/api/clients/:clientId/reviews/responses/:id/approve', async (req: Request, res: Response) => {
  const { clientId, id } = req.params;
  const { approvedBy } = req.body;
  if (typeof approvedBy !== 'string' || !approvedBy.trim()) return res.status(400).json({ error: 'approvedBy is required' });

  try {
    const updated = await approveReviewResponse(clientId, id, approvedBy);
    if (!updated) return res.status(404).json({ error: 'Review response not found' });
    return res.json(updated);
  } catch (err: any) {
    logger.error({ err: err.message, clientId, id }, 'Failed to approve review response');
    return res.status(500).json({ error: 'Failed to approve review response' });
  }
});

reviewsRouter.post('/api/clients/:clientId/reviews/responses/:id/reject', async (req: Request, res: Response) => {
  const { clientId, id } = req.params;

  try {
    const updated = await rejectReviewResponse(clientId, id);
    if (!updated) return res.status(404).json({ error: 'Review response not found' });
    return res.json(updated);
  } catch (err: any) {
    logger.error({ err: err.message, clientId, id }, 'Failed to reject review response');
    return res.status(500).json({ error: 'Failed to reject review response' });
  }
});
