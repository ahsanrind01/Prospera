import { EnrichmentOutput, HarvestedSignal, RawLeadData } from '../../src/types';
import { freshnessForAgeDays } from './recency';

/**
 * R1/W1 — Capture-failure proxy signals.
 *
 * The core "missed-inquiry" pain rarely appears in reviews (a customer who
 * cannot reach a business calls the next one — they do not write it down). So
 * the strongest review signal has the lowest recall. This module infers the
 * SAME pain from OBSERVABLE proxies of capture failure, turning an invisible
 * problem into concrete, groundable evidence:
 *
 *   1. slow_response_badge          — Facebook "typically replies in a
 *                                     day / rarely responds" (a self-declared
 *                                     slow inbound-handling admission).
 *   2. measured_capture_failure     — a non-destructive mystery-shop probe of
 *                                     the inquiry path: it is UNREACHABLE, or
 *                                     it responds only slowly / not on mobile.
 *                                     Nothing is submitted or booked.
 *   3. unanswered_public_questions  — public Google Q&A questions with no owner
 *                                     answer (an inquiry that arrived and was
 *                                     never handled).
 *
 * All detection is deterministic and reads already-collected data. Framing rule
 * (same as structuralInquiryLoss): every signal is a FACT about the business's
 * own capture setup, never a claim about lost revenue.
 */

/** Shape of a public Q&A entry we may receive from the maps scraper. */
interface PublicQuestion {
  question?: string;
  answered?: boolean;
  ownerAnswered?: boolean;
  answers?: unknown[];
  askedAt?: string | null;
}

/** Facebook/Meta responsiveness descriptor, normalized. */
export type ResponsivenessGrade = 'instant' | 'fast' | 'slow' | 'absent' | 'unknown';

/**
 * Interprets the raw responsiveness value captured from a Facebook page into a
 * grade. Conservative: anything we cannot confidently classify → 'unknown'.
 */
export function gradeResponsiveness(value: unknown, hasBadge: boolean | null): ResponsivenessGrade {
  if (typeof value === 'string') {
    const text = value.toLowerCase();
    if (/within (a few )?minutes|instantly|instant|very responsive|minutes/.test(text)) return 'instant';
    if (/within an hour|within hours|within a day|typically replies/.test(text)) return 'fast';
    if (/within a (few )?days?|days?|slow|rarely/.test(text)) return 'slow';
  }
  if (typeof value === 'number') {
    // Treat a response rate < 0.5 as slow, ≥ 0.9 as fast.
    if (value >= 0.9) return 'fast';
    if (value < 0.5) return 'slow';
    return 'fast';
  }
  if (hasBadge === false) return 'absent';
  return 'unknown';
}

/**
 * Emits capture-failure proxy pain signals from already-collected data.
 * Pure and deterministic; the live probe result must be passed in via
 * `enrichment.inquiryPathAudit` (populated during enrichment) so this stays
 * I/O-free and testable.
 */
