import type { HarvestedSignal, RawLeadData } from '../../src/types';
import { effectivePainWeight } from '../../lib/signals/signalClusters';
import { painCauseOf } from '../../lib/signals/signalList';

/**
 * What we say to the owner, worked out from the facts without AI: something
 * that they can check for themselves, and what we would set up for exactly
 * that. The email, the phone script and the form message all use these words.
 */
export interface TalkingPoint {
  type: string;
  subject: string;
  /** The fact, said to the owner. */
  fact: string;
  /** What we would do about it. */
  offer: string;
}

export interface MessageBrief {
  business: string;
  /** The first name of the owner, when a source gives it. */
  firstName: string | null;
  /** Strongest first, and never the same thing twice. */
  points: TalkingPoint[];
  /** Why the problem costs this business more than others. */
  demand: string | null;
}

const TEXT_BACK = 'I can set up a small fix: when nobody can pick up, the caller gets a text right away and can answer it to ask a question or pick a time.';
const SITE_CHAT = 'I can add a small chat to your website that answers questions, takes the details and offers a time, also while you are on a job.';
const AFTER_HOURS = 'I can set up a small fix: people who call or write when you are closed get an answer right away, and you see what they need the next morning.';
const FREE_ADVICE = 'That is worth a repair, whatever you do with this email.';

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

function monthOf(date: unknown, now: Date): string | null {
  const time = typeof date === 'string' ? new Date(date) : null;
  if (!time || Number.isNaN(time.getTime()) || time > now) return null;
  return `${MONTHS[time.getUTCMonth()]}${time.getUTCFullYear() === now.getUTCFullYear() ? '' : ` ${time.getUTCFullYear()}`}`;
}

