import { EnrichmentOutput, HarvestedSignal, RawLeadData } from '../../src/types';

/**
 * Stage 0 — free. Structural "inquiry-loss" pain detection that does NOT depend
 * on a customer having written an angry review.
 *
 * Why this exists: review-derived pain (customer_reported_unreachable, rating
 * drops) is rare because most people who cannot reach a business never leave a
 * review — they call the next one. The pain is real but invisible in the review
 * corpus. These detectors read *how the business is structured to lose an
 * inquiry* directly from data already fetched (Google Places opening hours +
 * category, and the enrichment inquiry-path audit).
 *
 * Framing rule (so drafting survives containsUnsupportedClaim): every signal is
 * a fact about the business's own capture setup, never a claim about results.
 * "You take bookings by phone only and close at 5pm" is a fact; "you lose 30%
 * of calls" is a forbidden claim.
 *
 * Law 2 (not-observed ≠ false) is honored: when the required evidence is absent
 * or the trade is unknown, NO signal is emitted rather than a false negative.
 */

/**
 * Trades where a large share of demand arrives outside 9-5 and the buyer expects
 * to book/enquire online. Conservative and lower-cased substring match on the
 * business category. Extend from measured reply data, not intuition.
 */
const APPOINTMENT_BOOKING_TRADES = [
  'salon', 'spa', 'barber', 'nail', 'hair', 'beauty', 'lash', 'brow', 'wax',
  'tattoo', 'massage', 'clinic', 'dental', 'dentist', 'physio', 'chiropract',
  'aesthetic', 'medspa', 'med spa', 'wellness', 'therapy', 'counsel',
  'photographer', 'photography', 'studio', 'fitness', 'pilates', 'yoga',
  'personal trainer', 'tutor', 'driving school', 'pet groom', 'grooming',
  'veterinar', 'optician', 'optometr',
];

/**
 * Trades with heavy evening/weekend demand where being closed then means the
 * inquiry is lost, not deferred. Restaurants/venues/entertainment/urgent trades.
 */
const EVENING_DEMAND_TRADES = [
  'restaurant', 'cafe', 'coffee', 'bar', 'pub', 'grill', 'bistro', 'diner',
  'catering', 'event', 'venue', 'banquet', 'wedding', 'party',
  'bakery', 'pizzeria', 'takeaway', 'take-out',
  'entertainment', 'nightclub', 'lounge',
];

function categoryText(raw: RawLeadData): string {
  return [raw.category, ...(raw as any).types || [], (raw as any).categoryName]
    .filter(Boolean)
    .join(' ')
    .toLowerCase();
}

function matchesAnyTrade(raw: RawLeadData, trades: string[]): boolean {
  const text = categoryText(raw);
  return trades.some((trade) => text.includes(trade));
}

/**
 * Parses `raw.openingHours` (`{ day, hours }[]` from Apify Google Places) into a
 * conservative read of evening + weekend closure. Returns null when hours are
 * absent or unparseable — never fabricates a closure.
 */
function analyzeOpeningHours(raw: RawLeadData): { closesEarlyEveryDay: boolean; closedWeekend: boolean; evidence: string[] } | null {
  const hours = raw.openingHours;
  if (!Array.isArray(hours) || hours.length === 0) return null;

  const evidence: string[] = [];
  let daysWithParsedClose = 0;
  let daysClosingBefore1800 = 0;
  let weekendClosed = 0;
  let weekendDaysSeen = 0;

  const closingHourOf = (text: string): number | null => {
    // Grabs the LAST time token in a range like "9 AM to 5 PM" / "09:00–17:00".
    const matches = [...text.matchAll(/(\d{1,2})(?::(\d{2}))?\s*(am|pm)?/gi)];
    if (matches.length === 0) return null;
    const last = matches[matches.length - 1];
    let hour = Number(last[1]);
    if (!Number.isFinite(hour)) return null;
    const meridiem = (last[3] || '').toLowerCase();
    if (meridiem === 'pm' && hour < 12) hour += 12;
    if (meridiem === 'am' && hour === 12) hour = 0;
    return hour;
  };

  for (const entry of hours) {
    const day = (entry.day || '').toLowerCase();
    const text = (entry.hours || '').toLowerCase();
    const isWeekend = day.includes('sat') || day.includes('sun');
    if (isWeekend) weekendDaysSeen++;

    if (/closed/.test(text)) {
      if (isWeekend) weekendClosed++;
      continue;
    }
    if (/24 hours|open 24/.test(text)) {
      daysWithParsedClose++;
      continue;
    }
    const close = closingHourOf(text);
    if (close === null) continue;
    daysWithParsedClose++;
    if (close < 18 && close >= 6) {
      daysClosingBefore1800++;
      evidence.push(`${entry.day}: closes ${entry.hours}`);
    }
  }

  if (daysWithParsedClose === 0 && weekendDaysSeen === 0) return null;

  return {
    // Require most parsed weekdays to close before 6pm before we call it a pattern.
    closesEarlyEveryDay: daysWithParsedClose >= 3 && daysClosingBefore1800 >= daysWithParsedClose - 1 && daysClosingBefore1800 >= 3,
    closedWeekend: weekendDaysSeen > 0 && weekendClosed >= weekendDaysSeen,
    evidence: evidence.slice(0, 3),
  };
}

