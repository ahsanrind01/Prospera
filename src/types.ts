export type LeadStatus =
  | 'found'
  | 'enriching'
  | 'enriched'
  | 'intelligence_gathered'
  | 'scoring'
  | 'scored'
  | 'arbitrating'
  | 'arbitrated'
  | 'drafting'
  | 'drafted'
  | 'awaiting_approval'
  | 'qualified_no_contact'
  | 'verification_required'
  | 'approved'
  | 'sent'
  | 'contacted'
  | 'replied'
  | 'interested'
  | 'not_interested'
  | 'meeting_booked'
  | 'proposal_sent'
  | 'won'
  | 'lost'
  | 'nurture'
  | 'rejected'
  | 'failed';

export type SalesOutcomeStatus =
  | 'contacted'
  | 'replied'
  | 'interested'
  | 'not_interested'
  | 'meeting_booked'
  | 'proposal_sent'
  | 'won'
  | 'lost'
  | 'nurture';

export type LostReason =
  | 'price'
  | 'no_need'
  | 'already_has_developer'
  | 'already_has_website'
  | 'no_budget'
  | 'unreachable'
  | 'wrong_contact'
  | 'timing'
  | 'not_interested'
  | 'other';

export interface SalesOutcome {
  status: SalesOutcomeStatus;
  lostReason?: LostReason | string | null;
  notes?: string | null;
  contactedAt?: string | null;
  repliedAt?: string | null;
  meetingAt?: string | null;
  proposalAt?: string | null;
  closedAt?: string | null;
  /** Realized contract value entered by an authorized operator; never inferred. */
  revenueAmount?: number | null;
  revenueCurrency?: string | null;
  revenueType?: 'one_time' | 'recurring' | 'unknown' | null;
  updatedAt: string;
}

export type AgentRole = 'finder' | 'enrichment' | 'buyer_intelligence' | 'scoring' | 'arbiter' | 'drafting' | 'human_gate';

export type AgentTelemetryOutcome = 'success' | 'failure';
export type AgentFailureType = 'malformed_output' | 'timeout' | 'rate_limit' | 'provider_error' | 'validation' | 'unknown';

export interface AgentTelemetryRecord {
  id: string;
  executionId: string;
  agent: string;
  runId?: string | null;
  leadId?: string | null;
  attempt: number;
  maxAttempts: number;
  outcome: AgentTelemetryOutcome;
  failureType?: AgentFailureType | null;
  durationMs: number;
  costUsd?: number | null;
  inputTokens?: number | null;
  outputTokens?: number | null;
  provider?: string | null;
  model?: string | null;
  startedAt: string;
  completedAt: string;
  errorMessage?: string | null;
}

export interface CostLedgerEntry {
  id: string;
  runId?: string | null;
  leadId?: string | null;
  stage: string;
  provider: string;
  amountUsd: number;
  units?: number | null;
  metadata?: Record<string, unknown>;
  createdAt: string;
}

export interface HumanReviewRecord {
  id: string;
  leadId: string;
  runId: string;
  reviewerId: string;
  startedAt: string;
  completedAt?: string | null;
  durationMs?: number | null;
  action?: 'approved' | 'rejected' | 'score_overridden' | 'draft_edited' | 'closed' | null;
  reason?: string | null;
  beforeState?: Record<string, unknown> | null;
  afterState?: Record<string, unknown> | null;
}

export type WebsiteQuality = 'none' | 'poor' | 'decent' | 'good' | 'excellent';

export type OutreachChannel = 'whatsapp' | 'email';

export type OutreachConsentStatus = 'unknown' | 'opted_in' | 'opted_out';

export type ContactVerificationStatus = 'missing' | 'present_unverified' | 'syntactically_valid' | 'operator_verified';

export interface ContactVerification {
  phone: ContactVerificationStatus;
  email: ContactVerificationStatus;
  whatsapp: ContactVerificationStatus;
  hasUsablePath: boolean;
  hasActuallyVerifiedPath: boolean;
  reason: string;
}

