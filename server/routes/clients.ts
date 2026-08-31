import { Router, Request, Response } from 'express';
import { db } from '../db/database';
import { onboardClient, draftKnowledgeFromWebsite } from '../services/knowledge/clientOnboarding';
import { encryptSecret, redactSecret } from '../services/crypto/secretBox';
import { ingestClientKnowledge } from '../services/knowledge/embedder';
import { createHold, confirmHold, cancelHold } from '../services/booking/holds';
import { ClientProductMetrics, ClientStatus, KnowledgeKind } from '../../src/types';
import { logger } from '../../lib/core/logger';
import { getClientProductMetrics } from '../services/conversation/metrics';
import { queueReviewRequest } from '../services/reviews/reviewRequestEngine';

export const clientsRouter = Router();

// --- Clients CRUD ---

// List all clients
clientsRouter.get('/', async (req: Request, res: Response) => {
  try {
    const status = req.query.status as ClientStatus | undefined;
    const list = await db.listClients({ status });
    return res.json(list);
  } catch (err: any) {
    logger.error({ err: err.message }, 'Failed to list clients');
    return res.status(500).json({ error: 'Failed to list clients' });
  }
});

// Onboard / Create Client
clientsRouter.post('/', async (req: Request, res: Response) => {
  try {
    const result = await onboardClient(req.body);
    return res.status(201).json(result);
  } catch (err: any) {
    logger.error({ err: err.message }, 'Failed to onboard client');
    return res.status(400).json({ error: err.message || 'Failed to onboard client' });
  }
});

// Get Client by ID
clientsRouter.get('/:id', async (req: Request, res: Response) => {
  try {
    const client = await db.getClient(req.params.id);
    if (!client) return res.status(404).json({ error: 'Client not found' });
    return res.json(client);
  } catch (err: any) {
    logger.error({ err: err.message, id: req.params.id }, 'Failed to get client');
    return res.status(500).json({ error: 'Failed to get client' });
  }
});

// Update Client
clientsRouter.patch('/:id', async (req: Request, res: Response) => {
  try {
    const updated = await db.updateClient(req.params.id, req.body);
    if (!updated) return res.status(404).json({ error: 'Client not found' });
    return res.json(updated);
  } catch (err: any) {
    logger.error({ err: err.message, id: req.params.id }, 'Failed to update client');
    return res.status(400).json({ error: err.message || 'Failed to update client' });
  }
});

clientsRouter.post('/:id/knowledge/draft-from-website', async (req: Request, res: Response) => {
  try { return res.status(201).json(await draftKnowledgeFromWebsite({ clientId: req.params.id, websiteUrl: req.body.websiteUrl, sourceLeadId: req.body.sourceLeadId })); }
  catch (err: any) { return res.status(400).json({ error: err.message || 'Failed to draft knowledge' }); }
});

clientsRouter.post('/:id/agent-mode', async (req: Request, res: Response) => {
  if (req.body.agentMode !== 'assist' && req.body.agentMode !== 'auto') return res.status(400).json({ error: 'agentMode must be assist or auto' });
  if (req.body.agentMode === 'auto' && req.body.confirmAutoMode !== true) return res.status(400).json({ error: 'Explicit auto-mode confirmation is required' });
  if (req.body.agentMode === 'auto') {
    const client = await db.getClient(req.params.id);
    const [services, channels, conversations] = await Promise.all([
      db.getClientServices(req.params.id, true),
      db.getClientChannels(req.params.id),
      db.listConversations(req.params.id, { limit: 100000 }),
    ]);
    const messages = (await Promise.all(conversations.map((conversation) => db.listMessages(req.params.id, conversation.id, 100000)))).flat();
    const approvedDrafts = messages.filter((message) => ['approved', 'sent', 'delivered', 'read'].includes(message.status)).length;
    const groundingViolations = messages.filter((message) => /grounding|ungrounded/i.test(message.failureReason || '')).length;
    if (!client || !channels.some((channel) => channel.status === 'connected') || services.filter((service) => service.price !== null).length < 3 || !client.businessHours || !client.escalationPhone && !client.escalationEmail || approvedDrafts < 20 || groundingViolations > 0) {
      return res.status(409).json({ error: 'Auto-mode promotion checklist is incomplete', approvedDrafts, groundingViolations });
    }
  }
  const updated = await db.updateClient(req.params.id, { agentMode: req.body.agentMode });
  return updated ? res.json(updated) : res.status(404).json({ error: 'Client not found' });
});

