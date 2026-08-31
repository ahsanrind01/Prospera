import { db } from '../../db/database';
import { BookingHoldRequest } from './types';
import { BookingRecord } from '../../../src/types';
import { logger } from '../../../lib/core/logger';

export interface CreateHoldResult {
  ok: boolean;
  booking?: BookingRecord;
  holdExpiresAt?: string;
  reason?: string;
}

/**
 * Creates an atomic temporary hold on a service/resource time slot.
 * Default hold duration is 10 minutes.
 */
export async function createHold(
  clientId: string,
  conversationId: string | null,
  req: BookingHoldRequest
): Promise<CreateHoldResult> {
  const service = await db.getClientService(clientId, req.serviceId);
  if (!service || !service.isActive) {
    return { ok: false, reason: 'service_not_found' };
  }

  const durationMs = (service.durationMinutes || 30) * 60 * 1000;
  const startTime = new Date(req.startAt).getTime();
  if (isNaN(startTime)) {
    return { ok: false, reason: 'invalid_start_time' };
  }

  const endAt = new Date(startTime + durationMs).toISOString();
  const holdMinutes = req.holdDurationMinutes || 10;
  const holdExpiresAt = new Date(Date.now() + holdMinutes * 60 * 1000).toISOString();

  // Single source of truth for price: from client_services
  const priceQuoted = req.priceQuoted !== undefined ? req.priceQuoted : service.price;

  const result = await db.createBookingHold(clientId, {
    conversationId: conversationId || undefined,
    serviceId: req.serviceId,
    resourceId: req.resourceId || undefined,
    customerName: req.customerName,
    customerPhone: req.customerPhone,
    startAt: req.startAt,
    endAt,
    holdExpiresAt,
    priceQuoted,
    source: 'ai_agent',
    notes: req.notes,
    cancelledReason: null,
  });

  if (!result.ok || !result.booking) {
    logger.warn({ clientId, serviceId: req.serviceId, startAt: req.startAt, reason: result.reason }, 'Booking hold rejected');
    return {
      ok: false,
      reason: result.reason || 'slot_unavailable',
    };
  }

  logger.info({ clientId, bookingId: result.booking.id, startAt: req.startAt, holdExpiresAt }, 'Booking hold successfully created');
  return {
    ok: true,
    booking: result.booking,
    holdExpiresAt,
  };
}

/**
 * Confirms a held booking. Fails if hold has expired.
 */
export async function confirmHold(
  clientId: string,
  bookingId: string,
  customerName?: string,
  customerPhone?: string
): Promise<{ ok: boolean; booking?: BookingRecord; reason?: string }> {
  return await db.confirmBooking(clientId, bookingId, customerName, customerPhone);
}

/**
 * Explicitly releases or cancels a booking.
 */
export async function cancelHold(
  clientId: string,
  bookingId: string,
  reason?: string
): Promise<{ ok: boolean; booking?: BookingRecord }> {
  return await db.cancelBooking(clientId, bookingId, reason);
}
