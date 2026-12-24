// Verify that the OPTION A email-extraction path picks up every shape the
// `compass/crawler-google-places` actor emits across its versions, and that
// garbage / artifacts are rejected so the early pipeline never seeds invalid
// emails into the cold-outbound system.

import assert from 'node:assert/strict';
import { mapApifyResultToRawLead } from '../agents/finder/mapping';
import type { ApifyMapsResult } from '../lib/budget/apifyClient';

function expect(label: string, actual: unknown, expected: unknown): void {
  assert.deepEqual(actual, expected, label);
}
function expectNoEmail(label: string, actual: unknown): void {
  // Acceptable shapes when no email is present: null, undefined, or empty string.
  const hasNothing = actual === null || actual === undefined || actual === '';
  expect(label, hasNothing, true);
}

// Helper to build a minimal Apify row that passes through the rest of the
// mapping unchanged (we only care about the email field plumbing here).
function row(overrides: Partial<ApifyMapsResult>): ApifyMapsResult {
  return {
    title: 'Test Realty',
    address: '123 Main St',
    city: 'Denver',
    state: 'CO',
    country: 'US',
    ...overrides,
  } as ApifyMapsResult;
}

export async function testApifyContactEmail() {
  // A. Original Apify result without an email field — backward compatibility.
  {
    const lead = mapApifyResultToRawLead(row({}), 'Denver', 'Real Estate', undefined, 'US');
    expectNoEmail('A. baseline row has no email', lead.email);
    expect('A. baseline discoverySources only apify_google_maps', lead.discoverySources?.length, 1);
  }

  // B. Apify contact email emitted under `contact.email`.
  {
    const lead = mapApifyResultToRawLead(row({ contact: { email: 'info@acme.com' } } as any), 'Denver', 'Real Estate', undefined, 'US');
    expect('B. contact.email extracted', lead.email, 'info@acme.com');
    expect('B. discoverySources includes apify_contact_email', lead.discoverySources, ['apify_google_maps', 'apify_contact_email']);
  }

  // C. Apify contactInfo.email (different casing variant).
  {
    const lead = mapApifyResultToRawLead(row({ contactInfo: { email: 'CONTACT@acme.com' } } as any), 'Denver', 'Real Estate', undefined, 'US');
    expect('C. contactInfo.email extracted (case normalised)', lead.email, 'contact@acme.com');
  }

  // D. Apify `emails: [array]` shape.
  {
    const lead = mapApifyResultToRawLead(row({ emails: ['team@acme.com', 'second@acme.com'] } as any), 'Denver', 'Real Estate', undefined, 'US');
    expect('D. emails[] returns first valid', lead.email, 'team@acme.com');
  }

  // E. Editorial summary emits an email in plain text.
  {
    const lead = mapApifyResultToRawLead(row({ editorials: { summary: 'Welcome to Acme! Reach us at hello@acme.com for reservations.' } } as any), 'Denver', 'Real Estate', undefined, 'US');
    expect('E. editorial summary email extracted', lead.email, 'hello@acme.com');
  }

  // F. Garbage / artifact emails are rejected even if emitted by the actor.
  {
    const lead = mapApifyResultToRawLead(row({ contact: { email: 'frame-096ac6195c08bdde61da371de8632864@mhtml.blink' } } as any), 'Denver', 'Real Estate', undefined, 'US');
    expectNoEmail('F. mhtml artifact rejected', lead.email);
  }

  // G. Address-only email (no @ symbol) is rejected.
  {
    const lead = mapApifyResultToRawLead(row({ contact: { email: 'plain-string-no-at' } } as any), 'Denver', 'Real Estate', undefined, 'US');
    expectNoEmail('G. plain string rejected', lead.email);
  }

  // H. noreply@ emails are not usable for outbound — rejected at mapping.
  {
    const lead = mapApifyResultToRawLead(row({ contact: { email: 'noreply@acme.com' } } as any), 'Denver', 'Real Estate', undefined, 'US');
    expectNoEmail('H. noreply@ rejected', lead.email);
  }

  // I. placeDetail.contact.email (deep nesting variant).
  {
    const lead = mapApifyResultToRawLead(row({ placeDetail: { contact: { email: 'apify@deepnest.com' } } } as any), 'Denver', 'Real Estate', undefined, 'US');
    expect('I. deep nested contact extracted', lead.email, 'apify@deepnest.com');
  }

  // ---------------------------------------------------------------------------
  // Regression tests for the three bugs found during the OPTION A self-audit.
  // ---------------------------------------------------------------------------

  // BUG 1 regression: nested null inside a contact block must not be treated as
  // a value. `{ contact: { email: null, phone: "..." } }` must resolve to
  // "no email", not throw and not return the string "null".
  {
    const lead = mapApifyResultToRawLead(
      row({ contact: { email: null, phone: '+13035551234' } } as any),
      'Denver', 'Real Estate', undefined, 'US'
    );
    expectNoEmail('BUG1. nested contact.email=null resolves to no email', lead.email);
  }

  // BUG 1 regression: an emails array containing nulls and empty strings must
  // still surface the one valid entry.
  {
    const lead = mapApifyResultToRawLead(
      row({ emails: [null, '', '   ', 'valid@acme.com'] } as any),
      'Denver', 'Real Estate', undefined, 'US'
    );
    expect('BUG1. emails[] with nulls still finds the valid entry', lead.email, 'valid@acme.com');
  }

  // BUG 2 regression: the shared predicate must reject role/no-reply accounts so
  // the observability count matches what the mapper accepts. Verified through
  // the mapper because both call the same predicate.
  {
    const rejects = [
      'postmaster@acme.com',
      'bounce@acme.com',
      'mailer-daemon@acme.com',
      'do-not-reply@acme.com',
      'placeholder@acme.com',
    ];
    let allRejected = true;
    for (const candidate of rejects) {
      const lead = mapApifyResultToRawLead(row({ contact: { email: candidate } } as any), 'Denver', 'Real Estate', undefined, 'US');
      if (lead.email) allRejected = false;
    }
    expect('BUG2. all non-human role accounts rejected', allRejected, true);
  }

  // BUG 2 regression: vendor/CDN domains must be rejected even when well-formed.
  {
    const lead = mapApifyResultToRawLead(row({ contact: { email: 'hello@sentry.io' } } as any), 'Denver', 'Real Estate', undefined, 'US');
    expectNoEmail('BUG2. vendor domain (sentry.io) rejected', lead.email);
  }

  // BUG 2 regression: content-hash local-parts must be rejected.
  {
    const lead = mapApifyResultToRawLead(row({ contact: { email: 'a1b2c3d4e5f60718@acme.com' } } as any), 'Denver', 'Real Estate', undefined, 'US');
    expectNoEmail('BUG2. hex content-hash local-part rejected', lead.email);
  }

  // BUG 3 regression: an unknown-but-declared field must survive schema
  // validation and still be reachable by the picker. This asserts the
  // passthrough + explicit declaration combination did not drop the field.
  {
    const lead = mapApifyResultToRawLead(
      row({ businessEmail: 'owner@acme.com' } as any),
      'Denver', 'Real Estate', undefined, 'US'
    );
    expect('BUG3. businessEmail field survives and is extracted', lead.email, 'owner@acme.com');
  }

  // Provenance: a lead with an Apify-published email must carry the
  // apify_contact_email discovery source so the UI chip renders.
  {
    const lead = mapApifyResultToRawLead(row({ contact: { email: 'info@acme.com' } } as any), 'Denver', 'Real Estate', undefined, 'US');
    expect('UI. discoverySources drives the Google-published chip',
      (lead.discoverySources || []).includes('apify_contact_email'), true);
  }

  // Provenance: a lead WITHOUT an email must NOT carry the chip source.
  {
    const lead = mapApifyResultToRawLead(row({}), 'Denver', 'Real Estate', undefined, 'US');
    expect('UI. no email means no Google-published chip',
      (lead.discoverySources || []).includes('apify_contact_email'), false);
  }

  // fieldAvailability must flip to observed so downstream gates see the email.
  {
    const withEmail = mapApifyResultToRawLead(row({ contact: { email: 'info@acme.com' } } as any), 'Denver', 'Real Estate', undefined, 'US');
    const without = mapApifyResultToRawLead(row({}), 'Denver', 'Real Estate', undefined, 'US');
    expect('fieldAvailability.email observed when present', withEmail.fieldAvailability?.email, 'observed');
    expect('fieldAvailability.email unknown when absent', without.fieldAvailability?.email, 'unknown');
  }
  console.log('✅ Emails on Google listings verified.');
}
