import { ChannelPlatform, ConversationRecord, MessageRecord, NormalizedInbound, SendResult } from '../../../../src/types';

export interface ChannelAdapter {
  readonly platform: ChannelPlatform;
  /** Official Meta adapters expose this name; the legacy alias remains below. */
  readonly canInitiate: boolean;

  verifySignature?(rawBody: Buffer, signatureHeader: string | undefined): boolean;

  /**
   * Verifies the cryptographic HMAC signature from the platform provider webhook.
   * Uses timingSafeEqual to protect against timing attacks.
   */
  verifyWebhookSignature(
    rawBody: Buffer | string,
    signatureHeader: string | undefined,
    appSecret: string
  ): boolean;

  /**
   * Parses platform-specific raw webhook payloads into unified NormalizedInbound items.
   */
  parseInbound(rawPayload: unknown): NormalizedInbound[];

  sendText?(input: { channel: any; to: string; text: string }): Promise<SendResult>;
  sendTemplate?(input: { channel: any; to: string; templateName: string; languageCode: string; variables: string[] }): Promise<SendResult>;
  markRead?(input: { channel: any; externalMessageId: string }): Promise<void>;

  /**
   * Dispatches a message to the external platform.
   * Decrypts client credentials, checks service window rules, and sends via Graph API.
   */
  send(
    credentialsEncrypted: string,
    conversation: ConversationRecord,
    message: MessageRecord
  ): Promise<SendResult>;
}
