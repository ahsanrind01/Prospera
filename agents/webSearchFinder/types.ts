import {
  SearchProviderName,
  SearchProviderOutcomeStatus,
  JsonLdBusinessData,
  SocialPlatform,
} from '../../src/types';

export interface SearchResultItem {
  resultId: string;
  provider: SearchProviderName;
  query: string;
  rank: number;
  title: string;
  url: string;
  snippet: string;
  retrievedAt: string;
  pageContent?: string;
  contentProvider?: 'tavily' | 'firecrawl' | 'search_snippet' | 'direct_fetch';
  pageType?:
    | 'official_homepage'
    | 'contact_page'
    | 'directory_page'
    | 'social_page'
    | 'booking_page'
    | 'closed_business'
    | 'article'
    | 'listicle'
    | 'pdf'
    | 'unknown';
  verificationStatus?:
    | 'verified'
    | 'unverified'
    | 'parked_domain'
    | 'unrelated_redirect'
    | 'directory_listing'
    | 'closed_business'
    | 'no_content'
    | 'timeout'
    | 'error';
  verificationFailureReason?: string;
  extractedContacts?: {
    phone?: string | null;
    email?: string | null;
    whatsapp?: string | null;
    bookingUrl?: string | null;
    jsonLd?: JsonLdBusinessData | null;
    socialLinks?: Array<{ platform: SocialPlatform; url: string; source: 'website' | 'search' }>;
  };
}

export interface SearchProviderResponse {
  provider: SearchProviderName;
  status: SearchProviderOutcomeStatus;
  query: string;
  results: SearchResultItem[];
  error?: string;
  statusCode?: number;
  latencyMs: number;
  creditsUsed?: number;
  retrievedAt: string;
}

export interface PageTypeClassification {
  pageType: SearchResultItem['pageType'];
  disqualificationReason?: string | null;
  isDisqualified: boolean;
}

export interface CacheEntry {
  response: SearchProviderResponse;
  cachedAt: number;
  parserVersion: string;
}