clientsRouter.get('/:id/auto-readiness', async (req: Request, res: Response) => {
  try {
    const conversations = await db.listConversations(req.params.id, { limit: 100000 });
    const messages = (await Promise.all(conversations.map((conversation) => db.listMessages(req.params.id, conversation.id, 100000)))).flat();
    const approvedDrafts = messages.filter((message) => ['approved', 'sent', 'delivered', 'read'].includes(message.status)).length;
    const groundingViolations = messages.filter((message) => /grounding|ungrounded/i.test(message.failureReason || '')).length;
    return res.json({ approvedDrafts, groundingViolations });
  } catch (err: any) {
    logger.error({ err: err.message, clientId: req.params.id }, 'Failed to calculate auto-mode readiness');
    return res.status(500).json({ error: 'Failed to calculate auto-mode readiness' });
  }
});

// --- Channels ---

// List Client Channels
clientsRouter.get('/:id/channels', async (req: Request, res: Response) => {
  try {
    const channels = await db.getClientChannels(req.params.id);
    return res.json(channels.map((c) => redactSecret(c)));
  } catch (err: any) {
    logger.error({ err: err.message, clientId: req.params.id }, 'Failed to list client channels');
    return res.status(500).json({ error: 'Failed to list client channels' });
  }
});

// Create / Connect Channel
clientsRouter.post('/:id/channels', async (req: Request, res: Response) => {
  try {
    const { platform, externalId, displayName, credentialsPlaintext, webhookVerifyToken } = req.body;
    if (!platform || !externalId || !credentialsPlaintext) {
      return res.status(400).json({ error: 'Missing required platform, externalId, or credentialsPlaintext' });
    }

    const credentialsEncrypted = encryptSecret(JSON.stringify(credentialsPlaintext));
    const channel = await db.createClientChannel(req.params.id, {
      platform,
      externalId,
      displayName: displayName || null,
      credentialsEncrypted,
      webhookVerifyToken: webhookVerifyToken || null,
      status: 'connected',
      lastInboundAt: null,
      lastOutboundAt: null,
      lastErrorAt: null,
      lastError: null,
    });

    return res.status(201).json(redactSecret(channel));
  } catch (err: any) {
    logger.error({ err: err.message, clientId: req.params.id }, 'Failed to create client channel');
    return res.status(400).json({ error: err.message || 'Failed to create channel' });
  }
});

// --- Services ---

// List Services
clientsRouter.get('/:id/services', async (req: Request, res: Response) => {
  try {
    const activeOnly = req.query.active === 'true';
    const services = await db.getClientServices(req.params.id, activeOnly);
    return res.json(services);
  } catch (err: any) {
    logger.error({ err: err.message, clientId: req.params.id }, 'Failed to list client services');
    return res.status(500).json({ error: 'Failed to list client services' });
  }
});

// Create Service
clientsRouter.post('/:id/services', async (req: Request, res: Response) => {
  try {
    const service = await db.createClientService(req.params.id, req.body);
    return res.status(201).json(service);
  } catch (err: any) {
    logger.error({ err: err.message, clientId: req.params.id }, 'Failed to create client service');
    return res.status(400).json({ error: err.message || 'Failed to create service' });
  }
});

// Update Service
clientsRouter.patch('/:id/services/:serviceId', async (req: Request, res: Response) => {
  try {
    const updated = await db.updateClientService(req.params.id, req.params.serviceId, req.body);
    if (!updated) return res.status(404).json({ error: 'Service not found' });
    return res.json(updated);
  } catch (err: any) {
    logger.error({ err: err.message, clientId: req.params.id, serviceId: req.params.serviceId }, 'Failed to update service');
    return res.status(400).json({ error: err.message || 'Failed to update service' });
  }
});

