import { db } from '../../server/db/database';
import { createHold, confirmHold, cancelHold } from './holds';

export async function holdSlot(input: { clientId: string; conversationId?: string | null; serviceId: string; startAt: string; resourceId?: string | null; customerName?: string | null; customerPhone?: string | null; notes?: string | null }) {
  const result = await createHold(input.clientId, input.conversationId || null, input);
  return { ok: result.ok, bookingId: result.booking?.id, reason: result.reason };
}

export async function confirmBooking(input: { clientId: string; bookingId: string; customerName?: string; customerPhone?: string }) {
  const result = await confirmHold(input.clientId, input.bookingId, input.customerName, input.customerPhone);
  return { ok: result.ok, reason: result.reason };
}

export async function cancelBooking(input: { clientId: string; bookingId: string; reason?: string }) {
  return { ok: (await cancelHold(input.clientId, input.bookingId, input.reason)).ok };
}

export async function expireStaleHolds() { return db.expireStaleHolds(); }
