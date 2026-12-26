import type { HarvestedSignal, RawLeadData, ServiceId } from '../../src/types';
import { matchServices, serviceById, type Service } from '../../lib/leadEngine/services';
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
  /** The one service that this message is about. Without any clue it asks about calls. */
  service: ServiceId;
  offer: string;
  question: string;
  /** What the owner gets for a "yes". */
  sample: string;
  includes: string;
  /** One sentence about delivered work, for the services where there is some. */
  proof: string | null;
}

const TEXT_BACK = 'I can set up a small fix: when nobody can pick up, the caller gets a text right away and can ask a question or pick a time.';
const SITE_CHAT = 'I can add a small chat to your website that answers questions and offers a time, also when nobody is free to answer.';
const BOOK_ONLINE = 'I can set up online booking for you: people pick a free time by themselves, also when you are closed.';
const QUICK_ANSWER = 'I can also set it up so that everybody who writes to you gets an answer right away.';
const AFTER_HOURS = 'I can set up a small fix: people who call or write when you are closed get an answer right away, and you see it in the morning.';
/** What we would do about booking, and about a contact path that is broken. A site that has a chat needs no second one. */
const forBooking = (value: Facts) => (value.chat ? BOOK_ONLINE : SITE_CHAT);
const forContact = (value: Facts) => `${FREE_ADVICE} ${value.chat ? QUICK_ANSWER : SITE_CHAT}`;
const FREE_ADVICE = 'That is worth a repair, whatever you do with this email.';
const BOOKING_APP = 'I can build a small web app where people see your free times and book one by themselves, also when you are closed.';
/** Without a clue we ask about calls: almost every local business misses some. */
const CALLS = serviceById('assistant')!;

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
  return words.length <= 25 ? words.join(' ') : `${words.slice(0, 23).join(' ').replace(/[,;:.]+$/, '')}...`;
}

