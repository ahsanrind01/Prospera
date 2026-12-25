import type { PainCause } from '../../src/types';

interface SignalInfo {
  kind: 'money' | 'pain' | 'change' | 'engagement';
  /** The words that the screens show. */
  label: string;
  /** Problems with the same cause count once in the score, not twice. */
  cause?: PainCause;
}

/** Every signal that the app can find. The types, the scores, the reports and the screens all read this list. */
export const SIGNALS = {
  // Money: the business pays to win or serve customers, or has many of them.
  local_services_ads: { kind: 'money', label: 'Pays Google for each lead' },
  google_ads_active: { kind: 'money', label: 'Runs Google ads now' },
  google_ads_pixel: { kind: 'money', label: 'Has Google Ads tracking' },
  meta_pixel: { kind: 'money', label: 'Has Facebook ad tracking' },
  tiktok_pixel: { kind: 'money', label: 'Has TikTok ad tracking' },
  call_tracking: { kind: 'money', label: 'Pays for call tracking' },
  field_service_software: { kind: 'money', label: 'Pays for job software' },
  booking_saas: { kind: 'money', label: 'Pays for booking software' },
  aggregator_listing: { kind: 'money', label: 'Buys leads from a marketplace' },
  ecommerce_platform: { kind: 'money', label: 'Sells online' },
  hiring_signal: { kind: 'money', label: 'Is hiring' },
  high_review_volume: { kind: 'money', label: 'Has many customers' },
  own_software: { kind: 'money', label: 'Has its own app or customer login' },

  // Pain: something that one of our services solves. First: customers who want to buy do not get through.
  customer_reported_unreachable: { kind: 'pain', label: 'Customers say nobody answers', cause: 'unresponsive' },
  emergency_promise_closed_hours: { kind: 'pain', label: 'Promises 24/7 help but closes', cause: 'unresponsive' },
  closed_evenings_evening_demand: { kind: 'pain', label: 'Closed when customers call', cause: 'unresponsive' },
  unanswered_negative_reviews: { kind: 'pain', label: 'Bad reviews left unanswered', cause: 'unresponsive' },
  booking_path_broken: { kind: 'pain', label: 'Booking link does not work', cause: 'broken_path' },
  inquiry_form_broken: { kind: 'pain', label: 'Contact page does not work', cause: 'broken_path' },
  form_capture_at_risk: { kind: 'pain', label: 'Contact form may lose messages', cause: 'broken_path' },
  inquiry_path_mobile_failure: { kind: 'pain', label: 'Site is hard to use on a phone', cause: 'broken_path' },
  ads_to_weak_landing: { kind: 'pain', label: 'Pays for ads but loses visitors', cause: 'ad_leak' },
  no_online_booking_appointment_trade: { kind: 'pain', label: 'Works by appointment, no online booking', cause: 'no_digital_capture' },
  phone_only_no_digital_capture: { kind: 'pain', label: 'Phone is the only way in', cause: 'no_digital_capture' },
  no_booking_capability: { kind: 'pain', label: 'No online booking', cause: 'no_digital_capture' },
  no_website_or_dead: { kind: 'pain', label: 'No working website', cause: 'no_digital_capture' },
  booking_complaint: { kind: 'pain', label: 'Customers say booking is hard', cause: 'no_digital_capture' },
  // The website itself.
  no_secure_connection: { kind: 'pain', label: 'Website is not secure', cause: 'weak_website' },
  website_complaint: { kind: 'pain', label: 'Customers complain about the website', cause: 'weak_website' },
  website_not_maintained: { kind: 'pain', label: 'Nobody looks after the website', cause: 'neglected' },
  // Work that is done by hand.
  manual_paperwork: { kind: 'pain', label: 'Works with paper forms or Google Forms', cause: 'manual_work' },
  office_mistakes: { kind: 'pain', label: 'Customers say the office makes mistakes', cause: 'manual_work' },
  hiring_office_staff: { kind: 'pain', label: 'Looks for office staff', cause: 'manual_work' },
  // Apps.
  customers_ask_for_app: { kind: 'pain', label: 'Customers ask for an app', cause: 'wants_app' },
  regulars_without_app: { kind: 'pain', label: 'Many regular customers, no app', cause: 'wants_app' },
  app_faults: { kind: 'pain', label: 'Users say the app has faults', cause: 'app_trouble' },
  app_low_rating: { kind: 'pain', label: 'Their app has a low rating', cause: 'app_trouble' },
  app_hard_to_use: { kind: 'pain', label: 'Users say the app is hard to use', cause: 'app_trouble' },
  app_not_updated: { kind: 'pain', label: 'Their app is not updated any more', cause: 'neglected' },
  // Something is wrong, but not what we could do about it.
  directional_review_pain: { kind: 'pain', label: 'Some complaints in reviews', cause: 'reputation_decline' },
  rating_below_threshold: { kind: 'pain', label: 'Low star rating', cause: 'reputation_decline' },

  // Interest: the business opened its page or used the demo that was built for it.
  demo_viewed: { kind: 'engagement', label: 'Opened your page' },
  demo_engaged: { kind: 'engagement', label: 'Used your demo' },
  demo_booking_intent: { kind: 'engagement', label: 'Tried to book in your demo' },

  // Change: something new since the last check.
  rating_declined: { kind: 'change', label: 'Rating went down' },
  review_volume_increased: { kind: 'change', label: 'More reviews' },
  new_negative_review: { kind: 'change', label: 'New bad review' },
  new_review_complaint_theme: { kind: 'change', label: 'New kind of complaint' },
  review_complaint_theme_increased: { kind: 'change', label: 'More of the same complaint' },
  ads_appeared: { kind: 'change', label: 'Started to advertise' },
  website_recently_disappeared: { kind: 'change', label: 'Website disappeared' },
  website_recently_launched: { kind: 'change', label: 'New website' },
  booking_system_removed: { kind: 'change', label: 'Online booking removed' },
  booking_path_became_broken: { kind: 'change', label: 'Booking link stopped working' },
  inquiry_form_became_broken: { kind: 'change', label: 'Contact page stopped working' },
  business_status_changed: { kind: 'change', label: 'Opened or closed' },
  new_hiring_signal: { kind: 'change', label: 'Started to hire' },
} as const satisfies Record<string, SignalInfo>;

