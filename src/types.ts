import type { ChangeSignalType, MoneySignalType, PainSignalType } from '../lib/signals/signalList';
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
  /** The address belongs to one person who may decide, not to a shared inbox. */
  person?: boolean;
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

export type AgentRole = 'finder' | 'enrichment' | 'signal_harvest' | 'contact_strategy' | 'scoring' | 'drafting' | 'human_gate';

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

/** 'none' means that no website works, 'unknown' that there is one and it could not be read. */
export type WebsiteQuality = 'none' | 'poor' | 'decent' | 'good' | 'excellent' | 'unknown';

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
}

export type OutreachChannel = 'whatsapp' | 'email';

export type ContactVerificationStatus = 'missing' | 'present_unverified' | 'syntactically_valid' | 'invalid' | 'provider_verified' | 'operator_verified';

export interface ContactVerification {
  phone: ContactVerificationStatus;
  email: ContactVerificationStatus;
  whatsapp: ContactVerificationStatus;
  hasUsablePath: boolean;
  hasActuallyVerifiedPath: boolean;
  reason: string;
  phoneNormalized?: string | null;
  phoneLineType?: 'mobile' | 'landline' | 'voip' | 'unknown' | null;
  phoneValid?: boolean | null;
  emailDomain?: string | null;
  emailSource?: string | null;
  /** Which address a checking service confirmed, when, and where the address came from. */
  emailConfirmed?: { address: string; at: string; record?: ContactResearchRecord; evidence?: ContactDiscoveryEvidence | null };
  entityMatch?: 'matched' | 'partial' | 'unmatched' | 'unknown';
}

export interface ContactDiscoveryEvidence {
  value: string;
  kind: 'email' | 'phone' | 'contact_page' | 'contact_form' | 'whatsapp';
  sourceUrl: string;
  source: 'official_site' | 'directory' | 'social_bio' | 'link_hub' | 'json_ld' | 'web_search' | 'search' | 'hunter' | 'prospera_inference';
  observedAt: string;
  match: 'official_domain' | 'business_page' | 'unverified';
  viaWhatsApp?: boolean;
  channel?: string;
}

/** One question asked while looking for an address, and its answer. */
export interface ContactResearchRecord {
  provider: 'dns' | 'quickemailverification' | 'zerobounce' | 'hunter' | SearchProviderName;
  status: 'completed' | 'skipped' | 'failed';
  email?: string | null;
  emailStatus?: 'unknown' | 'valid' | 'invalid' | 'catch_all' | 'disposable' | null;
  evidence: string[];
  observedAt: string;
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
  /** Owner or founder named in the site's structured data. */
  ownerName?: string | null;
}

export type SearchProviderName = 'tavily' | 'duckduckgo' | 'serpapi' | 'firecrawl';