const NUMBER_WORDS = ['', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten'];

type Facts = Record<string, any>;

const closedWhen = (value: Facts) => [
  value.closesEarlyEveryDay && 'close before 6 pm on most days',
  value.closedWeekend && 'are closed on Saturday and Sunday',
].filter(Boolean).join(' and ');

type Point = Omit<TalkingPoint, 'type' | 'offer'> & {
  /** What we would do about this fact, when the general words of the service do not fit it well. */
  offers?: Partial<Record<ServiceId, string>>;
};

const REPAIR = 'I can repair it, and then check your website each month so that you hear about a fault before your customers do.';
const LANDING_PAGE = 'I can build one page for your ads that opens fast on a phone and has one clear way to write to you.';

/** "One of your Google reviews from March says: ...", or how many there are and what the newest one says. */
function reviewFact(value: Facts, now: Date, about: string, source = 'Google reviews'): { subject: string; fact: string } | null {
  const quote = shortQuote(value.topQuote);
  if (!quote) return null;
  const month = monthOf(value.publishedAt, now);
  const from = month ? ` from ${month}` : '';
  const count = Number(value.unreachableReviewCount ?? value.count) || 1;
  return {
    subject: month ? `the review from ${month}` : 'one of your reviews',
    fact: count > 1
      ? `${NUMBER_WORDS[count] || count} of your ${source} say that ${about}. One${from} says: "${quote}"`
      : `One of your ${source}${from} says: "${quote}"`,
  };
}

const POINTS: Record<string, (value: Facts, now: Date) => Point | null> = {
  customer_reported_unreachable: (value, now) => {
    const review = reviewFact(value, now, 'nobody got back to them');
    return review && { ...review, offers: { assistant: TEXT_BACK } };
  },
  booking_path_broken: (value) => ({
    subject: 'your booking link', fact: 'The booking link on your website does not work.',
    offers: { assistant: forContact(value), maintenance: REPAIR },
  }),
  inquiry_form_broken: (value) => ({
    subject: 'your contact page', fact: 'The contact page that your website links to does not open.',
    offers: { assistant: forContact(value), maintenance: REPAIR },
  }),
  form_capture_at_risk: (value) => ({
    subject: 'your contact form',
    fact: 'The contact form on your website sends nothing by itself. It opens the visitor\'s own email program, and not everyone has one.',
    offers: { assistant: forContact(value), maintenance: REPAIR },
  }),
  ads_to_weak_landing: (value) => value.problem
    ? { subject: 'the page behind your ads', fact: `Your website counts clicks from paid ads, but ${value.problem}.`, offers: { website: LANDING_PAGE } }
    : null,
  emergency_promise_closed_hours: (value) => closedWhen(value)
    ? { subject: 'your emergency service on Google', fact: `Your website offers emergency or 24-hour service, but Google shows that you ${closedWhen(value)}.`, offers: { assistant: AFTER_HOURS } }
    : null,
  closed_evenings_evening_demand: (value) => closedWhen(value)
    ? { subject: 'calls after you close', fact: `Google shows that you ${closedWhen(value)}. People who need help then may call someone else.`, offers: { assistant: AFTER_HOURS } }
    : null,
  no_online_booking_appointment_trade: (value) => ({
    subject: 'booking on your website',
    fact: 'Your website has no online booking, so every appointment has to go through the phone.',
    offers: { assistant: forBooking(value), web_app: BOOKING_APP },
  }),
  no_booking_capability: (value) => ({ subject: 'booking on your website', fact: 'Your website has no online booking.', offers: { assistant: forBooking(value), web_app: BOOKING_APP } }),
  booking_complaint: (value, now) => {
    const review = reviewFact(value, now, 'booking is hard');
    return review && { ...review, offers: { assistant: forBooking(value), web_app: BOOKING_APP } };
  },
  phone_only_no_digital_capture: () => ({
    subject: 'calls that nobody can pick up',
    fact: 'On your website the phone is the only way to reach you, so a call that nobody can pick up leaves nothing behind.',
    offers: { assistant: TEXT_BACK },
  }),
  no_website_or_dead: (value) => ({
    subject: 'the website on your Google profile',
    fact: value.gone ? 'The website on your Google profile does not open any more.' : 'Your Google profile does not show a website.',
    offers: { website: 'I can build you a simple website that shows what you do and lets people write to you, so those who find you on Google can reach you when nobody can pick up.' },
  }),
  unanswered_negative_reviews: (value) => Number(value.unansweredNegativeReviewCount) > 0
    ? {
        subject: 'your unanswered reviews',
        fact: `${NUMBER_WORDS[value.unansweredNegativeReviewCount] || value.unansweredNegativeReviewCount} critical reviews on your Google profile have no answer from you yet. When the days are that full, calls can slip through too.`,
        offers: { assistant: TEXT_BACK },
      }
    : null,

  // Chrome 154, October 2026: a warning comes before a public site without HTTPS.
  no_secure_connection: (value) => ({
    subject: 'the browser warning on your website',
    fact: value.invalid
      ? 'Browsers show a warning before your website opens, because its security certificate is not valid.'
      : 'Your website has no secure address (HTTPS), so browsers like Chrome warn people before they open it.',
    offers: { maintenance: 'I can set up the secure address, and then check your website each month so that the warning does not come back.' },
  }),
  website_complaint: (value, now) => {
    const review = reviewFact(value, now, 'the website is a problem');
    return review && { ...review, offers: { maintenance: REPAIR } };
  },
  inquiry_path_mobile_failure: () => ({ subject: 'your website on a phone', fact: 'Your website is not set up for phone screens, so people have to zoom in to read it.' }),
  // "Only the most recent in the series is safe to use and actively maintained": wordpress.org/download/releases, read in December 2026.
  website_not_maintained: (value) => value.wordpress
    ? { subject: 'the WordPress version of your website', fact: `Your website runs WordPress ${value.wordpress}, a version from ${value.year}. WordPress says that only the newest version is safe to use.` }
    : value.footerYear ? { subject: 'the year on your website', fact: `The bottom of your website still says ${value.footerYear}, so visitors may think that nobody looks after it.` } : null,

  manual_paperwork: (value) => {
    const name = value.label ? `"${value.label}"` : null;
    const fact = value.way === 'sent_back' ? 'Your website asks people to send their forms back to you, so I guess somebody types them in again.'
      : value.way === 'google_form' ? `Your website uses a Google Form${name ? ` (${name})` : ''}, so I guess somebody copies the answers by hand.`
        : `On your website the ${name || 'form for new customers'} is a file that people have to download and fill in.`;
    return {
      subject: 'the form on your website', fact,
      offers: {
        web_app: 'I can build a small web app for it: people fill in the form on their phone, and you see everything in one list.',
        assistant: 'I can set it up so that people fill in the form online, and the answers go into your list by themselves.',
      },
    };
  },
  office_mistakes: (value, now) => {
    const review = reviewFact(value, now, 'something got lost or mixed up');
    return review && { ...review, offers: { web_app: 'I can build a small web app that keeps bookings, payments and documents in one place, so that nothing gets lost.' } };
  },
  hiring_office_staff: (value) => value.job
    ? {
        subject: `the ${value.job} that you look for`, fact: `Your website says that you are looking for a ${value.job}.`,
        offers: { assistant: 'Part of that work can run by itself: I can set up an assistant that answers the usual questions and writes down the details.' },
      }
    : null,

  customers_ask_for_app: (value, now) => reviewFact(value, now, 'they would like an app'),
  regulars_without_app: () => ({ subject: 'an app for your regulars', fact: 'I found no app for your regular customers on your website, so I guess they call or write for every small thing.' }),
  app_faults: (value, now) => {
    const review = reviewFact(value, now, 'your app has faults', value.app ? 'app reviews' : undefined);
    return review && { ...review, subject: 'your app', offers: { maintenance: 'I can repair it, and then look after the app each month so that you hear about a fault before your customers do.' } };
  },
  app_hard_to_use: (value, now) => {
    const review = reviewFact(value, now, 'your app is hard to use', 'app reviews');
    return review && { ...review, subject: 'your app' };
  },
  app_low_rating: (value) => value.rating ? { subject: 'the rating of your app', fact: `Your app has ${Number(value.rating).toFixed(1)} stars from ${value.ratingCount} ratings in the App Store.` } : null,
  app_not_updated: (value, now) => {
    const month = monthOf(value.updatedAt, now);
    return month ? { subject: 'the last update of your app', fact: `The last update of your app in the App Store is from ${month}. Phones have changed since then.` } : null;
  },
  own_software: (value) => ({ subject: value.app ? 'your app' : 'your customer login', fact: value.app ? 'I saw that you have an app of your own.' : 'I saw that your customers have a login of their own on your website.' }),
};

/** Why it matters to this business. Paid ads bring people to the phone or to the website, and to nothing else that we sell. */
const DEMAND: Record<string, (value: Facts, service: Service | null) => string | null> = {
  // Google's own rule: "How leads work", support.google.com/localservices/answer/7195435, read in December 2026.
  local_services_ads: (_, service) => !service || service.id === 'assistant'
    ? 'You also advertise in Google\'s Local Services Ads, where Google can charge for a call that you miss during business hours if the caller waits more than 20 seconds.' : null,
  google_ads_active: (_, service) => paysFor(service, (who) => `You also run ads on Google, so you pay for some of the people who ${who}.`),
  google_ads_pixel: (_, service) => paysFor(service, (who) => `Your website also counts clicks from Google Ads, so you may pay for some of the people who ${who}.`),
  meta_pixel: (_, service) => paysFor(service, (who) => `Your website also counts clicks from Facebook ads, so you may pay for some of the people who ${who}.`),
  tiktok_pixel: (_, service) => paysFor(service, (who) => `Your website also counts clicks from TikTok ads, so you may pay for some of the people who ${who}.`),
  call_tracking: (_, service) => !service || service.id === 'assistant' ? 'You also use call tracking, so calls clearly matter to you.' : null,
  high_review_volume: (value, service) => `With ${value.reviewCount} Google reviews, I guess ${(service || CALLS).busy}.`,
};

function paysFor(service: Service | null, say: (who: string) => string): string | null {
  if (!service || service.id === 'assistant') return say('try to reach you');
  return service.id === 'website' || service.id === 'maintenance' ? say('open your website') : null;
}

const letters = (text: unknown) => String(text || '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');

/**
 * The facts of a signal. An older lead may know the age of a review only as
 * "9 months ago". That is good enough for its weight, but it names no month.
 */
function factsOf(signal: HarvestedSignal, raw?: RawLeadData): Facts {
  const facts: Facts = signal.value && typeof signal.value === 'object' ? signal.value as Facts : {};
  const quote = facts.publishedAt && letters(facts.topQuote);
  const review = quote && raw?.publicReviewSnippets?.find(({ text }) => letters(text).includes(quote));
  return review && /\bago$/i.test(review.publishedAt?.trim() || '') ? { ...facts, publishedAt: null } : facts;
}

export function buildBrief(raw: RawLeadData, signals: HarvestedSignal[], now = new Date()): MessageBrief {
  // One message is about one service. Its clues come best first, and the other services wait for another day.
  const match = matchServices(signals, raw)[0];
  const service = serviceById(match?.id);
  const points: TalkingPoint[] = [];
  const said = new Set<string>();
  for (const signal of match?.clues || []) {
    // A clue that only half belongs to this service may start the message, but not follow a better one.
    if (points.length && (service!.signals[signal.type as keyof Service['signals']] || 0) < 0.5) continue;
    // "No online booking" and "only a phone number" are one thing. A review and the opening hours both
    // show that nobody answers, but they are two different things to tell the owner.
    const cause = painCauseOf(signal.type);
    const topic = !cause || cause === 'unresponsive' ? signal.type : cause;
    const point = said.has(topic) ? null : POINTS[signal.type]?.(factsOf(signal, raw), now);
    if (!point) continue;
    said.add(topic);
    points.push({ type: signal.type, subject: point.subject, fact: point.fact, offer: point.offers?.[service!.id] || service!.offer });
  }
  // The ads are already in the first sentence there.
  const saidAds = points[0]?.type === 'ads_to_weak_landing';
  const demand = signals
    .filter((signal) => signal.kind === 'money' && !(saidAds && /google_ads|pixel/.test(signal.type)))
    .sort((a, b) => effectivePainWeight(b) - effectivePainWeight(a))
    .map((signal) => DEMAND[signal.type]?.(factsOf(signal), service)).find(Boolean) || null;
  // Without a first point this sentence starts the message, and there is nothing yet that "also" could mean.
  const opening = demand && !points.length ? demand.replace(' also ', ' ') : demand;
  const owner = raw.decisionMakerResearch?.name?.trim().split(/\s+/)[0] || null;
  const { id, offer, question, sample, includes, proof } = service || CALLS;
  return {
    business: raw.name,
    firstName: owner && /^\p{Lu}[\p{L}'-]+$/u.test(owner) ? owner : null,
    points: points.slice(0, 2),
    demand: opening, service: id, offer, question, includes, sample: `${sample} ${raw.name}?`, proof: proof || null,
  };
}