type SignalOfKind<K extends SignalInfo['kind']> = {
  [T in keyof typeof SIGNALS]: (typeof SIGNALS)[T]['kind'] extends K ? T : never;
}[keyof typeof SIGNALS];

export type MoneySignalType = SignalOfKind<'money'>;
export type PainSignalType = SignalOfKind<'pain'>;
export type ChangeSignalType = SignalOfKind<'change'>;
export type EngagementSignalType = SignalOfKind<'engagement'>;

/** Signals that the app no longer finds. Leads saved before still carry them. */
const OLD_SIGNALS: Record<string, SignalInfo> = {
  review_velocity_positive: { kind: 'money', label: 'Gets new reviews often' },
  hours_changed: { kind: 'change', label: 'New opening hours' },
  meta_sustained_ads: { kind: 'money', label: 'Runs Facebook ads for a long time' },
  meta_active_ads: { kind: 'money', label: 'Runs Facebook ads now' },
  multi_branch: { kind: 'money', label: 'Has more than one branch' },
  boosted_social_posts: { kind: 'money', label: 'Pays to boost social posts' },
  follower_scale: { kind: 'money', label: 'Has many followers' },
  slow_response_badge: { kind: 'pain', label: 'Slow to reply on Facebook', cause: 'unresponsive' },
  missing_response_badge: { kind: 'pain', label: 'No reply time shown on Facebook', cause: 'unresponsive' },
  unanswered_price_comments: { kind: 'pain', label: 'Price questions left unanswered', cause: 'unresponsive' },
  wa_link_in_bio: { kind: 'pain', label: 'Takes orders over WhatsApp', cause: 'no_digital_capture' },
  dm_to_order_language: { kind: 'pain', label: 'Takes orders in messages', cause: 'no_digital_capture' },
  review_count_rose: { kind: 'change', label: 'More reviews' },
  meta_ad_campaign_started: { kind: 'change', label: 'Started Facebook ads' },
  meta_ad_campaign_stopped: { kind: 'change', label: 'Stopped Facebook ads' },
  ad_activity_increased: { kind: 'change', label: 'Advertises more' },
  website_became_unreachable: { kind: 'change', label: 'Website stopped working' },
  website_redesigned: { kind: 'change', label: 'Website redesigned' },
  website_quality_declined: { kind: 'change', label: 'Website got worse' },
  booking_path_recovered: { kind: 'change', label: 'Booking link works again' },
  inquiry_form_recovered: { kind: 'change', label: 'Contact page works again' },
  inquiry_path_mobile_degraded: { kind: 'change', label: 'Site got harder to use on a phone' },
  address_changed: { kind: 'change', label: 'Moved' },
  new_reviews_observed: { kind: 'change', label: 'New reviews' },
  website_recently_reappeared: { kind: 'change', label: 'Website is back' },
  website_quality_changed: { kind: 'change', label: 'Website changed' },
  temporal_change_detected: { kind: 'change', label: 'Something changed' },
  recent_negative_trend: { kind: 'pain', label: 'Reviews are getting worse', cause: 'reputation_decline' },
  stalled_review_velocity: { kind: 'pain', label: 'Few new reviews', cause: 'reputation_decline' },
  low_review_volume_vs_cohort: { kind: 'pain', label: 'Fewer reviews than its rivals' },
};

const known: Record<string, SignalInfo | undefined> = { ...OLD_SIGNALS, ...SIGNALS };

/** Plain words for a signal, or null when the signal is not in the list. */
export const signalLabel = (type: string): string | null => known[type]?.label || null;

export const painCauseOf = (type: string): PainCause | undefined => known[type]?.cause;

/** A low rating shows that something is wrong, but no service of ours repairs it. The lead shows it, and it gives no points. */
export const canSolve = (type: string): boolean => painCauseOf(type) !== 'reputation_decline';
