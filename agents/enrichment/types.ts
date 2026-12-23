import {
  WebsiteExistenceStatus,
  EnrichmentFeatureDetections,
  ContactDiscoveryEvidence,
  JsonLdBusinessData,
  BestContactRoute,
  InquiryPathAudit,
  FormEndpoint,
  EmbeddedFormWidget,
  SiteTool,
  UnreadReason,
} from '../../src/types';

export interface ScrapedSignals {
  hasWebsite: boolean;
  websiteExistenceStatus: WebsiteExistenceStatus;
  sslStatus: 'https' | 'https_invalid_certificate' | 'http_only' | 'none' | 'unknown';
  sslVerified?: boolean;
  fetchSucceeded: boolean;
  unreadReason?: UnreadReason;
  statusCode?: number;
  mobileOptimizedHint: boolean;
  mobileDetectionStatus?: 'responsive' | 'not_detected' | 'uncertain';
  staleYearDetected: number | null;
  hasBookingOrPayment: boolean;
  bookingDetectionStatus?: 'present' | 'not_detected' | 'uncertain';
  bookingProvider?: string | null;
  inquiryPathAudit?: InquiryPathAudit;
  detectedSocials: string[];
  detectedSocialUrls?: string[];
  detectedEmail: string | null;
  emailEvidence?: string[];
  contactDiscovery?: {
    emails: ContactDiscoveryEvidence[];
    phones: ContactDiscoveryEvidence[];
    contactPages: string[];
    contactForms: string[];
    bookingLinks?: string[];
    formEndpoints?: FormEndpoint[];
    embeddedFormWidgets?: EmbeddedFormWidget[];
    whatsappLinks: string[];
    researchedAt: string;
  };
  serviceOfferings?: string[];
  jsonLdData?: JsonLdBusinessData | null;
  bestContactRoute?: BestContactRoute;
  rawTextSample: string;
  heuristicFlags: string[];
  features: EnrichmentFeatureDetections;
  seoData: {
    title: string | null;
    metaDescription: string | null;
    h1: string | null;
    hasCanonical: boolean;
    hasSchemaOrg: boolean;
  };
  /** Tools the site loads: booking, chat, call tracking, text-back and so on. */
  siteTools?: SiteTool[];
  adTags?: { googleAds: boolean; metaPixel: boolean; tiktokPixel: boolean };
  /** Name of the owner, only when the site or its business data says who it is. */
  ownerName?: string | null;
  /** The site promises 24/7 or emergency service. */
  promisesEmergencyService?: boolean;
  detectedAdSpend: boolean;
  detectedEcommercePlatform: string | null;
  hiringSignal: boolean;
  socialPlatformCount: number;
  linkHubWebsite?: string | null;
  pageCount?: number;
  pageTypes?: string[];
  internalLinkCount?: number;
  accessibilityScore?: number;
  accessibilityDeficiencies?: string[];
  promptInjectionDetected?: boolean;
  securityWarnings?: string[];
  contentLanguage?: 'english' | 'mixed' | 'non_english_or_unknown';
  featureDetectionConfidence?: number;
  featureDetectionWarning?: string;
  performanceTiming?: {
    responseMs: number;
    domContentLoadedMs: number;
    totalMs: number;
  };
  pageSpeed?: {
    performanceScore?: number;
    accessibilityScore?: number;
    seoScore?: number;
    bestPracticesScore?: number;
    fetchedAt: string;
  };
}

export interface HeadlessBrowserResult {
  html: string;
  finalUrl: string;
  /** HTTP status of the page itself. */
  status?: number;
  /** Every address the page asked for: scripts, tags and widgets. */
  requestedUrls?: string[];
  tlsError?: boolean;
  performanceTiming?: ScrapedSignals['performanceTiming'];
}
