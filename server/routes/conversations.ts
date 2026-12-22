import { Router, Request, Response } from 'express';
import { db } from '../db/database';
import { sendMessage } from '../services/conversation/outboundSender';
import { runConversationTurn } from '../services/conversation/engine';
import { ConversationState } from '../../src/types';
import { logger } from '../../lib/core/logger';

export const conversationsRouter = Router();

// Helper to extract clientId from header or query param
function resolveClientId(req: Request): string | null {
  return (
    (req.headers['x-client-id'] as string) ||
    (req.query.clientId as string) ||
    req.body.clientId ||
    null
  );
}

// List Conversations
conversationsRouter.get('/', async (req: Request, res: Response) => {
  const clientId = resolveClientId(req);
  if (!clientId) {
    return res.status(400).json({ error: 'Missing required clientId header or query parameter' });
  }

  try {
    const state = req.query.state as ConversationState | undefined;
    const limit = req.query.limit ? Number(req.query.limit) : 50;
    const offset = req.query.offset ? Number(req.query.offset) : 0;

    const list = await db.listConversations(clientId, { state, limit, offset });
    return res.json(list);
  } catch (err: any) {
    logger.error({ err: err.message, clientId }, 'Failed to list conversations');
    return res.status(500).json({ error: 'Failed to list conversations' });
  }
});

// Keep the fixed stream route before /:id. Otherwise Express interprets
// "stream" as a conversation ID and the operator console stays reconnecting.
conversationsRouter.get('/stream', (req: Request, res: Response) => {
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  res.write(`event: ready\ndata: ${JSON.stringify({ type: 'connected', clientId: resolveClientId(req) })}\n\n`);
  const timer = setInterval(() => res.write(': keepalive\n\n'), 15000);
  req.on('close', () => clearInterval(timer));
});

// Drafts waiting for a person, for one client or for all. Also before /:id.
conversationsRouter.get('/pending-approvals', async (req: Request, res: Response) => {
  try {
    const pending = await db.listMessagesPendingApproval(resolveClientId(req) || undefined);
    const clientNames = new Map((await db.listClients()).map((client) => [client.id, client.businessName]));
    const items = await Promise.all(pending.map(async (message) => {
      const conversation = await db.getConversation(message.clientId, message.conversationId);
      return {
        clientId: message.clientId,
        clientName: clientNames.get(message.clientId) || 'Client',
        conversationId: message.conversationId,
        customerName: conversation?.customerName || conversation?.customerPhone || null,
        serviceWindowExpiresAt: conversation?.serviceWindowExpiresAt || null,
        message,
      };
    }));
    return res.json(items);
  } catch (err: any) {
    logger.error({ err: err.message }, 'Failed to list pending approvals');
    return res.status(500).json({ error: 'Failed to list pending approvals' });
  }
});

// Get Conversation by ID
conversationsRouter.get('/:id', async (req: Request, res: Response) => {
  const clientId = resolveClientId(req);
  if (!clientId) {
    return res.status(400).json({ error: 'Missing required clientId' });
  }

  try {
    const conv = await db.getConversation(clientId, req.params.id);
    if (!conv) return res.status(404).json({ error: 'Conversation not found' });
    return res.json(conv);
  } catch (err: any) {
    logger.error({ err: err.message, clientId, conversationId: req.params.id }, 'Failed to get conversation');
    return res.status(500).json({ error: 'Failed to get conversation' });
  }
});

// List Messages for Conversation
conversationsRouter.get('/:id/messages', async (req: Request, res: Response) => {
  const clientId = resolveClientId(req);
  if (!clientId) {
    return res.status(400).json({ error: 'Missing required clientId' });
  }

  try {
    const limit = req.query.limit ? Number(req.query.limit) : 100;
    const messages = await db.listMessages(clientId, req.params.id, limit);
    return res.json(messages);
  } catch (err: any) {
    logger.error({ err: err.message, clientId, conversationId: req.params.id }, 'Failed to list messages');
    return res.status(500).json({ error: 'Failed to list messages' });
  }
});

