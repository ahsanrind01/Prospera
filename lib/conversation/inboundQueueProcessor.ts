import { db } from '../../server/db/database';
import { getChannelAdapter } from '../channels/registry';
import { calculateServiceWindowExpiry } from '../channels/serviceWindow';
import { runConversationTurn } from './engine';
import { InboundEventRecord } from '../../src/types';
import { logger } from '../logger';

let workerRunning = false;
let workerLoopTimeout: NodeJS.Timeout | null = null;

/**
 * Processes a single claimed inbound webhook event.
 */
export async function processInboundEvent(event: InboundEventRecord): Promise<boolean> {
  const startMs = Date.now();

  try {
    const adapter = getChannelAdapter(event.platform);
    const normalizedInbounds = adapter.parseInbound(event.payload as Record<string, any>);

    if (normalizedInbounds.length === 0) {
      await db.updateInboundEventStatus(event.id, 'done');
      return true;
    }

    for (const item of normalizedInbounds) {
      // 1. Resolve channel and tenant client
      const resolution = await db.resolveChannelByExternalId(item.platform, item.channelExternalId);
      if (!resolution) {
        logger.warn(
          { platform: item.platform, channelExternalId: item.channelExternalId },
          'Inbound message arrived for unregistered channel'
        );
        continue;
      }

      const { channel, client } = resolution;

      // 2. Get or create active conversation
      let conversation = await db.getConversationByCustomer(client.id, channel.id, item.customerExternalId);
      const now = new Date().toISOString();
      const windowExpiresAt = calculateServiceWindowExpiry(item.timestamp || now);

      if (!conversation) {
        conversation = await db.createConversation(client.id, {
          channelId: channel.id,
          platform: item.platform,
          customerExternalId: item.customerExternalId,
          customerName: item.customerName || null,
          customerPhone: null,
          locale: client.locale,
          state: 'new',
          detectedIntent: null,
          assignedTo: null,
          firstInboundAt: item.timestamp || now,
          firstResponseAt: null,
          lastInboundAt: item.timestamp || now,
          lastOutboundAt: null,
          humanTakeoverAt: null,
          serviceWindowExpiresAt: windowExpiresAt,
          closedAt: null,
        });
      } else {
        await db.updateConversation(client.id, conversation.id, {
          lastInboundAt: item.timestamp || now,
          serviceWindowExpiresAt: windowExpiresAt,
          customerName: item.customerName || conversation.customerName,
        });
        conversation.lastInboundAt = item.timestamp || now;
      }

      // 3. Create inbound MessageRecord
      const inboundMessage = await db.createMessage(client.id, {
        conversationId: conversation.id,
        direction: 'inbound',
        platform: item.platform,
        externalMessageId: item.externalMessageId,
        role: 'customer',
        contentType: item.contentType,
        body: item.text,
        mediaUrl: item.mediaUrl || null,
        toolCalls: null,
        groundedFacts: null,
        status: 'received',
        approvedBy: null,
        approvedAt: null,
        sentAt: item.timestamp || now,
        failureReason: null,
        latencyMs: null,
      });

      // Update channel lastInboundAt
      await db.updateClientChannel(client.id, channel.id, {
        lastInboundAt: item.timestamp || now,
      });

      // 4. Trigger Grounded Conversation Engine turn
      try {
        await runConversationTurn(client.id, conversation.id, inboundMessage);
      } catch (err: any) {
        logger.error(
          { err: err.message, clientId: client.id, conversationId: conversation.id },
          'Error running conversation engine turn for inbound message'
        );
      }
    }

    await db.updateInboundEventStatus(event.id, 'done');
    logger.info({ eventId: event.id, durationMs: Date.now() - startMs }, 'Inbound event processed successfully');
    return true;
  } catch (err: any) {
    logger.error({ err: err.message, eventId: event.id }, 'Inbound event processing failed');
    await db.updateInboundEventStatus(event.id, 'failed', err.message || 'Processing error');
    return false;
  }
}

/**
 * Runs a single worker poll iteration.
 */
export async function pollInboundQueue(): Promise<boolean> {
  const event = await db.claimQueuedInboundEvent();
  if (!event) return false;
  return await processInboundEvent(event);
}

/**
 * Starts the durable background worker loop for processing inbound webhook events.
 */
export function startInboundQueueWorker(pollIntervalMs = 1500): void {
  if (workerRunning) return;
  workerRunning = true;

  const loop = async () => {
    if (!workerRunning) return;
    try {
      let processed = true;
      // Drain queue as long as events are immediately available
      while (processed && workerRunning) {
        processed = await pollInboundQueue();
      }
    } catch (err: any) {
      logger.error({ err: err.message }, 'Error in inbound queue worker loop');
    } finally {
      if (workerRunning) {
        workerLoopTimeout = setTimeout(loop, pollIntervalMs);
      }
    }
  };

  loop();
  logger.info({ pollIntervalMs }, 'Inbound event queue background worker started');
}

/**
 * Stops the inbound queue worker loop gracefully.
 */
export function stopInboundQueueWorker(): void {
  workerRunning = false;
  if (workerLoopTimeout) {
    clearTimeout(workerLoopTimeout);
    workerLoopTimeout = null;
    logger.info('Inbound event queue background worker stopped');
  }
}
