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

export type LeadDisposition = 'reject' | 'hot' | 'warm' | 'nurture';
export type ContactabilityGrade = 'C0' | 'C1' | 'C2' | 'C3' | 'C4' | 'C5';

export interface ContactRoute {
  type: 'email' | 'contact_form' | 'booking_form' | 'quote_form' | 'phone' | 'social' | 'whatsapp' | 'directory';
  value: string;
  confidence: 'verified' | 'likely' | 'unverified';
  source: string;
  lastCheckedAt: string;
  targetRole?: string | null;
  permissionBasis?: 'public_business_route' | 'operator_verified' | 'explicit_opt_in' | 'unknown';
  verificationCostUsd?: number | null;
}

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

export type AgentRole = 'finder' | 'enrichment' | 'buyer_intelligence' | 'contact_strategy' | 'scoring' | 'arbiter' | 'drafting' | 'human_gate' | 'signal_harvest' | 'offer_strategy' | 'email_search';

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

export type InquiryPathStatus = 'working' | 'broken' | 'missing' | 'uncertain' | 'not_applicable';

export interface InquiryPathCheck {
  kind: 'booking' | 'inquiry_form' | 'quote_form' | 'phone' | 'whatsapp' | 'contact_page';
  status: InquiryPathStatus;
  url?: string | null;
  httpStatus?: number | null;
  evidence: string[];
  checkedAt: string;
  mobileStatus?: 'usable' | 'likely_usable' | 'uncertain' | 'blocked' | 'degraded';
}

/**
 * A `<form action>` endpoint extracted from the rendered HTML (Fix 1). Captures
 * exactly how a form would deliver a submission so its health can be judged
 * without ever submitting it.
 */
export interface FormEndpoint {
  /** Absolute action URL, or the raw action value for mailto:/relative cases. */
  action: string | null;
  method: 'get' | 'post' | 'unknown';
  /** Classification of the delivery mechanism. */
  actionKind: 'http_same_origin' | 'http_cross_origin' | 'mailto' | 'relative' | 'none' | 'javascript';
  /** True when the form has recognizable inquiry inputs (email/message/name). */
  looksLikeInquiryForm: boolean;
  /** Page the form was observed on. */
  sourceUrl: string | null;
}

/** A third-party embedded form/booking widget (Fix 4). */
export interface EmbeddedFormWidget {
  provider: string;               // e.g. 'typeform', 'jotform', 'google_forms', 'hubspot', 'calendly'
  kind: 'form' | 'booking';
  url: string;                    // the embed src (probeable)
  sourceUrl: string | null;       // page it was embedded on
}

export interface InquiryPathCheckMobile {
  status: 'usable' | 'degraded' | 'uncertain' | 'blocked';
  horizontalOverflow?: boolean;
  submitReachable?: boolean;
  evidence?: string[];
}

export interface InquiryPathAudit {
  overallStatus: 'working' | 'partial' | 'broken' | 'missing' | 'uncertain';
  checkedAt: string;
  checksAttempted: number;
  checks: InquiryPathCheck[];
  bookingStatus: InquiryPathStatus;
  formStatus: InquiryPathStatus;
  quoteStatus: InquiryPathStatus;
  phoneStatus: InquiryPathStatus;
  whatsappStatus: InquiryPathStatus;
  mobileStatus: 'usable' | 'degraded' | 'uncertain';
  failureReasons: string[];
  evidence: string[];
  safeToClaimFailure: boolean;
  /**
   * Fix 3/7 — capture-risk assessment for forms that are REACHABLE (HTTP 200)
   * but structurally unable to deliver a submission reliably: no action,
   * mailto-only, dead/cross-origin action endpoint, or a form that never
   * rendered under headless. This is the "form present but not working" case
   * that a plain GET cannot see.
   */
  formCaptureRisk?: {
    level: 'none' | 'at_risk' | 'broken';
    reasons: string[];
    /** Endpoints inspected and how each was judged. */
    endpointFindings: Array<{ action: string | null; actionKind: FormEndpoint['actionKind']; verdict: 'ok' | 'unverified' | 'broken'; note: string }>;
  };
  /** Fix 5 — real mobile-viewport render findings for the primary inquiry path. */
  mobileFormAudit?: InquiryPathCheckMobile;
}

export type OutreachChannel = 'whatsapp' | 'email';

export type OutreachConsentStatus = 'unknown' | 'opted_in' | 'opted_out';

export type ContactVerificationStatus = 'missing' | 'present_unverified' | 'syntactically_valid' | 'invalid' | 'provider_verified' | 'operator_verified';

export interface ContactVerification {
  phone: ContactVerificationStatus;
  email: ContactVerificationStatus;
  whatsapp: ContactVerificationStatus;
  hasUsablePath: boolean;
  hasActuallyVerifiedPath: boolean;
  reason: string;
  phoneNormalized?: string | null;
  phoneCountry?: string | null;
  phoneLineType?: 'mobile' | 'landline' | 'voip' | 'unknown' | null;
  phoneValid?: boolean | null;
  phoneReachability?: 'unknown' | 'likely_valid';
  emailDomain?: string | null;
  emailSource?: string | null;
  entityMatch?: 'matched' | 'partial' | 'unmatched' | 'unknown';
}

export interface ContactDiscoveryEvidence {
  value: string;
  kind: 'email' | 'phone' | 'contact_page' | 'contact_form' | 'whatsapp';
  sourceUrl: string;
  source: 'official_site' | 'directory' | 'social_bio' | 'link_hub' | 'json_ld' | 'web_search' | 'search' | 'prospera_inference' | 'prospera_deep_crawl' | 'prospera_social_bio';
  observedAt: string;
  match: 'official_domain' | 'business_page' | 'unverified';
  viaWhatsApp?: boolean;
  channel?: string;
}

export interface BestContactRoute {
  channel: 'none' | 'phone' | 'whatsapp' | 'email' | 'instagram_dm' | 'facebook_dm' | 'contact_form';
  destination: string;
  actionPrompt: string;
  confidence: 'high' | 'medium' | 'low';
  reasoning: string;
  alternativeRoutes: Array<{
    channel: 'phone' | 'whatsapp' | 'email' | 'instagram_dm' | 'facebook_dm' | 'contact_form';
    destination: string;
    actionPrompt: string;
  }>;
}