export interface OutreachContactControl {
  contactKey: string;
  channel: OutreachChannel;
  consentStatus: OutreachConsentStatus;
  consentSource?: string | null;
  consentCapturedAt?: string | null;
  suppressed: boolean;
  suppressionReason?: string | null;
  updatedAt: string;
}

export type EntityType =
  | 'commercial_business'
  | 'private_education'
  | 'government_entity'
  | 'public_institution'
  | 'nonprofit'
  | 'directory'
  | 'unknown';

export type CommercialEligibility = 'eligible' | 'excluded' | 'needs_review';

export interface EligibilityAssessment {
  entityType: EntityType;
  commercialEligibility: CommercialEligibility;
  confidence: number;
  reasons: string[];
  evidence: string[];
}

export type WebsiteExistenceStatus =
  | 'exists'
  | 'inaccessible'
  | 'none'
  | 'suspicious_domain'
  | 'free_subdomain'
  | 'legacy_hosting'
  | 'js_rendered_uncertain';

export interface EnrichmentEvidence {
  claim: string;
  claimType?: 'observed_fact' | 'inference' | 'hypothesis';
  category: 'technical' | 'mobile' | 'conversion' | 'trust' | 'local_seo' | 'commercial';
  evidence: string;
  source: string;
  sourceUrl?: string | null;
  observedAt?: string;
  detector?: string;
  confidence: 'low' | 'medium' | 'high';
}

export type LeadTruthDomain = 'identity' | 'business' | 'website' | 'social' | 'technology' | 'commercial' | 'eligibility' | 'contact';
export type LeadTruthPolarity = 'observed' | 'not_observed' | 'contradicted' | 'unknown';
export type LeadTruthSourceKind = 'directory' | 'website' | 'social' | 'search' | 'operator' | 'outcome';
export type LeadTruthContentTrust = 'trusted_metadata' | 'untrusted_page_content' | 'operator_verified';
export type LeadTruthStatus = 'active' | 'superseded' | 'retracted';

export interface LeadSourceObservation {
  sourceKind: 'google_maps' | 'website' | 'instagram' | 'facebook' | 'search' | 'directory' | 'operator';
  provider?: 'apify' | 'instaloader_local' | 'browser' | 'search_provider' | 'operator' | null;
  actorId?: string | null;
  runId?: string | null;
  datasetId?: string | null;
  datasetItemId?: string | null;
  sourceUrl?: string | null;
  observedAt: string;
}

export interface IdentityReconciliation {
  status: 'matched' | 'likely_match' | 'needs_review' | 'distinct';
  confidence: number;
  supportingSignals: string[];
  conflicts: string[];
  comparedSources: string[];
  reconciledAt: string;
}

/** Canonical, source-bound observation shared by all downstream agents. */
export interface LeadTruthClaim {
  id: string;
  leadId: string;
  domain: LeadTruthDomain;
  predicate: string;
  value: unknown;
  valueType: 'string' | 'number' | 'boolean' | 'enum' | 'url' | 'date' | 'array';
  polarity: LeadTruthPolarity;
  source: {
    kind: LeadTruthSourceKind;
    url?: string | null;
    locator?: string | null;
    observedAt: string;
    retrievedAt: string;
  };
  observation: string;
  confidence: {
    level: 'low' | 'medium' | 'high';
    score?: number | null;
  };
  detector?: string | null;
  contentTrust: LeadTruthContentTrust;
  expiresAt?: string | null;
  status: LeadTruthStatus;
}

export interface EnrichmentFeatureDetections {
  hasPhoneCta?: boolean;
  hasWhatsAppCta?: boolean;
  hasContactForm?: boolean;
  hasQuoteRequest?: boolean;
  hasBookingOrSchedule?: boolean;
  hasOnlineOrderingOrShop?: boolean;
  hasPricingOrMenu?: boolean;
  hasTestimonialsOrReviews?: boolean;
  hasTeamInfo?: boolean;
  hasCertificationsOrBadges?: boolean;
  hasOpeningHours?: boolean;
  hasLocationAddress?: boolean;
  hasMetaDescription?: boolean;
  hasH1?: boolean;
  hasSchemaOrg?: boolean;
  isFreeBuilder?: boolean;
  isHttpOnly?: boolean;
  isMobileResponsive?: boolean;
}