/** True when no online booking/scheduling path is observed on an existing site. */
function hasNoOnlineBooking(enrichment: EnrichmentOutput): boolean {
  if (enrichment.websiteExistenceStatus !== 'exists') return false;
  if (enrichment.hasBookingOrPayment === true) return false;
  if (enrichment.bookingDetectionStatus === 'present') return false;
  const bookingLinks = enrichment.contactDiscovery?.bookingLinks || [];
  if (bookingLinks.length > 0) return false;
  // Only assert the absence when detection actually ran (not 'uncertain').
  return enrichment.bookingDetectionStatus === 'not_detected';
}

/** True when the only capture channel is a live phone answer. */
function isPhoneOnlyCapture(raw: RawLeadData, enrichment: EnrichmentOutput): boolean {
  const hasPhone = Boolean(raw.phone);
  if (!hasPhone) return false;
  const forms = enrichment.contactDiscovery?.contactForms || [];
  const emails = enrichment.contactDiscovery?.emails || [];
  const bookingLinks = enrichment.contactDiscovery?.bookingLinks || [];
  const hasDigitalCapture =
    forms.length > 0 ||
    emails.length > 0 ||
    Boolean(enrichment.detectedEmail) ||
    bookingLinks.length > 0 ||
    enrichment.hasBookingOrPayment === true ||
    enrichment.bookingDetectionStatus === 'present';
  // Require positive evidence that digital capture was looked for and not found.
  const captureWasInspected =
    enrichment.websiteExistenceStatus === 'exists' ||
    enrichment.bookingDetectionStatus === 'not_detected' ||
    (enrichment.contactDiscovery?.researchedAt != null);
  return captureWasInspected && !hasDigitalCapture;
}

/**
 * Emits structural inquiry-loss pain signals. Pure, deterministic, no I/O.
 */
export function detectStructuralInquiryLoss(enrichment: EnrichmentOutput, raw: RawLeadData): HarvestedSignal[] {
  const observedAt = new Date().toISOString();
  const sourceUrl = raw.website || raw.googleMapsUrl || null;
  const signals: HarvestedSignal[] = [];

  const isAppointmentTrade = matchesAnyTrade(raw, APPOINTMENT_BOOKING_TRADES);
  const isEveningTrade = matchesAnyTrade(raw, EVENING_DEMAND_TRADES);
  const noOnlineBooking = hasNoOnlineBooking(enrichment);

  // 1. Appointment/booking trade with no online booking path — every inquiry is
  //    forced through the phone, which is exactly the capture gap the product fills.
  if (isAppointmentTrade && noOnlineBooking) {
    signals.push({
      kind: 'pain',
      type: 'no_online_booking_appointment_trade',
      strength: 'strong',
      weight: 40,
      detail: 'This is an appointment-based business with no online booking or scheduling path detected on the site, so every booking request has to go through the phone.',
      value: { category: raw.category, bookingDetectionStatus: enrichment.bookingDetectionStatus },
      source: 'local_html',
      sourceUrl,
      observedAt,
      corroborated: false,
    });
  }

  // 2. Closed evenings/weekends in an evening-demand trade — after-hours inquiries
  //    arrive when no one is there to answer.
  const hoursRead = analyzeOpeningHours(raw);
  if (isEveningTrade && hoursRead && (hoursRead.closesEarlyEveryDay || hoursRead.closedWeekend)) {
    const detailParts: string[] = [];
    if (hoursRead.closesEarlyEveryDay) detailParts.push('closes before 6pm on most days');
    if (hoursRead.closedWeekend) detailParts.push('closed on the weekend');
    signals.push({
      kind: 'pain',
      type: 'closed_evenings_evening_demand',
      strength: 'medium',
      weight: 30,
      detail: `This business ${detailParts.join(' and ')}, in a category where a lot of demand arrives in the evening and on weekends, so those inquiries land when no one is there to answer.`,
      value: { category: raw.category, closesEarlyEveryDay: hoursRead.closesEarlyEveryDay, closedWeekend: hoursRead.closedWeekend, evidence: hoursRead.evidence },
      source: 'apify_maps',
      sourceUrl: raw.googleMapsUrl || sourceUrl,
      observedAt,
      corroborated: false,
    });
  }

  // 3. Phone-only capture — no form, no email, no booking. The only way to reach
  //    them is a live human answering, so anything missed is simply gone.
  if (isPhoneOnlyCapture(raw, enrichment)) {
    signals.push({
      kind: 'pain',
      type: 'phone_only_no_digital_capture',
      strength: 'medium',
      weight: 25,
      detail: 'The only inquiry path found is a phone number — no contact form, booking link, or published email was detected — so a missed call has no fallback capture.',
      value: {
        hasPhone: Boolean(raw.phone),
        contactForms: (enrichment.contactDiscovery?.contactForms || []).length,
        bookingLinks: (enrichment.contactDiscovery?.bookingLinks || []).length,
        hasEmail: Boolean(enrichment.detectedEmail),
      },
      source: 'local_html',
      sourceUrl,
      observedAt,
      corroborated: false,
    });
  }

  return signals;
}