export interface JsonLdBusinessData {
  name?: string | null;
  telephone?: string | null;
  email?: string | null;
  address?: {
    streetAddress?: string | null;
    addressLocality?: string | null;
    addressRegion?: string | null;
    postalCode?: string | null;
    addressCountry?: string | null;
    formatted?: string | null;
  } | null;
  openingHours?: string[] | null;
  geo?: {
    latitude?: number | null;
    longitude?: number | null;
  } | null;
  sameAs?: string[] | null;
  serviceOfferings?: string[] | null;
  priceRange?: string | null;
  schemaType?: string | null;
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

export type SearchProviderName = 'tavily' | 'duckduckgo' | 'serpapi' | 'firecrawl';

export type SearchProviderOutcomeStatus =
  | 'success'
  | 'empty'
  | 'blocked'
  | 'timeout'
  | 'parser_failed'
  | 'provider_error'
  | 'budget_exhausted';

export interface FieldProvenanceRef {
  value: string;
  resultId?: string;
  sourceUrl?: string | null;
  sourceField: 'title' | 'snippet' | 'page_content' | 'json_ld' | 'link' | 'meta' | 'structured_data';
  observedAt: string;
  provider?: string;
  confidence: 'high' | 'medium' | 'low';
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

export type EligibilityDecision = 'pursue' | 'review' | 'suppress' | 'wait' | 'recheck';
export type OperatingStatus = 'operational' | 'temporarily_closed' | 'permanently_closed' | 'unknown';
export type ProcurementModel = 'local_owner' | 'manager' | 'franchise' | 'centralized' | 'formal_tender' | 'unknown';

export interface EligibilityEvidenceRef {
  id?: string;
  claim: string;
  claimType: 'observed_fact' | 'inference' | 'policy';
  sourceKind?: 'directory' | 'website' | 'social' | 'search' | 'operator' | 'provider' | 'unknown' | string;
  sourceUrl?: string | null;
  sourceField?: string | null;
  observedAt?: string;
  provider?: string | null;
  confidence?: 'low' | 'medium' | 'high' | number;
}

export interface EligibilityAssessment {
  entityType: EntityType;
  commercialEligibility: CommercialEligibility;
  confidence: number;
  reasons: string[];
  evidence: string[];
  sourceKind?: string;
  operatingStatus?: OperatingStatus;
  procurementModel?: ProcurementModel;
  decision?: EligibilityDecision;
  reasonCodes?: string[];
  structuredEvidence?: EligibilityEvidenceRef[];
  missingEvidence?: string[];
  conflicts?: string[];
  assessedAt?: string;
  policyVersion?: string;
  confidenceSemantics?: 'uncalibrated_evidence_score' | 'calibrated_probability';
  recheckAfter?: string | null;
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
  sourceKind: 'google_maps' | 'website' | 'instagram' | 'facebook' | 'linkedin' | 'tiktok' | 'youtube' | 'x' | 'search' | 'directory' | 'operator';
  provider?: 'apify' | 'instaloader_local' | 'lobstr' | 'browser' | 'search_provider' | 'operator' | null;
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

export type SocialPlatform = 'instagram' | 'facebook' | 'tiktok' | 'youtube' | 'x' | 'linkedin';

export type SocialLookupState =
  | 'not_attempted'
  | 'candidate_found'
  | 'scraped'
  | 'private'
  | 'not_found'
  | 'deleted'
  | 'blocked'
  | 'rate_limited'
  | 'failed'
  | 'stale';

export type SocialIdentityStatus = 'matched' | 'probable' | 'uncertain' | 'mismatched' | 'conflict' | 'operator_verified';

export type SocialSourceTrust = 'official_website' | 'directory' | 'search' | 'social_profile' | 'imported' | 'operator_verified';

export interface SocialContact {
  kind: 'email' | 'phone' | 'whatsapp' | 'booking' | 'order' | 'menu' | 'contact_form' | 'website' | 'link_hub';
  value: string;
  normalizedValue?: string;
  sourceUrl?: string;
  confidence: number;
}

export interface SocialProfile {
  platform: SocialPlatform;
  handle?: string;
  profileUrl?: string;
  canonicalUrl?: string;
  platformObjectId?: string;
  entityType?: 'business_page' | 'company' | 'person' | 'creator' | 'group' | 'event' | 'channel' | 'unknown';
  lookupState?: SocialLookupState;
  followerCount?: number;
  followingCount?: number;
  postCount?: number;
  likeCount?: number;
  bio?: string;
  profileCategory?: string;
  isVerified?: boolean;
  lastPostDate?: string;
  lastPostAgeDays?: number;
  activityStatus?: 'active' | 'recently_active' | 'dormant' | 'unknown' | 'private';
  linkedWebsiteOrContact?: string;
  contacts?: SocialContact[];
  locationCandidates?: Array<{ raw: string; confidence: number; sourceUrl?: string }>;
  sourceTrust?: SocialSourceTrust;
  provider?: string;
  providerRunId?: string;
  scrapeErrorCode?: string;
  dataSource?: 'apify' | 'instaloader_local' | 'lobstr' | 'web_search_estimate';
  identityStatus?: SocialIdentityStatus;
  identityScoreSemantics?: 'uncalibrated_evidence_score' | 'calibrated_probability';
  identityConfidence?: number;
  identityEvidence?: string[];
  sharedHandleAcrossLeads?: boolean;
  sharedWithLeadIds?: string[];
  businessStatusSignal?: 'possibly_closed_or_moved' | null;
  scrapedAt?: string;
}

export type SocialContactLinkType =
  | 'official_website'
  | 'whatsapp'
  | 'email'
  | 'phone'
  | 'booking_or_order'
  | 'menu_or_catalog'
  | 'map_or_location'
  | 'link_hub'
  | 'social_link'
  | 'unknown';

export interface ClassifiedContactLink {
  url: string;
  type: SocialContactLinkType;
  source: 'bio_link' | 'bio_text' | 'link_hub_expansion';
  label?: string;
}

export interface RawLeadData {
  placeId: string;
  name: string;
  address: string;
  phone: string;
  email?: string | null;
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
  /** Search context is not an observed street address. */
  searchCityContext?: string;
  /** Campaign scope used when interpreting an out-of-area discovery result. */
  geographyScope?: 'local' | 'national';
  /** Requested search term; only promote category after entity-level matching. */
  requestedCategory?: string;
  candidateState?: 'discovered' | 'identity_pending' | 'manual_review' | 'verified' | 'rejected';
  category?: string;
  isSynthetic?: boolean;
  isEstimatedFromHeuristic?: boolean;
  possibleDuplicateUnresolved?: boolean;
  categoryUnverified?: boolean;
  categoryConfidence?: number;
  categoryMatchedTerms?: string[];
  verificationStatus?: 'observed' | 'unverified' | 'directory_verified' | 'web_unverified' | 'social_unverified' | 'needs_review';
  verificationReasons?: string[];
  entityType?: EntityType;
  commercialEligibility?: CommercialEligibility;
  eligibilityConfidence?: number;
  eligibilityReasons?: string[];
  eligibilityEvidence?: string[];
  eligibilityDecision?: EligibilityDecision;
  operatingStatus?: OperatingStatus;
  procurementModel?: ProcurementModel;
  eligibilityReasonCodes?: string[];
  eligibilityStructuredEvidence?: EligibilityEvidenceRef[];
  eligibilityMissingEvidence?: string[];
  eligibilityConflicts?: string[];
  eligibilityRecheckAfter?: string | null;
  socialDiscovery?: {
    platform?: 'instagram' | 'facebook';
    instagramHandle?: string | null;
    profileUrl?: string | null;
    sourceUrl?: string | null;
    facebookPageUrl?: string | null;
    facebookHandle?: string | null;
    instagramFollowerEstimate?: 'low' | 'medium' | 'high';
    hasLinktree?: boolean;
    discoverySource: 'social_first' | 'web_search' | 'directory';
    identityStatus?: 'matched' | 'probable' | 'uncertain' | 'mismatched' | 'not_verified';
    identityConfidence?: number;
    identityEvidence?: string[];
    activityStatus?: 'active' | 'stale' | 'unknown';
    lastActivityDate?: string | null;
    extractedBio?: string | null;
    extractedContactLinks?: ClassifiedContactLink[];
  };
  openingHours?: { day: string; hours: string }[];
  businessStatus?: 'OPERATIONAL' | 'CLOSED_TEMPORARILY' | 'CLOSED_PERMANENTLY';
  priceLevel?: string;
  popularTimesAvailable?: boolean;
  googleMapsUrl?: string;
  thumbnailUrl?: string;
  discoverySource?: 'apify_google_maps' | 'social_first' | 'web_search' | 'google_maps' | 'directory' | string;
  discoverySources?: Array<'apify_google_maps' | 'social_first' | 'web_search' | 'google_maps' | 'directory' | string>;
  discoveryQuery?: string;
  discoveryEvidence?: string[];
  businessStatusSignal?: 'possibly_closed_or_moved' | null;
  sharedSocialHandle?: boolean;
  apifyRunId?: string | null;
  apifyDatasetId?: string | null;
  country?: string;
  fieldAvailability?: {
    phone: 'observed' | 'empty' | 'unknown';
    website: 'observed' | 'empty' | 'unknown';
    /**
     * Whether the discovery provider itself returned a usable business email.
     * 'observed' means the directory published one (highest-trust source);
     * 'unknown' means the provider did not expose the field at all, which is
     * NOT the same as the business having no email.
     */
    email?: 'observed' | 'empty' | 'unknown';
  };
  /** Optional page evidence captured during web discovery and reusable by enrichment. */
  discoveryWebsiteEvidence?: {
    provider: 'firecrawl' | 'tavily';
    sourceUrl: string;
    content: string;
    observedAt: string;
  };
  geographyStatus?: 'verified' | 'probable' | 'uncertain' | 'outside_area' | 'outside_requested_area' | 'unverified';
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
  socialProfile?: SocialProfile;
  socialProfiles?: SocialProfile[];
  socialProfileCandidates?: SocialProfile[];
  contactDiscovery?: EnrichmentOutput['contactDiscovery'];
  contactVerification?: ContactVerification;
  publicReviewSnippets?: PublicReviewSnippet[];
  adMonitoring?: AdMonitoringState;
  reviewMonitoring?: ReviewMonitoringState;
  competitiveContext?: CompetitiveContext;
  decisionMakerResearch?: {
    name: string;
    role: string;
    confidence: number;
    evidence: string;
    sourceUrl: string | null;
    observedAt: string;
  };
  bestContactRoute?: BestContactRoute;
  serviceOfferings?: string[];
  personalizedOutreachHook?: string;
  jsonLdData?: JsonLdBusinessData;
  linkHubWebsite?: string | null;
  bookingProvider?: string | null;
  fieldProvenance?: {
    name?: FieldProvenanceRef;
    phone?: FieldProvenanceRef;
    address?: FieldProvenanceRef;
    website?: FieldProvenanceRef;
  };
  visualAudit?: VisualAuditOutput;
  yieldAssessment?: CandidateYieldAssessment;
}

export interface CompetitiveContext {
  cohortLabel: string;
  cohortSize: number;
  websitePresenceRate: number | null;
  phonePresenceRate: number | null;
  reputationRate: number | null;
  leadWebsitePresence: boolean;
  leadPhonePresence: boolean;
  leadHasMeaningfulReputation: boolean;
  comparisonEvidence: string[];
  observedAt: string;
}

export interface EnrichmentOutput {
  researchOnly?: boolean;
  // Existing fields for 100% backward compatibility
  hasWebsite: boolean;
  websiteQuality: WebsiteQuality;
  signals: string[];
  summary: string;
  detectedSocials?: string[];
  detectedSocialUrls?: string[];
  detectedEmail?: string | null;
  sslStatus?: 'https' | 'https_invalid_certificate' | 'http_only' | 'none' | 'unknown';
  mobileOptimizedHint?: boolean;
  staleYearDetected?: number | null;
  hasBookingOrPayment?: boolean;
  sslVerified?: boolean;
  mobileDetectionStatus?: 'responsive' | 'not_detected' | 'uncertain';
  bookingDetectionStatus?: 'present' | 'not_detected' | 'uncertain';
  inquiryPathAudit?: InquiryPathAudit;
  bookingProvider?: string | null;
  emailEvidence?: string[];
  contactDiscovery?: {
    emails: ContactDiscoveryEvidence[];
    phones: ContactDiscoveryEvidence[];
    contactPages: string[];
    contactForms: string[];
    bookingLinks?: string[];
    whatsappLinks: string[];
    /**
     * Extracted `<form action>` endpoints (Fix 1). Each describes how a form on
     * the page actually delivers a submission so its endpoint can be probed and
     * risky-capture patterns (mailto-only, no action, cross-origin dead handler)
     * can be flagged.
     */
    formEndpoints?: FormEndpoint[];
    /**
     * Embedded third-party form/booking widget URLs (Fix 4): Typeform, JotForm,
     * Google Forms, Wufoo, HubSpot forms, Calendly, etc. Extracted from iframe
     * src / script src so a broken or removed embed becomes probeable.
     */
    embeddedFormWidgets?: EmbeddedFormWidget[];
    researchedAt: string;
  };
  bestContactRoute?: BestContactRoute;
  serviceOfferings?: string[];
  personalizedOutreachHook?: string;
  jsonLdData?: JsonLdBusinessData;
  linkHubWebsite?: string | null;
  contactResearch?: {
    provider: 'hunter' | 'snov' | 'zerobounce' | 'twilio' | 'veriphone' | 'tavily' | 'firecrawl';
    status: 'completed' | 'skipped' | 'failed';
    email?: string | null;
    rawStatus?: string;
    subStatus?: string;
    expiresAt?: string;
    emailStatus?: 'unknown' | 'valid' | 'invalid' | 'catch_all' | 'disposable' | null;
    phoneValid?: boolean | null;
    phoneNormalized?: string | null;
    carrier?: string | null;
    phoneLineType?: 'mobile' | 'landline' | 'voip' | 'unknown' | null;
    evidence: string[];
    observedAt: string;
  }[];
  staleDetectionStatus?: 'stale_signal' | 'no_stale_signal' | 'uncertain';
  seoDetectionStatus?: 'audited' | 'uncertain';

