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

/**
 * Proof that customers who want to buy cannot get through: the "doors" of
 * PROSPERA_SYSTEM_SPEC.md §4.3. Every email mode uses the same list, because
 * every one of them sells the same product. A falling rating or few reviews
 * still count in the score, but they do not show a lost inquiry by themselves.
 */
export const INQUIRY_LOSS_SIGNALS: PainSignalType[] = [
  'customer_reported_unreachable',
  'booking_path_broken', 'inquiry_form_broken', 'ads_to_weak_landing', 'form_capture_at_risk',
  'emergency_promise_closed_hours', 'closed_evenings_evening_demand', 'slow_response_badge',
  'no_online_booking_appointment_trade', 'phone_only_no_digital_capture',
  'no_booking_capability', 'no_website_or_dead', 'unanswered_negative_reviews',
];

/** Proof that the business spends money to win or serve customers, or has many of them. */
export const DEMAND_SIGNALS: MoneySignalType[] = [
  'google_ads_active', 'google_ads_pixel', 'meta_sustained_ads', 'meta_active_ads', 'meta_pixel', 'tiktok_pixel',
  'call_tracking', 'field_service_software', 'booking_saas', 'aggregator_listing', 'ecommerce_platform',
  'multi_branch', 'high_review_volume', 'review_velocity_positive',
];

export const LEAD_GEN_MODES: Record<LeadGenMode, ModeDefinition> = Object.freeze({
  website: {
    id: 'website',
    label: 'Website & Booking Funnel',
    discoverySource: 'apify_maps',
    moneyGate: {
      minMoneyScore: 30,
      anyOf: DEMAND_SIGNALS,
    },
    painGate: {
      minPainScore: 25,
      anyOf: INQUIRY_LOSS_SIGNALS,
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
      anyOf: DEMAND_SIGNALS,
    },
    painGate: {
      minPainScore: 30,
      anyOf: [...INQUIRY_LOSS_SIGNALS, 'unanswered_price_comments', 'dm_to_order_language'],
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
      anyOf: DEMAND_SIGNALS,
    },
    painGate: {
      minPainScore: 30,
      anyOf: INQUIRY_LOSS_SIGNALS,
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