/** A customer's words, short enough to read on a phone. Cut only at the end, and then it shows. */
function shortQuote(text: unknown): string | null {
  const words = String(text || '').replace(/["“”]/g, "'").replace(/\s+/g, ' ').trim().split(' ');
  if (words.length < 3) return null;
  return words.length <= 30 ? words.join(' ') : `${words.slice(0, 28).join(' ').replace(/[,;:.]+$/, '')}...`;
}

const NUMBER_WORDS = ['', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten'];

type Facts = Record<string, any>;

const closedWhen = (value: Facts) => [
  value.closesEarlyEveryDay && 'close before 6 pm on most days',
  value.closedWeekend && 'are closed on Saturday and Sunday',
].filter(Boolean).join(' and ');

const POINTS: Record<string, (value: Facts, now: Date) => Omit<TalkingPoint, 'type'> | null> = {
  customer_reported_unreachable: (value, now) => {
    const quote = shortQuote(value.topQuote);
    if (!quote) return null;
    const month = monthOf(value.publishedAt, now);
    const from = month ? ` from ${month}` : '';
    const count = Number(value.unreachableReviewCount) || 1;
    return {
      subject: month ? `the Google review from ${month}` : 'one of your Google reviews',
      fact: count > 1
        ? `${NUMBER_WORDS[count] || count} of your Google reviews say that nobody got back to them. One${from} says: "${quote}"`
        : `One of your Google reviews${from} says: "${quote}"`,
      offer: TEXT_BACK,
    };
  },
  booking_path_broken: () => ({ subject: 'your booking link', fact: 'The booking link on your website does not work.', offer: `${FREE_ADVICE} ${SITE_CHAT}` }),
  inquiry_form_broken: () => ({ subject: 'your contact page', fact: 'The contact page that your website links to does not open.', offer: `${FREE_ADVICE} ${SITE_CHAT}` }),
  form_capture_at_risk: () => ({
    subject: 'your contact form',
    fact: 'The contact form on your website does not send the message. It opens the visitor\'s own email program, and not everyone has one set up.',
    offer: `${FREE_ADVICE} ${SITE_CHAT}`,
  }),
  ads_to_weak_landing: (value) => value.problem
    ? { subject: 'the page behind your ads', fact: `Your website counts clicks from paid ads, but ${value.problem}.`, offer: SITE_CHAT }
    : null,
  emergency_promise_closed_hours: (value) => closedWhen(value)
    ? { subject: 'your emergency service on Google', fact: `Your website offers emergency or 24-hour service, but Google shows that you ${closedWhen(value)}.`, offer: AFTER_HOURS }
    : null,
  closed_evenings_evening_demand: (value) => closedWhen(value)
    ? { subject: 'calls after you close', fact: `Google shows that you ${closedWhen(value)}. People who need help then may call the next number on the list.`, offer: AFTER_HOURS }
    : null,
  no_online_booking_appointment_trade: () => ({
    subject: 'booking on your website',
    fact: 'Your website has no online booking, so every appointment has to go through the phone.',
    offer: SITE_CHAT,
  }),
  no_booking_capability: () => ({ subject: 'booking on your website', fact: 'Your website has no online booking.', offer: SITE_CHAT }),
  phone_only_no_digital_capture: () => ({
    subject: 'calls that nobody can pick up',
    fact: 'On your website the phone is the only way to reach you, so a call that nobody can pick up leaves nothing behind.',
    offer: TEXT_BACK,
  }),
  no_website_or_dead: (value) => ({
    subject: 'the website on your Google profile',
    fact: value.gone ? 'The website on your Google profile does not open any more.' : 'Your Google profile does not show a website.',
    offer: 'I can set up one simple page with a chat that answers questions and takes the details, so people who find you on Google can reach you when nobody can pick up.',
  }),
  unanswered_negative_reviews: (value) => Number(value.unansweredNegativeReviewCount) > 0
    ? {
        subject: 'your unanswered Google reviews',
        fact: `${NUMBER_WORDS[value.unansweredNegativeReviewCount] || value.unansweredNegativeReviewCount} critical reviews on your Google profile have no answer from you yet. When the days are that full, calls can slip through too.`,
        offer: TEXT_BACK,
      }
    : null,
};

const DEMAND: Record<string, (value: Facts) => string> = {
  // Google's own rule: "How leads work", support.google.com/localservices/answer/7195435, read in December 2026.
  local_services_ads: () => 'You also advertise in Google\'s Local Services Ads, where Google can charge for a call that you miss during business hours if the caller waits more than 20 seconds.',
  google_ads_active: () => 'You also run ads on Google, so you pay for some of the people who try to reach you.',
  google_ads_pixel: () => 'Your website also counts clicks from Google Ads, so you may pay for some of the people who try to reach you.',
  meta_pixel: () => 'Your website also counts clicks from Facebook ads, so you may pay for some of the people who try to reach you.',
  tiktok_pixel: () => 'Your website also counts clicks from TikTok ads, so you may pay for some of the people who try to reach you.',
  call_tracking: () => 'You also use call tracking, so calls clearly matter to you.',
  high_review_volume: (value) => `With ${value.reviewCount} Google reviews, I guess the phone rings a lot.`,
};

const factsOf = (signal: HarvestedSignal): Facts => (signal.value && typeof signal.value === 'object' ? signal.value as Facts : {});

export function buildBrief(raw: RawLeadData, signals: HarvestedSignal[], now = new Date()): MessageBrief {
  const strongest = [...signals].sort((a, b) => effectivePainWeight(b) - effectivePainWeight(a));
  const points: TalkingPoint[] = [];
  const said = new Set<string>();
  for (const signal of strongest.filter((item) => item.kind === 'pain')) {
    // "No online booking" and "only a phone number" are one thing. A review and the opening hours both
    // show that nobody answers, but they are two different things to tell the owner.
    const cause = painCauseOf(signal.type);
    const topic = !cause || cause === 'unresponsive' ? signal.type : cause;
    const point = said.has(topic) ? null : POINTS[signal.type]?.(factsOf(signal), now);
    if (!point) continue;
    said.add(topic);
    points.push({ type: signal.type, ...point });
  }
  // The ads are already in the first sentence there.
  const saidAds = points[0]?.type === 'ads_to_weak_landing';
  const demand = strongest.find((signal) => signal.kind === 'money' && DEMAND[signal.type] && !(saidAds && /google_ads|pixel/.test(signal.type)));
  const owner = raw.decisionMakerResearch?.name?.trim().split(/\s+/)[0] || null;
  return {
    business: raw.name,
    firstName: owner && /^\p{Lu}[\p{L}'-]+$/u.test(owner) ? owner : null,
    points: points.slice(0, 2),
    demand: demand ? DEMAND[demand.type](factsOf(demand)) : null,
  };
}
