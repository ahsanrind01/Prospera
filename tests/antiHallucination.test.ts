import assert from 'node:assert/strict';
import { validateConversationGrounding } from '../server/services/conversation/groundingValidator';
import { db } from '../server/db/database';
import { GroundedFact } from '../src/types';

export async function testAntiHallucination() {
  console.log('Testing Anti-Hallucination Grounding Validator...');

  // Setup mock client and authorized services
  const client = await db.createClient({
    businessName: 'Luxe Salon & Spa',
    category: 'Salon',
    city: 'Lahore',
    country: 'Pakistan',
    timezone: 'Asia/Karachi',
    locale: 'ur-PK',
    status: 'active',
    planTier: 'A',
    monthlyFee: 5000,
    agentMode: 'assist',
    escalationPhone: '+923001234567',
    businessHours: { days: {}, timezone: 'Asia/Karachi' },
    notes: 'Test Client',
    sourceLeadId: null,
    escalationEmail: null,
  });

  const svc1 = await db.createClientService(client.id, {
    name: 'Haircut & Styling',
    description: 'Professional cut and style',
    durationMinutes: 45,
    price: 1500,
    currency: 'PKR',
    depositRequired: null,
    isActive: true,
    sortOrder: 1,
  });

  const svc2 = await db.createClientService(client.id, {
    name: 'Keratin Treatment',
    description: 'Deep smoothing hair treatment',
    durationMinutes: 120,
    price: 8000,
    currency: 'PKR',
    depositRequired: 2000,
    isActive: true,
    sortOrder: 2,
  });

  // 1. Authorized price test - Should PASS
  const validGroundedFacts: GroundedFact[] = [
    { kind: 'price', value: '1500 PKR', sourceTool: 'list_services' },
    { kind: 'service_name', value: 'Haircut & Styling', sourceTool: 'list_services' },
  ];

  const validResponse = 'Haircut & Styling ka package Rs. 1500 hai aur duration 45 minutes hai.';
  const validResult = await validateConversationGrounding(client.id, validResponse, validGroundedFacts);
  assert.equal(validResult.grounded, true, 'Authorized price must pass grounding check');
  assert.equal(validResult.violations.length, 0);

  // 2. Hallucinated / Unauthorized price test - Should FAIL
  const hallucinatedResponse = 'Humara special package sirf Rs. 3500 mein available hai!';
  const hallucinatedResult = await validateConversationGrounding(client.id, hallucinatedResponse, validGroundedFacts);
  assert.equal(hallucinatedResult.grounded, false, 'Ungrounded price (3500) must trigger violation');
  assert(hallucinatedResult.violations.length > 0);
  assert(hallucinatedResult.violations[0].includes('Ungrounded price quoted'));

  // 3. Unauthorized booking claim test - Should FAIL
  const fakeBookingResponse = 'Aap ka appointment Tuesday 3:00 PM pe booked aur confirm ho gaya hai!';
  const fakeBookingResult = await validateConversationGrounding(client.id, fakeBookingResponse, []);
  assert.equal(fakeBookingResult.grounded, false, 'Claiming confirmation without hold/confirm tool must fail');
  assert(fakeBookingResult.violations.length > 0);

  // 4. Valid booking confirmation with slot fact - Should PASS
  const validBookingFacts: GroundedFact[] = [
    { kind: 'time_slot', value: '2026-08-25T15:00:00.000Z', sourceTool: 'confirm_booking' },
  ];
  const verifiedBookingResult = await validateConversationGrounding(client.id, fakeBookingResponse, validBookingFacts);
  assert.equal(verifiedBookingResult.grounded, true, 'Legitimate booking confirmation must pass');

  console.log(' Anti-hallucination grounding validation tests passed.');
}

if (import.meta.url === `file://${process.argv[1]}`) {
  testAntiHallucination().catch((err) => {
    console.error('Anti-hallucination test failed:', err);
    process.exit(1);
  });
}