// Delete Service
clientsRouter.delete('/:id/services/:serviceId', async (req: Request, res: Response) => {
  try {
    const deleted = await db.deleteClientService(req.params.id, req.params.serviceId);
    return res.json({ ok: deleted });
  } catch (err: any) {
    logger.error({ err: err.message, clientId: req.params.id, serviceId: req.params.serviceId }, 'Failed to delete service');
    return res.status(500).json({ error: 'Failed to delete service' });
  }
});

// --- Knowledge Base ---

// List Knowledge Base
clientsRouter.get('/:id/knowledge', async (req: Request, res: Response) => {
  try {
    const kind = req.query.kind as KnowledgeKind | undefined;
    const activeOnly = req.query.active !== 'false';
    const items = await db.getClientKnowledgeList(req.params.id, { kind, activeOnly });
    return res.json(items);
  } catch (err: any) {
    logger.error({ err: err.message, clientId: req.params.id }, 'Failed to list client knowledge');
    return res.status(500).json({ error: 'Failed to list knowledge items' });
  }
});

// Ingest Knowledge
clientsRouter.post('/:id/knowledge', async (req: Request, res: Response) => {
  try {
    const items = Array.isArray(req.body) ? req.body : [req.body];
    const result = await ingestClientKnowledge(req.params.id, items, 'api_operator');
    return res.status(201).json(result);
  } catch (err: any) {
    logger.error({ err: err.message, clientId: req.params.id }, 'Failed to ingest knowledge');
    return res.status(400).json({ error: err.message || 'Failed to ingest knowledge' });
  }
});

// Update Knowledge
clientsRouter.patch('/:id/knowledge/:knowledgeId', async (req: Request, res: Response) => {
  try {
    const updated = await db.updateClientKnowledge(req.params.id, req.params.knowledgeId, req.body);
    if (!updated) return res.status(404).json({ error: 'Knowledge item not found' });
    return res.json(updated);
  } catch (err: any) {
    logger.error({ err: err.message, clientId: req.params.id, knowledgeId: req.params.knowledgeId }, 'Failed to update knowledge');
    return res.status(400).json({ error: err.message || 'Failed to update knowledge' });
  }
});

// Deactivate Knowledge
clientsRouter.delete('/:id/knowledge/:knowledgeId', async (req: Request, res: Response) => {
  try {
    const deactivated = await db.deactivateClientKnowledge(req.params.id, req.params.knowledgeId);
    return res.json({ ok: deactivated });
  } catch (err: any) {
    logger.error({ err: err.message, clientId: req.params.id, knowledgeId: req.params.knowledgeId }, 'Failed to deactivate knowledge');
    return res.status(500).json({ error: 'Failed to deactivate knowledge' });
  }
});

// --- Bookings ---

// List Bookings
clientsRouter.get('/:id/bookings', async (req: Request, res: Response) => {
  try {
    const { status, resourceId, fromDate, toDate } = req.query as Record<string, string>;
    const bookings = await db.listBookings(req.params.id, { status: status as any, resourceId, fromDate, toDate });
    return res.json(bookings);
  } catch (err: any) {
    logger.error({ err: err.message, clientId: req.params.id }, 'Failed to list bookings');
    return res.status(500).json({ error: 'Failed to list bookings' });
  }
});

// Create Booking Hold
clientsRouter.post('/:id/bookings/hold', async (req: Request, res: Response) => {
  try {
    const result = await createHold(req.params.id, req.body.conversationId || null, req.body);
    if (!result.ok) return res.status(409).json(result);
    return res.status(201).json(result);
  } catch (err: any) {
    logger.error({ err: err.message, clientId: req.params.id }, 'Failed to create booking hold');
    return res.status(400).json({ error: err.message || 'Failed to hold booking' });
  }
});

// Confirm Booking
clientsRouter.post('/:id/bookings/:bookingId/confirm', async (req: Request, res: Response) => {
  try {
    const result = await confirmHold(req.params.id, req.params.bookingId, req.body.customerName, req.body.customerPhone);
    if (!result.ok) return res.status(400).json(result);
    return res.json(result);
  } catch (err: any) {
    logger.error({ err: err.message, clientId: req.params.id, bookingId: req.params.bookingId }, 'Failed to confirm booking');
    return res.status(400).json({ error: err.message || 'Failed to confirm booking' });
  }
});

