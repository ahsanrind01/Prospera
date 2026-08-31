import { HarvestedSignal } from '../../src/types';

/**
 * Shared DTOs for the signal harvesters that are not part of the global
 * `src/types.ts` contract. Signal outputs themselves use `HarvestedSignal`.
 */

/** Result of a Meta Ad Library lookup for one business (deterministic match). */
export interface AdLibraryLookupResult {
  matched: boolean;
  matchConfidence: number;          // 0-1
  activeAdCount: number;
  earliestActiveStart: string | null;
  sustainedDays: number | null;
  landingUrls: string[];
  adTexts: string[];
  snapshotUrls: string[];
  source: Extract<HarvestedSignal['source'], 'apify_ad_library' | 'meta_ad_library_api'>;
  observedAt: string;
  skipReason?: string;
  nextReviewAt?: string | null;
  bucketUsed?: string | null;
  experimentSampled?: boolean;
  actualCostUsd?: number | null;
  provenance?: {
    actorId?: string;
    runId?: string | null;
    query?: string;
    country?: string;
  };
}

/** An advertiser surfaced by keyword discovery (drives `ai_agent` mode). */
export interface AdvertiserCandidate {
  pageName: string;
  pageId: string;
  pageUrl: string;
  landingUrls: string[];
  activeAdCount: number;
  adTexts: string[];
  city?: string | null;
  country?: string | null;
  actualCostUsd?: number | null;
  observedAt?: string;
}

/** Authoritative Google Places (New) verification, replacing Apify estimates. */
export interface PlaceVerification {
  available: boolean;
  placeId: string | null;
  /** OPERATIONAL | CLOSED_TEMPORARILY | CLOSED_PERMANENTLY | null */
  businessStatus: string | null;
  rating: number | null;
  userRatingCount: number | null;
  priceLevel: string | null;
  websiteUri: string | null;
  nationalPhoneNumber: string | null;
  source: 'places_api';
  observedAt: string;
}
