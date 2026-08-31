import {
  RawLeadData,
  ClassifiedContactLink,
  SocialContactLinkType,
} from '../../src/types';

export interface ExtractedBioContacts {
  contactLinks: ClassifiedContactLink[];
  directWebsite: string | null;
  directPhone: string | null;
  directWhatsApp: string | null;
  directEmail: string | null;
  bookingUrl: string | null;
  bookingProvider: string | null;
}

export interface ExtractedProfileCandidate {
  platform: 'instagram' | 'facebook';
  handle: string;
  url: string;
  profileUrl: string;
  sourceUrl: string;
  name: string;
  snippet: string;
  followerEstimate: 'low' | 'medium' | 'high';
  followerCount?: number;
  hasLinktree: boolean;
  externalUrls: string[];
  bioText: string;
  lastPostDate?: string | null;
  activityStatus: 'active' | 'stale' | 'unknown';
}

export interface SocialCacheEntry {
  results: ExtractedProfileCandidate[];
  cachedAt: number;
}

export interface EvaluatedSocialCandidate {
  candidate: ExtractedProfileCandidate;
  contacts: ExtractedBioContacts;
  signals: {
    nameMatch: boolean;
    geoMatch: boolean;
    contactSignal: boolean;
    commercialSignal: boolean;
  };
  signalCount: number;
  isAccepted: boolean;
  nearMissReason?: string;
  rankScore: number;
}

export type SocialDiscoveryList = RawLeadData[] & {
  nearMisses: Array<{ candidate: RawLeadData; reason: string }>;
  failures: Array<{ query: string; provider: string; error: string }>;
};