// Send Operator Message or Trigger Turn
conversationsRouter.post('/:id/messages', async (req: Request, res: Response) => {
  const clientId = resolveClientId(req);
  if (!clientId) {
    return res.status(400).json({ error: 'Missing required clientId' });
  }

  const { body, role = 'human', isOperatorManual = true } = req.body;
  if (!body || !body.trim()) {
    return res.status(400).json({ error: 'Message body cannot be empty' });
  }

  try {
    const conversation = await db.getConversation(clientId, req.params.id);
    if (!conversation) return res.status(404).json({ error: 'Conversation not found' });

    if (isOperatorManual) {
      // Create outbound message drafted and approved by human operator
      const outboundMessage = await db.createMessage(clientId, {
        conversationId: req.params.id,
        direction: 'outbound',
        platform: conversation.platform,
        externalMessageId: null,
        role: role as any,
        contentType: 'text',
        body,
        mediaUrl: null,
        toolCalls: null,
        groundedFacts: null,
        status: 'approved',
        approvedBy: 'human_operator',
        approvedAt: new Date().toISOString(),
        sentAt: null,
        failureReason: null,
        latencyMs: null,
      });

      // Dispatch immediately through single outbound path
      const sendResult = await sendMessage(clientId, outboundMessage.id, { forceApprove: true });
      return res.status(201).json({ message: outboundMessage, sendResult });
    }

    // Trigger AI engine turn on a simulated message
    const inboundMessage = await db.createMessage(clientId, {
      conversationId: req.params.id,
      direction: 'inbound',
      platform: conversation.platform,
      externalMessageId: null,
      role: 'customer',
      contentType: 'text',
      body,
      mediaUrl: null,
      toolCalls: null,
      groundedFacts: null,
      status: 'received',
      approvedBy: null,
      approvedAt: null,
      sentAt: new Date().toISOString(),
      failureReason: null,
      latencyMs: null,
    });

    const turnResult = await runConversationTurn(clientId, req.params.id, inboundMessage);
    return res.status(201).json(turnResult);
  } catch (err: any) {
    logger.error({ err: err.message, clientId, conversationId: req.params.id }, 'Failed to process conversation message');
    return res.status(500).json({ error: err.message || 'Failed to process message' });
  }
});

// Approve Draft Message (Assist Mode Human Review)
conversationsRouter.post('/:id/messages/:messageId/approve', async (req: Request, res: Response) => {
  const clientId = resolveClientId(req);
  if (!clientId) {
    return res.status(400).json({ error: 'Missing required clientId' });
  }

  const { operatorId = 'operator', editedBody } = req.body;

  try {
    if (editedBody) {
      await db.updateMessage(clientId, req.params.messageId, { body: editedBody });
    }

    const sendResult = await sendMessage(clientId, req.params.messageId, {
      operatorId,
      forceApprove: true,
    });

    if (!sendResult.ok) {
      return res.status(400).json(sendResult);
    }

    const updatedMessage = await db.getMessage(clientId, req.params.messageId);
    return res.json({ ok: true, message: updatedMessage, sendResult });
  } catch (err: any) {
    logger.error({ err: err.message, clientId, messageId: req.params.messageId }, 'Failed to approve message');
    return res.status(500).json({ error: err.message || 'Failed to approve message' });
  }
});

// Reject Draft Message
conversationsRouter.post('/:id/messages/:messageId/reject', async (req: Request, res: Response) => {
  const clientId = resolveClientId(req);
  if (!clientId) {
    return res.status(400).json({ error: 'Missing required clientId' });
  }

  const { reason = 'Rejected by operator' } = req.body;

  try {
    const updated = await db.updateMessage(clientId, req.params.messageId, {
      status: 'blocked',
      failureReason: reason,
    });

    return res.json({ ok: true, message: updated });
  } catch (err: any) {
    logger.error({ err: err.message, clientId, messageId: req.params.messageId }, 'Failed to reject message');
    return res.status(500).json({ error: err.message || 'Failed to reject message' });
  }
});

