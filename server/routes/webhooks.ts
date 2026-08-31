import { Router, Request, Response } from 'express';
import { db } from '../db/database';
import { getChannelAdapter } from '../services/outreach/channels/registry';
import { ChannelPlatform } from '../../src/types';
import { logger } from '../../lib/core/logger';
import { createHash } from 'node:crypto';
import { wakeInboundQueueWorker } from '../services/conversation/inboundQueueProcessor';

export const webhooksRouter = Router();

/**
 * Meta Webhook Verification Endpoint (GET /api/webhooks/:platform)
 * Responds to Meta challenge verification during webhook configuration.
 */
webhooksRouter.get('/:platform', async (req: Request, res: Response) => {
  const { platform } = req.params;
  const mode = req.query['hub.mode'] as string;
  const token = req.query['hub.verify_token'] as string;
  const challenge = req.query['hub.challenge'] as string;

  const configuredToken = process.env.META_VERIFY_TOKEN || '';

  if (mode === 'subscribe' && token === configuredToken) {
    logger.info({ platform }, 'Meta webhook subscription verified successfully');
    return res.status(200).send(challenge);
  }

  logger.warn({ platform, mode }, 'Meta webhook verification failed');
  return res.status(403).send('Verification token mismatch');
});

/**
 * Inbound Webhook Receiver Endpoint (POST /api/webhooks/:platform)
 * Verifies HMAC signature, enqueues the event into inbound_events, and immediately returns 200.
 */
webhooksRouter.post('/:platform', async (req: Request, res: Response) => {
  const { platform } = req.params as { platform: ChannelPlatform };
  const rawBody: Buffer = Buffer.isBuffer(req.body) ? req.body : ((req as any).rawBody || Buffer.from(JSON.stringify(req.body || {})));
  let payload: any = {};
  try { payload = JSON.parse(rawBody.toString('utf8')); } catch { payload = {}; }
  const signatureHeader =
    (req.headers['x-hub-signature-256'] as string) || (req.headers['x-hub-signature'] as string);
  const appSecret = process.env.META_APP_SECRET || process.env.APP_SECRET || '';

  const externalEventId = createHash('sha256').update(rawBody).digest('hex');
  const channelExternalId = payload?.entry?.[0]?.changes?.[0]?.value?.metadata?.phone_number_id || payload?.entry?.[0]?.id || null;
  // 1. Validate platform support
  let adapter;
  try {
    adapter = getChannelAdapter(platform);
  } catch (err: any) {
    const event = await db.createInboundEvent({ platform: platform as ChannelPlatform, externalEventId, signatureVerified: false, channelExternalId, payload, lastError: 'unknown_channel' });
    await db.updateInboundEventStatus(event.id, 'failed', 'unknown_channel').catch(() => undefined);
    return res.status(200).send('EVENT_RECEIVED');
  }

  // 2. Cryptographic signature check. Forged events are recorded and acknowledged.
  const signatureVerified = Boolean(appSecret && signatureHeader && adapter.verifyWebhookSignature(rawBody, signatureHeader, appSecret));

  // 4. Enqueue into durable inbound_events table
  try {
    const event = await db.createInboundEvent({
      platform,
      externalEventId,
      signatureVerified,
      channelExternalId,
      payload,
      lastError: signatureVerified ? null : 'bad_signature',
    });
    wakeInboundQueueWorker();
    if (!signatureVerified) await db.updateInboundEventStatus(event.id, 'failed', 'bad_signature');

    // 5. Acknowledge within < 500ms as required by Meta
    return res.status(200).send('EVENT_RECEIVED');
  } catch (err: any) {
    logger.error({ err: err.message, platform, externalEventId }, 'Failed to enqueue inbound webhook event');
    return res.status(200).send('EVENT_RECEIVED');
  }
});
