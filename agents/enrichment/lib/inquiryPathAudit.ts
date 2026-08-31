import { FormEndpoint, InquiryPathAudit, InquiryPathCheck, InquiryPathStatus } from '../../../src/types';
import { assertSafeRemoteUrl } from './remoteUrlSecurity';
import { probeFormRenderAndMobile } from '../crawler';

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
      headers: { 'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36' },
    });
    clearTimeout(timer);
    if (response.status === 403 || response.status === 429 || response.status === 503) return { status: 'uncertain', httpStatus: response.status, evidence: [`Inquiry path returned HTTP ${response.status} (likely bot blocked).`] };
    if (response.status >= 400) return { status: 'broken', httpStatus: response.status, evidence: [`Inquiry path returned HTTP ${response.status}.`] };
    const contentType = response.headers.get('content-type') || '';
    if (!contentType.includes('html') && !contentType.includes('json')) return { status: 'uncertain', httpStatus: response.status, evidence: ['Inquiry path responded, but its content type could not be validated as a booking or form page.'] };
    return { status: 'working', httpStatus: response.status, evidence: [`Inquiry path responded successfully with HTTP ${response.status}.`] };
  } catch (error: any) {
    const isSSRF = error?.message?.includes('private') || error?.message?.includes('reserved');
    return { status: isSSRF ? 'uncertain' : 'broken', httpStatus: null, evidence: [`Inquiry path could not be reached: ${error?.name === 'AbortError' ? 'request timed out' : error?.message || 'network error'}.`] };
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
 * Probes a form ACTION endpoint (Fix 1/3) without ever submitting. A same-origin
 * http(s) action is checked with a lightweight request; a >=400 or network
 * failure means submissions would not be delivered. GET is used (not POST) so
 * nothing is ever created; many handlers 405 a GET, which we treat as "reachable
 * handler exists" rather than broken.
 */
async function probeActionEndpoint(url: string): Promise<{ verdict: 'ok' | 'unverified' | 'broken'; httpStatus: number | null; note: string }> {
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
    // A form handler that rejects GET (405/501) still proves the endpoint exists.
    if (response.status === 405 || response.status === 501) {
      return { verdict: 'ok', httpStatus: response.status, note: `Form handler responded (HTTP ${response.status} to a non-submitting probe); the endpoint exists.` };
    }
    if (response.status >= 500) return { verdict: 'broken', httpStatus: response.status, note: `Form action endpoint errored (HTTP ${response.status}); submissions would fail.` };
    if (response.status === 404 || response.status === 410) return { verdict: 'broken', httpStatus: response.status, note: `Form action endpoint is missing (HTTP ${response.status}); submissions have nowhere to go.` };
    if (response.status >= 400) return { verdict: 'unverified', httpStatus: response.status, note: `Form action endpoint returned HTTP ${response.status}; delivery could not be confirmed.` };
    return { verdict: 'ok', httpStatus: response.status, note: `Form action endpoint is reachable (HTTP ${response.status}).` };
  } catch (error: any) {
    return { verdict: 'broken', httpStatus: null, note: `Form action endpoint could not be reached: ${error?.name === 'AbortError' ? 'request timed out' : error?.message || 'network error'}.` };
  }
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
  /**
   * Fix 2/5 — when true, the audit renders the primary inquiry page in a headless
   * browser to confirm the form actually appears and to run a mobile-viewport
   * usability check. Off by default because it is expensive; the enrichment
   * pipeline enables it for sites that plausibly depend on a form.
   */
  enableRenderProbe?: boolean;
  /** The primary page a form/booking widget lives on (homepage or contact page). */
  primaryInquiryUrl?: string | null;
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

  // ---- Inquiry form audit (Fix 1/3/7) -------------------------------------
  const formEndpoints: FormEndpoint[] = (scraped.contactDiscovery?.formEndpoints || []) as FormEndpoint[];
  const inquiryFormEndpoints = formEndpoints.filter((endpoint) => endpoint.looksLikeInquiryForm);
  const captureRiskReasons: string[] = [];
  const endpointFindings: NonNullable<InquiryPathAudit['formCaptureRisk']>['endpointFindings'] = [];

  if (scraped.features?.hasContactForm || contactForms.length || inquiryFormEndpoints.length) {
    // Fix 1/3 — judge each extracted <form action>. A form that is PRESENT but
    // has no action, mailto-only, javascript-only, or a dead endpoint cannot
    // reliably deliver a submission even though the page returns 200.
    for (const endpoint of inquiryFormEndpoints.slice(0, 4)) {
      if (endpoint.actionKind === 'none') {
        captureRiskReasons.push('An inquiry form has no form action; submissions have no destination unless wired purely in JavaScript.');
        endpointFindings.push({ action: null, actionKind: 'none', verdict: 'unverified', note: 'No action attribute; delivery depends on unverified client-side JS.' });
      } else if (endpoint.actionKind === 'javascript') {
        captureRiskReasons.push('An inquiry form submits via JavaScript only; delivery cannot be confirmed and may silently fail.');
        endpointFindings.push({ action: endpoint.action, actionKind: 'javascript', verdict: 'unverified', note: 'javascript:/# action; delivery unverifiable without submitting.' });
      } else if (endpoint.actionKind === 'mailto') {
        captureRiskReasons.push('An inquiry form routes to a mailto: link; it opens the visitor\'s mail client instead of capturing the inquiry, and most visitors abandon this.');
        endpointFindings.push({ action: endpoint.action, actionKind: 'mailto', verdict: 'unverified', note: 'mailto: action is a known high-abandonment capture pattern.' });
      } else if ((endpoint.actionKind === 'http_same_origin' || endpoint.actionKind === 'http_cross_origin') && endpoint.action) {
        const finding = await probeActionEndpoint(endpoint.action);
        endpointFindings.push({ action: endpoint.action, actionKind: endpoint.actionKind, verdict: finding.verdict, note: finding.note });
        if (finding.verdict === 'broken') captureRiskReasons.push(finding.note);
        const status: InquiryPathStatus = finding.verdict === 'broken' ? 'broken' : finding.verdict === 'ok' ? 'working' : 'uncertain';
        checks.push(check('inquiry_form', status, [finding.note, 'Form submission was not attempted.'], checkedAt, endpoint.action, finding.httpStatus, mobile === 'degraded' ? 'blocked' : mobile === 'usable' ? 'usable' : 'uncertain'));
      }
    }

    // Also probe any keyword-derived contact-form page URLs (legacy behavior).
    for (const url of contactForms) {
      const result = await probe(url);
      checks.push(check('inquiry_form', result.status, [...result.evidence, 'Form submission was not attempted.'], checkedAt, url, result.httpStatus, mobile === 'degraded' ? 'blocked' : mobile === 'usable' ? 'usable' : 'uncertain'));
    }

    // If a form is claimed present but we extracted no probeable action at all,
    // record an at-risk (never silently "working").
    if (!checks.some((item) => item.kind === 'inquiry_form') && !contactForms.length) {
      captureRiskReasons.push('A form was detected but no deliverable action endpoint could be extracted; capture cannot be confirmed.');
      checks.push(check('inquiry_form', 'uncertain', ['A form was detected, but its delivery mechanism could not be confirmed. Forms are never submitted automatically.'], checkedAt, null, null, mobile === 'degraded' ? 'blocked' : 'uncertain'));
    }
  } else {
    const status = inspectionUncertain || scraped.bookingDetectionStatus === 'uncertain' ? 'uncertain' : 'missing';
    checks.push(check('inquiry_form', status, [inspectionUncertain ? 'Website inspection was inconclusive; form absence was not verified.' : status === 'uncertain' ? 'Form detection was inconclusive.' : 'No contact or inquiry form was detected.'], checkedAt, null, null, mobile));
  }

  // ---- Embedded third-party form/booking widgets (Fix 4) ------------------
  const embeddedWidgets = (scraped.contactDiscovery?.embeddedFormWidgets || []) as Array<{ provider: string; kind: 'form' | 'booking'; url: string }>;
  for (const widget of embeddedWidgets.slice(0, 4)) {
    const result = await probe(widget.url);
    const kind: InquiryPathCheck['kind'] = widget.kind === 'booking' ? 'booking' : 'inquiry_form';
    const note = result.status === 'broken'
      ? `Embedded ${widget.provider} ${widget.kind} widget is unreachable (${result.httpStatus ?? 'no response'}); the embedded capture path is broken.`
      : `Embedded ${widget.provider} ${widget.kind} widget is reachable.`;
    if (result.status === 'broken') captureRiskReasons.push(note);
    checks.push(check(kind, result.status, [note], checkedAt, widget.url, result.httpStatus, mobile === 'degraded' ? 'blocked' : mobile === 'usable' ? 'usable' : 'uncertain'));
  }

  // ---- Fix 2 + Fix 5 — live render + mobile probe -------------------------
  let mobileFormAudit: InquiryPathAudit['mobileFormAudit'];
  const shouldRenderProbe = Boolean(
    known.enableRenderProbe &&
    (scraped.features?.hasContactForm || inquiryFormEndpoints.length || embeddedWidgets.some((w) => w.kind === 'form'))
  );
  if (shouldRenderProbe) {
    const primaryUrl = known.primaryInquiryUrl
      || inquiryFormEndpoints.find((e) => e.sourceUrl)?.sourceUrl
      || embeddedWidgets.find((w) => w.kind === 'form')?.url
      || websiteUrl;
    if (primaryUrl) {
      const render = await probeFormRenderAndMobile(primaryUrl);
      mobileFormAudit = { status: render.mobile.status, horizontalOverflow: render.mobile.horizontalOverflow, submitReachable: render.mobile.submitReachable, evidence: render.evidence };
      // A page that is reachable (200) but where NO form renders after JS is the
      // classic "form present in markup / broken in the browser" false-negative.
      if (render.reachable && !render.formRendered) {
        captureRiskReasons.push('The inquiry page loads (HTTP 200) but no form renders in a real browser after JavaScript — a visitor sees no working way to submit an inquiry.');
        checks.push(check('inquiry_form', 'broken', ['Live browser render found no working form on a page that returns HTTP 200.'], checkedAt, primaryUrl, render.httpStatus, 'blocked'));
      }
      if (render.mobile.status === 'degraded') {
        captureRiskReasons.push(...render.evidence.filter((e) => /mobile|overflow|clipped/i.test(e)));
      }
    }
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
  let formStatus = statusFor(forms);

  // Fix 3/7 — assemble the capture-risk verdict. A form can be "reachable" yet
  // structurally unable to deliver. When we have a confirmed broken endpoint or
  // render, force formStatus to 'broken'. When we only have risky-but-
  // unconfirmed patterns (mailto/no-action/js-only), keep formStatus but flag
  // 'at_risk' so downstream emits a capped directional signal, never a false
  // "working".
  const hasBrokenFormEvidence = forms.some((item) => item.status === 'broken') || endpointFindings.some((f) => f.verdict === 'broken');
  const hasRiskyFormPattern = captureRiskReasons.length > 0;
  const formCaptureRisk: InquiryPathAudit['formCaptureRisk'] = hasBrokenFormEvidence
    ? { level: 'broken', reasons: Array.from(new Set(captureRiskReasons)).slice(0, 8), endpointFindings }
    : hasRiskyFormPattern
      ? { level: 'at_risk', reasons: Array.from(new Set(captureRiskReasons)).slice(0, 8), endpointFindings }
      : { level: 'none', reasons: [], endpointFindings };
  if (formCaptureRisk.level === 'broken') formStatus = 'broken';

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
    checksAttempted: bookingLinks.length + contactForms.length + inquiryFormEndpoints.length + embeddedWidgets.length,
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
    formCaptureRisk,
    ...(mobileFormAudit ? { mobileFormAudit } : {}),
  };
}