export interface FieldProvenanceRef {
  value: string;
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

export type OperatingStatus = 'operational' | 'temporarily_closed' | 'permanently_closed' | 'unknown';
export type ProcurementModel = 'local_owner' | 'manager' | 'franchise' | 'centralized' | 'formal_tender' | 'unknown';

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
  provider?: 'apify' | 'serpapi' | 'browser' | 'search_provider' | 'operator' | null;
  actorId?: string | null;
  runId?: string | null;
  datasetId?: string | null;
  datasetItemId?: string | null;
  sourceUrl?: string | null;
  observedAt: string;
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

/** A social page that a search before December 2026 found. Newer leads only have `socialLinks`. */
export interface SocialProfile {
  platform: SocialPlatform;
  handle?: string;
  profileUrl?: string;
  canonicalUrl?: string;
  bio?: string;
  identityStatus?: string;
}

export interface RawLeadData {
  placeId: string;
  name: string;
  address: string;
  phone: string;
  email?: string | null;
  website: string | null;
  lat?: number;
  lon?: number;
  /** Google rating, and the number of reviews behind it. */
  rating?: number;
  userRatingsTotal?: number;
  types?: string[];
  city?: string;
  /** Search context is not an observed street address. */
  searchCityContext?: string;
  /** Requested search term; only promote category after entity-level matching. */
  requestedCategory?: string;
  category?: string;
  isSynthetic?: boolean;
  possibleDuplicateUnresolved?: boolean;
  categoryUnverified?: boolean;
  verificationStatus?: 'observed' | 'unverified' | 'directory_verified' | 'web_unverified' | 'social_unverified' | 'needs_review' | 'operator_verified';
  verificationReasons?: string[];
  entityType?: EntityType;
  commercialEligibility?: CommercialEligibility;
  eligibilityConfidence?: number;
  eligibilityReasons?: string[];
  eligibilityEvidence?: string[];
  operatingStatus?: OperatingStatus;
  procurementModel?: ProcurementModel;
  /** Only on leads that were found on social pages, before December 2026. */
  socialDiscovery?: {
    instagramHandle?: string | null;
    identityStatus?: string;
    identityEvidence?: string[];
    extractedContactLinks?: Array<{ url: string; type: string; label?: string }>;
  };
  openingHours?: { day: string; hours: string }[];
  businessStatus?: 'OPERATIONAL' | 'CLOSED_TEMPORARILY' | 'CLOSED_PERMANENTLY';
  googleMapsUrl?: string;
  /** Online booking that Google shows for the business. Its own site may not mention it. */
  bookingLink?: string | null;
  /** A page of links (Linktree and the like) that Google lists in place of a website. */
  linkPage?: string | null;
  /** An ad of this business that Google showed. Missing means only that none was seen. */
  googleAds?: { kind?: 'local_services' | 'search' | 'maps'; detail: string; sourceUrl: string | null; observedAt: string } | null;
  /** The service that found it, for example `serpapi` or `apify_google_maps`. */
  discoverySource?: string;
  discoverySources?: string[];
  discoveryQuery?: string;
  country?: string;
  socialLinks?: Array<{
    platform: 'facebook' | 'instagram' | 'tiktok' | 'youtube' | 'x' | 'linkedin';
    url: string;
    source: 'directory' | 'website' | 'search';
  }>;
  sourceObservations?: LeadSourceObservation[];
  /** The service that the user chose for this business. It wins over the one that the app would choose. */
  pickedService?: ServiceId | null;
  /** Questions about this business that the user has answered with "go on". They are not asked again. */
  answeredQuestions?: string[];
  /** Addresses that sent our email back. They are never used again, also when the website still shows them. */
  bouncedEmails?: string[];
  socialProfile?: SocialProfile;
  socialProfiles?: SocialProfile[];
  contactDiscovery?: EnrichmentOutput['contactDiscovery'];
  contactVerification?: ContactVerification;
  publicReviewSnippets?: PublicReviewSnippet[];
  reviewMonitoring?: ReviewMonitoringState;
  decisionMakerResearch?: {
    name: string;
    role: string;
    confidence: number;
    evidence: string;
    sourceUrl: string | null;
    observedAt: string;
  };
  serviceOfferings?: string[];
  jsonLdData?: JsonLdBusinessData;
  bookingProvider?: string | null;
  fieldProvenance?: {
    name?: FieldProvenanceRef;
    phone?: FieldProvenanceRef;
    address?: FieldProvenanceRef;
    website?: FieldProvenanceRef;
  };
  visualAudit?: VisualAuditOutput;
}

export type SiteToolKind = 'text_back' | 'call_tracking' | 'field_service' | 'lead_marketplace' | 'chat' | 'booking' | 'form' | 'payments';

/** A known tool found in the code of a business's website. */
export interface SiteTool {
  name: string;
  kind: SiteToolKind;
}

/** 'gone' means that the address leads nowhere (not found, or no such domain). Only that is proof of a dead site. */
export type UnreadReason = 'gone' | 'server_error' | 'robots' | 'blocked' | 'certificate' | 'no_answer';

/** What the website shows about the work in the office and about the software of the business. */
export interface SoftwareClues {
  /** Forms to print and fill in by hand. */
  paperForms: Array<{ label: string; url: string }>;
  googleForm: { label: string | null; url: string } | null;
  /** The words that ask people to send a filled-in form back. */
  formsByEmail: string | null;
  /** An office job that the site offers. */
  officeJob: string | null;
  /** A login for customers at the business's own address. */
  portal: string | null;
  appStoreIds: string[];
  playStoreIds: string[];
  /** The version of WordPress that the page names. */
  wordpress: string | null;
}

export interface OwnApp {
  name: string;
  publisher: string | null;
  /** The business publishes the app itself. An app from a booking company cannot be changed by us. */
  publishedByThem: boolean;
  url: string;
  rating: number | null;
  ratingCount: number;
  updatedAt: string | null;
  complaints: Array<{ kind: 'faulty' | 'hard_to_use'; quote: string; rating: number; publishedAt: string | null }>;
  observedAt: string;
}

export interface EnrichmentOutput {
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
  mobileDetectionStatus?: 'responsive' | 'not_detected' | 'uncertain';
  bookingDetectionStatus?: 'present' | 'not_detected' | 'uncertain';
  inquiryPathAudit?: InquiryPathAudit;
  bookingProvider?: string | null;
  contactDiscovery?: {
    emails: ContactDiscoveryEvidence[];
    phones: ContactDiscoveryEvidence[];
    contactPages: string[];
    contactForms: string[];
    bookingLinks?: string[];
    whatsappLinks: string[];
    /**
     * Extracted `<form action>` endpoints. Each describes how a form on
     * the page actually delivers a submission so its endpoint can be probed and
     * risky-capture patterns (mailto-only, no action, cross-origin dead handler)
     * can be flagged.
     */
    formEndpoints?: FormEndpoint[];
    /**
     * Embedded third-party form/booking widget URLs: Typeform, JotForm,
     * Google Forms, Wufoo, HubSpot forms, Calendly, etc. Extracted from iframe
     * src / script src so a broken or removed embed becomes probeable.
     */
    embeddedFormWidgets?: EmbeddedFormWidget[];
    researchedAt: string;
  };
  serviceOfferings?: string[];
  jsonLdData?: JsonLdBusinessData;
  contactResearch?: ContactResearchRecord[];