// Escalate Conversation
conversationsRouter.post('/:id/escalate', async (req: Request, res: Response) => {
  const clientId = resolveClientId(req);
  if (!clientId) {
    return res.status(400).json({ error: 'Missing required clientId' });
  }

  const { reason = 'Operator triggered escalation' } = req.body;

  try {
    const escalation = await db.createEscalation(clientId, {
      conversationId: req.params.id,
      reason,
      triggeredBy: 'operator',
    });

    await db.updateConversation(clientId, req.params.id, {
      state: 'awaiting_human',
      humanTakeoverAt: new Date().toISOString(),
    });

    return res.status(201).json(escalation);
  } catch (err: any) {
    logger.error({ err: err.message, clientId, conversationId: req.params.id }, 'Failed to escalate conversation');
    return res.status(500).json({ error: err.message || 'Failed to escalate' });
  }
});

// Close Conversation
conversationsRouter.post('/:id/close', async (req: Request, res: Response) => {
  const clientId = resolveClientId(req);
  if (!clientId) {
    return res.status(400).json({ error: 'Missing required clientId' });
  }

  try {
    const updated = await db.updateConversation(clientId, req.params.id, {
      state: 'closed',
      closedAt: new Date().toISOString(),
    });

    return res.json(updated);
  } catch (err: any) {
    logger.error({ err: err.message, clientId, conversationId: req.params.id }, 'Failed to close conversation');
    return res.status(500).json({ error: err.message || 'Failed to close conversation' });
  }
});

// Prompt 2 API aliases consumed by the operator surface.
conversationsRouter.post('/:id/approve', async (req: Request, res: Response) => {
  const clientId = resolveClientId(req);
  const messageId = req.body.messageId as string;
  if (!clientId || !messageId) return res.status(400).json({ error: 'Missing clientId or messageId' });
  const result = await sendMessage(clientId, messageId, { operatorId: req.body.operatorId || 'operator', forceApprove: true });
  return result.ok ? res.json(result) : res.status(400).json(result);
});

conversationsRouter.post('/:id/reply', async (req: Request, res: Response) => {
  const clientId = resolveClientId(req);
  if (!clientId || typeof req.body.body !== 'string' || !req.body.body.trim()) return res.status(400).json({ error: 'Missing clientId or body' });
  const conversation = await db.getConversation(clientId, req.params.id);
  if (!conversation) return res.status(404).json({ error: 'Conversation not found' });
  await db.updateConversation(clientId, conversation.id, { humanTakeoverAt: new Date().toISOString(), state: 'awaiting_human' });
  const message = await db.createMessage(clientId, { conversationId: conversation.id, direction: 'outbound', platform: conversation.platform, externalMessageId: null, role: 'human', contentType: 'text', body: req.body.body, mediaUrl: null, toolCalls: null, groundedFacts: null, status: 'approved', approvedBy: req.body.operatorId || 'operator', approvedAt: new Date().toISOString(), sentAt: null, failureReason: null, latencyMs: null });
  const sendResult = await sendMessage(clientId, message.id, { forceApprove: true });
  return res.json({ message, sendResult });
});

conversationsRouter.post('/:id/takeover', async (req: Request, res: Response) => {
  const clientId = resolveClientId(req); if (!clientId) return res.status(400).json({ error: 'Missing clientId' });
  return res.json(await db.updateConversation(clientId, req.params.id, { state: 'awaiting_human', humanTakeoverAt: new Date().toISOString() }));
});

conversationsRouter.post('/:id/release', async (req: Request, res: Response) => {
  const clientId = resolveClientId(req); if (!clientId) return res.status(400).json({ error: 'Missing clientId' });
  return res.json(await db.updateConversation(clientId, req.params.id, { state: 'qualifying', humanTakeoverAt: null }));
});
