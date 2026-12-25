import { strict as assert } from 'node:assert';
import { auditInquiryPaths } from '../agents/enrichment/lib/inquiryPathAudit';

const SITE = 'https://203.0.113.10';
const seen = (features: object = {}, discovery: object = {}) => ({
  websiteExistenceStatus: 'exists', fetchSucceeded: true, bookingDetectionStatus: 'not_detected', mobileDetectionStatus: 'responsive',
  features: { hasBookingOrSchedule: false, hasContactForm: false, hasQuoteRequest: false, hasPhoneCta: true, hasWhatsAppCta: false, ...features },
  contactDiscovery: { bookingLinks: [], contactForms: [], phones: [], whatsappLinks: [], ...discovery },
});

/** "Your form is broken" is said to the owner, so it needs proof. */
export async function testInquiryPathAudit() {
  const originalFetch = globalThis.fetch;
  const calls: string[] = [];
  let replies: Record<string, number | 'timeout'> = {};
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    calls.push(url);
    const status = replies[new URL(url).pathname] ?? 200;
    if (status === 'timeout') throw new DOMException('The operation timed out', 'TimeoutError');
    return new Response('<html>page</html>', { status, headers: { 'content-type': 'text/html' } });
  }) as typeof fetch;
  try {
    // A busy server, a robot block and a time-out prove nothing.
    for (const status of [500, 503, 403, 429, 'timeout'] as const) {
      replies = { '/contact': status, '/book': status };
      const audit = await auditInquiryPaths(SITE, seen({ hasBookingOrSchedule: true }, { bookingLinks: [`${SITE}/book`], contactForms: [`${SITE}/contact`] }));
      assert.equal(audit.bookingStatus, 'uncertain', String(status));
      assert.equal(audit.formStatus, 'uncertain', String(status));
      assert.equal(audit.safeToClaimFailure, false, String(status));
    }

    // A link the site publishes that says "not found" twice is broken.
    calls.length = 0;
    replies = { '/contact': 404, '/book': 200 };
    const dead = await auditInquiryPaths(SITE, seen({ hasBookingOrSchedule: true }, { bookingLinks: [`${SITE}/book`], contactForms: [`${SITE}/contact`] }));
    assert.equal(dead.bookingStatus, 'working');
    assert.equal(dead.formStatus, 'broken');
    assert.equal(dead.overallStatus, 'broken');
    assert.equal(dead.safeToClaimFailure, true);
    assert.equal(calls.filter((url) => url.endsWith('/contact')).length, 2, 'checked twice');

    // A form seen on the page counts. Where it sends its data is not probed.
    calls.length = 0;
    const form = await auditInquiryPaths(SITE, seen({ hasContactForm: true }, { formEndpoints: [{ action: `${SITE}/handler`, method: 'post', actionKind: 'http_same_origin', looksLikeInquiryForm: true, sourceUrl: SITE }] }));
    assert.equal(form.formStatus, 'working');
    assert.equal(form.formCaptureRisk?.level, 'none');
    assert.deepEqual(calls, []);
    const mailForm = await auditInquiryPaths(SITE, seen({ hasContactForm: true }, { formEndpoints: [{ action: 'mailto:info@smith.com', method: 'post', actionKind: 'mailto', looksLikeInquiryForm: true, sourceUrl: SITE }] }));
    assert.equal(mailForm.formCaptureRisk?.level, 'at_risk');

    // Nothing found on a site that was read fully: missing. On a site that was not: unknown.
    assert.equal((await auditInquiryPaths(SITE, seen())).formStatus, 'missing');
    const unread = await auditInquiryPaths(SITE, { ...seen(), websiteExistenceStatus: 'inaccessible', fetchSucceeded: false }, { phone: '+13059009322', phoneValid: true });
    assert.equal(unread.bookingStatus, 'uncertain');
    assert.equal(unread.formStatus, 'uncertain');
    assert.equal(unread.phoneStatus, 'working');
  } finally {
    globalThis.fetch = originalFetch;
  }
}
