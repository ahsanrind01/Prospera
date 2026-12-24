import { db } from '../../db/database';
import { getChannelAdapter } from '../outreach/channels/registry';
import { calculateServiceWindowExpiry } from '../outreach/channels/serviceWindow';
import { runConversationTurn } from './engine';
import { InboundEventRecord } from '../../../src/types';
import { logger } from '../../../lib/core/logger';
import { normalizePhone } from '../../../lib/leadEngine/dedupe';
import { wasContacted } from '../../../lib/leadEngine/leadStateMachine';
import { processInboundReply } from '../../../agents/replyClassifier';

let workerRunning = false;
let workerLoopTimeout: NodeJS.Timeout | null = null;
let workerLoopActive = false;
let wakeRequested = false;
let runWorkerLoop: (() => Promise<void>) | null = null;

const MIN_IDLE_POLL_MS = Math.max(250, Number(process.env.INBOUND_QUEUE_MIN_IDLE_POLL_MS || 1500));
const MAX_IDLE_POLL_MS = Math.max(MIN_IDLE_POLL_MS, Number(process.env.INBOUND_QUEUE_MAX_IDLE_POLL_MS || 30000));

/** Wake the queue immediately after a webhook is persisted. */
export function wakeInboundQueueWorker(): void {
  if (!workerRunning) return;
  wakeRequested = true;
  if (!workerLoopActive && runWorkerLoop) {
    if (workerLoopTimeout) clearTimeout(workerLoopTimeout);
    workerLoopTimeout = setTimeout(() => void runWorkerLoop?.(), 0);
  }
}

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

    // A business that we wrote to can also answer in a chat. Only then is the
    // message an answer: a lead that we never contacted is a normal customer here.
    const knownLeads = (await db.listLeads()).filter(wasContacted);

    for (const item of normalizedInbounds) {
      const sender = String(item.customerExternalId || '').trim();
      const senderPhone = normalizePhone(sender);
      const matchedLead = knownLeads.find((lead) => {
        const leadPhone = normalizePhone(String(lead.raw.phone || ''));
        const handles = [lead.raw.socialProfile?.handle, lead.raw.socialDiscovery?.instagramHandle].filter(Boolean).map((value) => String(value).replace(/^@/, '').toLowerCase());
        return Boolean((senderPhone && leadPhone && senderPhone === leadPhone) || handles.includes(sender.replace(/^@/, '').toLowerCase()));
      });
      if (matchedLead && item.text?.trim()) {
        try {
          await processInboundReply({ leadId: matchedLead.id, runId: matchedLead.runId, messageText: item.text, channel: item.platform, senderContact: sender });
        } catch (err: any) {
          logger.warn({ err: err?.message, leadId: matchedLead.id }, 'Inbound reply classification failed; conversation processing will continue');
        }
      }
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
  let idleDelay = Math.max(MIN_IDLE_POLL_MS, pollIntervalMs);

  const loop = async () => {
    if (!workerRunning) return;
    workerLoopActive = true;
    wakeRequested = false;
    let processedAny = false;
    try {
      let processed = true;
      // Drain queue as long as events are immediately available
      while (processed && workerRunning) {
        processed = await pollInboundQueue();
        processedAny = processedAny || processed;
      }
      idleDelay = processedAny ? MIN_IDLE_POLL_MS : Math.min(MAX_IDLE_POLL_MS, idleDelay * 2);
    } catch (err: any) {
      logger.error({ err: err.message }, 'Error in inbound queue worker loop');
    } finally {
      workerLoopActive = false;
      if (workerRunning) {
        const delay = wakeRequested ? 0 : idleDelay;
        workerLoopTimeout = setTimeout(loop, delay);
      }
    }
  };

  runWorkerLoop = loop;

  void runWorkerLoop();
  logger.info({ minPollIntervalMs: MIN_IDLE_POLL_MS, maxIdlePollIntervalMs: MAX_IDLE_POLL_MS }, 'Inbound event queue background worker started');
}

/**
 * Stops the inbound queue worker loop gracefully.
 */
export function stopInboundQueueWorker(): void {
  workerRunning = false;
  runWorkerLoop = null;
  wakeRequested = false;
  workerLoopActive = false;
  if (workerLoopTimeout) {
    clearTimeout(workerLoopTimeout);
    workerLoopTimeout = null;
    logger.info('Inbound event queue background worker stopped');
  }
}