export interface RawLeadData {
  placeId: string;
  name: string;
  address: string;
  phone: string;
  website: string | null;
  /** Estimated popularity from directory ranking metadata (0-100 scale), NOT a verified Google review count */
  estimatedPopularity?: number | null;
  /** Estimated directory confidence score (0-1 scale) */
  estimatedConfidence?: number | null;
  lat?: number;
  lon?: number;
  /** @deprecated Use estimatedPopularity instead of fabricated ratings */
  rating?: number;
  /** @deprecated Use estimatedConfidence instead of fabricated review counts */
  userRatingsTotal?: number;
  types?: string[];
  city?: string;
  category?: string;
  isSynthetic?: boolean;
  isEstimatedFromHeuristic?: boolean;
  possibleDuplicateUnresolved?: boolean;
  categoryUnverified?: boolean;
  verificationStatus?: 'directory_verified' | 'web_unverified' | 'social_unverified' | 'needs_review';
  verificationReasons?: string[];
  entityType?: EntityType;
  commercialEligibility?: CommercialEligibility;
  eligibilityConfidence?: number;
  eligibilityReasons?: string[];
  eligibilityEvidence?: string[];
  socialDiscovery?: {
    instagramHandle?: string | null;
    instagramFollowerEstimate?: 'low' | 'medium' | 'high';
    hasLinktree?: boolean;
    discoverySource: 'geoapify' | 'social_first' | 'web_search';
    identityStatus?: 'matched' | 'uncertain' | 'mismatched' | 'not_verified';
    identityConfidence?: number;
    identityEvidence?: string[];
  };
  openingHours?: { day: string; hours: string }[];
  businessStatus?: 'OPERATIONAL' | 'CLOSED_TEMPORARILY' | 'CLOSED_PERMANENTLY';
  priceLevel?: string;
  popularTimesAvailable?: boolean;
  googleMapsUrl?: string;
  thumbnailUrl?: string;
  discoverySource?: 'apify_google_maps' | 'geoapify_fallback' | 'geoapify' | 'social_first' | 'web_search' | 'google_maps' | 'directory' | string;
  discoverySources?: Array<'apify_google_maps' | 'geoapify_fallback' | 'geoapify' | 'social_first' | 'web_search' | 'google_maps' | 'directory' | string>;
  discoveryQuery?: string;
  discoveryEvidence?: string[];
  /** Optional page evidence captured during web discovery and reusable by enrichment. */
  discoveryWebsiteEvidence?: {
    provider: 'firecrawl' | 'tavily';
    sourceUrl: string;
    content: string;
    observedAt: string;
  };
  geographyStatus?: 'verified' | 'unverified' | 'outside_requested_area';
  sourceOverlapCount?: number;
  socialLinks?: Array<{
    platform: 'facebook' | 'instagram' | 'tiktok' | 'youtube' | 'x' | 'linkedin';
    url: string;
    source: 'directory' | 'website' | 'search';
  }>;
  businessFreshness?: {
    status: 'recently_opened' | 'established' | 'unknown';
    score: number | null;
    evidence: string[];
    observedAt: string;
    source: 'apify_google_maps' | 'inferred_review_history' | 'unknown';
  };
  sourceObservations?: LeadSourceObservation[];
  identityReconciliation?: IdentityReconciliation;
  prequalificationScore?: number;
  prequalificationReasons?: string[];
  prequalificationStatus?: 'accepted' | 'rejected';
  categoryMatchStatus?: 'matched' | 'unverified' | 'mismatched';
  salesValueScore?: number;
  salesValueRank?: number;
  socialProfile?: {
    platform: 'instagram' | 'facebook';
    handle?: string;
    followerCount?: number;
    bio?: string;
    isVerified?: boolean;
    lastPostDate?: string;
    linkedWebsiteOrContact?: string;
    dataSource: 'apify' | 'instaloader_local' | 'web_search_estimate';
    identityStatus?: 'matched' | 'uncertain' | 'mismatched';
    identityConfidence?: number;
    identityEvidence?: string[];
    scrapedAt?: string;
  };
  contactVerification?: ContactVerification;
  publicReviewSnippets?: PublicReviewSnippet[];
}

