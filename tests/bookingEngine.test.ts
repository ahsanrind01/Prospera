import assert from 'node:assert/strict';
import { db } from '../server/db/database';
import { createHold, confirmHold, cancelHold } from '../server/services/booking/holds';
import { sweepStaleHolds } from '../server/services/booking/sweeper';

export async function testBookingEngine() {
  console.log('Testing Booking Engine atomic holds, overlap prevention & sweeper...');

  const client = await db.createClient({
    businessName: 'Apex Physiotherapy Clinic',
    category: 'Healthcare',
    city: 'Islamabad',
    country: 'Pakistan',
    timezone: 'Asia/Karachi',
    locale: 'en-PK',
    status: 'active',
    planTier: 'A',
    monthlyFee: 5000,
    agentMode: 'assist',
    escalationPhone: '+923005555555',
    escalationEmail: null,
    sourceLeadId: null,
    notes: null,
    businessHours: {
      days: {
        1: { open: '09:00', close: '18:00' },
        2: { open: '09:00', close: '18:00' },
        3: { open: '09:00', close: '18:00' },
        4: { open: '09:00', close: '18:00' },
        5: { open: '09:00', close: '18:00' },
      },
      timezone: 'Asia/Karachi',
    },
  });

  const service = await db.createClientService(client.id, {
    name: 'Initial Physiotherapy Assessment',
    description: null,
    durationMinutes: 45,
    price: 3500,
    currency: 'PKR',
    depositRequired: null,
    isActive: true,
    sortOrder: 1,
  });

  const slotTime = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString(); // Tomorrow

  // 1. Create first hold
  const hold1 = await createHold(client.id, null, {
    serviceId: service.id,
    startAt: slotTime,
    customerName: 'Customer Alpha',
    customerPhone: '+923001111111',
    holdDurationMinutes: 10,
  });

  assert.equal(hold1.ok, true, 'First hold on free slot must succeed');
  assert(hold1.booking, 'Must return created booking');
  assert.equal(hold1.booking?.status, 'held');

  // 2. Concurrency / Overlap rejection - Try to hold same slot for another customer
  const hold2 = await createHold(client.id, null, {
    serviceId: service.id,
    startAt: slotTime,
    customerName: 'Customer Beta',
    customerPhone: '+923002222222',
    holdDurationMinutes: 10,
  });

  assert.equal(hold2.ok, false, 'Second overlapping hold MUST be rejected');
  assert(hold2.reason === 'slot_taken' || hold2.reason === 'slot_unavailable', 'Reason must indicate slot conflict');

  // 3. Confirm first hold
  const confirmRes = await confirmHold(client.id, hold1.booking!.id, 'Customer Alpha', '+923001111111');
  assert.equal(confirmRes.ok, true, 'Hold confirmation must succeed');
  assert.equal(confirmRes.booking?.status, 'confirmed');

  // 4. Overlap rejection on confirmed booking
  const hold3 = await createHold(client.id, null, {
    serviceId: service.id,
    startAt: slotTime,
    customerName: 'Customer Gamma',
    customerPhone: '+923003333333',
  });
  assert.equal(hold3.ok, false, 'Hold on confirmed slot MUST be rejected');

  // 5. Expired hold sweeper test
  const staleSlotTime = new Date(Date.now() + 48 * 60 * 60 * 1000).toISOString();
  const expiredHold = await db.createBookingHold(client.id, {
    serviceId: service.id,
    startAt: staleSlotTime,
    endAt: new Date(new Date(staleSlotTime).getTime() + 45 * 60000).toISOString(),
    customerName: 'Customer Stale',
    conversationId: null,
    resourceId: null,
    notes: null,
    customerPhone: '+923004444444',
    holdExpiresAt: new Date(Date.now() - 60000).toISOString(), // Expired 1 min ago
    priceQuoted: 3500,
    source: 'ai_agent',
    cancelledReason: null,
  });

  assert.equal(expiredHold.ok, true);
  const sweptCount = await sweepStaleHolds();
  assert(sweptCount >= 1, 'Sweeper must expire stale hold');

  const afterSweepBooking = await db.getOverlappingBookings(client.id, staleSlotTime, new Date(new Date(staleSlotTime).getTime() + 45 * 60000).toISOString());
  assert.equal(afterSweepBooking.length, 0, 'Expired booking must no longer block slot');

  console.log(' Booking engine atomic holds, overlap prevention & sweeper tests passed.');
}

if (import.meta.url === `file://${process.argv[1]}`) {
  testBookingEngine().catch((err) => {
    console.error('Booking engine test failed:', err);
    process.exit(1);
  });
}
