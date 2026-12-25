import type { HarvestedSignal, LeadRecord, RawLeadData, ServiceId } from '../../src/types';
import { effectivePainWeight } from '../signals/signalClusters';
import type { MoneySignalType, PainSignalType } from '../signals/signalList';

/**
 * Everything that swarmforge.agency sells, and the clues that point to each
 * service. Names, prices and scope are the ones on the website, read on
 * 25 December 2026: change them here when they change there.
 *
 * This list is the only place that knows a service. The decision, the score,
 * the email, the phone script, the page behind the link, the filters and the
 * reports all read it. No network and no AI, so the screens can use it too.
 */
export interface Service {
  id: ServiceId;
  /** As on the website. */
  name: string;
  /** Two or three words for a label. */
  short: string;
  fromUsd: number;
  /** A monthly price. The others are paid once. */
  monthly?: boolean;
  /** What the customer gets for that price. */
  includes: string;
  /**
   * How well this service solves each problem: 1 means exactly this. A clue
   * can point to more than one service.
   */
  signals: Partial<Record<PainSignalType | MoneySignalType, number>>;
  /** What we say that we would do. It starts with "I can". */
  offer: string;
  /** What we ask when no clue shows a problem. */
  question: string;
  /** The small thing that the owner gets for a "yes", before anybody pays. The name of the business follows. */
  sample: string;
  /** Ends the sentence "With 200 Google reviews, I guess ..." */
  busy: string;
  /** What to find out in a call: "You want to learn ..." */
  learn: string;
  /** Work that is already delivered, as the website tells it. */
  proof?: string;
}

const ACADEMY = 'For Forex Official Academy I built a web and mobile app that runs its students, courses and daily work. Before that, the team did it by hand.';

export const SERVICES: readonly Service[] = [
  {
    id: 'assistant', name: 'AI assistant or workflow automation', short: 'AI assistant', fromUsd: 550,
    includes: 'One assistant or one automatic job. After a missed phone call the caller gets a text, or a chat on the website answers questions, also when the business is closed.',
    signals: {
      customer_reported_unreachable: 1, emergency_promise_closed_hours: 1, closed_evenings_evening_demand: 1, phone_only_no_digital_capture: 1,
      no_online_booking_appointment_trade: 1, no_booking_capability: 0.9, booking_complaint: 0.8, hiring_office_staff: 0.8, unanswered_negative_reviews: 0.7,
      booking_path_broken: 0.5, inquiry_form_broken: 0.5, form_capture_at_risk: 0.5, manual_paperwork: 0.5, office_mistakes: 0.4, no_website_or_dead: 0.4,
    },
    offer: 'I can set up a text that goes out to the caller right away.',
    question: 'What happens to a call when nobody can pick up?',
    sample: 'Should I send you a short example for',
    busy: 'the phone rings a lot',
    learn: 'how they deal with missed calls and repeated questions today',
  },
  {
    id: 'website', name: 'Business website or landing page', short: 'Website', fromUsd: 200,
    includes: 'Up to five pages or sections, made for phones, with a contact form.',
    signals: {
      no_website_or_dead: 1, no_secure_connection: 1, website_complaint: 1, ads_to_weak_landing: 1, inquiry_path_mobile_failure: 1,
      website_not_maintained: 0.8, form_capture_at_risk: 0.7, booking_path_broken: 0.5, inquiry_form_broken: 0.5,
    },
    offer: 'I can build you a simple new website that opens safely on every phone, shows what you do and lets people write to you at any time.',
    sample: 'Should I send you a first sketch for',
    question: 'Are you happy with what people see when they look you up online?',
    busy: 'a lot of people look you up online',
    learn: 'what their website should do for them',
  },
  {
    id: 'web_app', name: 'Custom web app (first version)', short: 'Web app', fromUsd: 1200,
    includes: 'A first version for one job in the office: a login, two kinds of users and a page to manage everything.',
    signals: {
      manual_paperwork: 1, office_mistakes: 1, booking_complaint: 0.9, hiring_office_staff: 0.7,
      no_online_booking_appointment_trade: 0.7, no_booking_capability: 0.6, customers_ask_for_app: 0.5,
    },
    offer: 'I can build a small web app that keeps one job of your office in one place, so that nothing gets lost or typed in twice.',
    sample: 'Should I send you a picture of how that could look for',
    question: 'Is there a job in your office that still runs on paper, in messages or in a spreadsheet?',
    busy: 'your office has a lot to keep track of',
    learn: 'which job in the office takes the most time and where mistakes happen',
    proof: ACADEMY,
  },
  {
    id: 'mobile_app', name: 'Mobile app (first version)', short: 'Mobile app', fromUsd: 1500,
    includes: 'A first version for iPhone and Android with one main job.',
    signals: { customers_ask_for_app: 1, regulars_without_app: 1 },
    offer: 'I can build a first app for your regular customers, where they see their times and get your news without a call.',
    sample: 'Should I send you a picture of how that could look for',
    question: 'Would your regular customers use an app to see their times and your news?',
    busy: 'a lot of people come back to you every week',
    learn: 'what regular customers would do in an app every week',
    proof: ACADEMY,
  },
  {
    id: 'maintenance', name: 'Maintenance and support', short: 'Maintenance', fromUsd: 100, monthly: true,
    includes: 'Up to eight hours each month for repairs, updates and small changes.',
    signals: {
      website_not_maintained: 1, app_not_updated: 1, booking_path_broken: 1, inquiry_form_broken: 1, form_capture_at_risk: 1,
      no_secure_connection: 0.8, website_complaint: 0.8, app_faults: 0.7, ads_to_weak_landing: 0.6, app_low_rating: 0.4,
    },
    offer: 'I can bring it up to date and then look after it each month: updates, small changes and a check that everything still works.',
    sample: 'Should I send you a short list of what I would repair first for',
    question: 'Who looks after your website when something on it breaks?',
    busy: 'a lot of people notice when something does not work',
    learn: 'who repairs the website or the app today, and how long that takes',
  },
  {
    id: 'testing', name: 'Software testing', short: 'Testing', fromUsd: 150,
    includes: 'Somebody tries every step by hand and writes a list of the faults. Repairs are not part of it.',
    signals: { app_faults: 1, app_low_rating: 1, app_not_updated: 0.5, booking_path_broken: 0.3, inquiry_form_broken: 0.3 },
    offer: 'I can try every step on real devices and send you a clear list of what goes wrong, so that it can be repaired.',
    sample: 'Should I send you the first faults that I find for',
    question: 'When did somebody last try every step on your website or in your app, the way a customer does?',
    busy: 'a lot of people notice when something does not work',
    learn: 'who tests it today, and who would repair the faults',
  },
  {
    id: 'ui_ux', name: 'UI/UX design', short: 'UI/UX design', fromUsd: 180,
    includes: 'Up to five screens that can be clicked through before anything is built.',
    signals: { app_hard_to_use: 1, inquiry_path_mobile_failure: 0.6, app_low_rating: 0.6, website_complaint: 0.4 },
    offer: 'I can draw the main screens again so that they are easy to follow, and you can click through them before anything is built.',
    sample: 'Should I send you one new screen as an example for',
    question: 'Do people ever ask you how something on your website or in your app works?',
    busy: 'you hear the same questions a lot',
    learn: 'where people get stuck',
  },
  {
    id: 'ai_feature', name: 'AI integration into an existing app', short: 'AI feature', fromUsd: 450,
    includes: 'One useful AI feature in software that the business already has.',
    signals: { own_software: 1 },
    offer: 'I can add one useful AI feature to it, for example a search that understands normal questions.',
    sample: 'Should I send you one idea for',
    question: 'Which question do people ask again and again, although the answer is on your website or in your app?',
    busy: 'you answer the same questions a lot',
    learn: 'which question or task comes back every day',
  },
  {
    // Nothing that is public shows that somebody has an idea. Only the user can choose this one.
    id: 'ai_app', name: 'AI app development (first version)', short: 'AI app', fromUsd: 1800,
    includes: 'A first version of a new product where AI does the main job.',
    signals: {},
    offer: 'I can build a first version of a new product in which AI does the main job, so that you can try the idea with real people.',
    sample: 'Should I send you one idea for',
    question: 'Do you have an idea for a product of your own that could do part of this work by itself?',
    busy: 'you know very well what your customers need',
    learn: 'whether they have an idea of their own, and who would pay for it',
  },
];