export interface EnrichmentOutput {
  // Existing fields for 100% backward compatibility
  hasWebsite: boolean;
  websiteQuality: WebsiteQuality;
  signals: string[];
  summary: string;
  detectedSocials?: string[];
  detectedEmail?: string | null;
  sslStatus?: 'https' | 'http_only' | 'none' | 'unknown';
  mobileOptimizedHint?: boolean;
  staleYearDetected?: number | null;
  hasBookingOrPayment?: boolean;
  sslVerified?: boolean;
  mobileDetectionStatus?: 'responsive' | 'not_detected' | 'uncertain';
  bookingDetectionStatus?: 'present' | 'not_detected' | 'uncertain';
  emailEvidence?: string[];
  staleDetectionStatus?: 'stale_signal' | 'no_stale_signal' | 'uncertain';
  seoDetectionStatus?: 'audited' | 'uncertain';

  // New Deep Sales-Oriented Website Audit Fields
  websiteExistenceStatus?: WebsiteExistenceStatus;
  websiteAudit?: WebsiteAuditScore;
  conversionOpportunities?: ConversionOpportunity[];
  customerIntentSignals?: CustomerIntentSignal[];
  reviewIntelligence?: ReviewIntelligence;
  digitalPainOpportunity?: DigitalPainOpportunity;
  commercialGaps?: string[];
  conversionGaps?: string[];
  trustGaps?: string[];
  technicalGaps?: string[];
  seoGaps?: string[];
  recommendedImprovements?: string[];
  websiteOpportunitySummary?: string;
  detectedFeatures?: EnrichmentFeatureDetections;
  evidence?: EnrichmentEvidence[];
  truthClaimIds?: string[];

  // Commercial Intent & Budget Signals
  detectedAdSpend?: boolean;
  detectedEcommercePlatform?: string | null;
  hiringSignal?: boolean;
  socialPlatformCount?: number;
  socialAudit?: {
    handle?: string | null;
    source?: 'instaloader_local' | 'apify' | 'social_search' | 'website_link' | null;
    followerCount?: number | null;
    profileVerified?: boolean | null;
    identityStatus: 'matched' | 'uncertain' | 'mismatched' | 'not_scraped';
    identityConfidence: number;
    bio?: string | null;
    lastPostDate?: string | null;
    lastPostAgeDays?: number | null;
    externalUrl?: string | null;
    commercialSignals: string[];
    evidence: string[];
  };
  /** Security telemetry for manual review; never a sales signal. */
  promptInjectionDetected?: boolean;
  securityWarnings?: string[];
  contentLanguage?: 'english' | 'mixed' | 'non_english_or_unknown';
  featureDetectionConfidence?: number;
  featureDetectionWarning?: string;
  websiteCrawl?: {
    provider: 'native' | 'playwright' | 'firecrawl' | 'none';
    status: 'complete' | 'partial' | 'inconclusive' | 'not_attempted' | 'failed';
    pagesInspected: number;
    pageTypes: string[];
    sourceUrls: string[];
    pages: Array<{ url: string; title?: string; pageType: string; provider: 'native' | 'playwright' | 'firecrawl'; observedAt: string; contentLength?: number }>;
    observedAt: string;
    reason?: string;
  };
  externalWebsiteEvidence?: Array<{
    provider: 'tavily';
    title: string;
    url: string;
    snippet: string;
    match: 'name_and_city' | 'official_domain' | 'related_result' | 'unverified';
    observedAt: string;
  }>;
}

export type ConversionOpportunityType =
  | 'online_booking'
  | 'online_ordering'
  | 'reservation_system'
  | 'quote_intake'
  | 'lead_capture'
  | 'social_to_website_funnel'
  | 'mobile_conversion'
  | 'ecommerce_enablement'
  | 'local_seo_conversion';

