import { InquiryPathAudit, InquiryPathCheck, InquiryPathStatus } from '../../../src/types';
import { assertSafeRemoteUrl } from './remoteUrlSecurity';

const REQUEST_TIMEOUT_MS = Math.max(1500, Number(process.env.INQUIRY_PATH_CHECK_TIMEOUT_MS || 5000));

function now(): string { return new Date().toISOString(); }

function absoluteUrl(value: string, base: string): string | null {
  try {
    const url = new URL(value, base);
    if (!['http:', 'https:'].includes(url.protocol)) return null;
    return url.toString();
  } catch { return null; }
}

async function probe(url: string): Promise<{ status: InquiryPathStatus; httpStatus: number | null; evidence: string[] }> {
  try {
    await assertSafeRemoteUrl(url);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
    const response = await fetch(url, {
      method: 'GET',
      redirect: 'follow',
      signal: controller.signal,
      headers: { 'User-Agent': 'Mozilla/5.0 (compatible; ProsperaInquiryAudit/1.0)' },
    });
    clearTimeout(timer);
    if (response.status >= 400) return { status: 'broken', httpStatus: response.status, evidence: [`Inquiry path returned HTTP ${response.status}.`] };
    const contentType = response.headers.get('content-type') || '';
    if (!contentType.includes('html') && !contentType.includes('json')) return { status: 'uncertain', httpStatus: response.status, evidence: ['Inquiry path responded, but its content type could not be validated as a booking or form page.'] };
    return { status: 'working', httpStatus: response.status, evidence: [`Inquiry path responded successfully with HTTP ${response.status}.`] };
  } catch (error: any) {
    return { status: 'broken', httpStatus: null, evidence: [`Inquiry path could not be reached: ${error?.name === 'AbortError' ? 'request timed out' : error?.message || 'network error'}.`] };
  }
}

function mobileStatus(scraped: any): 'usable' | 'degraded' | 'uncertain' {
  if (scraped.mobileDetectionStatus === 'responsive' || scraped.mobileOptimizedHint === true) return 'usable';
  if (scraped.mobileDetectionStatus === 'not_detected') return 'degraded';
  return 'uncertain';
}

function check(kind: InquiryPathCheck['kind'], status: InquiryPathStatus, evidence: string[], checkedAt: string, url: string | null = null, httpStatus: number | null = null, mobile?: InquiryPathCheck['mobileStatus']): InquiryPathCheck {
  return { kind, status, evidence, checkedAt, url, httpStatus, ...(mobile ? { mobileStatus: mobile } : {}) };
}

/**
 * Verifies inquiry routes without submitting forms or creating bookings.
 * A reachable route is not claimed to be end-to-end successful; only an
 * explicit HTTP failure is classified as broken.
 */
export interface InquiryPathKnownContext {
  phone?: string | null;
  phoneValid?: boolean | null;
  whatsappVerified?: boolean;
}

