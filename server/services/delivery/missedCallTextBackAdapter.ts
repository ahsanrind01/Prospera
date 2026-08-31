import { createHmac, timingSafeEqual } from 'node:crypto';
import { db } from '../../db/database';
import { logger } from '../../../lib/core/logger';

/**
 * Missed-Call Text-Back Delivery Adapter (§8.2, §18)
 *
 * Captures inbound telephony webhook signals (e.g. Twilio Voice missed/busy call),
 * verifies tenant isolation and HMAC signatures, and triggers an immediate automated
 * enquiry recovery SMS.
 * Feature-flagged: ENABLE_MISSED_CALL_TEXT_BACK (default false).
 */

export interface MissedCallPayload {
  clientId: string;
  callerPhone: string;
  businessPhone: string;
  callSid: string;
  callDurationSeconds?: number;
  timestamp?: string;
  signature?: string;
}

export interface DeliveryAdapterResponse {
  success: boolean;
  action: 'sms_sent' | 'suppressed' | 'disabled' | 'rejected';
  message: string;
  messageId?: string;
  details?: Record<string, unknown>;
}

export function isMissedCallTextBackEnabled(): boolean {
  return process.env.ENABLE_MISSED_CALL_TEXT_BACK === 'true';
}

export function verifyTelephonySignature(payloadString: string, signature: string | undefined, secret: string): boolean {
  if (!signature || !secret) return false;
  try {
    const expected = createHmac('sha256', secret).update(payloadString).digest('hex');
    const expectedBytes = Buffer.from(expected);
    const signatureBytes = Buffer.from(signature);
    return expectedBytes.length === signatureBytes.length && timingSafeEqual(expectedBytes, signatureBytes);
  } catch {
    return false;
  }
}

export async function handleMissedCallWebhook(payload: MissedCallPayload): Promise<DeliveryAdapterResponse> {
  if (!isMissedCallTextBackEnabled()) {
    return {
      success: false,
      action: 'disabled',
      message: 'Missed-call text-back adapter is disabled by feature flag ENABLE_MISSED_CALL_TEXT_BACK',
    };
  }

  const webhookSecret = process.env.TELEPHONY_WEBHOOK_SECRET;
  if (process.env.NODE_ENV === 'production' && !verifyTelephonySignature(
    JSON.stringify({ ...payload, signature: undefined }), payload.signature, webhookSecret || ''
  )) {
    return { success: false, action: 'rejected', message: 'Invalid telephony webhook signature' };
  }

  const client = await db.getClient(payload.clientId);
  if (!client) {
    return {
      success: false,
      action: 'rejected',
      message: `Client ${payload.clientId} not found or tenant unauthorized`,
    };
  }

  // Tenant channel verification
  const channels = await db.getClientChannels(client.id);
  const telephonyChannel = channels.find((c) => c.platform === 'whatsapp' || (c.platform as any) === 'twilio');
  if (!telephonyChannel || telephonyChannel.status !== 'connected') {
    return {
      success: false,
      action: 'rejected',
      message: `No active telephony channel configured for client ${client.businessName}`,
    };
  }

  const businessName = client.businessName || 'our business';
  const autoReplyText = `Hi! Sorry we missed your call at ${businessName}. How can we help you today? Reply to this message to chat with our team.`;

  const accountSid = process.env.TWILIO_ACCOUNT_SID;
  const authToken = process.env.TWILIO_AUTH_TOKEN;
  const messagingServiceSid = process.env.TWILIO_MESSAGING_SERVICE_SID;
  const fromNumber = process.env.TWILIO_FROM_NUMBER;
  if (!accountSid || !authToken || (!messagingServiceSid && !fromNumber)) {
    return { success: false, action: 'rejected', message: 'Twilio SMS is not configured; no message was sent' };
  }

  const form = new URLSearchParams({ To: payload.callerPhone, Body: autoReplyText });
  if (messagingServiceSid) form.set('MessagingServiceSid', messagingServiceSid);
  else form.set('From', fromNumber as string);
  const twilioResponse = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(accountSid)}/Messages.json`, {
    method: 'POST',
    headers: {
      Authorization: `Basic ${Buffer.from(`${accountSid}:${authToken}`).toString('base64')}`,
      'Content-Type': 'application/x-www-form-urlencoded',
    },
    body: form.toString(),
  });
  if (!twilioResponse.ok) {
    const errorText = await twilioResponse.text();
    logger.error({ clientId: client.id, status: twilioResponse.status, errorText }, '[MissedCallTextBack] Twilio send failed');
    return { success: false, action: 'rejected', message: 'SMS provider rejected the missed-call message' };
  }
  const twilioMessage = await twilioResponse.json() as { sid?: string };

  logger.info({
    clientId: client.id,
    callerPhone: payload.callerPhone,
    businessPhone: payload.businessPhone,
  }, '[MissedCallTextBack] Triggered missed-call recovery message');

  return {
    success: true,
    action: 'sms_sent',
    messageId: twilioMessage.sid,
    message: `Missed-call recovery message queued for ${payload.callerPhone}`,
    details: {
      clientId: client.id,
      recipient: payload.callerPhone,
      text: autoReplyText,
      dispatchedAt: new Date().toISOString(),
    },
  };
}
