import type { LeadGenMode, MoneySignalType, PainSignalType } from '../../src/types';

export const PRIMARY_PRODUCT = 'Missed-inquiry recovery: missed-call text-back, web chat booking, and after-hours response';

/** What a client pays per month, from PROSPERA_SYSTEM_SPEC.md. */
export const MONTHLY_FEE_USD = { from: 500, to: 900 };

/** There is one way to search and one product. Older records can still carry one of the other four modes. */
export const DEFAULT_MODE: LeadGenMode = 'reviews';

/**
 * Proof that customers who want to buy cannot get through: the "doors" of
 * PROSPERA_SYSTEM_SPEC.md §4.3. A falling rating or few reviews still count in
 * the score, but they do not show a lost inquiry by themselves.
 */
export const INQUIRY_LOSS_SIGNALS: PainSignalType[] = [
  'customer_reported_unreachable',
  'booking_path_broken', 'inquiry_form_broken', 'ads_to_weak_landing', 'form_capture_at_risk',
  'emergency_promise_closed_hours', 'closed_evenings_evening_demand',
  'no_online_booking_appointment_trade', 'phone_only_no_digital_capture',
  'no_booking_capability', 'no_website_or_dead', 'unanswered_negative_reviews',
];

/** Proof that the business spends money to win or serve customers, or has many of them. */
export const DEMAND_SIGNALS: MoneySignalType[] = [
  'google_ads_active', 'google_ads_pixel', 'meta_pixel', 'tiktok_pixel',
  'call_tracking', 'field_service_software', 'booking_saas', 'aggregator_listing', 'ecommerce_platform',
  'high_review_volume',
];
