import { LeadGenMode, MoneySignalType, PainSignalType, ProofAssetSpec } from '../../src/types';

/**
 * A lead-gen mode determines where leads are discovered, which money/pain gates
 * they must clear, what offer family we pitch, and which outreach channel we use.
 * Every threshold below is a deliberate product decision — see MODES.md. Do not
 * "improve" these values; each mode is measured separately as a hunting thesis.
 */
export interface ModeDefinition {
  id: LeadGenMode;
  label: string;
  discoverySource: 'apify_maps' | 'ad_library_first' | 'apify_instagram' | 'apify_facebook';
  /** Money gate: pass requires moneyScore ≥ minMoneyScore AND ≥1 signal from anyOf. */
  moneyGate: { minMoneyScore: number; anyOf: MoneySignalType[] };
  /** Pain gate: pass requires painScore ≥ minPainScore AND ≥1 signal from anyOf. */
  painGate: { minPainScore: number; anyOf: PainSignalType[] };
  monthlyFeeTarget: number;      // USD/month
  dealValueFloorMultiple: number; // legacy compatibility; product qualification no longer rejects on this floor
  primaryOfferFamily: string;
  outreachChannel: 'email' | 'whatsapp' | 'instagram_dm' | 'facebook_message';
  /** true = we generate the message and queue it for one-click MANUAL send. */
  manualSendOnly: boolean;
  defaultProofAsset: ProofAssetSpec['assetType'];
}

export const PRIMARY_PRODUCT = 'Missed-inquiry recovery: missed-call text-back, web chat booking, and after-hours response';

export const LEAD_GEN_MODES: Record<LeadGenMode, ModeDefinition> = Object.freeze({
  website: {
    id: 'website',
    label: 'Website & Booking Funnel',
    discoverySource: 'apify_maps',
    moneyGate: {
      minMoneyScore: 30,
      anyOf: ['google_ads_pixel', 'meta_pixel', 'booking_saas', 'ecommerce_platform', 'aggregator_listing', 'multi_branch', 'meta_active_ads', 'high_review_volume'],
    },
    painGate: {
      minPainScore: 25,
      anyOf: ['no_website_or_dead', 'no_booking_capability', 'ads_to_weak_landing', 'no_online_booking_appointment_trade', 'closed_evenings_evening_demand', 'phone_only_no_digital_capture', 'measured_capture_failure', 'unanswered_public_questions', 'form_action_broken', 'form_capture_at_risk', 'embedded_widget_broken', 'inquiry_form_mobile_broken', 'inquiry_form_broken', 'booking_path_broken'],
    },
    monthlyFeeTarget: 700,
    dealValueFloorMultiple: 0,
    primaryOfferFamily: PRIMARY_PRODUCT,
    outreachChannel: 'email',
    manualSendOnly: false,
    defaultProofAsset: 'annotated_site_audit',
  },
  ai_agent: {
    id: 'ai_agent',
    label: 'AI Enquiry-Capture Concierge',
    discoverySource: 'ad_library_first',
    moneyGate: {
      minMoneyScore: 40,
      anyOf: ['meta_sustained_ads', 'meta_active_ads', 'google_ads_pixel', 'meta_pixel', 'high_review_volume'],
    },
    painGate: {
      minPainScore: 30,
      anyOf: ['unanswered_price_comments', 'unanswered_negative_reviews', 'customer_reported_unreachable', 'unanswered_phone', 'no_booking_capability', 'dm_to_order_language', 'ads_to_weak_landing', 'no_online_booking_appointment_trade', 'closed_evenings_evening_demand', 'phone_only_no_digital_capture', 'measured_capture_failure', 'slow_response_badge', 'unanswered_public_questions', 'form_action_broken', 'form_capture_at_risk', 'embedded_widget_broken', 'inquiry_form_mobile_broken', 'inquiry_form_broken'],
    },
    monthlyFeeTarget: 700,
    dealValueFloorMultiple: 0,
    primaryOfferFamily: PRIMARY_PRODUCT,
    outreachChannel: 'whatsapp',
    manualSendOnly: false,
    defaultProofAsset: 'demo_agent_transcript',
  },
  instagram: {
    id: 'instagram',
    label: 'Instagram DM Concierge',
    discoverySource: 'apify_instagram',
    moneyGate: {
      minMoneyScore: 25,
      anyOf: ['boosted_social_posts', 'meta_active_ads', 'follower_scale', 'ecommerce_platform'],
    },
    painGate: {
      minPainScore: 30,
      anyOf: ['dm_to_order_language', 'unanswered_price_comments', 'wa_link_in_bio', 'no_booking_capability'],
    },
    monthlyFeeTarget: 700,
    dealValueFloorMultiple: 0,
    primaryOfferFamily: PRIMARY_PRODUCT,
    outreachChannel: 'instagram_dm',
    manualSendOnly: true,
    defaultProofAsset: 'demo_agent_transcript',
  },
  facebook: {
    id: 'facebook',
    label: 'Messenger Concierge',
    discoverySource: 'apify_facebook',
    moneyGate: {
      minMoneyScore: 30,
      anyOf: ['meta_active_ads', 'meta_sustained_ads', 'meta_pixel', 'boosted_social_posts'],
    },
    painGate: {
      minPainScore: 25,
      anyOf: ['missing_response_badge', 'slow_response_badge', 'unanswered_price_comments', 'no_booking_capability', 'dm_to_order_language'],
    },
    monthlyFeeTarget: 700,
    dealValueFloorMultiple: 0,
    primaryOfferFamily: PRIMARY_PRODUCT,
    outreachChannel: 'facebook_message',
    manualSendOnly: true,
    defaultProofAsset: 'demo_agent_transcript',
  },
  reviews: {
    id: 'reviews',
    label: 'Reputation Repair & Review Engine',
    discoverySource: 'apify_maps',
    moneyGate: {
      minMoneyScore: 25,
      anyOf: ['google_ads_pixel', 'meta_pixel', 'meta_active_ads', 'booking_saas', 'aggregator_listing', 'multi_branch', 'review_velocity_positive', 'high_review_volume'],
    },
    painGate: {
      minPainScore: 30,
      anyOf: ['recent_negative_trend', 'unanswered_negative_reviews', 'customer_reported_unreachable', 'unanswered_phone', 'rating_below_threshold', 'low_review_volume_vs_cohort', 'stalled_review_velocity', 'no_online_booking_appointment_trade', 'closed_evenings_evening_demand', 'phone_only_no_digital_capture', 'directional_review_pain', 'unanswered_public_questions', 'measured_capture_failure'],
    },
    monthlyFeeTarget: 700,
    dealValueFloorMultiple: 0,
    primaryOfferFamily: PRIMARY_PRODUCT,
    outreachChannel: 'email',
    manualSendOnly: false,
    defaultProofAsset: 'reputation_scorecard',
  },
});

export const DEFAULT_MODE: LeadGenMode = 'reviews';

/** Returns the definition for a mode, throwing on an unknown value. */
export function getModeDefinition(mode: LeadGenMode): ModeDefinition {
  const definition = LEAD_GEN_MODES[mode];
  if (!definition) {
    throw new Error(`Unknown lead-gen mode: ${String(mode)}`);
  }
  return definition;
}
