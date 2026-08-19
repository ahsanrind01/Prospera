export type GoldenEligibility = 'eligible' | 'excluded' | 'needs_review';
export type GoldenLevel = 'low' | 'medium' | 'high' | 'unknown';
export type GoldenWebsiteQuality = 'none' | 'poor' | 'decent' | 'good' | 'excellent' | 'uncertain';
export type GoldenLeadQuality = 'reject' | 'low' | 'borderline' | 'qualified' | 'high_priority';
export type GoldenOutreachChannel = 'email' | 'phone' | 'whatsapp' | 'social_dm' | 'none';

export type GoldenDatasetTier = 'adjudicated' | 'reviewed' | 'provisional' | 'synthetic';

export type GoldenAblationTarget =
  | 'arbiter'
  | 'buyer_intelligence'
  | 'social_enrichment'
  | 'web_search'
  | 'eligibility'
  | 'deduplication'
  | 'full_system';

export type AblationVariant =
  | 'full'
  | 'without_arbiter'
  | 'without_buyer_intelligence'
  | 'without_social_enrichment'
  | 'without_web_search'
  | 'without_eligibility'
  | 'without_deduplication';

export interface GoldenEvidence {
  field: string;
  source: 'directory' | 'website_crawl' | 'social_profile' | 'search_result' | 'operator_observation' | 'outcome';
  observed: string;
  confidence: 'low' | 'medium' | 'high';
}

export interface GoldenDedupeInfo {
  duplicateGroupId: string;
  pairId?: string;
  expectedRelationship: 'exact_duplicate' | 'same_brand_different_location' | 'rebranded_same_entity' | 'distinct_entities';
  matchEvidence: string[];
  shouldMerge: boolean;
  canonicalId?: string;
}

export interface GoldenLabels {
  schemaVersion: 2;
  tier: GoldenDatasetTier;
  eligibility: GoldenEligibility;
  websiteQuality: GoldenWebsiteQuality;
  buyingIntent: GoldenLevel;
  commercialValue: GoldenLevel;
  decisionMakerAccess: GoldenLevel;
  reachability: GoldenLevel;
  overallLeadQuality: GoldenLeadQuality;
  scoreRange: { min: number; max: number };
  outreachAngle: {
    allowed: boolean;
    primary: string | null;
    prohibitedClaims: string[];
    channel?: GoldenOutreachChannel;
    decisionMakerRole?: string | null;
    evidenceRequiredBeforeContact?: string[];
  };
  evidence: GoldenEvidence[];
  annotation: {
    reviewerIds: string[];
    reviewedAt: string;
    adjudicated: boolean;
    provisional: boolean;
    sourceSnapshotId: string;
  };
  /** Groups controlled variants of the same synthetic business. */
  scenarioGroupId?: string;
  scenarioVariant?: string;
  scenarioPurpose?: string;
  ablationTarget?: GoldenAblationTarget;
  dedupeInfo?: GoldenDedupeInfo;
}
