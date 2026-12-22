import { EligibilityAssessment, EligibilityDecision, EligibilityEvidenceRef, OperatingStatus, RawLeadData } from '../../src/types';

export interface FinderInput {
  researchOnly?: boolean;
  category: string;
  city: string;
  /** Country is required so same-name cities cannot silently resolve elsewhere. */
  country: string;
  limit?: number;
  candidatePoolSize?: number;
  verificationPoolSize?: number;
  outputLimit?: number;
  nearMissLimit?: number;
  runId?: string;
  onProgress?: (message: string, data?: Record<string, unknown>) => void;
  shouldCancel?: () => Promise<boolean>;
}

export interface FinderFailureState {
  query: string;
  code: string;
  message: string;
}

export type FinderLeadList = RawLeadData[] & {
  nearMisses: RawLeadData[];
  failures: FinderFailureState[];
};

export interface CandidatePrequalification {
  accepted: boolean;
  score: number;
  reasons: string[];
}

export interface CategoryValidationResult {
  isDisqualified: boolean;
  isMatch: boolean;
  isUnverified: boolean;
  confidence: number;
  matchedTerms: string[];
  reason?: string;
}

export interface GeographyValidationResult {
  status: 'verified' | 'probable' | 'uncertain' | 'outside_area';
  reason?: string;
}

export interface EligibilityEvidenceContext {
  phone?: string;
  businessStatus?: RawLeadData['businessStatus'];
  userRatingsTotal?: number;
  rating?: number;
  estimatedPopularity?: number | null;
}
