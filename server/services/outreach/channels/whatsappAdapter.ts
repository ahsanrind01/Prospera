import { createHmac, timingSafeEqual } from 'node:crypto';
import { ChannelAdapter } from './types';
import { ConversationRecord, MessageRecord, NormalizedInbound, SendResult } from '../../../../src/types';
import { decryptSecret } from '../../crypto/secretBox';
import { callMetaGraphApi } from './metaGraphClient';
import { checkSendPermitted } from './serviceWindow';
import { logger } from '../../../../lib/core/logger';

export class WhatsAppAdapter implements ChannelAdapter {
  readonly platform = 'whatsapp' as const;
  readonly canInitiate = true;
  verifySignature(rawBody: Buffer, signatureHeader: string | undefined): boolean {
    return this.verifyWebhookSignature(rawBody, signatureHeader, process.env.META_APP_SECRET || '');
  }
  async sendText(input: { channel: any; to: string; text: string }): Promise<SendResult> {
    return this.send(input.channel.credentialsEncrypted, { id: '', clientId: input.channel.clientId, channelId: input.channel.id, platform: 'whatsapp', customerExternalId: input.to, state: 'new', lastInboundAt: new Date().toISOString() } as any, { contentType: 'text', body: input.text } as any);
  }
  async sendTemplate(input: { channel: any; to: string; templateName: string; languageCode: string; variables: string[] }): Promise<SendResult> {
    return this.send(input.channel.credentialsEncrypted, { id: '', clientId: input.channel.clientId, channelId: input.channel.id, platform: 'whatsapp', customerExternalId: input.to, state: 'new', lastInboundAt: null } as any, { contentType: 'template', body: JSON.stringify({ name: input.templateName, language: { code: input.languageCode }, components: input.variables.length ? [{ type: 'body', parameters: input.variables.map((text) => ({ type: 'text', text })) }] : undefined }) } as any);
  }

  /**
   * Verifies WhatsApp X-Hub-Signature-256 header.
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
      logger.warn({ err: err.message }, 'WhatsApp signature verification failed due to format error');
      return false;
    }
  }

  /**
   * Parses WhatsApp Cloud API webhook JSON payload into NormalizedInbound records.
   */
  parseInbound(rawPayload: Record<string, any>): NormalizedInbound[] {
    const results: NormalizedInbound[] = [];
    if (!rawPayload?.entry || !Array.isArray(rawPayload.entry)) return results;

    for (const entry of rawPayload.entry) {
      if (!entry.changes || !Array.isArray(entry.changes)) continue;

      for (const change of entry.changes) {
        if (change.field !== 'messages') continue;
        const val = change.value;
        if (!val) continue;

        const phoneNumberId = val.metadata?.phone_number_id || '';
        const contacts = val.contacts || [];
        const contactName = contacts[0]?.profile?.name || null;

        const messages = val.messages || [];
        for (const m of messages) {
          let text: string | null = null;
          let mediaUrl: string | null = null;
          let contentType: NormalizedInbound['contentType'] = 'unsupported';

          if (m.type === 'text') {
            contentType = 'text';
            text = m.text?.body || '';
          } else if (m.type === 'interactive') {
            contentType = 'interactive';
            text = m.interactive?.button_reply?.title || m.interactive?.list_reply?.title || '';
          } else if (m.type === 'button') {
            contentType = 'interactive';
            text = m.button?.text || '';
          } else if (m.type === 'image') {
            contentType = 'image';
            text = m.image?.caption || null;
            mediaUrl = m.image?.id || null;
          } else if (m.type === 'audio') {
            contentType = 'audio';
            mediaUrl = m.audio?.id || null;
          } else if (m.type === 'video') {
            contentType = 'video';
            text = m.video?.caption || null;
            mediaUrl = m.video?.id || null;
          } else if (m.type === 'document') {
            contentType = 'document';
            text = m.document?.caption || m.document?.filename || null;
            mediaUrl = m.document?.id || null;
          } else if (m.type === 'location') {
            contentType = 'text';
            text = `[Location: lat=${m.location?.latitude}, lon=${m.location?.longitude}]`;
          }

          const rawTs = m.timestamp ? Number(m.timestamp) * 1000 : Date.now();
          const timestamp = new Date(rawTs).toISOString();

          results.push({
            platform: 'whatsapp',
            externalMessageId: m.id,
            channelExternalId: phoneNumberId,
            customerExternalId: m.from,
            customerName: contactName,
            contentType,
            text,
            mediaUrl,
            timestamp,
            raw: m,
          });
        }
      }
    }

    return results;
  }

  /**
   * Sends an outbound message through WhatsApp Cloud API.
   */
  async send(
    credentialsEncrypted: string,
    conversation: ConversationRecord,
    message: MessageRecord
  ): Promise<SendResult> {
    // 1. Enforce Meta 24-hour service window policy
    const windowCheck = checkSendPermitted('whatsapp', conversation.lastInboundAt, message);
    if (!windowCheck.permitted) {
      logger.warn(
        {
          conversationId: conversation.id,
          lastInboundAt: conversation.lastInboundAt,
          reason: windowCheck.reason,
        },
        'Outbound WhatsApp message blocked by 24-hour window policy'
      );
      return {
        ok: false,
        error: `Message blocked: ${windowCheck.reason}`,
        errorCode: 'OUTSIDE_SERVICE_WINDOW',
        retryable: false,
      };
    }

    // 2. Decrypt client credentials
    let creds: { accessToken: string; phoneNumberId?: string };
    try {
      const plaintext = decryptSecret(credentialsEncrypted);
      creds = JSON.parse(plaintext);
    } catch (err: any) {
      logger.error({ err: err.message, conversationId: conversation.id }, 'Failed to decrypt WhatsApp credentials');
      return {
        ok: false,
        error: `Decryption error: ${err.message}`,
        retryable: false,
      };
    }

    const phoneNumberId = creds.phoneNumberId || conversation.channelId;
    if (!creds.accessToken || !phoneNumberId) {
      return {
        ok: false,
        error: 'Missing accessToken or phoneNumberId in decrypted credentials',
        retryable: false,
      };
    }

    // 3. Build WhatsApp payload
    let reqBody: Record<string, any>;
    if (message.contentType === 'template') {
      reqBody = {
        messaging_product: 'whatsapp',
        to: conversation.customerExternalId,
        type: 'template',
        template: typeof message.body === 'string' && message.body.startsWith('{')
          ? JSON.parse(message.body)
          : { name: 'general_notice', language: { code: 'ur' } },
      };
    } else {
      reqBody = {
        messaging_product: 'whatsapp',
        recipient_type: 'individual',
        to: conversation.customerExternalId,
        type: 'text',
        text: {
          preview_url: false,
          body: message.body || '',
        },
      };
    }

    // 4. Dispatch to Meta Graph API
    const response = await callMetaGraphApi<{ messages?: Array<{ id: string }> }>({
      accessToken: creds.accessToken,
      endpoint: `${phoneNumberId}/messages`,
      method: 'POST',
      body: reqBody,
    });

    if (!response.ok) {
      const isRetryable = response.status >= 500 || response.status === 429;
      return {
        ok: false,
        error: response.error?.message || `WhatsApp send failed with code ${response.status}`,
        errorCode: response.error?.code || response.status,
        retryable: isRetryable,
      };
    }

    const externalMessageId = response.data?.messages?.[0]?.id;
    return {
      ok: true,
      externalMessageId,
      retryable: false,
    };
  }
}

export const whatsappAdapter = new WhatsAppAdapter();
