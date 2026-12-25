import { strict as assert } from 'node:assert';
import { findTrade } from '../lib/leadEngine/trades';
import { detectStructuralInquiryLoss } from '../lib/signals/structuralInquiryLoss';

/** Google's category text must lead to the right trade, by whole words. */
export async function testTrades() {
  const expected: Record<string, string | null> = {
    'Lawn care service': 'Lawn care',
    'Law firm': 'Law firm',
    'Personal injury attorney': 'Personal injury lawyer',
    'Barber shop': 'Barber',
    'Bar & grill': 'Restaurant or bar',
    'Public relations firm': null,
    'Space planner': null,
    'Medical spa': 'Med spa',
    'Day spa': 'Spa or massage',
    'Plumber': 'Plumber',
    'Drainage service': 'Drain cleaning',
    'Roofing contractor': 'Roofer',
    'Water damage restoration service': 'Water damage restoration',
    'Tree surgeon': 'Tree service',
    'Garage door supplier': 'Garage doors',
    'Garage': 'Auto repair',
    'Septic system service': 'Septic service',
    'Heating contractor': 'Heating and cooling',
    'Emergency dental service': 'Dentist',
    'Dog groomer': 'Pet grooming',
    'Veterinarian': 'Vet',
    'Moving company': 'Movers',
    'Non-profit foundation': null,
    'Widget wholesaler': null,
  };
  for (const [category, name] of Object.entries(expected)) {
    assert.equal(findTrade(category)?.name ?? null, name, category);
  }

  // After-hours demand: an emergency trade that closes at 5 pm loses night calls.
  const hours = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday'].map((day) => ({ day, hours: '8 AM to 5 PM' }));
  const weekend = [{ day: 'Saturday', hours: 'Closed' }, { day: 'Sunday', hours: 'Closed' }];
  const read = (category: string, extra: object = {}, openingHours = [...hours, ...weekend]) => detectStructuralInquiryLoss(
    { hasWebsite: true, websiteExistenceStatus: 'exists', bookingDetectionStatus: 'uncertain', ...extra } as any,
    { name: 'A', address: '', category, openingHours } as any
  ).map((signal) => signal.type);
  assert.ok(read('Plumber').includes('closed_evenings_evening_demand'));
  assert.ok(!read('Barber shop').includes('closed_evenings_evening_demand'), 'a barber is not a bar');
  assert.ok(!read('Plumber', {}, [...hours, ...weekend].map(({ day }) => ({ day, hours: 'Open 24 hours' }))).includes('closed_evenings_evening_demand'));

  // The site promises emergency help, but Google shows it closed: a promise the phone cannot keep.
  assert.ok(read('Electrician', { promisesEmergencyService: true }).includes('emergency_promise_closed_hours'));
  assert.ok(!read('Electrician').includes('emergency_promise_closed_hours'));
}
