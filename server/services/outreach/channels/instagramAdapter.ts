import { createHmac, timingSafeEqual } from 'node:crypto';
import { ChannelAdapter } from './types';
import { ConversationRecord, MessageRecord, NormalizedInbound, SendResult } from '../../../../src/types';
import { decryptSecret } from '../../crypto/secretBox';
import { callMetaGraphApi } from './metaGraphClient';
import { checkSendPermitted } from './serviceWindow';
import { logger } from '../../../../lib/core/logger';

function isRecentInbound(value: string): boolean {
  const timestamp = new Date(value).getTime();
  return Number.isFinite(timestamp) && Date.now() - timestamp < 24 * 60 * 60 * 1000;
}

export class InstagramAdapter implements ChannelAdapter {
  readonly platform = 'instagram' as const;
  readonly canInitiate = false;
  verifySignature(rawBody: Buffer, signatureHeader: string | undefined): boolean {
    return this.verifyWebhookSignature(rawBody, signatureHeader, process.env.META_APP_SECRET || '');
  }
  async sendText(input: { channel: any; to: string; text: string }): Promise<SendResult> {
    if (!input.channel.lastInboundAt || !isRecentInbound(input.channel.lastInboundAt)) return { ok: false, error: 'Instagram cannot cold-start a conversation', errorCode: 'OUTSIDE_SERVICE_WINDOW', retryable: false };
    return this.send(input.channel.credentialsEncrypted, { id: '', clientId: input.channel.clientId, channelId: input.channel.id, platform: 'instagram', customerExternalId: input.to, state: 'new', lastInboundAt: input.channel.lastInboundAt } as any, { contentType: 'text', body: input.text } as any);
  }

  /**
   * Verifies Instagram X-Hub-Signature-256 header.
   */
  verifyWebhookSignature(
    rawBody: Buffer | string,
    signatureHeader: string | undefined,
    appSecret: string
  ): boolean {
    if (!signatureHeader || !appSecret) return false;
    try {
      const cleanHeader = signatureHeader.startsWith('sha256=')
        ? signatureHeader.slice(7)
        : signatureHeader;

      const expectedHmac = createHmac('sha256', appSecret)
        .update(rawBody)
        .digest('hex');

      const expectedBuffer = Buffer.from(expectedHmac, 'hex');
      const receivedBuffer = Buffer.from(cleanHeader, 'hex');

      if (expectedBuffer.length !== receivedBuffer.length) {
        return false;
      }

      return timingSafeEqual(expectedBuffer, receivedBuffer);
    } catch (err: any) {
      logger.warn({ err: err.message }, 'Instagram signature verification failed due to format error');
      return false;
    }
  }

  /**
   * Parses Instagram Messaging webhook JSON payload into NormalizedInbound records.
   */
  parseInbound(rawPayload: Record<string, any>): NormalizedInbound[] {
    const results: NormalizedInbound[] = [];
    if (!rawPayload?.entry || !Array.isArray(rawPayload.entry)) return results;

    for (const entry of rawPayload.entry) {
      const igAccountId = entry.messaging?.[0]?.recipient?.id || entry.id || '';

      if (entry.messaging && Array.isArray(entry.messaging)) {
        for (const item of entry.messaging) {
          if (!item.message) continue; // Skip read receipts or echo events

          const senderId = item.sender?.id || '';
          const messageId = item.message.mid || `ig_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
          const text = item.message.text || null;
          const mediaUrl = item.message.attachments?.[0]?.payload?.url || null;
          const contentType: NormalizedInbound['contentType'] = mediaUrl ? 'image' : 'text';

          const rawTs = item.timestamp ? Number(item.timestamp) : Date.now();
          const timestamp = new Date(rawTs).toISOString();

          results.push({
            platform: 'instagram',
            externalMessageId: messageId,
            channelExternalId: item.recipient?.id || igAccountId,
            customerExternalId: senderId,
            customerName: null,
            contentType,
            text,
            mediaUrl,
            timestamp,
            raw: item,
          });
        }
      }
    }

    return results;
  }

  /**
   * Sends an outbound message through Instagram Graph Messaging API.
   */
  async send(
    credentialsEncrypted: string,
    conversation: ConversationRecord,
    message: MessageRecord
  ): Promise<SendResult> {
    // 1. Enforce Meta 24-hour service window (Instagram prohibits any message outside 24h)
    const windowCheck = checkSendPermitted('instagram', conversation.lastInboundAt, message);
    if (!windowCheck.permitted) {
      logger.warn(
        {
          conversationId: conversation.id,
          lastInboundAt: conversation.lastInboundAt,
          reason: windowCheck.reason,
        },
        'Outbound Instagram message blocked by 24-hour window policy'
      );
      return {
        ok: false,
        error: `Message blocked: ${windowCheck.reason}`,
        errorCode: 'OUTSIDE_SERVICE_WINDOW',
        retryable: false,
      };
    }

    // 2. Decrypt client credentials
    let creds: { accessToken: string; pageId?: string; igAccountId?: string };
    try {
      const plaintext = decryptSecret(credentialsEncrypted);
      creds = JSON.parse(plaintext);
    } catch (err: any) {
      logger.error({ err: err.message, conversationId: conversation.id }, 'Failed to decrypt Instagram credentials');
      return {
        ok: false,
        error: `Decryption error: ${err.message}`,
        retryable: false,
      };
    }

    if (!creds.accessToken) {
      return {
        ok: false,
        error: 'Missing accessToken in decrypted Instagram credentials',
        retryable: false,
      };
    }

    // 3. Build payload
    const reqBody = {
      recipient: {
        id: conversation.customerExternalId,
      },
      message: {
        text: message.body || '',
      },
    };

    // 4. Dispatch to Meta Graph API
    const endpoint = creds.pageId ? `${creds.pageId}/messages` : 'me/messages';
    const response = await callMetaGraphApi<{ message_id?: string; recipient_id?: string }>({
      accessToken: creds.accessToken,
      endpoint,
      method: 'POST',
      body: reqBody,
    });

    if (!response.ok) {
      const isRetryable = response.status >= 500 || response.status === 429;
      return {
        ok: false,
        error: response.error?.message || `Instagram send failed with code ${response.status}`,
        errorCode: response.error?.code || response.status,
        retryable: isRetryable,
      };
    }

    const externalMessageId = response.data?.message_id;
    return {
      ok: true,
      externalMessageId,
      retryable: false,
    };
  }
}

export const instagramAdapter = new InstagramAdapter();
