import { EnrichmentOutput, HarvestedSignal, RawLeadData } from '../../src/types';
import { findTrade } from '../leadEngine/trades';

/**
 * Most people who cannot reach a business never write a review. They call the
 * next one. These signals read the same problem from how the business is set up:
 * its trade, its opening hours and the ways to contact it. Each one is a fact
 * about the business, never a claim about lost money, and nothing is reported
 * when the facts are not known.
 */

/** Hour (0-23) of the last time in "9 AM to 5 PM" or "09:00-17:00". */
function closingHour(text: string): number | null {
  const last = [...text.matchAll(/(\d{1,2})(?::\d{2})?\s*(am|pm|a\.m\.|p\.m\.)?/gi)].pop();
  if (!last) return null;
  const hour = Number(last[1]);
  const half = (last[2] || '').toLowerCase();
  if (half.startsWith('p') && hour < 12) return hour + 12;
  if (half.startsWith('a') && hour === 12) return 0;
  return hour <= 24 ? hour : null;
}

export interface HoursFacts {
  /** Closed before 6 pm on nearly every day that it opens. */
  closesEarly: boolean;
  closedWeekend: boolean;
  /** "Monday: 9 AM to 5 PM" */
  example: string | null;
}

/** Reads Google's opening hours. Null when they are missing or unreadable. */
export function readOpeningHours(hours: RawLeadData['openingHours']): HoursFacts | null {
  if (!Array.isArray(hours) || hours.length === 0) return null;
  let openDays = 0;
  let early = 0;
  let weekendDays = 0;
  let weekendClosed = 0;
  let example: string | null = null;
  for (const { day = '', hours: text = '' } of hours) {
    const weekend = /sat|sun/i.test(day);
    if (weekend) weekendDays += 1;
    if (/closed/i.test(text)) {
      if (weekend) weekendClosed += 1;
      continue;
    }
    if (/24 hours/i.test(text)) {
      openDays += 1;
      continue;
    }
    const close = closingHour(text);
    if (close === null) continue;
    openDays += 1;
    if (close >= 6 && close < 18) {
      early += 1;
      example ||= `${day}: ${text}`;
    }
  }
  if (openDays === 0 && weekendDays === 0) return null;
  return {
    closesEarly: early >= 3 && early >= openDays - 1,
    closedWeekend: weekendDays > 0 && weekendClosed === weekendDays,
    example,
  };
}

function hasNoOnlineBooking(enrichment: EnrichmentOutput): boolean {
  return enrichment.websiteExistenceStatus === 'exists' &&
    enrichment.bookingDetectionStatus === 'not_detected' &&
    !enrichment.contactDiscovery?.bookingLinks?.length;
}

/** The site was read, and a phone number is the only way in. */
function isPhoneOnly(raw: RawLeadData, enrichment: EnrichmentOutput): boolean {
  if (!raw.phone || !hasNoOnlineBooking(enrichment)) return false;
  const contacts = enrichment.contactDiscovery;
  const form = enrichment.inquiryPathAudit?.formStatus || (contacts?.contactForms?.length ? 'working' : 'missing');
  return form === 'missing' && !enrichment.detectedEmail && !contacts?.emails?.length && !contacts?.whatsappLinks?.length;
}

export function detectStructuralInquiryLoss(enrichment: EnrichmentOutput, raw: RawLeadData): HarvestedSignal[] {
  const observedAt = new Date().toISOString();
  const website = raw.website || raw.googleMapsUrl || null;
  const listing = raw.googleMapsUrl || website;
  const trade = findTrade(raw.category);
  const hours = readOpeningHours(raw.openingHours);
  const closedLater = Boolean(hours && (hours.closesEarly || hours.closedWeekend));
  const closedText = [hours?.closesEarly && 'closes before 6 pm on most days', hours?.closedWeekend && 'is closed at the weekend'].filter(Boolean).join(' and ');
  const closed = { closesEarlyEveryDay: hours?.closesEarly, closedWeekend: hours?.closedWeekend, hours: hours?.example };
  const signals: HarvestedSignal[] = [];

  if (trade?.demand === 'appointment' && hasNoOnlineBooking(enrichment)) {
    signals.push({
      kind: 'pain', type: 'no_online_booking_appointment_trade', strength: 'strong', weight: 40,
      detail: 'Customers need an appointment, but the site has no online booking, so every request has to go through the phone.',
      value: { trade: trade.name }, source: 'local_html', sourceUrl: website, observedAt, corroborated: false,
    });
  }

  // Two sources disagree about the same thing, which makes a precise first sentence for the email.
  if (enrichment.promisesEmergencyService && closedLater) {
    signals.push({
      kind: 'pain', type: 'emergency_promise_closed_hours', strength: 'strong', weight: 40,
      detail: `The website offers emergency or 24-hour service, but Google shows that the business ${closedText}.`,
      value: closed, source: 'apify_maps', sourceUrl: listing, observedAt, corroborated: true,
    });
  } else if (closedLater && (trade?.demand === 'urgent' || trade?.demand === 'evening')) {
    signals.push({
      kind: 'pain', type: 'closed_evenings_evening_demand', strength: 'medium', weight: 30,
      detail: `The business ${closedText}, but customers of this trade also call in the evening and at weekends.`,
      value: { trade: trade.name, ...closed },
      source: 'apify_maps', sourceUrl: listing, observedAt, corroborated: false,
    });
  }

  if (isPhoneOnly(raw, enrichment)) {
    signals.push({
      kind: 'pain', type: 'phone_only_no_digital_capture', strength: 'medium', weight: 25,
      detail: 'The phone is the only way to reach the business. The site has no form, no booking and no email address, so a missed call leaves nothing behind.',
      value: { hasPhone: true }, source: 'local_html', sourceUrl: website, observedAt, corroborated: false,
    });
  }
  return signals;
}