export interface ConversionOpportunity {
  type: ConversionOpportunityType;
  title: string;
  severity: 'high' | 'medium' | 'low';
  confidence: number;
  evidence: string[];
  recommendedSolution: string;
  outreachAngle: string;
}

export interface CustomerIntentSignal {
  intent: 'appointment_booking' | 'pricing' | 'online_ordering' | 'reservation' | 'quote_request' | 'availability' | 'customer_question';
  query?: string;
  source: 'search_probe' | 'review' | 'social' | 'q_and_a' | 'website';
  evidence: string[];
  capabilityGap: string;
  confidence: number;
  observedAt: string;
  sourceUrl?: string | null;
}

export interface PublicReviewSnippet {
  text: string;
  rating?: number;
  publishedAt?: string | null;
  sourceUrl?: string | null;
  source?: 'apify_google_maps' | 'website' | 'search' | 'operator';
}

export interface ReviewTheme {
  theme: 'booking_friction' | 'unanswered_phone' | 'outdated_website' | 'online_ordering' | 'pricing_clarity' | 'wait_time' | 'customer_service' | 'availability' | 'other';
  count: number;
  confidence: number;
  examples: string[];
  evidenceUrls: string[];
  linkedOpportunityTypes: ConversionOpportunityType[];
}

export interface ReviewIntelligence {
  rating: number | null;
  reviewCount: number;
  analyzedReviewCount: number;
  themes: ReviewTheme[];
  injectionWarnings: number;
  observedAt: string;
  source: 'apify_google_maps' | 'website' | 'search' | 'operator';
  languageCoverage: 'english' | 'mixed' | 'non_english_or_unknown';
  coverageConfidence: number;
  interpretationWarning?: string;
}

export interface DigitalPainSignal {
  theme: ReviewTheme['theme'];
  count: number;
  confidence: number;
  severity: 'high' | 'medium' | 'low';
  evidence: string[];
  linkedOpportunityTypes: ConversionOpportunityType[];
}

export interface DigitalPainOpportunity {
  score: number;
  max: 100;
  signals: DigitalPainSignal[];
  corroborated: boolean;
  evidence: string[];
  recommendedOpportunityTypes: ConversionOpportunityType[];
  observedAt: string;
}

export interface WebsiteAuditDimension {
  score: number;
  max: number;
  status: 'observed' | 'unknown' | 'not_applicable';
  confidence: 'low' | 'medium' | 'high';
  deficiencies: string[];
  evidence: string[];
}

export interface WebsiteAuditScore {
  score: number;
  max: 100;
  coverage: number;
  dimensions: {
    performance: WebsiteAuditDimension;
    mobileUx: WebsiteAuditDimension;
    accessibility: WebsiteAuditDimension;
    seo: WebsiteAuditDimension;
    contentQuality: WebsiteAuditDimension;
    conversionUx: WebsiteAuditDimension;
    trust: WebsiteAuditDimension;
    modernity: WebsiteAuditDimension;
    security: WebsiteAuditDimension;
    bookingCapability: WebsiteAuditDimension;
    ecommerceCapability: WebsiteAuditDimension;
    technicalHealth: WebsiteAuditDimension;
  };
  deficiencies: string[];
  evidence: string[];
  scoredAt: string;
}

export interface BuyerIntelligenceEvidence {
  claim: string;
  source: string;
  evidence?: string;
  claimType?: 'observed_fact' | 'inference' | 'hypothesis';
  sourceUrl?: string | null;
  observedAt?: string;
  confidence: 'low' | 'medium' | 'high';
}

export interface BuyerIntelligenceOutput {
  likelyDecisionMakerRole: string | null;
  decisionMakerConfidence: number; // 0-100
  decisionMakerEvidence: string[];

  likelyContactChannels: string[];
  contactChannelConfidence: number; // 0-100

  businessMaturity: 'new' | 'growing' | 'established' | 'unknown';

  buyingTriggers: string[];
  buyingTriggerStrength?: {
    score: number;
    max: number;
    level: 'low' | 'moderate' | 'strong';
    weightedTriggers: Array<{ trigger: string; weight: number }>;
  };