  websiteExistenceStatus?: WebsiteExistenceStatus;
  /** Why no page could be read. Empty when the site was read. */
  unreadReason?: UnreadReason;
  /** A site with the same name whose phone and address did not match. While it is open, "no website" is not proven. */
  possibleWebsite?: string | null;
  websiteAudit?: WebsiteAuditScore;
  websiteQualityEvidence?: string[];
  reviewIntelligence?: ReviewIntelligence;
  detectedFeatures?: EnrichmentFeatureDetections;
  evidence?: EnrichmentEvidence[];
  truthClaimIds?: string[];
  /** The British company behind the business, from the official register. */
  company?: CompanyRecord | null;
  /** The registration number of a British company, from the register or as its website prints it. */
  companyNumber?: string | null;

  /** Tools the site loads: booking, chat, call tracking, text-back and so on. */
  siteTools?: SiteTool[];
  adTags?: { googleAds: boolean; metaPixel: boolean; tiktokPixel: boolean };
  /** Name of the owner or director, only when a source says who it is. */
  ownerName?: string | null;
  /** The site promises 24/7 or emergency service. */
  promisesEmergencyService?: boolean;
  detectedAdSpend?: boolean;
  detectedEcommercePlatform?: string | null;
  hiringSignal?: boolean;
  softwareClues?: SoftwareClues;
  /** The app of this business in a store, or null when its website links to none. */
  ownApp?: OwnApp | null;
  /** The site holds text that tries to give orders to an AI. The site's own text never reaches one. */
  promptInjectionDetected?: boolean;
  contentLanguage?: 'english' | 'mixed' | 'non_english_or_unknown';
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
    pages: Array<{ url: string; pageType: string; provider: 'native' | 'playwright' | 'firecrawl'; observedAt: string; wordCount?: number }>;
    observedAt: string;
    reason?: string;
  };
}

/** An entry in the British company register. */
export interface CompanyRecord {
  number: string;
  name: string;
  /** As the register writes it: active, dissolved, liquidation, administration and so on. */
  status: string;
  createdOn: string | null;
  /** The director who has been there longest. */
  director: string | null;
  /** How we know that this company runs this business. */
  matchedBy: 'number_on_website' | 'name_and_postcode';
  url: string;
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
  source?: 'apify_google_maps' | 'serpapi_google_maps' | 'website' | 'search' | 'operator';
}