export const serviceById = (id: string | null | undefined): Service | null => SERVICES.find((service) => service.id === id) || null;

export const priceOf = (service: Service): string => `from $${service.fromUsd.toLocaleString('en-US')}${service.monthly ? ' a month' : ''}`;

export interface ServiceMatch {
  id: ServiceId;
  /** 0 to 100: the best clue counts in full, every other clue a third. */
  score: number;
  /** 'clear': one clue is strong enough by itself. 'clue': worth a question. 'none': only the user chose it. */
  strength: 'clear' | 'clue' | 'none';
  /** The clues that point to this service, the best one first. */
  clues: HarvestedSignal[];
}

/** A clue below this is too thin to name a service. */
const MIN_CLUE = 14;
const CLEAR_CLUE = 30;
const OTHER_CLUES = 0.35;

const fit = (service: Service, signal: HarvestedSignal) => effectivePainWeight(signal) * (service.signals[signal.type as PainSignalType] || 0);

/**
 * Which services fit this business, the best one first. All clues count, and
 * the strongest decides: three weak hints do not beat one real problem. The
 * service that the user chose always comes first.
 */
export function matchServices(signals: HarvestedSignal[], raw?: Pick<RawLeadData, 'pickedService'>): ServiceMatch[] {
  // It already pays for software that runs its jobs, so a web app of its own is less likely.
  const hasJobSoftware = signals.some((signal) => signal.type === 'field_service_software');
  const matches = SERVICES.map((service): ServiceMatch => {
    const clues = signals.filter((signal) => fit(service, signal) > 0).sort((a, b) => fit(service, b) - fit(service, a));
    const less = service.id === 'web_app' && hasJobSoftware ? 0.6 : 1;
    const [best = 0, ...others] = clues.map((signal) => fit(service, signal) * less);
    return {
      id: service.id, clues,
      score: Math.min(100, Math.round(best + OTHER_CLUES * others.reduce((sum, points) => sum + points, 0))),
      strength: best >= CLEAR_CLUE ? 'clear' : best >= MIN_CLUE ? 'clue' : 'none',
    };
  });
  const picked = (match: ServiceMatch) => Number(match.id === raw?.pickedService);
  return matches.filter((match) => match.strength !== 'none' || picked(match)).sort((a, b) => picked(b) - picked(a) || b.score - a.score);
}

type LeadFacts = Pick<LeadRecord, 'raw' | 'signalHarvest' | 'decisionSummary'>;

export const servicesOf = (lead: LeadFacts): ServiceMatch[] => matchServices(lead.signalHarvest?.signals || [], lead.raw);

/**
 * The one service that this lead stands for. What the user chose wins, then
 * what the email was written about. Older leads get it from their signals.
 */
export function serviceOf(lead: LeadFacts): ServiceId | null {
  const decided = lead.decisionSummary?.service;
  return lead.raw.pickedService || (decided !== undefined ? decided : servicesOf(lead)[0]?.id ?? null);
}
