import assert from 'node:assert/strict';
import { findComplaints } from '../server/services/reviews/complaintPatterns';
import { analyzeReviewIntelligence } from '../server/services/reviews/reviewIntelligence';
import { detectReviewSignals } from '../lib/signals/reviewSignals';
import { PublicReviewSnippet, RawLeadData } from '../src/types';

const monthsAgo = (months: number) => new Date(Date.now() - months * 30 * 86_400_000).toISOString();
const themes = (text: string, rating?: number) => findComplaints(text, rating).map((hit) => hit.theme);
const lead = { placeId: 'p', name: 'Oak Tree Service', category: 'Tree service', city: 'Austin', userRatingsTotal: 120, rating: 4.6 } as RawLeadData;
const signalsFor = (reviews: PublicReviewSnippet[]) => detectReviewSignals(
  { hasWebsite: true, websiteQuality: 'decent', signals: [], summary: '', reviewIntelligence: analyzeReviewIntelligence(lead, reviews) } as any,
  { ...lead, publicReviewSnippets: reviews },
);

/** Only a real complaint may become pain, and one clear complaint is enough to count. */
export async function testReviewComplaints() {
  // What customers write when a business loses their inquiry.
  for (const text of [
    'Nobody answers the phone and my voicemail was never returned.',
    'Called 3 times, no one picked up.',
    "They never called me back. I'd have paid whatever they asked.",
    'Left two messages and still nothing. Went with someone else.',
    'Goes straight to voicemail every time.',
    'Impossible to get hold of anyone.',
    "Couldn't get through on the phone all week",
    'I emailed twice and they didn’t reply.',
    'Phone just rings and rings.',
    'Came out to look at the job and never sent the quote.',
    'Still waiting for an estimate three weeks later.',
    'Complete ghosting after the first visit, they ghosted us.',
    'Voicemail box is full.',
    'No response to my online form.',
    'I had to call three times because the phone was never answered.',
    'Unresponsive. Would not recommend.',
    'They do not return calls.',
    'Never heard back from them.',
    'Hard to reach by phone.',
    'They ignored my calls for a week.',
    'The online form is useless, they ignore your questions.',
    'Submitted questions through the website form and they were ignored.',
    'My request on their website was ignored.',
    'I sent a message through their website and never got a response.',
    'Website form went unanswered.',
  ]) assert.ok(themes(text, 1).includes('customer_reported_unreachable'), `missed: ${text}`);

  // Happy or unrelated reviews must never become a complaint.
  for (const [text, rating] of [
    ['Very convenient location and Stephanie was lovely. Booking was easy and the price was fair.', 5],
    ['I could not be happier with my new fence. On time and on budget.', 5],
    ['Never had a better plumber. Not the cheapest quote but worth it.', 5],
    ['Danielle did a great job, no mess at all. Will not go anywhere else.', 5],
    ['Called three other companies and nobody answered. These guys picked up right away!', 5],
    ['Not on time, an ok job', 3],
    ['They cleaned the hard to reach places really well but left the gate open.', 3],
    ["I can't wait to use them again. They answered every question.", 5],
    ['Left a message and they called back in ten minutes, but the price was too high.', 3],
    ['Expensive.', 2],
    ['They ignored the weeds along the fence.', 2],
    ['No question went unanswered, but the price was too high.', 3],
  ] as Array<[string, number]>) assert.ok(!themes(text, rating).includes('customer_reported_unreachable'), `false complaint: ${text}`);
  assert.deepEqual(themes('Very convenient location. Booking was easy and the price was fair.', 5), []);

  // A 4-star review can still hold a real complaint; a 5-star one is usually about a competitor.
  assert.ok(themes('Great work, but really hard to get hold of.', 4).includes('customer_reported_unreachable'));
  assert.ok(themes('It was difficult to book an appointment.', 2).includes('booking_friction'));
  assert.ok(themes('The online booking system does not work.', 2).includes('booking_friction'));
  assert.ok(themes('Tried the contact form on their website, it is broken.', 2).includes('outdated_website'));

  // The stored quote is the sentence that says it, so it can be shown and cited.
  assert.equal(findComplaints('The crew was polite. They never called me back about the stump. Shame.', 2)[0].sentence, 'They never called me back about the stump.');

  // One clear, recent complaint is a usable fact even when few reviews were read.
  const one = signalsFor([{ text: 'Left a voicemail, never got a call back.', rating: 1, publishedAt: monthsAgo(1), reviewId: 'r1' }]);
  const door = one.find((signal) => signal.type === 'customer_reported_unreachable');
  assert.ok(door, 'one explicit complaint must be reported');
  assert.equal(door!.weight * (door!.freshness ?? 1) >= 30, true);
  assert.match(String((door!.value as any).topQuote), /never got a call back/);

  // The age of the complaint decides, not the age of any other review.
  const old = signalsFor([
    { text: 'Nobody answers the phone.', rating: 1, publishedAt: monthsAgo(40), reviewId: 'old' },
    { text: 'Great crew, tidy work.', rating: 5, publishedAt: monthsAgo(0.1), reviewId: 'new' },
  ]).find((signal) => signal.type === 'customer_reported_unreachable');
  assert.ok(old && (old.freshness ?? 1) <= 0.5, 'an old complaint must count for less');

  // More independent complaints weigh more.
  const three = signalsFor([1, 2, 3].map((month) => ({ text: 'They never returned my calls.', rating: 1, publishedAt: monthsAgo(month), reviewId: `m${month}` })))
    .find((signal) => signal.type === 'customer_reported_unreachable');
  assert.ok(three!.weight > door!.weight);
}