  // New Deep Sales-Oriented Website Audit Fields
  websiteExistenceStatus?: WebsiteExistenceStatus;
  /** Result of the first-party probe when a secondary crawler later confirmed pages. */
  directWebsiteExistenceStatus?: WebsiteExistenceStatus;
  websiteAudit?: WebsiteAuditScore;
  websiteQualityEvidence?: string[];
  websiteQualityStatus?: 'measured' | 'provisional';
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
  /** Feature-flagged corroboration sources; absent when no adapter is admitted. */
  externalSources?: {
    yelp?: unknown | null;
    companiesHouse?: unknown | null;
    wayback?: unknown | null;
    censusCbp?: unknown | null;
    license?: unknown | null;
    sourcesEvaluated: string[];
  };

  // Commercial Intent & Budget Signals
  detectedAdSpend?: boolean;
  detectedEcommercePlatform?: string | null;
  hiringSignal?: boolean;
  socialPlatformCount?: number;
  socialAudit?: {
    handle?: string | null;
    source?: 'instaloader_local' | 'apify' | 'lobstr' | 'social_search' | 'website_link' | null;
    followerCount?: number | null;
    profileVerified?: boolean | null;
    identityStatus: 'matched' | 'probable' | 'uncertain' | 'mismatched' | 'conflict' | 'operator_verified' | 'not_scraped';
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
  pageSpeed?: {
    performanceScore?: number;
    accessibilityScore?: number;
    seoScore?: number;
    bestPracticesScore?: number;
    fetchedAt: string;
  };
  websiteCrawl?: {
    provider: 'native' | 'playwright' | 'firecrawl' | 'none';
    status: 'complete' | 'partial' | 'inconclusive' | 'not_attempted' | 'failed';
    pagesInspected: number;
    pageTypes: string[];
    sourceUrls: string[];
    pages: Array<{ url: string; title?: string; pageType: string; provider: 'native' | 'playwright' | 'firecrawl'; observedAt: string; contentLength?: number; wordCount?: number; conversionSignals?: { form: boolean; phone: boolean; email: boolean; booking: boolean } }>;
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
  reviewId?: string | null;
  rating?: number;
  publishedAt?: string | null;
  ownerResponse?: string | null;
  collectedAt?: string;
  textHash?: string;
  sourceUrl?: string | null;
  source?: 'apify_google_maps' | 'website' | 'search' | 'operator';
}

export interface AdMonitoringState {
  status: 'active' | 'no_active_ads' | 'skipped' | 'unknown' | 'failed';
  matched: boolean;
  matchConfidence: number;
  activeAdCount: number;
  earliestActiveStart?: string | null;
  sustainedDays?: number | null;
  landingUrls: string[];
  adTexts: string[];
  snapshotUrls: string[];
  source: 'apify_ad_library' | 'meta_ad_library_api';
  observedAt: string;
  countryQueried?: string | null;
  skipReason?: string | null;
  nextReviewAt?: string | null;
  bucketUsed?: string | null;
  actualCostUsd?: number | null;
  providerRunId?: string | null;
  actorId?: string | null;
}

export interface ReviewMonitoringState {
  status: 'active' | 'paused' | 'not_configured' | 'skipped' | 'failed';
  acquisitionTier?: 'metadata' | 'sample' | 'deep' | 'cached' | 'skipped_budget';
  priority?: 'P1' | 'P2' | 'P3' | 'P4' | 'REJECT' | null;
  provider: 'apify' | null;
  lastCheckedAt?: string | null;
  nextCheckAt?: string | null;
  lastRunId?: string | null;
  reviewsAnalyzed: number;
  newReviews: number;
  rating?: number | null;
  reviewCount?: number | null;
  /** Persisted review-count observations used for cross-run velocity signals. */
  temporalReviewCounts?: number[];
  latestReviewAt?: string | null;
  complaintThemes?: ReviewTheme[];
  error?: string | null;
}

/** Durable, place-level review evidence shared across runs and lead records. */
export interface ReviewCacheRecord {
  cacheKey: string;
  placeId?: string | null;
  placeUrl: string;
  reviews: PublicReviewSnippet[];
  rating?: number | null;
  reviewCount?: number | null;
  latestReviewAt?: string | null;
  fetchedAt: string;
  expiresAt: string;
  lastRunId?: string | null;
  provider: 'apify_google_maps';
}

export interface ReviewQuoteEvidence {
  reviewId?: string | null;
  reviewUrl?: string | null;
  quotedText: string;
  observedAt: string;
  rating?: number;
}

export interface ReviewTheme {
  theme: 'booking_friction' | 'unanswered_phone' | 'customer_reported_unreachable' | 'outdated_website' | 'online_ordering' | 'pricing_clarity' | 'wait_time' | 'customer_service' | 'availability' | 'other';
  count: number;
  confidence: number;
  examples: string[];
  evidenceUrls: string[];
  quotes?: ReviewQuoteEvidence[];
  linkedOpportunityTypes: ConversionOpportunityType[];
  /**
   * R2/W2/W8 — number of matches for this theme that came only from the fuzzy
   * paraphrase matcher (not an exact regex rule). Fuzzy-only themes are
   * directional and must not alone clear a hard gate.
   */
  fuzzyMatchCount?: number;
}

export interface ReviewIntelligence {
  rating: number | null;
  reviewCount: number;
  analyzedReviewCount: number;
  themes: ReviewTheme[];
  injectionWarnings: number;
  observedAt: string;
  source: 'apify_google_maps' | 'website' | 'search' | 'operator' | 'google_reviews';
  languageCoverage: 'english' | 'mixed' | 'non_english_or_unknown';
  coverageConfidence: number;
  /** Share of the public review corpus represented in the analyzed evidence. */
  coverageRate?: number;
  /** Minimum current-review sample required before complaint conclusions are actionable. */
  minimumReviewsForConclusion?: number;
  /** Evidence grade; thin samples can guide collection but cannot create a sales claim. */
  coverageStatus?: 'thin' | 'directional' | 'sufficient';
  recentReviewCount?: number;
  negativeReviewCount?: number;
  ownerResponseCoverage?: number | null;
  unansweredNegativeReviewCount?: number;
  ownerResponseEvidence?: string[];
  categoryMismatchCount?: number;
  entityMatchConfidence?: number;
  reviewEntityWarning?: string;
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
  /** Raw points from dimensions that were actually observed. */
  rawScore?: number;
  /** Maximum points from dimensions that were actually observed. */
  observedMax?: number;
  /** Score normalized only across observed dimensions, for diagnostics. */
  observedScore?: number;
  /** Coverage-adjusted score; unknown dimensions do not receive free points. */
  uncertaintyAdjustedScore?: number;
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
  decisionMakerName?: string | null;
  decisionMakerNameConfidence?: number;
  decisionMakerConfidence: number; // 0-100
  decisionMakerEvidence: string[];

  likelyContactChannels: string[];
  contactChannelConfidence: number; // 0-100

  verificationQuestion?: string | null;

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
  /** Evidence claim IDs supporting human-facing/high-impact fields. */
  claimEvidenceIds?: Record<string, string[]>;
  truthClaimIds?: string[];
}

export type ContactStrategyChannel = 'email' | 'whatsapp' | 'phone' | 'instagram' | 'facebook' | 'linkedin' | 'contact_form' | 'website' | 'avoid';
export type ContactStrategyDecision = 'contact' | 'research_further' | 'wait' | 'avoid_outreach';
export type ContactSenderMode = 'personal' | 'agency' | 'hybrid' | 'not_configured';
export type ContactAssetType = 'message_sequence' | 'social_dm' | 'contact_form_message' | 'phone_script' | 'research_task' | 'none';

export interface ManualOutreachAsset {
  type: Exclude<ContactAssetType, 'none'>;
  channel: Exclude<ContactStrategyChannel, 'website' | 'avoid'>;
  title: string;
  message: string;
  instructions: string[];
  evidenceClaimIds?: string[];
}

export interface ContactRouteSummary {
  channel: ContactStrategyChannel;
  destination?: string | null;
  confidence: number;
  label: string;
}

export interface ContactDraftAsset {
  type: ContactAssetType;
  channel: ContactStrategyChannel;
  title: string;
  message: string;
  targetRole: string;
  instructions: string[];
  evidenceClaimIds?: string[];
}

export interface ContactStrategyOutput {
  targetRole: string;
  targetIdentityConfidence: number;
  recommendedChannel: ContactStrategyChannel;
  alternativeChannels: ContactStrategyChannel[];
  channelConfidence: number;
  senderMode: ContactSenderMode;
  senderIdentity: string;
  approach: string;
  strongestAngle: string;
  reason: string;
  decision: ContactStrategyDecision;
  researchNeeded: string[];
  risks: string[];
  draftingChannel?: OutreachChannel | null;
  draftingAssetType?: ContactAssetType;
  channelPrior?: { preferred: ContactStrategyChannel[]; confidence: number; reason: string };
  evidenceClaimIds?: string[];
  usedModel?: boolean;

  // Simplified Single-Focus Fields
  primaryRoute?: ContactRouteSummary;
  backupRoute?: ContactRouteSummary | null;
  primaryRisk?: string;
  verificationTask?: string | null;
  draftAsset?: ContactDraftAsset | null;
  suppressionState?: {
    isSuppressed: boolean;
    reason?: string;
    inCooldown: boolean;
    doNotContact: boolean;
    lastContactedAt?: string | null;
  };
  routeFreshness?: {
    isStale: boolean;
    observedDaysAgo?: number | null;
    stalenessWarning?: string | null;
  };
}

export interface VisualTextInImageFinding {
  textSnippet: string;
  category: 'pricing' | 'hours' | 'phone_or_contact' | 'promotions' | 'menu_or_catalog' | 'other';
  locationInScreenshot: string;
  relevanceToScoring: string;
}

export interface VisualTrustBadgeFinding {
  badgeName: string;
  category: 'certification' | 'award' | 'association' | 'press_mention' | 'guarantee' | 'other';
  locationInScreenshot: string;
  relevanceToScoring: string;
}

export interface VisualScreenshotMetadata {
  id: string;
  leadId: string;
  viewport: 'desktop' | 'mobile';
  pageUrl: string;
  filePath: string;
  capturedAt: string;
  sha256Hash: string;
  width: number;
  height: number;
  fileSizeBytes: number;
  storageBackend: 'local_artifact_storage' | 'object_storage';
  visualAuditVersion: string;
}

export interface VisualAuditOutput {
  status: 'completed' | 'skipped' | 'failed';
  analyzedAt: string;
  websiteUrl: string;
  screenshotPaths: {
    desktop?: string | null;
    mobile?: string | null;
    additional?: Array<{ url: string; desktop?: string | null; mobile?: string | null }>;
  };
  screenshotMetadata?: {
    desktop?: VisualScreenshotMetadata | null;
    mobile?: VisualScreenshotMetadata | null;
    additional?: VisualScreenshotMetadata[];
  };
  visualQuality: 'modern_professional' | 'dated_functional' | 'broken_unprofessional' | 'unknown';
  visualQualityReason: string;
  maintenanceStatus: 'actively_maintained' | 'dated_neglected' | 'stub_or_abandoned' | 'unknown';
  maintenanceReason: string;
  layoutUsabilityIssues: Array<{
    issue: string;
    severity: 'critical' | 'moderate' | 'minor';
    viewport: 'desktop' | 'mobile' | 'both';
  }>;
  mobileSpecificProblems: string[];
  textBakedIntoImages: VisualTextInImageFinding[];
  photographyType: 'real_custom_photos' | 'stock_photography' | 'mixed' | 'no_photos_or_illustrations' | 'unknown';
  photographyReason: string;
  brandingConsistency: 'high_consistent' | 'moderate' | 'inconsistent_unmodified_template' | 'unknown';
  brandingReason: string;
  visualTrustBadges: VisualTrustBadgeFinding[];
  visualDeficiencies: string[];
  evidenceSummary: string;
}

export type YieldBand = 'high' | 'medium' | 'near_miss' | 'unviable';

export interface CandidateYieldAssessment {
  yieldScore: number; // 0 to 100
  yieldBand: YieldBand;
  reasons: string[];
  hasConfirmedGeography: boolean;
  hasConfirmedCategory: boolean;
  hasConfirmedIdentity: boolean;
  availableRoutes: Array<'website' | 'phone' | 'email' | 'whatsapp' | 'social'>;
  expectedContactReadiness: number; // 0.0 to 1.0 probability
  priorityRank: number; // Higher number = process earlier
  disqualificationReason?: string;
}

export type SalesPriority = 'P1' | 'P2' | 'P3' | 'P4' | 'REJECT';
export type EvidenceTier = 'verified' | 'supported' | 'thin' | 'unknown';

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
  evidenceTier?: EvidenceTier;
  confidenceSemantics?: 'evidence_strength_uncalibrated' | 'calibrated_probability';
  // Four-dimension conservative routing fields (derived deterministically)
  identityConfidence?: number;        // 0-100
  commercialFit?: number;             // 0-100
  painEvidence?: number;              // 0-100
  contactability?: ContactabilityRung;// C0-C5
  nurtureReason?: string | null;
  recheckAfter?: string | null;       // ISO date
  priority: SalesPriority;   // P1 | P2 | P3 | P4 | REJECT
  reasoning: string;
  industryProfile?: string;  // e.g. "roof" | "dental" | "cafe" | "law" | "hotel"
  seasonality?: { month: number; inSeason: boolean; adjustment: number; evidence: string };
  freshnessAdjustment?: {
    websiteOpportunity: number;
    buyingIntentTiming: number;
    total: number;
  };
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
  recipient?: string;
  reviewEvidence?: { observation: string; sourceUrl: string; role: string; confirmedAt: string };
  channel: OutreachChannel;
  sequence: {
    touch1: OutreachTouch;
    touch2: OutreachTouch;
    touch3: OutreachTouch;
    touch4?: OutreachTouch;
  };
  languageNotes: string;
  /** Claims available to the reviewer for the generated outreach sequence. */
  evidenceClaimIds?: string[];
  // Backward compatibility aliases
  subject?: string | null;
  message?: string;
  truthClaimIds?: string[];
}

export interface OutreachBundle {
  recommendedChannel: ContactStrategyChannel;
  channelConfidence: number;
  targetRole: string;
  strategy: ContactStrategyOutput;
  manualAsset?: ManualOutreachAsset;
  draft?: DraftingOutput;
  evidenceClaimIds: string[];
  createdAt: string;
}

export type ConversionTier = 'S' | 'A' | 'B' | 'C';

export interface DecisionSummary {
  door: string;
  doorQuote: string;
  moneyProof: string;
  painEvidence: string;
  contactabilityRung: string;
  whyNow: string;
  oneExtraCustomerMath: string;
}

export interface LeadRecord {
  id: string;
  runId: string;
  mode?: LeadGenMode;
  moneyScore?: number;
  painScore?: number;
  changeScore?: number;
  signalHarvest?: SignalHarvestOutput;
  offerAssessment?: OfferAssessment;
  placeId?: string | null;
  status: LeadStatus;
  disposition?: LeadDisposition;
  contactabilityGrade?: ContactabilityGrade;
  contactRoutes?: ContactRoute[];
  // Four-dimension conservative routing model
  identityConfidence?: number;
  commercialFit?: number;
  painEvidence?: number;
  contactability?: ContactabilityRung;
  nurtureReason?: string | null;
  recheckAfter?: string | null;
  nextReviewAt?: string | null;
  currentTrigger?: string | null;
  decisionSummary?: DecisionSummary;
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
  visualAudit?: VisualAuditOutput;
  truthClaimIds?: string[];
  buyerIntelligence?: BuyerIntelligenceOutput;
  contactStrategy?: ContactStrategyOutput;
  scoring?: ScoringOutput;
  arbiter?: ArbiterOutput;
  yieldScore?: number;
  yieldBand?: YieldBand;
  finalScore?: number;
  tier?: ConversionTier | null;
  priority?: SalesPriority;
  draft?: DraftingOutput;
  manualOutreachAsset?: ManualOutreachAsset;
  outreachBundle?: OutreachBundle;
  salesOutcome?: SalesOutcome;
  approvedAt?: string | null;
  sentAt?: string | null;
  deliveryStatus?: 'not_sent' | 'simulated' | 'queued' | 'provider_accepted' | 'delivered' | 'failed' | 'suppressed';
  deliveryAttemptKey?: string | null;
  rejectedAt?: string | null;
  rejectionReason?: string | null;
  errorMessage?: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface TemporalSnapshot {
  id: string;
  leadId: string;
  identityId?: string | null;
  capturedAt: string;
  source: 'website_monitor' | 'social_monitor' | 'directory_monitor' | 'combined_monitor';
  facts: Record<string, unknown>;
}

export interface TemporalTrigger {
  id: string;
  leadId: string;
  identityId?: string | null;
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

export type ReplyCategory =
  | 'interested'
  | 'question'
  | 'referral'
  | 'not_now'
  | 'not_interested'
  | 'unsubscribe'
  | 'hostile'
  | 'auto_reply'
  | 'bounce_notification'
  | 'wrong_person';

export interface InboundReply {
  id: string;
  leadId?: string | null;
  runId?: string | null;
  messageText: string;
  channel: string;
  senderContact?: string | null;
  category: ReplyCategory;
  confidence: number;
  sentiment: 'positive' | 'neutral' | 'negative';
  extractedIntent?: string | null;
  requiresHumanReview: boolean;
  slaTargetAt?: string | null;
  status: 'pending' | 'in_progress' | 'resolved' | 'suppressed' | 'auto_handled';
  handledBy?: string | null;
  handledAt?: string | null;
  actionTaken?: string | null;
  notes?: string | null;
  urgency?: 'now' | 'today' | 'this_week' | null;
  extractedFacts?: Record<string, unknown> | null;
  receivedAt?: string;
  respondedAt?: string | null;
  createdAt: string;
}

export interface DiscoveryCell {
  id: string;
  category: string;
  city: string;
  country: string;
  estimatedSupply: number;
  exhausted: boolean;
  lastRunAt?: string | null;
  nextEligibleAt?: string | null;
  totalLeadsDiscovered: number;
  totalContacted: number;
  walkCount?: number;
  outreach90d?: number;
  cooldownDays: number;
  marketCap90d: number;
  createdAt: string;
  updatedAt: string;
}

export interface RunRecord {
  researchOnly?: boolean;
  minQualifyingScore?: number;
  id: string;
  category: string;
  city: string;
  country: string;
  mode: LeadGenMode;
  limit: number;
  /** A limit of 10 is the UI's "all usable leads" discovery mode. */
  processAll?: boolean;
  status: 'idle' | 'running' | 'completed' | 'completed_degraded' | 'failed' | 'cancelled';
  totalLeadsFound: number;
  leadsProcessed: number;
  disagreementsCount: number;
  rawCandidatesDiscovered?: number;
  duplicatesSkipped?: number;
  uncertainDuplicates?: number;
  contactReadyCount?: number;
  manualReadyCount?: number;
  researchOnlyCount?: number;
  heldCount?: number;
  avoidedCount?: number;
  failedCount?: number;
  providerFailureCount?: number;
  isDemoMode?: boolean;
  startedAt: string;
  completedAt?: string | null;
  error?: string | null;
}

export interface OrchestratorRunRequest {
  category: string;
  city: string;
  country: string;
  limit?: number;
  researchOnly?: boolean;
  minQualifyingScore?: number;
  mode?: LeadGenMode;
  idempotencyKey?: string;
}

// ---------------------------------------------------------------------------
// Lead-Gen Modes, Money/Intent Signal Harvesters, and the Offer Decider
// (append-only; see MODES.md and spec Part A)
// ---------------------------------------------------------------------------

export type LeadGenMode = 'website' | 'ai_agent' | 'instagram' | 'facebook' | 'reviews';

export type ContactabilityRung = 'C0' | 'C1' | 'C2' | 'C3' | 'C4' | 'C5';

export type ChangeSignalType =
  | 'rating_declined'
  | 'review_count_rose'
  | 'new_review_complaint_theme'
  | 'meta_ad_campaign_started'
  | 'meta_ad_campaign_stopped'
  | 'website_became_unreachable'
  | 'booking_system_removed'
  | 'website_redesigned'
  | 'website_recently_disappeared' | 'website_recently_launched' | 'website_quality_declined'
  | 'review_volume_increased' | 'new_negative_review' | 'review_complaint_theme_increased'
  | 'booking_path_became_broken' | 'booking_path_recovered' | 'inquiry_form_became_broken' | 'inquiry_form_recovered' | 'inquiry_path_mobile_degraded'
  | 'ads_appeared' | 'ad_activity_increased' | 'business_status_changed' | 'address_changed' | 'hours_changed'
  | 'temporal_change_detected';

export type MoneySignalType =
  | 'meta_sustained_ads' | 'meta_active_ads' | 'google_ads_pixel' | 'meta_pixel'
  | 'tiktok_pixel' | 'booking_saas' | 'ecommerce_platform' | 'aggregator_listing'
  | 'multi_branch' | 'hiring_signal' | 'review_velocity_positive'
  | 'boosted_social_posts' | 'follower_scale' | 'analytics_only' | 'high_review_volume';

export type PainSignalType =
  | 'unanswered_price_comments' | 'ads_to_weak_landing' | 'recent_negative_trend'
  | 'unanswered_negative_reviews' | 'unanswered_phone' | 'customer_reported_unreachable'
  | 'dm_to_order_language' | 'no_booking_capability'
  | 'rating_below_threshold' | 'low_review_volume_vs_cohort' | 'stalled_review_velocity'
  | 'wa_link_in_bio' | 'no_website_or_dead' | 'missing_response_badge'
  | 'inquiry_path_missing' | 'booking_path_broken' | 'inquiry_form_broken' | 'inquiry_path_mobile_failure'
  | 'no_online_booking_appointment_trade' | 'closed_evenings_evening_demand' | 'phone_only_no_digital_capture'
  | 'directional_review_pain' | 'slow_response_badge' | 'measured_capture_failure' | 'unanswered_public_questions'
  | 'form_action_broken' | 'form_delivery_unverified' | 'form_capture_at_risk' | 'embedded_widget_broken' | 'inquiry_form_mobile_broken'
  | 'demo_viewed' | 'demo_engaged' | 'demo_booking_intent';

export type SignalStrength = 'strong' | 'medium' | 'weak';

export interface HarvestedSignal {
  kind: 'money' | 'pain' | 'engagement' | 'change';
  type: MoneySignalType | PainSignalType | ChangeSignalType | string;
  strength: SignalStrength;
  weight: number;              // contribution to moneyScore/painScore
  detail: string;              // human-readable, shown to operator
  value?: unknown;             // structured payload (e.g. { activeAdCount: 4 })
  source: 'local_html' | 'apify_ad_library' | 'meta_ad_library_api' | 'places_api'
        | 'psi_api' | 'apify_maps' | 'apify_instagram' | 'apify_facebook'
        | 'instaloader' | 'cohort' | 'operator' | 'temporal_change';
  sourceUrl?: string | null;
  observedAt: string;          // ISO
  corroborated: boolean;       // true when ≥2 independent sources agree
  truthClaimIds?: string[];
  triggerId?: string;
  previousValue?: unknown;
  currentValue?: unknown;
  expiresAt?: string;
  freshness?: number;          // 0.2 to 1.0
}

/** R4/W5 — a single underlying pain cause and its clustered contribution. */
export type PainCause =
  | 'no_digital_capture'
  | 'unresponsive'
  | 'reputation_decline'
  | 'broken_path'
  | 'ad_leak'
  | 'low_demand_footprint';

export interface PainClusterBreakdown {
  cause: PainCause | string;
  label: string;
  contribution: number;
  signalTypes: string[];
  dominantType: string;
}

export interface SignalHarvestOutput {
  mode: LeadGenMode;
  signals: HarvestedSignal[];
  moneyScore: number;          // 0-100
  painScore: number;           // 0-100
  /** Decaying score for events; never folded into painScore. */
  changeScore?: number;
  /**
   * R4/W5 — per-cause pain breakdown. painScore is the sum of these
   * contributions (max within each cause cluster), not a raw weight sum.
   */
  painClusters?: PainClusterBreakdown[];
  /** Interpretation of commercial-activity evidence; never an estimate of spend. */
  moneyEvidenceQuality?: 'none' | 'weak' | 'setup_observed' | 'active_ads' | 'sustained_ads';
  moneyEvidenceSummary?: string;
  stagesCompleted: Array<'stage0_local' | 'stage1_free_external' | 'stage2_metered'>;
  skipped: Array<{ harvester: string; reason: string }>;
  /** Count of each emitted signal type before/after deduplication is observable. */
  signalEmissionCounts?: Record<string, number>;
  harvestedAt: string;
}

export interface GateResult {
  gate: 'money' | 'pain' | 'deal_value' | 'operating_status' | 'saturation';
  passed: boolean;
  reason: string;
  evidence: string[];
}

export type OfferTier = 'A' | 'B' | 'C';
export type OfferVerdict = 'pursue' | 'review' | 'deprioritize';

export interface ProofAssetSpec {
  assetType: 'reputation_scorecard' | 'annotated_site_audit' | 'demo_agent_transcript'
           | 'missed_enquiry_estimate' | 'ad_funnel_leak_diagram';
  headlineFact: string;        // must be a verifiable fact drawn from signals
  supportingFacts: string[];
  requiredSignalTypes: Array<MoneySignalType | PainSignalType>;
}

export interface OfferAssessment {
  mode: LeadGenMode;
  verdict: OfferVerdict;
  offerTier: OfferTier | null;
  primaryOffer: string;
  pitchAngle: string;          // LLM-authored, evidence-bound
  proofAssetSpec: ProofAssetSpec | null;
  estimatedDealValue: number;  // USD one-off equivalent
  monthlyFeeTarget: number;    // USD/month
  moneyScore: number;
  painScore: number;
  gateResults: GateResult[];
  confidence: number;          // 0-100, deterministic
  reasoning: string;
  evidenceUsed: string[];
  assessedAt: string;
}

export interface CohortBenchmark {
  available: boolean;
  category: string;
  city: string;
  cohortSize: number;
  medianRating: number | null;
  medianReviewCount: number | null;
  topThreeMedianRating: number | null;
  topThreeMedianReviewCount: number | null;
}

export interface ReputationScorecard {
  rating: number | null;
  reviewCount: number;
  benchmark: CohortBenchmark;
  ratingGapToCohort: number | null;
  reviewCountGapToCohort: number | null;
  reviewsNeededFor40: number | null;
  reviewsNeededFor45: number | null;
  reviewsNeededToMatchCohort: number | null;
  unansweredNegativeCount: number;
  ownerResponseCoverage: number | null;
  daysSinceLastReview: number | null;
  recentTrendDelta: number | null;   // avg(last 5) − overall avg
  crisisFlag: boolean;
  generatedAt: string;
}

// ============================================================================
// Multi-Tenant Client Layer, Grounded Conversation Engine & Channel Adapters
// ============================================================================

export type ClientStatus = 'trial' | 'active' | 'paused' | 'churned';
export type AgentMode = 'assist' | 'auto';
export type ChannelPlatform = 'whatsapp' | 'instagram' | 'facebook' | 'web';
export type ChannelStatus = 'pending' | 'connected' | 'error' | 'disabled';

export type ConversationState =
  | 'new'
  | 'qualifying'
  | 'booking'
  | 'booked'
  | 'lead_captured'
  | 'awaiting_human'
  | 'closed'
  | 'spam';

export type MessageDirection = 'inbound' | 'outbound';
export type MessageRole = 'customer' | 'agent' | 'human' | 'system';
export type MessageStatus =
  | 'received'
  | 'drafted'
  | 'pending_approval'
  | 'approved'
  | 'sent'
  | 'delivered'
  | 'read'
  | 'failed'
  | 'blocked';

export type BookingStatus = 'held' | 'confirmed' | 'cancelled' | 'no_show' | 'completed';
export type KnowledgeKind = 'service' | 'faq' | 'policy' | 'hours' | 'location' | 'pricing' | 'promo';

export interface BusinessHours {
  /** 0 = Sunday. Omit a day to mark it closed. */
  days: Record<number, { open: string; close: string; breaks?: Array<{ start: string; end: string }> }>;
  timezone: string;
}

export interface NormalizedInbound {
  platform: ChannelPlatform;
  channelExternalId: string;      // phone_number_id / ig account id / page id
  customerExternalId: string;     // wa id / ig-scoped user id
  customerName?: string | null;
  externalMessageId: string;      // for idempotency
  contentType: 'text' | 'image' | 'audio' | 'video' | 'document' | 'interactive' | 'unsupported';
  text: string | null;
  mediaUrl?: string | null;
  timestamp: string;              // ISO
  raw: unknown;
}

export interface SendResult {
  ok: boolean;
  externalMessageId?: string;
  error?: string;
  errorCode?: string | number;
  retryable: boolean;
}

export interface ToolCallRecord {
  name: string;
  args: Record<string, unknown>;
  result: unknown;
  ok: boolean;
  ms: number;
}

export interface GroundedFact {
  kind: 'price' | 'duration' | 'time_slot' | 'address' | 'phone' | 'policy' | 'service_name';
  value: string;
  sourceTool: string;
}

export interface EngineTurnResult {
  reply: string | null;
  state: ConversationState;
  toolCalls: ToolCallRecord[];
  groundedFacts: GroundedFact[];
  escalate: boolean;
  escalationReason: string | null;
  groundingViolations: string[];
  requiresApproval: boolean;
  latencyMs: number;
  detectedLanguage: 'urdu' | 'roman_urdu' | 'english' | 'mixed' | 'other';
}

export interface ClientProductMetrics {
  clientId: string;
  windowStart: string;
  windowEnd: string;
  conversations: number;
  inboundMessages: number;
  medianFirstResponseSeconds: number | null;
  containmentRate: number | null;      // resolved with no human touch
  escalations: number;
  bookingsHeld: number;
  bookingsConfirmed: number;
  confirmedBookingValue: number;       // sum of service prices in the configured client currency
  afterHoursConversations: number;
  leadsCaptured: number;
}

export interface ClientRecord {
  id: string;                          // cli_...
  businessName: string;
  category: string;
  city: string;
  country: string;
  timezone: string;
  locale: 'ur-PK' | 'en-PK' | 'en' | 'ar';
  status: ClientStatus;
  planTier: 'A' | 'B' | 'C' | null;
  monthlyFee: number | null;
  agentMode: AgentMode;
  sourceLeadId: string | null;
  escalationPhone: string | null;
  escalationEmail: string | null;
  businessHours: BusinessHours | null;
  notes: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ClientChannelRecord {
  id: string;                          // chan_...
  clientId: string;
  platform: ChannelPlatform;
  externalId: string;
  displayName: string | null;
  credentialsEncrypted: string;
  webhookVerifyToken: string | null;
  status: ChannelStatus;
  lastInboundAt: string | null;
  lastOutboundAt: string | null;
  lastErrorAt: string | null;
  lastError: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ClientServiceRecord {
  id: string;                          // svc_...
  clientId: string;
  name: string;
  description: string | null;
  durationMinutes: number;
  price: number | null;                // null = quote only
  currency: string;
  depositRequired: number | null;
  isActive: boolean;
  sortOrder: number | null;
  createdAt: string;
  updatedAt: string;
}

export interface ClientResourceRecord {
  id: string;                          // res_...
  clientId: string;
  name: string;
  type: 'staff' | 'room' | 'equipment';
  workingHours: BusinessHours | null;
  isActive: boolean;
  createdAt: string;
}

export interface ClientKnowledgeRecord {
  id: string;                          // kb_...
  clientId: string;
  kind: KnowledgeKind;
  title: string | null;
  body: string;
  structured: Record<string, unknown> | null;
  language: 'ur' | 'en' | 'mixed';
  isActive: boolean;
  version: number;
  embedding: number[] | null;
  embeddingModel: string | null;
  sourceType: 'operator' | 'website_crawl' | 'imported';
  updatedBy: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ConversationRecord {
  id: string;                          // conv_...
  clientId: string;
  channelId: string;
  platform: ChannelPlatform;
  customerExternalId: string;
  customerName: string | null;
  customerPhone: string | null;
  locale: string | null;
  state: ConversationState;
  detectedIntent: string | null;
  assignedTo: string | null;
  firstInboundAt: string | null;
  firstResponseAt: string | null;
  lastInboundAt: string | null;
  lastOutboundAt: string | null;
  humanTakeoverAt: string | null;
  serviceWindowExpiresAt: string | null;
  escalationCount: number;
  messageCount: number;
  closedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface MessageRecord {
  id: string;                          // msg_...
  conversationId: string;
  clientId: string;
  direction: MessageDirection;
  platform: ChannelPlatform;
  externalMessageId: string | null;
  role: MessageRole;
  contentType: string;
  body: string | null;
  mediaUrl: string | null;
  toolCalls: ToolCallRecord[] | null;
  groundedFacts: GroundedFact[] | null;
  status: MessageStatus;
  approvedBy: string | null;
  approvedAt: string | null;
  sentAt: string | null;
  failureReason: string | null;
  latencyMs: number | null;
  createdAt: string;
}

export interface BookingRecord {
  id: string;                          // bkg_...
  clientId: string;
  conversationId: string | null;
  serviceId: string;
  resourceId: string | null;
  customerName: string | null;
  customerPhone: string | null;
  startAt: string;
  endAt: string;
  status: BookingStatus;
  holdExpiresAt: string | null;
  priceQuoted: number | null;
  source: 'ai_agent' | 'human' | 'manual';
  notes: string | null;
  cancelledReason: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface InboundEventRecord {
  id: string;                          // evt_...
  platform: ChannelPlatform;
  externalEventId: string;
  signatureVerified: boolean;
  channelExternalId: string | null;
  payload: unknown;
  status: 'queued' | 'processing' | 'done' | 'failed' | 'duplicate';
  attempts: number;
  lastError: string | null;
  receivedAt: string;
  processedAt: string | null;
}

export interface EscalationRecord {
  id: string;                          // esc_...
  clientId: string;
  conversationId: string;
  reason: string;
  triggeredBy: 'rule' | 'customer_request' | 'grounding_failure' | 'operator';
  resolvedAt: string | null;
  resolvedBy: string | null;
  createdAt: string;
}

export type ProofAssetType =
  | 'reputation_scorecard' | 'annotated_site_audit' | 'demo_agent_transcript'
  | 'missed_enquiry_estimate' | 'ad_funnel_leak_diagram';

export type ProofAssetStatus = 'draft' | 'published' | 'expired' | 'revoked';
export type DemoAgentStatus = 'draft' | 'published' | 'expired' | 'converted';

export interface ProofFact {
  label: string;
  value: string;
  /** Must reference a HarvestedSignal type or a named deterministic computation. */
  derivedFrom: string;
  isEstimate: boolean;
  assumption?: string;   // REQUIRED when isEstimate is true
  observedAt: string;
}

export interface ProofAssetRecord {
  id: string;
  leadId: string;
  mode: LeadGenMode;
  assetType: ProofAssetType;
  slug: string;
  status: ProofAssetStatus;
  headline: string;
  facts: ProofFact[];
  html: string;
  viewCount: number;
  firstViewedAt: string | null;
  lastViewedAt: string | null;
  expiresAt: string;
  createdAt: string;
}

export interface DemoAgentRecord {
  id: string;
  leadId: string;
  demoClientId: string;
  slug: string;
  status: DemoAgentStatus;
  businessNameSnapshot: string;
  serviceCount: number;
  knowledgeCount: number;
  viewCount: number;
  visitorSessionCount: number;
  messageCount: number;
  reachedBookingIntent: boolean;
  firstViewedAt: string | null;
  lastViewedAt: string | null;
  expiresAt: string;
  createdAt: string;
}

export type ReviewRequestStatus = 'queued' | 'sent' | 'clicked' | 'completed' | 'suppressed' | 'failed';
export type CampaignStatus = 'draft' | 'awaiting_approval' | 'running' | 'paused' | 'completed' | 'cancelled';

export interface CalibrationStat {
  dimension: 'mode' | 'offer_tier' | 'signal_type' | 'category';
  key: string;
  contacted: number;
  replied: number;
  won: number;
  replyRate: number | null;
  winRate: number | null;
  /** Wilson score lower bound at 95% — used instead of raw rate for ranking. */
  replyRateLowerBound: number | null;
  winRateLowerBound: number | null;
  sufficientSample: boolean;
}

export interface WeightProposal {
  signalType: MoneySignalType | PainSignalType;
  currentWeight: number;
  proposedWeight: number;
  rationale: string;
  supportingSample: number;
  liftVsBaseline: number | null;
}

export interface CalibrationReport {
  id: string;
  generatedAt: string;
  windowStart: string;
  windowEnd: string;
  stats: CalibrationStat[];
  proposals: WeightProposal[];
  dealValueMae: number | null;   // |estimatedDealValue − actual monthlyFee×12| for won leads
  status: 'proposed' | 'applied' | 'rejected';
  appliedAt: string | null;
  appliedBy: string | null;
}

export interface CaseStudySnippet {
  id: string;
  clientId: string;
  category: string;
  city: string;
  anonymisedLabel: string;      // e.g. "a dental clinic in Lahore"
  metricSentence: string;       // one verifiable sentence
  windowStart: string;
  windowEnd: string;
  approvedBy: string | null;
  approvedAt: string | null;
  isActive: boolean;
  createdAt: string;
}
