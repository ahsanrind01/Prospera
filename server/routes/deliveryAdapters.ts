import { Router, Request, Response } from 'express';
import { handleMissedCallWebhook } from '../services/delivery/missedCallTextBackAdapter';
import { handleWebChatMessage } from '../services/delivery/webChatWidgetAdapter';
import { handleAfterHoursSubmission } from '../services/delivery/afterHoursFormAdapter';
import { logger } from '../../lib/core/logger';

export const deliveryAdaptersRouter = Router();

/**
 * POST /api/delivery/missed-call
 * Telephony webhook endpoint for missed-call text-back.
 */
deliveryAdaptersRouter.post('/missed-call', async (req: Request, res: Response): Promise<void> => {
  try {
    const { clientId, callerPhone, businessPhone, callSid, callDurationSeconds, signature } = req.body;
    if (!clientId || !callerPhone || !businessPhone) {
      res.status(400).json({ error: 'clientId, callerPhone, and businessPhone are required' });
      return;
    }

    const result = await handleMissedCallWebhook({
      clientId: String(clientId),
      callerPhone: String(callerPhone),
      businessPhone: String(businessPhone),
      callSid: String(callSid || `call_${Date.now()}`),
      callDurationSeconds: Number(callDurationSeconds || 0),
      signature: signature ? String(signature) : undefined,
    });

    if (result.action === 'disabled') {
      res.status(200).json(result);
      return;
    }

    if (!result.success) {
      res.status(400).json(result);
      return;
    }

    res.status(200).json(result);
  } catch (error: any) {
    logger.error({ err: error?.message }, 'Failed to handle missed call webhook');
    res.status(500).json({ error: error?.message || 'Internal server error' });
  }
});

/**
 * POST /api/delivery/chat-message
 * Intake endpoint for web chat widget messages.
 */
deliveryAdaptersRouter.post('/chat-message', async (req: Request, res: Response): Promise<void> => {
  try {
    const { clientId, visitorId, messageText, conversationId, visitorName, visitorEmail, visitorPhone } = req.body;
    if (!clientId || !visitorId || !messageText) {
      res.status(400).json({ error: 'clientId, visitorId, and messageText are required' });
      return;
    }

    const result = await handleWebChatMessage({
      clientId: String(clientId),
      visitorId: String(visitorId),
      messageText: String(messageText),
      conversationId: conversationId ? String(conversationId) : undefined,
      visitorName: visitorName ? String(visitorName) : undefined,
      visitorEmail: visitorEmail ? String(visitorEmail) : undefined,
      visitorPhone: visitorPhone ? String(visitorPhone) : undefined,
    });

    if (result.action === 'disabled') {
      res.status(200).json(result);
      return;
    }

    if (!result.success) {
      res.status(400).json(result);
      return;
    }

    res.status(200).json(result);
  } catch (error: any) {
    logger.error({ err: error?.message }, 'Failed to handle web chat message');
    res.status(500).json({ error: error?.message || 'Internal server error' });
  }
});

/**
 * POST /api/delivery/after-hours
 * Intake endpoint for after-hours enquiry submissions.
 */
deliveryAdaptersRouter.post('/after-hours', async (req: Request, res: Response): Promise<void> => {
  try {
    const { clientId, customerName, customerContact, serviceRequested, notes } = req.body;
    if (!clientId || !customerName || !customerContact) {
      res.status(400).json({ error: 'clientId, customerName, and customerContact are required' });
      return;
    }

    const result = await handleAfterHoursSubmission({
      clientId: String(clientId),
      customerName: String(customerName),
      customerContact: String(customerContact),
      serviceRequested: serviceRequested ? String(serviceRequested) : undefined,
      notes: notes ? String(notes) : undefined,
    });

    if (result.action === 'disabled') {
      res.status(200).json(result);
      return;
    }

    if (!result.success) {
      res.status(400).json(result);
      return;
    }

    res.status(200).json(result);
  } catch (error: any) {
    logger.error({ err: error?.message }, 'Failed to handle after-hours submission');
    res.status(500).json({ error: error?.message || 'Internal server error' });
  }
});