  commercialProblems: string[];

  websiteOpportunity: string;

  likelyServiceType: string;

  estimatedProjectComplexity: 'simple' | 'standard' | 'advanced' | 'unknown';

  estimatedCommercialPotential: 'low' | 'medium' | 'high' | 'very_high' | 'unknown';

  urgency: 'low' | 'medium' | 'high' | 'unknown';

  likelyObjections: string[];

  objectionResponses: string[];

  strongestSalesAngle: string;

  recommendedNextAction: string;

  reasoning: string;

  evidence: BuyerIntelligenceEvidence[];
  truthClaimIds?: string[];
}

export type SalesPriority = 'P1' | 'P2' | 'P3' | 'P4' | 'REJECT';

export interface ScoringDimension {
  score: number;
  max: number;
  reasoning: string;
  evidence: string[];
  confidence: 'low' | 'medium' | 'high';
  evidenceClaimIds?: string[];
}

export interface ScoringBreakdown {
  websiteOpportunity: ScoringDimension; // max 25
  commercialValue: ScoringDimension;    // max 20
  abilityToPay: ScoringDimension;       // max 15
  buyingIntentTiming: ScoringDimension; // max 15
  reachability: ScoringDimension;       // max 10
  decisionMakerAccess: ScoringDimension;// max 10
  serviceFit: ScoringDimension;         // max 5
}

export interface ScoringOutput {
  // Legacy 5-dimension aliases for 100% backward compatibility
  needScore: number;         // 0-35 (mapped from websiteOpportunityScore)
  viabilityScore: number;    // 0-20 (mapped from commercialValueScore + abilityToPayScore)
  reachabilityScore: number; // 0-15 (mapped from reachabilityScore)
  fitScore: number;          // 0-15 (mapped from serviceFitScore + decisionMakerAccessScore)
  timingScore: number;       // 0-15 (mapped from buyingIntentTimingScore)

  // 7-Dimension 100-Point Sales Opportunity Model
  websiteOpportunityScore: number;    // 0-25
  commercialValueScore: number;       // 0-20
  abilityToPayScore: number;          // 0-15
  buyingIntentTimingScore: number;    // 0-15
  directReachabilityScore: number;    // 0-10
  decisionMakerAccessScore: number;   // 0-10
  serviceFitScore: number;            // 0-5

  breakdown?: ScoringBreakdown;
  score: number;             // Total Sales Opportunity score (0-100)
  evidenceConfidence: number;// Evidence-strength index (0-100), not a calibrated probability
  confidenceSemantics?: 'evidence_strength_uncalibrated' | 'calibrated_probability';
  priority: SalesPriority;   // P1 | P2 | P3 | P4 | REJECT
  reasoning: string;
  industryProfile?: string;  // e.g. "roof" | "dental" | "cafe" | "law" | "hotel"
  seasonality?: { month: number; inSeason: boolean; adjustment: number; evidence: string };
  freshnessAdjustment?: number;
  truthClaimIds?: string[];
  evidenceWarnings?: string[];
}

export interface ArbiterOutput {
  agrees: boolean;
  adjustedScore: number | null; // populated when agrees === false
  adjustedPriority?: SalesPriority;
  blindTotal?: number;
  arithmeticMismatch?: boolean;
  arithmeticExpectedScore?: number | null;
  reasoning: string;
  flags?: string[];
  breakdown?: Partial<ScoringBreakdown>;
  blindBreakdown?: {
    websiteOpportunity: number;
    commercialValue: number;
    abilityToPay: number;
    buyingIntentTiming: number;
    reachability: number;
    decisionMakerAccess: number;
    serviceFit: number;
  };
  needScore?: number;        // legacy sub-scores
  viabilityScore?: number;
  reachabilityScore?: number;
  fitScore?: number;
  timingScore?: number;
  truthClaimIds?: string[];
}

export interface OutreachTouch {
  subject: string | null;
  message: string;
  delayDays: number;
}

