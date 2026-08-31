import { db } from '../../db/database';
import { AvailabilityQuery, TimeSlot } from './types';
import { logger } from '../../../lib/core/logger';

/**
 * Computes available booking slots for a requested service and date.
 * Enforces client business hours, resource constraints, breaks, and existing held/confirmed bookings.
 */
async function getAvailableSlotsLegacy(
  clientId: string,
  query: AvailabilityQuery
): Promise<TimeSlot[]> {
  const { serviceId, dateIso, resourceId, limit = 20 } = query;

  // 1. Fetch client and service metadata
  const [client, service] = await Promise.all([
    db.getClient(clientId),
    db.getClientService(clientId, serviceId),
  ]);

  if (!client || !service || !service.isActive) {
    logger.warn({ clientId, serviceId }, 'Cannot find active service or client for availability query');
    return [];
  }

  const durationMinutes = service.durationMinutes || 30;
  const businessHours = client.businessHours;

  if (!businessHours || !businessHours.days) {
    // Default 09:00 - 18:00 if no explicit business hours defined
    return generateDefaultSlots(clientId, dateIso, durationMinutes, resourceId, limit);
  }

  // Determine day of week (0 = Sun, 1 = Mon, ..., 6 = Sat) for the given date
  const targetDate = new Date(`${dateIso}T00:00:00Z`);
  if (isNaN(targetDate.getTime())) {
    return [];
  }
  const dayOfWeek = targetDate.getUTCDay();
  const daySchedule = businessHours.days[dayOfWeek];

  if (!daySchedule || !daySchedule.open || !daySchedule.close) {
    // Closed on this day
    return [];
  }

  const [openHour, openMin] = daySchedule.open.split(':').map(Number);
  const [closeHour, closeMin] = daySchedule.close.split(':').map(Number);

  const openMinutes = openHour * 60 + openMin;
  const closeMinutes = closeHour * 60 + closeMin;

  const now = new Date();
  const slots: TimeSlot[] = [];

  // 2. Fetch existing overlapping bookings for the entire day
  const dayStartIso = `${dateIso}T00:00:00.000Z`;
  const dayEndIso = `${dateIso}T23:59:59.999Z`;
  const existingBookings = await db.getOverlappingBookings(clientId, dayStartIso, dayEndIso, resourceId);

  // 3. Step through slots in 30-minute intervals
  const stepMinutes = 30;
  for (let m = openMinutes; m + durationMinutes <= closeMinutes; m += stepMinutes) {
    const slotStartHour = Math.floor(m / 60);
    const slotStartMin = m % 60;
    const slotEndM = m + durationMinutes;
    const slotEndHour = Math.floor(slotEndM / 60);
    const slotEndMin = slotEndM % 60;

    const startIso = `${dateIso}T${padZero(slotStartHour)}:${padZero(slotStartMin)}:00.000Z`;
    const endIso = `${dateIso}T${padZero(slotEndHour)}:${padZero(slotEndMin)}:00.000Z`;

    // Skip past slots if target date is today
    if (new Date(startIso) <= now) {
      continue;
    }

    // Check breaks
    let inBreak = false;
    if (daySchedule.breaks && daySchedule.breaks.length > 0) {
      for (const brk of daySchedule.breaks) {
        const [bStartH, bStartM] = brk.start.split(':').map(Number);
        const [bEndH, bEndM] = brk.end.split(':').map(Number);
        const bStartMin = bStartH * 60 + bStartM;
        const bEndMin = bEndH * 60 + bEndM;

        if (m < bEndMin && slotEndM > bStartMin) {
          inBreak = true;
          break;
        }
      }
    }

    if (inBreak) {
      continue;
    }

    // Check collision with existing confirmed or held bookings
    const isTaken = existingBookings.some((b) => b.startAt < endIso && b.endAt > startIso);

    slots.push({
      startAt: startIso,
      endAt: endIso,
      available: !isTaken,
      resourceId: resourceId || null,
      reason: isTaken ? 'slot_taken' : undefined,
    });

    if (slots.filter((s) => s.available).length >= limit) {
      break;
    }
  }

  return slots;
}

export async function getAvailableSlots(clientId: string, query: AvailabilityQuery): Promise<TimeSlot[]>;
export async function getAvailableSlots(input: { clientId: string; serviceId: string; fromDate: string; toDate: string; resourceId?: string | null; slotGranularityMinutes?: number }): Promise<Array<{ startAt: string; endAt: string; resourceId: string | null }>>;
export async function getAvailableSlots(
  first: string | { clientId: string; serviceId: string; fromDate: string; toDate: string; resourceId?: string | null; slotGranularityMinutes?: number },
  query?: AvailabilityQuery,
): Promise<TimeSlot[] | Array<{ startAt: string; endAt: string; resourceId: string | null }>> {
  if (typeof first === 'string') return getAvailableSlotsLegacy(first, query!);
  const start = new Date(`${first.fromDate}T00:00:00Z`);
  const end = new Date(`${first.toDate}T23:59:59Z`);
  if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime()) || end < start || (end.getTime() - start.getTime()) > 21 * 24 * 60 * 60 * 1000) return [];
  const results: Array<{ startAt: string; endAt: string; resourceId: string | null }> = [];
  for (let day = new Date(start); day <= end && results.length < 40; day.setUTCDate(day.getUTCDate() + 1)) {
    const dateIso = day.toISOString().slice(0, 10);
    const slots = await getAvailableSlotsLegacy(first.clientId, { serviceId: first.serviceId, dateIso, resourceId: first.resourceId || undefined, limit: 40 });
    for (const slot of slots.filter((item) => item.available)) {
      results.push({ startAt: slot.startAt, endAt: slot.endAt, resourceId: slot.resourceId || null });
      if (results.length >= 40) break;
    }
  }
  return results;
}

function padZero(n: number): string {
  return n < 10 ? `0${n}` : `${n}`;
}

async function generateDefaultSlots(
  clientId: string,
  dateIso: string,
  durationMinutes: number,
  resourceId?: string,
  limit = 20
): Promise<TimeSlot[]> {
  const slots: TimeSlot[] = [];
  const now = new Date();
  const dayStartIso = `${dateIso}T00:00:00.000Z`;
  const dayEndIso = `${dateIso}T23:59:59.999Z`;
  const existingBookings = await db.getOverlappingBookings(clientId, dayStartIso, dayEndIso, resourceId);

  // 09:00 to 18:00 default
  for (let h = 9; h < 18; h++) {
    for (let m of [0, 30]) {
      const slotEndH = m + durationMinutes >= 60 ? h + 1 : h;
      const slotEndM = (m + durationMinutes) % 60;
      if (slotEndH >= 18 && slotEndM > 0) continue;

      const startIso = `${dateIso}T${padZero(h)}:${padZero(m)}:00.000Z`;
      const endIso = `${dateIso}T${padZero(slotEndH)}:${padZero(slotEndM)}:00.000Z`;

      if (new Date(startIso) <= now) continue;

      const isTaken = existingBookings.some((b) => b.startAt < endIso && b.endAt > startIso);
      slots.push({
        startAt: startIso,
        endAt: endIso,
        available: !isTaken,
        resourceId: resourceId || null,
      });

      if (slots.filter((s) => s.available).length >= limit) break;
    }
  }
  return slots;
}
