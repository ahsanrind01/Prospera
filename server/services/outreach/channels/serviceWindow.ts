import { ChannelPlatform, ConversationRecord, MessageRecord } from '../../../../src/types';

export const META_SERVICE_WINDOW_MS = 24 * 60 * 60 * 1000; // 24 hours in milliseconds

export interface ServiceWindowCheckResult {
  permitted: boolean;
  reason?: string;
  isInsideWindow: boolean;
  expiresAt: string | null;
}

/**
 * Checks whether a given inbound ISO timestamp is within the 24-hour customer care window.
 */
export function isInsideServiceWindow(lastInboundAt: string | null | undefined, now = new Date()): boolean {
  if (!lastInboundAt) return false;
  const inboundTime = new Date(lastInboundAt).getTime();
  if (isNaN(inboundTime)) return false;
  return now.getTime() - inboundTime < META_SERVICE_WINDOW_MS;
}

/**
 * Calculates the exact ISO timestamp when the 24-hour window expires for a given inbound message time.
 */
export function calculateServiceWindowExpiry(lastInboundAt: string | null | undefined): string | null {
  if (!lastInboundAt) return null;
  const inboundTime = new Date(lastInboundAt).getTime();
  if (isNaN(inboundTime)) return null;
  return new Date(inboundTime + META_SERVICE_WINDOW_MS).toISOString();
}

export function computeServiceWindowExpiry(lastInboundAt: string): string {
  const expiry = calculateServiceWindowExpiry(lastInboundAt);
  if (!expiry) throw new Error('Invalid lastInboundAt');
  return expiry;
}

export function isWithinServiceWindow(conversation: ConversationRecord, now = new Date()): boolean {
  return isInsideServiceWindow(conversation.lastInboundAt, now);
}

export function assertSendAllowed(input: {
  conversation: ConversationRecord;
  adapter: { platform: ChannelPlatform; canInitiate?: boolean };
  kind: 'freeform' | 'template';
}): { allowed: boolean; reason?: string } {
  const inside = isWithinServiceWindow(input.conversation);
  if (inside) return { allowed: true };
  if (input.adapter.platform === 'whatsapp' && input.kind === 'template') return { allowed: true };
  if (input.adapter.platform === 'instagram') return { allowed: false, reason: 'instagram_cannot_initiate_outside_24h_window' };
  if (input.adapter.platform === 'facebook') return { allowed: false, reason: 'messenger_outside_24h_window' };
  return { allowed: false, reason: 'outside_24h_window_requires_template' };
}

/**
 * Enforces Meta platform messaging policy across WhatsApp, Instagram, and Messenger.
 * Outside 24 hours:
 * - WhatsApp: Permitted ONLY with pre-approved templates (contentType === 'template').
 * - Instagram & Messenger: Strictly prohibited (messages marked blocked / rejected).
 */
export function checkSendPermitted(
  platform: ChannelPlatform,
  lastInboundAt: string | null | undefined,
  message: MessageRecord,
  now = new Date()
): ServiceWindowCheckResult {
  const isInside = isInsideServiceWindow(lastInboundAt, now);
  const expiresAt = calculateServiceWindowExpiry(lastInboundAt);

  if (isInside) {
    return {
      permitted: true,
      isInsideWindow: true,
      expiresAt,
    };
  }

  // Outside 24h window
  if (platform === 'whatsapp') {
    if (message.contentType === 'template') {
      return {
        permitted: true,
        isInsideWindow: false,
        expiresAt,
      };
    }
    return {
      permitted: false,
      reason: 'outside_24h_window_requires_template',
      isInsideWindow: false,
      expiresAt,
    };
  }

  // Instagram and Facebook Messenger allow zero outbound messages outside 24h
  return {
    permitted: false,
    reason: `outside_24h_window_prohibited_on_${platform}`,
    isInsideWindow: false,
    expiresAt,
  };
}