// Cancel Booking
clientsRouter.post('/:id/bookings/:bookingId/cancel', async (req: Request, res: Response) => {
  try {
    const result = await cancelHold(req.params.id, req.params.bookingId, req.body.reason);
    return res.json(result);
  } catch (err: any) {
    logger.error({ err: err.message, clientId: req.params.id, bookingId: req.params.bookingId }, 'Failed to cancel booking');
    return res.status(400).json({ error: err.message || 'Failed to cancel booking' });
  }
});

clientsRouter.post('/:id/bookings/:bookingId/complete', async (req: Request, res: Response) => {
  try {
    const booking = await db.completeBooking(req.params.id, req.params.bookingId);
    if (!booking) return res.status(409).json({ error: 'Only a confirmed booking can be completed.' });
    if (booking.customerPhone) {
      await queueReviewRequest({ clientId: req.params.id, bookingId: booking.id, conversationId: booking.conversationId || undefined, customerPhone: booking.customerPhone, customerName: booking.customerName || undefined });
    }
    return res.json(booking);
  } catch (err: any) {
    logger.error({ err: err.message, clientId: req.params.id, bookingId: req.params.bookingId }, 'Failed to complete booking');
    return res.status(400).json({ error: err.message || 'Failed to complete booking' });
  }
});

// --- Real-time Metrics ---

clientsRouter.get('/:id/metrics', async (req: Request, res: Response) => {
  try {
    const clientId = req.params.id;
    const client = await db.getClient(clientId);
    if (!client) return res.status(404).json({ error: 'Client not found' });
    const from = typeof req.query.from === 'string' ? req.query.from : new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString();
    const to = typeof req.query.to === 'string' ? req.query.to : new Date().toISOString();
    const metrics = await getClientProductMetrics({ clientId, from, to });
    const [conversations, bookings, escalations, reviewRequests, reviewResponses] = await Promise.all([
      db.listConversations(clientId),
      db.listBookings(clientId),
      db.listEscalations(clientId),
      db.listReviewRequests(clientId),
      db.listReviewResponses(clientId),
    ]);

    const totalConversations = conversations.length;
    const activeConversations = conversations.filter((c) => c.state !== 'closed' && c.state !== 'spam').length;
    const bookedConversations = conversations.filter((c) => c.state === 'booked').length;
    const leadsCaptured = conversations.filter((c) => c.state === 'lead_captured').length;
    const totalBookings = bookings.length;
    const heldBookings = bookings.filter((b) => b.status === 'held').length;
    const confirmedBookings = bookings.filter((b) => b.status === 'confirmed').length;
    const openEscalations = escalations.filter((e) => !e.resolvedAt).length;

    const confirmedBookingValue = bookings
      .filter((b) => b.status === 'confirmed')
      .reduce((sum, b) => sum + (b.priceQuoted || 0), 0);

    const containedConversations = conversations.filter((c) => !c.humanTakeoverAt && c.state !== 'awaiting_human').length;

    return res.json({
      metrics,
      liveStats: {
        totalConversations,
        activeConversations,
        bookedConversations,
        totalBookings,
        confirmedBookings,
        openEscalations,
      },
      reviewMetrics: {
        requestsSent: reviewRequests.filter((request: any) => ['sent', 'clicked', 'completed'].includes(request.status)).length,
        completionRate: reviewRequests.filter((request: any) => ['sent', 'clicked', 'completed'].includes(request.status)).length
          ? reviewRequests.filter((request: any) => request.status === 'completed').length / reviewRequests.filter((request: any) => ['sent', 'clicked', 'completed'].includes(request.status)).length
          : null,
        ratingTrend: reviewResponses.map((response: any) => ({ rating: response.reviewRating, createdAt: response.createdAt })),
        ownerResponseCoverage: reviewResponses.length ? reviewResponses.filter((response: any) => ['approved', 'posted'].includes(response.status)).length / reviewResponses.length : null,
      },
    });
  } catch (err: any) {
    logger.error({ err: err.message, clientId: req.params.id }, 'Failed to calculate client metrics');
    return res.status(500).json({ error: 'Failed to calculate client metrics' });
  }
});