export async function auditInquiryPaths(websiteUrl: string, scraped: any, known: InquiryPathKnownContext = {}): Promise<InquiryPathAudit> {
  const checkedAt = now();
  const mobile = mobileStatus(scraped);
  // A failed or JS-blocked document cannot prove that a CTA is absent. Keep
  // absence tri-state so downstream scoring and operators do not confuse
  // inspection failure with a confirmed missing route.
  const inspectionUncertain = Boolean(websiteUrl) && (
    scraped.fetchSucceeded === false ||
    ['inaccessible', 'js_rendered_uncertain'].includes(scraped.websiteExistenceStatus)
  );
  const checks: InquiryPathCheck[] = [];
  const bookingLinks = (scraped.contactDiscovery?.bookingLinks || []).slice(0, 4)
    .map((url: string) => absoluteUrl(url, websiteUrl)).filter(Boolean) as string[];
  const contactForms = (scraped.contactDiscovery?.contactForms || []).slice(0, 3)
    .map((url: string) => absoluteUrl(url, websiteUrl)).filter(Boolean) as string[];

  if (scraped.features?.hasBookingOrSchedule || scraped.bookingProvider || bookingLinks.length) {
    if (!bookingLinks.length) checks.push(check('booking', 'uncertain', ['A booking CTA or provider was detected, but no directly probeable booking URL was extracted.'], checkedAt, null, null, mobile === 'degraded' ? 'blocked' : 'uncertain'));
    for (const url of bookingLinks) {
      const result = await probe(url);
      checks.push(check('booking', result.status, result.evidence, checkedAt, url, result.httpStatus, mobile === 'degraded' ? 'blocked' : mobile === 'usable' ? 'usable' : 'uncertain'));
    }
  } else {
    const status = inspectionUncertain || scraped.bookingDetectionStatus === 'uncertain' ? 'uncertain' : 'missing';
    checks.push(check('booking', status, [inspectionUncertain ? 'Website inspection was inconclusive; booking absence was not verified.' : status === 'uncertain' ? 'Booking detection was inconclusive; absence is not treated as failure.' : 'No booking or scheduling path was detected.'], checkedAt, null, null, mobile === 'degraded' ? 'blocked' : mobile));
  }

  if (scraped.features?.hasContactForm || contactForms.length) {
    if (!contactForms.length) checks.push(check('inquiry_form', 'uncertain', ['A form was detected, but its action URL was not available for a safe reachability check. Forms are never submitted automatically.'], checkedAt, null, null, mobile === 'degraded' ? 'blocked' : 'uncertain'));
    for (const url of contactForms) {
      const result = await probe(url);
      checks.push(check('inquiry_form', result.status, [...result.evidence, 'Form submission was not attempted.'], checkedAt, url, result.httpStatus, mobile === 'degraded' ? 'blocked' : mobile === 'usable' ? 'usable' : 'uncertain'));
    }
  } else {
    const status = inspectionUncertain || scraped.bookingDetectionStatus === 'uncertain' ? 'uncertain' : 'missing';
    checks.push(check('inquiry_form', status, [inspectionUncertain ? 'Website inspection was inconclusive; form absence was not verified.' : status === 'uncertain' ? 'Form detection was inconclusive.' : 'No contact or inquiry form was detected.'], checkedAt, null, null, mobile));
  }

  const phone = known.phoneValid === false
    ? check('phone', 'broken', ['The observed phone route failed provider validation.'], checkedAt, null, null, mobile)
    : known.phone || scraped.features?.hasPhoneCta || scraped.contactDiscovery?.phones?.length
    ? check('phone', 'working', ['A public phone route was observed; call completion was not attempted.'], checkedAt, null, null, mobile)
    : check('phone', 'missing', ['No public phone route was detected.'], checkedAt, null, null, mobile);
  checks.push(phone);
  const whatsapp = known.whatsappVerified || scraped.features?.hasWhatsAppCta || scraped.contactDiscovery?.whatsappLinks?.length
    ? check('whatsapp', 'working', ['A WhatsApp route was observed; message delivery was not attempted.'], checkedAt, scraped.contactDiscovery?.whatsappLinks?.[0] || null, null, mobile)
    : check('whatsapp', 'missing', ['No WhatsApp route was detected.'], checkedAt, null, null, mobile);
  checks.push(whatsapp);

  const booking = checks.filter((item) => item.kind === 'booking');
  const forms = checks.filter((item) => item.kind === 'inquiry_form');
  const statusFor = (items: InquiryPathCheck[]): InquiryPathStatus => items.some((item) => item.status === 'working') ? 'working' : items.some((item) => item.status === 'broken') ? 'broken' : items.some((item) => item.status === 'uncertain') ? 'uncertain' : 'missing';
  const bookingStatus = statusFor(booking);
  const formStatus = statusFor(forms);
  const quoteStatus = scraped.features?.hasQuoteRequest ? (formStatus === 'missing' ? 'uncertain' : formStatus) : 'missing';
  const phoneStatus = phone.status;
  const whatsappStatus = whatsapp.status;
  const functional = [bookingStatus, formStatus, quoteStatus, phoneStatus, whatsappStatus];
  const failures = checks.flatMap((item) => item.status === 'broken' || item.status === 'missing' ? item.evidence : []);
  const safeToClaimFailure = checks.some((item) => item.status === 'broken') || (bookingStatus === 'missing' && formStatus === 'missing' && phoneStatus === 'missing' && whatsappStatus === 'missing');
  const overallStatus = safeToClaimFailure && checks.some((item) => item.status === 'broken') ? 'broken' : functional.every((status) => status === 'missing') ? 'missing' : functional.some((status) => status === 'working') && !functional.some((status) => status === 'broken') ? 'working' : 'partial';
  return {
    overallStatus,
    checkedAt,
    checksAttempted: bookingLinks.length + contactForms.length,
    checks,
    bookingStatus,
    formStatus,
    quoteStatus,
    phoneStatus,
    whatsappStatus,
    mobileStatus: mobile,
    failureReasons: failures.slice(0, 12),
    evidence: checks.flatMap((item) => item.evidence).slice(0, 20),
    safeToClaimFailure,
  };
}
