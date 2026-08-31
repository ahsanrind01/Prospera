import { db } from '../../db/database';
import { getChannelAdapter } from '../outreach/channels/registry';
import { SendResult } from '../../../src/types';
import { logger } from '../../../lib/core/logger';
import { checkSendPermitted } from '../outreach/channels/serviceWindow';

export interface SendMessageOptions {
  operatorId?: string;
  forceApprove?: boolean;
}

/**
 * SINGLE OUTBOUND SEND PATH for the entire Prospera platform.
 * Validates tenant authorization, checks approval state, enforces service windows,
 * invokes channel adapter, and maintains message status lifecycle.
 */
export async function sendMessage(
  clientId: string,
  messageId: string,
  options?: SendMessageOptions
): Promise<SendResult> {
  const now = new Date().toISOString();

  // 1. Fetch message strictly scoped by clientId
  const message = await db.getMessage(clientId, messageId);
  if (!message) {
    logger.error({ clientId, messageId }, 'Outbound sender could not find message');
    return { ok: false, error: 'Message not found', retryable: false };
  }

  // 2. Fetch parent conversation
  const conversation = await db.getConversation(clientId, message.conversationId);
  if (!conversation) {
    logger.error({ clientId, conversationId: message.conversationId }, 'Conversation not found for outbound message');
    return { ok: false, error: 'Conversation not found', retryable: false };
  }

  // 3. Fetch channel
  const channel = await db.getClientChannel(clientId, conversation.channelId);
  if (!channel) {
    logger.error({ clientId, channelId: conversation.channelId }, 'Channel not found for outbound message');
    return { ok: false, error: 'Channel not found', retryable: false };
  }

  // 4. Handle human approval in assist mode
  if (message.status === 'pending_approval') {
    if (options?.operatorId || options?.forceApprove) {
      await db.updateMessage(clientId, messageId, {
        status: 'approved',
        approvedBy: options?.operatorId || 'operator',
        approvedAt: now,
      });
      message.status = 'approved';
    } else {
      logger.warn({ clientId, messageId }, 'Attempted to send unapproved message in assist mode');
      return { ok: false, error: 'Message requires human approval before sending', retryable: false };
    }
  }

  const windowCheck = checkSendPermitted(channel.platform, conversation.lastInboundAt, message);
  if (!windowCheck.permitted) {
    const blockedReason = windowCheck.reason || 'outside_service_window';
    await db.updateMessage(clientId, messageId, { status: 'blocked', failureReason: blockedReason });
    return { ok: false, error: blockedReason, errorCode: 'OUTSIDE_SERVICE_WINDOW', retryable: false };
  }

  // 5. Get registered channel adapter and dispatch
  try {
    const adapter = getChannelAdapter(channel.platform);
    const result = await adapter.send(channel.credentialsEncrypted, conversation, message);

    if (result.ok) {
      await db.updateMessage(clientId, messageId, {
        status: 'sent',
        sentAt: now,
        externalMessageId: result.externalMessageId || message.externalMessageId,
      });

      await db.updateConversation(clientId, conversation.id, {
        lastOutboundAt: now,
        firstResponseAt: conversation.firstResponseAt || now,
      });

      logger.info({ clientId, messageId, platform: channel.platform }, 'Outbound message successfully sent to channel');
      return result;
    }

    // Message blocked by 24h window policy
    if (result.errorCode === 'OUTSIDE_SERVICE_WINDOW' || result.error?.includes('blocked')) {
      await db.updateMessage(clientId, messageId, {
        status: 'blocked',
        failureReason: result.error || 'Blocked by 24-hour service window policy',
      });
      return result;
    }

    // Message failed due to provider error
    await db.updateMessage(clientId, messageId, {
      status: 'failed',
      failureReason: result.error || 'Provider send failure',
    });

    await db.updateClientChannel(clientId, channel.id, {
      lastErrorAt: now,
      lastError: result.error || 'Send failure',
    });

    return result;
  } catch (err: any) {
    logger.error({ err: err.message, clientId, messageId }, 'Unhandled exception in outbound send path');
    await db.updateMessage(clientId, messageId, {
      status: 'failed',
      failureReason: err.message || 'Send exception',
    });
    return {
      ok: false,
      error: err.message || 'Outbound send exception',
      retryable: true,
    };
  }
}
