import { db } from '../../db/database';
import { logger } from '../../../lib/core/logger';

/**
 * After-Hours Form Intake Adapter (§8.4, §18)
 *
 * Ingests after-hours / overnight enquiries, checks tenant isolation,
 * logs a high-priority morning callback task, and returns immediate confirmation.
 * Feature-flagged: ENABLE_AFTER_HOURS_FORM (default false).
 */

export interface AfterHoursFormPayload {
  clientId: string;
  customerName: string;
  customerContact: string; // phone or email
  serviceRequested?: string;
  notes?: string;
  submittedAt?: string;
}

export interface AfterHoursFormResponse {
  success: boolean;
  action: 'enqueued' | 'disabled' | 'rejected';
  confirmationMessage: string;
  scheduledCallbackTime?: string;
}

export function isAfterHoursFormEnabled(): boolean {
  return process.env.ENABLE_AFTER_HOURS_FORM === 'true';
}

export async function handleAfterHoursSubmission(payload: AfterHoursFormPayload): Promise<AfterHoursFormResponse> {
  if (!isAfterHoursFormEnabled()) {
    return {
      success: false,
      action: 'disabled',
      confirmationMessage: 'After-hours form adapter is disabled by feature flag ENABLE_AFTER_HOURS_FORM',
    };
  }

  const client = await db.getClient(payload.clientId);
  if (!client) {
    return {
      success: false,
      action: 'rejected',
      confirmationMessage: `Client ${payload.clientId} not found or tenant unauthorized`,
    };
  }

  // Calculate next business morning callback target (9:00 AM local time)
  const tomorrow = new Date();
  tomorrow.setDate(tomorrow.getDate() + 1);
  tomorrow.setHours(9, 0, 0, 0);
  const scheduledCallbackTime = tomorrow.toISOString();

  await db.createInboundEvent({
    platform: 'web',
    externalEventId: `after_hours_${payload.clientId}_${payload.customerContact}_${payload.submittedAt || Date.now()}`,
    signatureVerified: false,
    channelExternalId: payload.clientId,
    payload: { ...payload, scheduledCallbackTime },
    lastError: null,
  });

  logger.info({
    clientId: client.id,
    customerName: payload.customerName,
    customerContact: payload.customerContact,
    scheduledCallbackTime,
  }, '[AfterHoursForm] Ingested after-hours customer inquiry');

  return {
    success: true,
    action: 'enqueued',
    confirmationMessage: `Thank you, ${payload.customerName}! We have received your request and the ${client.businessName} team will follow up first thing tomorrow morning.`,
    scheduledCallbackTime,
  };
}