export interface DraftingOutput {
  channel: OutreachChannel;
  sequence: {
    touch1: OutreachTouch;
    touch2: OutreachTouch;
    touch3: OutreachTouch;
  };
  languageNotes: string;
  // Backward compatibility aliases
  subject?: string | null;
  message?: string;
  truthClaimIds?: string[];
}

export type ConversionTier = 'S' | 'A' | 'B' | 'C';

export interface LeadRecord {
  id: string;
  runId: string;
  placeId?: string | null;
  status: LeadStatus;
  raw: RawLeadData;
  isSynthetic?: boolean;
  possibleDuplicateUnresolved?: boolean;
  categoryUnverified?: boolean;
  verificationStatus?: RawLeadData['verificationStatus'];
  verificationReasons?: string[];
  entityType?: EntityType;
  commercialEligibility?: CommercialEligibility;
  eligibilityConfidence?: number;
  eligibilityReasons?: string[];
  eligibilityEvidence?: string[];
  enrichment?: EnrichmentOutput;
  truthClaimIds?: string[];
  buyerIntelligence?: BuyerIntelligenceOutput;
  scoring?: ScoringOutput;
  arbiter?: ArbiterOutput;
  finalScore?: number;
  tier?: ConversionTier | null;
  priority?: SalesPriority;
  draft?: DraftingOutput;
  salesOutcome?: SalesOutcome;
  approvedAt?: string | null;
  sentAt?: string | null;
  deliveryStatus?: 'not_sent' | 'simulated' | 'queued' | 'provider_accepted' | 'delivered' | 'failed' | 'suppressed';
  deliveryAttemptKey?: string | null;
  rejectedAt?: string | null;
  errorMessage?: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface TemporalSnapshot {
  id: string;
  leadId: string;
  capturedAt: string;
  source: 'website_monitor' | 'social_monitor' | 'directory_monitor' | 'combined_monitor';
  facts: Record<string, unknown>;
}

export interface TemporalTrigger {
  id: string;
  leadId: string;
  type: string;
  previousValue: unknown;
  currentValue: unknown;
  confidence: number;
  detectedAt: string;
  expiresAt: string;
  evidence: string[];
  status: 'active' | 'resolved' | 'expired';
}

export interface LeadIdentity {
  id: string;
  normalizedName: string;
  city: string;
  lat: number | null;
  lon: number | null;
  category: string | null;
  firstSeenPlaceId: string;
  allKnownPlaceIds: string[];
  knownWebsites?: string[];
  knownPhones?: string[];
  knownSocialHandles?: string[];
  knownAddresses?: string[];
  possibleDuplicateUnresolved?: boolean;
  duplicateResolution?: 'unresolved' | 'confirmed_duplicate' | 'confirmed_distinct';
  duplicateResolutionReason?: string | null;
  duplicateResolvedAt?: string | null;
  createdAt: string;
  updatedAt: string;
}

export type TraceEventStatus = 'started' | 'completed' | 'failed' | 'retrying' | 'rate_limited' | 'info';

export interface TraceEvent {
  id: string;
  runId: string;
  leadId?: string;
  leadName?: string;
  agent: AgentRole;
  status: TraceEventStatus;
  message: string;
  data?: Record<string, unknown>;
  executionId?: string;
  latencyMs?: number;
  inputTokens?: number | null;
  outputTokens?: number | null;
  costUsd?: number | null;
  provider?: string | null;
  model?: string | null;
  timestamp: string;
}

export interface RunRecord {
  id: string;
  category: string;
  city: string;
  limit: number;
  status: 'idle' | 'running' | 'completed' | 'failed' | 'cancelled';
  totalLeadsFound: number;
  leadsProcessed: number;
  disagreementsCount: number;
  rawCandidatesDiscovered?: number;
  duplicatesSkipped?: number;
  uncertainDuplicates?: number;
  isDemoMode?: boolean;
  startedAt: string;
  completedAt?: string | null;
  error?: string | null;
}

export interface OrchestratorRunRequest {
  category: string;
  city: string;
  limit?: number;
  minQualifyingScore?: number;
  idempotencyKey?: string;
}