/** The last time that reviews were read for this lead. */
export interface ReviewMonitoringState {
  lastCheckedAt?: string | null;
  /** Reviews that this check added. */
  newReviews: number;
  /** Which ones were read. The lowest rated ones say nothing about how often something happens. */
  sample?: 'lowest' | 'newest';
}

export interface ReviewQuoteEvidence {
  reviewId?: string | null;
  reviewUrl?: string | null;
  /** The sentence that states the complaint, word for word. */
  quotedText: string;
  observedAt: string;
  rating?: number;
  publishedAt?: string | null;
}

export interface ReviewTheme {
  theme: 'booking_friction' | 'unanswered_phone' | 'customer_reported_unreachable' | 'outdated_website' | 'online_ordering' | 'pricing_clarity' | 'wait_time' | 'customer_service' | 'availability' | 'office_mistakes' | 'app_problem' | 'wants_app' | 'other';
  count: number;
  confidence: number;
  examples: string[];
  evidenceUrls: string[];
  quotes?: ReviewQuoteEvidence[];
}

export interface ReviewIntelligence {
  rating: number | null;
  reviewCount: number;
  analyzedReviewCount: number;
  themes: ReviewTheme[];
  injectionWarnings: number;
  observedAt: string;
  source: 'apify_google_maps' | 'serpapi_google_maps' | 'website' | 'search' | 'operator' | 'google_reviews';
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
  categoryMismatchCount?: number;
  entityMatchConfidence?: number;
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

export type ContactStrategyChannel = 'email' | 'whatsapp' | 'phone' | 'instagram' | 'facebook' | 'linkedin' | 'contact_form' | 'website' | 'avoid';
export type ContactStrategyDecision = 'contact' | 'research_further' | 'wait' | 'avoid_outreach';
export type ContactSenderMode = 'personal' | 'agency' | 'hybrid' | 'not_configured';

export interface ManualOutreachAsset {
  type: 'phone_script' | 'contact_form_message' | 'social_dm' | 'message_sequence' | 'research_task';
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
  primaryRoute?: ContactRouteSummary;
  backupRoute?: ContactRouteSummary | null;
  suppressionState?: {
    isSuppressed: boolean;
    reason?: string;
    inCooldown: boolean;
    doNotContact: boolean;
    lastContactedAt?: string | null;
  };
}

/** Only on leads that were checked before December 2026: pictures of the website, and what an AI said about them. */
export interface VisualAuditOutput {
  analyzedAt?: string;
  screenshotPaths?: {
    desktop?: string | null;
    mobile?: string | null;
    additional?: Array<{ url?: string; title?: string; desktop?: string | null; mobile?: string | null }>;
  };
  visualQuality?: string;
  visualQualityReason?: string;
  maintenanceStatus?: string;
  photographyType?: string;
  visualDeficiencies?: string[];
  evidenceSummary?: string;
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

/** The parts of the score. The second line lists the names on leads scored before December 2026. */
export type ScorePart = 'inquiryLoss' | 'customerValue' | 'emailReach' | 'proof'
  | 'websiteOpportunity' | 'commercialValue' | 'abilityToPay' | 'buyingIntentTiming' | 'reachability' | 'decisionMakerAccess' | 'serviceFit';

export type ScoringBreakdown = Partial<Record<ScorePart, ScoringDimension>>;

export interface ScoringOutput {
  breakdown?: ScoringBreakdown;
  /** Points added or taken off after the parts, each with its reason. */
  adjustments?: Array<{ reason: string; points: number }>;
  score: number;             // 0-100
  evidenceConfidence: number;// How well the facts are proven (0-100), not a probability
  evidenceTier?: EvidenceTier;
  identityConfidence?: number;        // 0-100
  commercialFit?: number;             // 0-100
  painEvidence?: number;              // 0-100
  contactability?: ContactabilityRung;// C0-C5
  nurtureReason?: string | null;
  recheckAfter?: string | null;       // ISO date
  priority: SalesPriority;   // P1 | P2 | P3 | P4 | REJECT
  reasoning: string;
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
    /** A follow-up exists only when there is something to say. */
    touch2?: OutreachTouch;
    touch3?: OutreachTouch;
    touch4?: OutreachTouch;
  };
  languageNotes: string;
  /** Claims available to the reviewer for the generated outreach sequence. */
  evidenceClaimIds?: string[];
  /** The first email again, for the places that show only one. */
  subject?: string | null;
  message?: string;
  truthClaimIds?: string[];
  /** The user changed the text by hand, so the app does not write over it without a good reason. */
  editedAt?: string | null;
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

/** The services on swarmforge.agency, in the order of the list in lib/leadEngine/services.ts. */
export type ServiceId = 'assistant' | 'website' | 'web_app' | 'mobile_app' | 'maintenance' | 'testing' | 'ui_ux' | 'ai_feature' | 'ai_app';

export interface DecisionSummary {
  /** The service that fits this business best. Null: nothing shows what it needs. Missing: decided before December 2026. */
  service?: ServiceId | null;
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
  signalHarvest?: SignalHarvestOutput;
  offerAssessment?: OfferAssessment;
  placeId?: string | null;
  status: LeadStatus;
  disposition?: LeadDisposition;
  contactabilityGrade?: ContactabilityGrade;
  contactRoutes?: ContactRoute[];
  identityConfidence?: number;
  commercialFit?: number;
  painEvidence?: number;
  contactability?: ContactabilityRung;
  nurtureReason?: string | null;
  recheckAfter?: string | null;
  nextReviewAt?: string | null;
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
  contactStrategy?: ContactStrategyOutput;
  scoring?: ScoringOutput;
  finalScore?: number;
  tier?: ConversionTier | null;
  priority?: SalesPriority;
  draft?: DraftingOutput;
  manualOutreachAsset?: ManualOutreachAsset;
  outreachBundle?: OutreachBundle;
  salesOutcome?: SalesOutcome;
  approvedAt?: string | null;
  sentAt?: string | null;
  /** "simulated": the user sent it by hand. What became of an email that the app sent stands in its OutreachAttempt. */
  deliveryStatus?: 'not_sent' | 'simulated' | 'queued' | 'provider_accepted' | 'delivered' | 'failed' | 'suppressed';
  deliveryAttemptKey?: string | null;
  rejectedAt?: string | null;
  errorMessage?: string | null;
  createdAt: string;
  updatedAt: string;
}

/** One message to a business, or one call. */
/** The last thing that the user recorded about a lead, in case it was a mistake. */
export interface ResultUndo {
  status: LeadStatus;
  /** Where the lead stands after that. */
  back: LeadStatus;
  at: string | null;
  /** Why nobody may write to this business now. */
  reason: string | null;
  /** Why it has to stay, or null. */
  blocked: string | null;
  /** Without this step the business was never contacted. */
  forgetsContact: boolean;
}

export interface OutreachAttempt {
  idempotencyKey: string;
  /** The channel and the address, for example "email:info@example.com". */
  contactKey: string;
  leadId: string;
  channel: string;
  /**
   * What the user did by hand is "manual_recorded" ("simulated" in older
   * versions). The app's own emails go from "sending" (perhaps out already) to
   * "accepted" and "delivered". "failed" means that nobody got it.
   */
  status: string;
  createdAt: string;
  /** Only for emails that the app sent: the id at SendCorex, and the Message-ID that a follow-up answers to. */
  providerMessageId?: string | null;
  messageId?: string | null;
  /** 1 is the first email, 2 to 4 are the follow-ups. */
  touch?: number | null;
  /** What came back: bounce_hard, bounce_soft, blocked, dropped or complaint. */
  report?: string | null;
  reportedAt?: string | null;
}

/** Can the app itself send the next email to this lead? */
export type EmailSending =
  /** No SendCorex key, so everything is sent by hand. */
  | { on: false }
  /** `blocked` says why this one has to wait or has to go out by hand. */
  | { on: true; blocked: string | null; from: string; to: string | null; sentToday: number; dailyLimit: number };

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
  /** Filled in for the screens. */
  leadName?: string | null;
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

/** A business that Google showed as an advertiser. Local Services Ads show a phone number, other ads show a website. */
export interface GoogleAdvertiser {
  kind: 'local_services' | 'search';
  name: string;
  host: string;
  phone: string | null;
  rating: number | null;
  reviews: number | null;
  sourceUrl: string | null;
}

/** One trade in one place, and the searches that Google Maps was asked for it. */
export interface DiscoveryCell {
  id: string;
  category: string;
  /** The way the user reads it: "Austin, TX". */
  city: string;
  country: string;
  /** `advertisers`: who paid Google to be found there. Looked up with the first search of a month, so most searches have none. */
  searches: Array<{ term: string; at: string; found: number; added: number; advertisers?: GoogleAdvertiser[] }>;
}

/** What the user sees about a place that was searched. */
export interface SearchedPlace {
  category: string;
  place: string;
  waiting: number;
  checked: number;
  lastSearchAt: string;
  /** From when a new search can find something new. Null when it can now. */
  searchAgainAt: string | null;
}

export interface RunRecord {
  id: string;
  category: string;
  city: string;
  country: string;
  mode: LeadGenMode;
  limit: number;
  /** The lowest score that the user asked for. Later checks of the same leads keep to it. */
  minQualifyingScore?: number | null;
  status: 'idle' | 'running' | 'completed' | 'completed_degraded' | 'failed' | 'cancelled';
  totalLeadsFound: number;
  leadsProcessed: number;
  rawCandidatesDiscovered?: number;
  /** Businesses that the search found again: kept from an earlier search, or a lead already. */
  duplicatesSkipped?: number;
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
  minQualifyingScore?: number;
  mode?: LeadGenMode;
  idempotencyKey?: string;
}

/** New leads are always `reviews`. The other four are on leads of older versions. */
export type LeadGenMode = 'website' | 'ai_agent' | 'instagram' | 'facebook' | 'reviews';

export type ContactabilityRung = 'C0' | 'C1' | 'C2' | 'C3' | 'C4' | 'C5';

export type { ChangeSignalType, MoneySignalType, PainSignalType };

export type SignalStrength = 'strong' | 'medium' | 'weak';

export interface HarvestedSignal {
  kind: 'money' | 'pain' | 'engagement' | 'change';
  type: MoneySignalType | PainSignalType | ChangeSignalType | string;
  strength: SignalStrength;
  weight: number;              // contribution to moneyScore/painScore
  detail: string;              // human-readable, shown to operator
  value?: unknown;             // structured payload (e.g. { activeAdCount: 4 })
  source: 'local_html' | 'places_api' | 'psi_api' | 'apify_maps' | 'google_search' | 'app_store' | 'operator' | 'temporal_change';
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

/** One cause behind several signs, so that the same problem is not counted twice. */
export type PainCause =
  | 'no_digital_capture'
  | 'unresponsive'
  | 'reputation_decline'
  | 'broken_path'
  | 'ad_leak'
  | 'weak_website'
  | 'neglected'
  | 'manual_work'
  | 'wants_app'
  | 'app_trouble';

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
   * What each cause adds. painScore is the sum of these
   * contributions (max within each cause cluster), not a raw weight sum.
   */
  painClusters?: PainClusterBreakdown[];
  stagesCompleted: Array<'stage0_local' | 'stage1_free_external'>;
  skipped: Array<{ harvester: string; reason: string }>;
  harvestedAt: string;
}

/** Only on leads that were checked before December 2026. The report on what works still counts them. */
export interface OfferAssessment {
  offerTier?: 'A' | 'B' | 'C' | null;
  /** USD */
  estimatedDealValue?: number;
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
  /** Where the owner can check it. */
  sourceUrl?: string | null;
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
  /** "all" is the average that each signal is compared with. */
  dimension: 'all' | 'signal_type';
  key: string;
  contacted: number;
  /** Good answers only: a no does not count. */
  replied: number;
  won: number;
  replyRate: number | null;
  /** The range in which the real rate lies with 95% certainty (Wilson score). */
  replyRateLowerBound: number | null;
  replyRateUpperBound: number | null;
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