export function detectCaptureFailureSignals(enrichment: EnrichmentOutput, raw: RawLeadData): HarvestedSignal[] {
  const observedAt = new Date().toISOString();
  const signals: HarvestedSignal[] = [];
  const sourceUrl = raw.website || raw.googleMapsUrl || null;

  // 1) slow_response_badge — a self-declared slow inbound handling. The raw
  //    responsiveness descriptor may live on socialDiscovery or adMonitoring.
  const responsivenessRaw =
    (raw as any).socialDiscovery?.responseTime ??
    (raw as any).socialDiscovery?.responsiveness ??
    (raw as any).responsiveness ??
    null;
  const hasBadge = (raw as any).socialDiscovery?.hasResponsivenessBadge ?? null;
  const grade = gradeResponsiveness(responsivenessRaw, hasBadge);
  if (grade === 'slow') {
    signals.push({
      kind: 'pain',
      type: 'slow_response_badge',
      strength: 'medium',
      weight: 25,
      detail: 'The page publicly indicates it typically replies only after a day or more — inbound messages are not handled promptly.',
      value: { responsiveness: responsivenessRaw, grade },
      source: 'apify_facebook',
      sourceUrl,
      observedAt,
      corroborated: false,
    });
  }

  // 2) measured_capture_failure — the mystery-shop / live inquiry-path probe.
  //    A reachable path is never claimed successful; only a broken/unreachable
  //    path (or a mobile-degraded one) is treated as measured capture failure.
  const audit = enrichment.inquiryPathAudit;
  if (audit) {
    const brokenKinds: string[] = [];
    if (audit.bookingStatus === 'broken') brokenKinds.push('booking');
    if (audit.formStatus === 'broken') brokenKinds.push('inquiry form');
    if (audit.quoteStatus === 'broken') brokenKinds.push('quote form');
    const allPrimaryMissing =
      audit.bookingStatus === 'missing' &&
      audit.formStatus === 'missing' &&
      audit.whatsappStatus === 'missing' &&
      (audit.phoneStatus === 'missing' || audit.phoneStatus === 'broken');

    if (brokenKinds.length > 0) {
      signals.push({
        kind: 'pain',
        type: 'measured_capture_failure',
        strength: 'strong',
        weight: 45,
        detail: `A live check of the inquiry path found the ${brokenKinds.join(' and ')} unreachable (no message was submitted). An inquiry sent through it would not arrive.`,
        value: { brokenKinds, overallStatus: audit.overallStatus, failureReasons: audit.failureReasons.slice(0, 3), probe: 'non_destructive_reachability' },
        source: 'local_html',
        sourceUrl,
        observedAt,
        corroborated: false,
      });
    } else if (allPrimaryMissing && audit.safeToClaimFailure) {
      signals.push({
        kind: 'pain',
        type: 'measured_capture_failure',
        strength: 'strong',
        weight: 40,
        detail: 'A live check found no reachable digital inquiry route at all (no booking, form, WhatsApp, or working phone route was confirmed). There is no path for a missed inquiry to land.',
        value: { overallStatus: audit.overallStatus, probe: 'non_destructive_reachability' },
        source: 'local_html',
        sourceUrl,
        observedAt,
        corroborated: false,
      });
    } else if (audit.mobileStatus === 'degraded' && ['working', 'partial'].includes(audit.overallStatus)) {
      signals.push({
        kind: 'pain',
        type: 'measured_capture_failure',
        strength: 'medium',
        weight: 30,
        detail: 'A live check found the inquiry path is not usable on mobile, where most inquiries originate — so mobile visitors cannot complete an enquiry.',
        value: { mobileStatus: audit.mobileStatus, overallStatus: audit.overallStatus, probe: 'non_destructive_reachability' },
        source: 'local_html',
        sourceUrl,
        observedAt,
        corroborated: false,
      });
    }
  }

  // 3) unanswered_public_questions — Google Q&A questions with no owner answer.
  const questions: PublicQuestion[] =
    (raw as any).questionsAndAnswers ||
    (raw as any).placesQuestions ||
    (raw as any).questions ||
    [];
  if (Array.isArray(questions) && questions.length > 0) {
    const unanswered = questions.filter((q) => {
      const ownerAnswered = q.ownerAnswered === true;
      const anyAnswer = q.answered === true || (Array.isArray(q.answers) && q.answers.length > 0);
      return !ownerAnswered && !anyAnswer;
    });
    if (unanswered.length >= 2) {
      // Recency of the oldest unanswered question drives freshness.
      const ages = unanswered
        .map((q) => (q.askedAt ? Math.max(0, Math.floor((Date.now() - Date.parse(q.askedAt)) / 86400000)) : null))
        .filter((v): v is number => v !== null && Number.isFinite(v));
      const freshness = ages.length ? freshnessForAgeDays(Math.min(...ages), { graceDays: 120, decayDays: 540 }) : 1;
      signals.push({
        kind: 'pain',
        type: 'unanswered_public_questions',
        strength: unanswered.length >= 4 ? 'strong' : 'medium',
        weight: unanswered.length >= 4 ? 35 : 25,
        detail: `${unanswered.length} public question${unanswered.length === 1 ? '' : 's'} on the business listing ${unanswered.length === 1 ? 'has' : 'have'} no owner answer — inbound questions are arriving and going unhandled.`,
        value: { unansweredCount: unanswered.length, totalQuestions: questions.length },
        source: 'apify_maps',
        sourceUrl: raw.googleMapsUrl || sourceUrl,
        observedAt,
        corroborated: false,
        freshness,
      });
    }
  }

  return signals;
}
