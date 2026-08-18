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
  status: LeadStatus;
  lostReason?: LostReason | string | null;
  notes?: string | null;
  contactedAt?: string | null;
  repliedAt?: string | null;
  meetingAt?: string | null;
  proposalAt?: string | null;
  closedAt?: string | null;
  updatedAt: string;
}

export type AgentRole = 'finder' | 'enrichment' | 'buyer_intelligence' | 'scoring' | 'arbiter' | 'drafting' | 'human_gate';

export type WebsiteQuality = 'none' | 'poor' | 'decent' | 'good' | 'excellent';

export type OutreachChannel = 'whatsapp' | 'email';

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
  category: 'technical' | 'mobile' | 'conversion' | 'trust' | 'local_seo' | 'commercial';
  evidence: string;
  source: string;
  confidence: 'low' | 'medium' | 'high';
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
  };
  openingHours?: { day: string; hours: string }[];
  businessStatus?: 'OPERATIONAL' | 'CLOSED_TEMPORARILY' | 'CLOSED_PERMANENTLY';
  priceLevel?: string;
  popularTimesAvailable?: boolean;
  googleMapsUrl?: string;
  thumbnailUrl?: string;
  discoverySource?: 'apify_google_maps' | 'geoapify_fallback' | 'geoapify' | 'social_first' | 'web_search';
  discoveryQuery?: string;
  discoveryEvidence?: string[];
  socialProfile?: {
    platform: 'instagram' | 'facebook';
    followerCount?: number;
    bio?: string;
    isVerified?: boolean;
    lastPostDate?: string;
    linkedWebsiteOrContact?: string;
    dataSource: 'apify' | 'instaloader_local' | 'web_search_estimate';
  };
}

export interface EnrichmentOutput {
  // Existing fields for 100% backward compatibility
  hasWebsite: boolean;
  websiteQuality: WebsiteQuality;
  signals: string[];
  summary: string;
  detectedSocials?: string[];
  detectedEmail?: string | null;
  sslStatus?: 'https' | 'http_only' | 'none';
  mobileOptimizedHint?: boolean;
  staleYearDetected?: number | null;
  hasBookingOrPayment?: boolean;

  // New Deep Sales-Oriented Website Audit Fields
  websiteExistenceStatus?: WebsiteExistenceStatus;
  commercialGaps?: string[];
  conversionGaps?: string[];
  trustGaps?: string[];
  technicalGaps?: string[];
  seoGaps?: string[];
  recommendedImprovements?: string[];
  websiteOpportunitySummary?: string;
  detectedFeatures?: EnrichmentFeatureDetections;
  evidence?: EnrichmentEvidence[];

  // Commercial Intent & Budget Signals
  detectedAdSpend?: boolean;
  detectedEcommercePlatform?: string | null;
  hiringSignal?: boolean;
  socialPlatformCount?: number;
}

export interface BuyerIntelligenceEvidence {
  claim: string;
  source: string;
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
}

export type SalesPriority = 'P1' | 'P2' | 'P3' | 'P4' | 'REJECT';

export interface ScoringDimension {
  score: number;
  max: number;
  reasoning: string;
  evidence: string[];
  confidence: 'low' | 'medium' | 'high';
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
  evidenceConfidence: number;// Deterministic evidence confidence (0-100)
  priority: SalesPriority;   // P1 | P2 | P3 | P4 | REJECT
  reasoning: string;
  industryProfile?: string;  // e.g. "roof" | "dental" | "cafe" | "law" | "hotel"
}

export interface ArbiterOutput {
  agrees: boolean;
  adjustedScore: number | null; // populated when agrees === false
  adjustedPriority?: SalesPriority;
  reasoning: string;
  flags?: string[];
  breakdown?: Partial<ScoringBreakdown>;
  needScore?: number;        // legacy sub-scores
  viabilityScore?: number;
  reachabilityScore?: number;
  fitScore?: number;
  timingScore?: number;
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
  rejectedAt?: string | null;
  errorMessage?: string | null;
  createdAt: string;
  updatedAt: string;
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
  possibleDuplicateUnresolved?: boolean;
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
}
