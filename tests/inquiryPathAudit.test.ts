import dns from 'node:dns/promises';
import { strict as assert } from 'node:assert';
import { auditInquiryPaths } from '../agents/enrichment/lib/inquiryPathAudit';

export async function testInquiryPathAudit() {
  const lookup = dns.lookup;
  dns.lookup = (async () => [{address: '93.184.216.34', family: 4}]) as any;
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    return new Response(url.includes('/book') ? '<html>calendar</html>' : 'error', {
      status: url.includes('/book') ? 200 : 503,
      headers: { 'content-type': 'text/html' },
    });
  }) as typeof fetch;
  try {
    const audit = await auditInquiryPaths('https://example.com', {
      bookingDetectionStatus: 'present',
      mobileDetectionStatus: 'responsive',
      mobileOptimizedHint: true,
      features: { hasBookingOrSchedule: true, hasContactForm: true, hasQuoteRequest: false, hasPhoneCta: false, hasWhatsAppCta: false },
      contactDiscovery: { bookingLinks: ['https://example.com/book'], contactForms: ['https://example.com/contact'], phones: [], whatsappLinks: [] },
    });
    assert.equal(audit.bookingStatus, 'working');
    assert.equal(audit.formStatus, 'uncertain');
    assert.equal(audit.overallStatus, 'partial');
    assert.equal(audit.safeToClaimFailure, false);

    const uncertain = await auditInquiryPaths('https://example.com', {
      websiteExistenceStatus: 'inaccessible',
      fetchSucceeded: false,
      bookingDetectionStatus: 'not_detected',
      mobileDetectionStatus: 'uncertain',
      features: { hasBookingOrSchedule: false, hasContactForm: false, hasQuoteRequest: false, hasPhoneCta: false, hasWhatsAppCta: false },
      contactDiscovery: { bookingLinks: [], contactForms: [], phones: [], whatsappLinks: [] },
    }, { phone: '+13059009322', phoneValid: true });
    assert.equal(uncertain.bookingStatus, 'uncertain');
    assert.equal(uncertain.formStatus, 'uncertain');
    assert.equal(uncertain.phoneStatus, 'working');
    assert.equal(uncertain.checks.find((item) => item.kind === 'booking')?.status, 'uncertain');
  } finally {
    dns.lookup = lookup;
    globalThis.fetch = originalFetch;
  }
}
