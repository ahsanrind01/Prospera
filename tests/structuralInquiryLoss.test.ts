import { strict as assert } from 'node:assert';
import { detectStructuralInquiryLoss } from '../lib/signals/structuralInquiryLoss';
import { EnrichmentOutput, RawLeadData } from '../src/types';

function baseEnrichment(overrides: Partial<EnrichmentOutput> = {}): EnrichmentOutput {
  return {
    hasWebsite: true,
    websiteQuality: 'decent',
    signals: [],
    summary: '',
    websiteExistenceStatus: 'exists',
    ...overrides,
  } as EnrichmentOutput;
}

function baseLead(overrides: Partial<RawLeadData> = {}): RawLeadData {
  return {
    name: 'Test Business',
    category: 'Business',
    address: '1 Main St',
    ...overrides,
  } as RawLeadData;
}

export async function testStructuralInquiryLoss() {
  // 1. Appointment trade + no online booking → strong signal fires.
  {
    const lead = baseLead({ category: 'Hair Salon', phone: '+13055550100', website: 'https://x.example' });
    const enrichment = baseEnrichment({ bookingDetectionStatus: 'not_detected', hasBookingOrPayment: false });
    const signals = detectStructuralInquiryLoss(enrichment, lead);
    const s = signals.find((sig) => sig.type === 'no_online_booking_appointment_trade');
    assert.ok(s, 'appointment trade with no booking should emit signal');
    assert.equal(s!.weight, 40);
    assert.equal(s!.kind, 'pain');
  }

  // 2. Law 2: booking detection uncertain → NO signal (not a false negative).
  {
    const lead = baseLead({ category: 'Hair Salon', website: 'https://x.example' });
    const enrichment = baseEnrichment({ bookingDetectionStatus: 'uncertain' });
    const signals = detectStructuralInquiryLoss(enrichment, lead);
    assert.equal(signals.find((sig) => sig.type === 'no_online_booking_appointment_trade'), undefined,
      'uncertain booking detection must not fabricate a pain signal');
  }

  // 3. Booking present → no signal.
  {
    const lead = baseLead({ category: 'Dental Clinic', website: 'https://x.example' });
    const enrichment = baseEnrichment({ bookingDetectionStatus: 'present', hasBookingOrPayment: true });
    const signals = detectStructuralInquiryLoss(enrichment, lead);
    assert.equal(signals.find((sig) => sig.type === 'no_online_booking_appointment_trade'), undefined);
  }

  // 4. Evening-demand trade closing early every weekday + closed weekend → fires.
  {
    const lead = baseLead({
      category: 'Restaurant',
      googleMapsUrl: 'https://maps.google.com/x',
      openingHours: [
        { day: 'Monday', hours: '9 AM to 5 PM' },
        { day: 'Tuesday', hours: '9 AM to 5 PM' },
        { day: 'Wednesday', hours: '9 AM to 5 PM' },
        { day: 'Thursday', hours: '9 AM to 5 PM' },
        { day: 'Friday', hours: '9 AM to 5 PM' },
        { day: 'Saturday', hours: 'Closed' },
        { day: 'Sunday', hours: 'Closed' },
      ],
    });
    const signals = detectStructuralInquiryLoss(baseEnrichment(), lead);
    const s = signals.find((sig) => sig.type === 'closed_evenings_evening_demand');
    assert.ok(s, 'evening-demand trade closed evenings/weekends should emit signal');
    assert.equal(s!.value && (s!.value as any).closedWeekend, true);
  }

  // 5. Law 2: no opening hours → no evening signal.
  {
    const lead = baseLead({ category: 'Restaurant' });
    const signals = detectStructuralInquiryLoss(baseEnrichment(), lead);
    assert.equal(signals.find((sig) => sig.type === 'closed_evenings_evening_demand'), undefined,
      'missing opening hours must not fabricate a closure signal');
  }

  // 6. Open late (until 11pm) → no evening signal even for evening trade.
  {
    const lead = baseLead({
      category: 'Bar',
      openingHours: [
        { day: 'Monday', hours: '5 PM to 11 PM' },
        { day: 'Friday', hours: '5 PM to 1 AM' },
        { day: 'Saturday', hours: '5 PM to 1 AM' },
        { day: 'Sunday', hours: '5 PM to 11 PM' },
      ],
    });
    const signals = detectStructuralInquiryLoss(baseEnrichment(), lead);
    assert.equal(signals.find((sig) => sig.type === 'closed_evenings_evening_demand'), undefined,
      'a bar open late must not be flagged as closed evenings');
  }

  // 7. Phone-only capture: phone present, no form/email/booking, site inspected → fires.
  {
    const lead = baseLead({ category: 'Plumber', phone: '+13055550100', website: 'https://x.example' });
    const enrichment = baseEnrichment({
      bookingDetectionStatus: 'not_detected',
      detectedEmail: null,
      contactDiscovery: { emails: [], phones: [], contactPages: [], contactForms: [], bookingLinks: [], whatsappLinks: [], researchedAt: new Date().toISOString() },
    });
    const signals = detectStructuralInquiryLoss(enrichment, lead);
    assert.ok(signals.find((sig) => sig.type === 'phone_only_no_digital_capture'), 'phone-only capture should emit signal');
  }

  // 8. Phone-only NOT fired when an email exists.
  {
    const lead = baseLead({ category: 'Plumber', phone: '+13055550100', website: 'https://x.example' });
    const enrichment = baseEnrichment({ bookingDetectionStatus: 'not_detected', detectedEmail: 'info@x.example' });
    const signals = detectStructuralInquiryLoss(enrichment, lead);
    assert.equal(signals.find((sig) => sig.type === 'phone_only_no_digital_capture'), undefined,
      'a business with a published email is not phone-only');
  }

  // 9. Unknown trade → no trade-specific signals.
  {
    const lead = baseLead({ category: 'Widget Wholesaler', phone: '+13055550100', website: 'https://x.example' });
    const enrichment = baseEnrichment({ bookingDetectionStatus: 'not_detected' });
    const signals = detectStructuralInquiryLoss(enrichment, lead);
    assert.equal(signals.find((sig) => sig.type === 'no_online_booking_appointment_trade'), undefined);
    assert.equal(signals.find((sig) => sig.type === 'closed_evenings_evening_demand'), undefined);
  }

  console.log('  structuralInquiryLoss: 9 assertions passed');
}
