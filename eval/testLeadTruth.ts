import assert from 'node:assert/strict';
import { activeTruthClaims, buildLeadTruthClaims } from '../lib/leadEngine/leadTruth';

const claims = buildLeadTruthClaims(
  'lead_truth_test',
  {
    placeId: 'truth_place_1',
    name: 'Truth Dental',
    address: '1 Main Street, Austin, TX',
    city: 'Austin, TX',
    category: 'Dental Clinics',
    phone: '+1 512 555 0101',
    website: 'https://truth.example',
    commercialEligibility: 'eligible',
    eligibilityConfidence: 92,
    eligibilityEvidence: ['Private clinic directory classification'],
    discoverySources: ['google_maps'],
  },
  {
    hasWebsite: true,
    websiteQuality: 'poor',
    sslStatus: 'http_only',
    mobileOptimizedHint: false,
    hasBookingOrPayment: false,
    bookingDetectionStatus: 'not_detected',
    detectedSocials: ['Instagram'],
    signals: ['No booking CTA detected'],
    summary: 'Website audit completed.',
  },
  '2026-08-19T00:00:00.000Z',
);

const booking = claims.find((claim) => claim.predicate === 'booking_capability');
assert.ok(booking);
assert.equal(booking.polarity, 'not_observed');
assert.equal(booking.value, 'not_detected');
assert.equal(booking.source.url, 'https://truth.example');
assert.equal(booking.source.observedAt, '2026-08-19T00:00:00.000Z');
assert.match(booking.observation, /No booking CTA/);
assert.equal(booking.contentTrust, 'untrusted_page_content');
assert.ok(claims.every((claim) => claim.id.startsWith('truth_')));
assert.equal(activeTruthClaims(claims).length, claims.length);

console.log(`Lead Truth checks passed (${claims.length} claims)`);
