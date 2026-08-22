import { RawLeadData, SalesPriority, SocialIdentityStatus, SocialPlatform, SocialProfile, SocialSourceTrust } from '../src/types';
import { logger } from '../lib/logger';
import { apifyBudgetTracker } from '../lib/apifyBudgetTracker';
import { settleReservation as settleProviderReservation, tryReserve as tryReserveProvider } from '../lib/providerBudgetTracker';
import {
  findSocialHandles,
  scrapeInstagramProfile,
  scrapeFacebookPage,
} from '../lib/apifySocialClient';
import { scrapeInstagramProfileLocal } from '../lib/instaloaderClient';
import { normalizeName, normalizeWebsiteHost } from '../lib/dedupe';
import { hasLobstrSocialConfiguration, scrapeLobstrSocialProfile, LobstrSocialPlatform } from '../lib/lobstrClient';

// In-memory cache for detecting multi-branch / franchise handles across leads
const seenSocialHandles = new Map<string, string[]>();

export function checkAndRegisterSharedSocialHandle(
  handleOrUrl: string,
  leadIdentifier: string,
  platform?: SocialPlatform
): { isShared: boolean; sharedWith: string[] } {
  if (!handleOrUrl || !leadIdentifier) return { isShared: false, sharedWith: [] };
  let value = handleOrUrl.toLowerCase().trim().replace(/^@/, '').replace(/[?#].*$/, '').replace(/\/+$/, '');
  try {
    const parsed = new URL(value.includes('://') ? value : `https://${value}`);
    const pathHandle = parsed.pathname.split('/').filter(Boolean).pop();
    if (pathHandle) value = pathHandle;
    if (!platform) {
      const host = parsed.hostname.replace(/^www\./, '');
      platform = host.includes('instagram') ? 'instagram' : host.includes('facebook') ? 'facebook' : undefined;
    }
  } catch {
    // Bare handles are already canonical enough for the caller-provided platform.
  }
  const canonical = `${platform || 'unknown'}:${value}`;
  const existing = seenSocialHandles.get(canonical) || [];
  if (!existing.includes(leadIdentifier)) {
    existing.push(leadIdentifier);
    seenSocialHandles.set(canonical, existing);
  }
  return {
    isShared: existing.length > 1,
    sharedWith: existing.filter((id) => id !== leadIdentifier),
  };
}

export function clearSharedSocialHandlesCache(): void {
  seenSocialHandles.clear();
}

const CLOSED_MOVED_PATTERNS: RegExp[] = [
  /\bpermanently closed\b/i,
  /\bwe'?ve moved to\b/i,
  /\bwe have moved to\b/i,
  /\bno longer accepting\b/i,
  /\bbusiness (?:is )?closed\b/i,
  /\bout of business\b/i,
  /\brelocated to\b/i,
  /\btemporarily closed\b/i,
  /\bshutting down\b/i,
  /\bclosed down\b/i,
  /\bnew location at\b/i,
  /\baccount closed\b/i,
  /\boperations ceased\b/i,
  /\bno longer in operation\b/i,
];

export function detectBusinessStatusSignalInBio(bioText?: string): 'possibly_closed_or_moved' | null {
  if (!bioText || typeof bioText !== 'string') return null;
  const lower = bioText.toLowerCase();
  for (const pattern of CLOSED_MOVED_PATTERNS) {
    if (pattern.test(lower)) {
      return 'possibly_closed_or_moved';
    }
  }
  return null;
}

const CATEGORY_VOCABULARY: Record<string, RegExp> = {
  dental: /\b(dentist|dentistry|dental|orthodont|teeth|tooth|implants?|endodont|veneers|oral surg)\b/i,
  medical: /\b(clinic|doctor|physician|health|pediatric|dermatol|surgery|hospital|therapy|physio|chiropract)\b/i,
  legal: /\b(lawyer|attorney|law firm|legal|counsel|solicitor|advocate)\b/i,
  accounting: /\b(cpa|accountant|accounting|bookkeep|tax services|audit)\b/i,
  salon_beauty: /\b(salon|hair|nails?|spa|lash|lashes|barber|facial|makeup|beauty|esthetician)\b/i,
  fitness: /\b(gym|fitness|crossfit|yoga|pilates|trainer|workout|martial arts|boxing)\b/i,
  restaurant_food: /\b(restaurant|cafe|coffee|bakery|bistro|dining|pizza|burger|bar|grill|kitchen|food)\b/i,
  auto_repair: /\b(auto repair|mechanic|tires?|brake|car repair|collision|body shop|oil change|transmission)\b/i,
  trades_construction: /\b(plumb|electrician|roofing|hvac|contractor|carpenter|painter|landscap|remodel)\b/i,
  real_estate: /\b(real estate|realtor|realty|property management|broker|homes for sale)\b/i,
};

export function checkBioCategoryConsistency(
  leadCategory: string,
  bioText: string,
  leadName?: string
): { isConsistent: boolean; bioCluster?: string; conflictReason?: string } {
  if (!leadCategory || !bioText) return { isConsistent: true };
  const lowerCat = leadCategory.toLowerCase();

  let leadCluster: string | null = null;
  for (const [cluster, regex] of Object.entries(CATEGORY_VOCABULARY)) {
    if (regex.test(lowerCat)) {
      leadCluster = cluster;
      break;
    }
  }
  // If lead category is not in one of our known distinct clusters, skip category penalty
  if (!leadCluster) return { isConsistent: true };

  // Remove the lead's own name tokens so words from the business name don't falsely trigger category matches
  let cleanBio = bioText.toLowerCase();
  if (leadName) {
    const nameTokens = normalizeName(leadName).split(/\s+/).filter((t) => t.length >= 3);
    for (const token of nameTokens) {
      cleanBio = cleanBio.replace(new RegExp(`\\b${token}\\b`, 'gi'), ' ');
    }
  }

  const bioClusters: string[] = [];
  for (const [cluster, regex] of Object.entries(CATEGORY_VOCABULARY)) {
    if (regex.test(cleanBio)) {
      bioClusters.push(cluster);
    }
  }
  // If bio does not have strong explicit category keywords, do not penalize
  if (bioClusters.length === 0) return { isConsistent: true };

  if (!bioClusters.includes(leadCluster)) {
    return {
      isConsistent: false,
      bioCluster: bioClusters[0],
      conflictReason: `Bio describes a ${bioClusters.join('/')} business, but directory category is ${leadCategory}`,
    };
  }

  return { isConsistent: true, bioCluster: leadCluster };
}

export function profileIdentityAssessment(
  lead: RawLeadData,
  handle: string,
  profile: { bio?: string; externalUrl?: string; phone?: string; address?: string },
  sourceTrust: SocialSourceTrust
): { status: SocialIdentityStatus; confidence: number; evidence: string[]; conflicts: string[]; statusSignal: 'possibly_closed_or_moved' | null } {
  const stopwords = new Set(['the', 'and', 'of', 'for', 'llc', 'ltd', 'inc', 'co', 'company', 'official', 'clinic', 'studio', 'house', 'business']);
  const nameTokens = (normalizeName(lead.name || '').match(/[a-z0-9]{3,}/g) || []).filter((token) => !stopwords.has(token));
  // Do not include the handle itself in name matching. Search handles often
  // resemble the business name and would otherwise manufacture evidence.
  const text = `${profile.bio || ''} ${profile.externalUrl || ''}`.toLowerCase();
  const matchedNameTokens = nameTokens.filter((token) => text.includes(token));
  const cityName = (lead.city || lead.searchCityContext || lead.country || '').trim().toLowerCase();
  const cityMatch = cityName.length >= 3 && text.includes(cityName);
  let websiteMatch = false;
  if (lead.website && profile.externalUrl) {
    try {
      websiteMatch = normalizeWebsiteHost(profile.externalUrl) === normalizeWebsiteHost(lead.website);
    } catch {
      websiteMatch = false;
    }
  }
  const profileTokens: string[] = normalizeName(profile.bio || '').match(/[a-z0-9]{3,}/g) || [];
  const distinctiveNameTokens = nameTokens.filter((token) => !['clinic', 'studio', 'house', 'official', 'business'].includes(token));
  const exactNameInBio = distinctiveNameTokens.length >= 2 && distinctiveNameTokens.every((token) => profileTokens.includes(token));
  const conflicts: string[] = [];
  if (profile.phone && lead.phone && profile.phone.replace(/\D/g, '').slice(-7) !== lead.phone.replace(/\D/g, '').slice(-7)) conflicts.push('Profile phone conflicts with lead phone');
  if (profile.address && cityName && !profile.address.toLowerCase().includes(cityName)) conflicts.push('Profile address does not reference the target city');

  // Addition 2: Closed/Moved status signal in bio
  const statusSignal = detectBusinessStatusSignalInBio(profile.bio);
  if (statusSignal === 'possibly_closed_or_moved') {
    conflicts.push('Bio indicates business may be permanently closed or relocated');
  }

  // Addition 3: Category consistency check
  const categoryCheck = checkBioCategoryConsistency(lead.category || '', profile.bio || '', lead.name);
  if (!categoryCheck.isConsistent && categoryCheck.conflictReason) {
    conflicts.push(categoryCheck.conflictReason);
  }

  let confidence = 0;
  if (sourceTrust === 'official_website') confidence += 35;
  else if (sourceTrust === 'operator_verified') confidence += 50;
  else if (sourceTrust === 'directory') confidence += 10;
  else if (sourceTrust === 'search') confidence += 5;
  if (websiteMatch) confidence += 35;
  if (exactNameInBio) confidence += 20;
  else if (matchedNameTokens.length >= 2) confidence += 12;
  else if (matchedNameTokens.length === 1) confidence += 4;
  if (cityMatch) confidence += 10;
  if (categoryCheck.isConsistent && categoryCheck.bioCluster) {
    confidence += 10;
  }
  confidence = Math.max(0, Math.min(100, confidence - conflicts.length * 30));

  const evidence = [
    sourceTrust === 'official_website' ? 'Profile URL was found on the lead website' : '',
    sourceTrust === 'directory' ? 'Profile URL came from a directory/listing source' : '',
    matchedNameTokens.length ? `Profile text matched business-name token(s): ${matchedNameTokens.join(', ')}` : '',
    cityMatch ? `Profile text references target city: ${cityName}` : '',
    websiteMatch ? 'Profile external URL matches the lead website domain' : '',
    categoryCheck.isConsistent && categoryCheck.bioCluster ? `Bio category aligns with target category (${lead.category})` : '',
  ].filter(Boolean);

  return {
    status: conflicts.length ? 'conflict' : confidence >= 70 && (websiteMatch || exactNameInBio) ? 'matched' : confidence >= 40 ? 'probable' : confidence > 0 ? 'uncertain' : 'mismatched',
    confidence: Math.min(100, confidence),
    evidence,
    conflicts,
    statusSignal,
  };
}

const SOCIAL_PLATFORM_ORDER: SocialPlatform[] = ['facebook', 'linkedin', 'youtube', 'tiktok', 'x', 'instagram'];

/** Selects a small, category-appropriate social sample before any paid scrape. */
export function selectSocialLinksForScrape(lead: RawLeadData, priority?: SalesPriority): NonNullable<RawLeadData['socialLinks']> {
  const links = lead.socialLinks || [];
  const category = `${lead.category || ''} ${lead.name || ''}`.toLowerCase();
  const isProfessional = /law|legal|attorney|account|cpa|consult|advis|finance|wealth|insurance|b2b|software|technology|recruit|real estate|realtor|property/.test(category);
  const isVisual = /photograph|wedding|beauty|salon|barber|fashion|design|fitness|gym|yoga|travel|hotel|resort/.test(category);
  const isLocalService = /carpenter|contractor|plumb|electric|roof|hvac|repair|mechanic|auto|clean|landscap|construction|locksmith|pest/.test(category);
  const isFood = /restaurant|cafe|coffee|bakery|pizza|food|catering|bar|diner/.test(category);
  const preference = process.env.LOBSTR_SOCIAL_ENRICHMENT_ENABLED === 'true' && process.env.LOBSTR_FACEBOOK_SQUID_ID?.trim()
    ? ['facebook', 'linkedin', 'youtube', 'tiktok', 'x']
    : isProfessional
    ? ['linkedin', 'facebook', 'youtube', 'x', 'tiktok']
    : isVisual
      ? ['youtube', 'tiktok', 'facebook', 'linkedin', 'x']
      : isLocalService
        ? ['facebook', 'youtube', 'linkedin', 'tiktok', 'x']
        : isFood
          ? ['facebook', 'tiktok', 'youtube', 'linkedin', 'x']
          : ['facebook', 'linkedin', 'youtube', 'tiktok', 'x'];
  const rank = new Map(preference.map((platform, index) => [platform, index]));
  const maxProfiles = priority === 'P1' || (priority === undefined && (lead.prequalificationScore || 0) >= 75) ? 3 : 2;
  return links
    .filter((link) => ['facebook', 'instagram', 'linkedin', 'tiktok', 'youtube', 'x'].includes(link.platform))
    .sort((a, b) => (rank.get(a.platform) ?? 99) - (rank.get(b.platform) ?? 99) || SOCIAL_PLATFORM_ORDER.indexOf(a.platform) - SOCIAL_PLATFORM_ORDER.indexOf(b.platform) || a.url.localeCompare(b.url))
    .slice(0, maxProfiles);
}

import { isLinkHubUrl, expandLinkHub } from '../lib/linkHubExpander';
import { extractWhatsAppNumber } from '../lib/whatsappNormalization';
import { normalizeE164Phone } from '../lib/dedupe';

function activityStatus(lastPostDate?: string): SocialProfile['activityStatus'] {
  if (!lastPostDate) return 'unknown';
  const age = (Date.now() - new Date(lastPostDate).getTime()) / 86_400_000;
  if (!Number.isFinite(age) || age < 0) return 'unknown';
  return age <= 30 ? 'active' : age <= 90 ? 'recently_active' : 'dormant';
}

export function extractContactsFromBio(text: string, sourceUrl: string, locationOrCountry?: string): NonNullable<SocialProfile['contacts']> {
  const contacts: NonNullable<SocialProfile['contacts']> = [];
  if (!text || typeof text !== 'string') return contacts;

  // 1. Email extraction from bio text
  const emailMatches = text.match(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi) || [];
  for (const email of emailMatches) {
    const cleaned = email.trim().toLowerCase();
    if (!contacts.some((c) => c.kind === 'email' && c.value === cleaned)) {
      contacts.push({ kind: 'email', value: cleaned, normalizedValue: cleaned, sourceUrl, confidence: 75 });
    }
  }

  // 2. WhatsApp extraction from bio text or URLs
  const waNumber = extractWhatsAppNumber(text, locationOrCountry);
  if (waNumber && !contacts.some((c) => c.kind === 'whatsapp' && c.normalizedValue === waNumber)) {
    contacts.push({ kind: 'whatsapp', value: waNumber, normalizedValue: waNumber, sourceUrl, confidence: 85 });
  }

  // 3. Phone number extraction from bio text
  const phoneMatches = text.match(/(?:call|tel|ph|contact|phone|📞|📱|☎️)?\s*(?:\+?\d[\d\s().-]{6,}\d)/gi) || [];
  for (const rawPhone of phoneMatches) {
    const norm = normalizeE164Phone(rawPhone, locationOrCountry);
    if (norm && norm.length >= 8 && !contacts.some((c) => c.kind === 'phone' && c.normalizedValue === norm)) {
      contacts.push({ kind: 'phone', value: rawPhone.trim(), normalizedValue: norm, sourceUrl, confidence: 70 });
    }
  }

  // 4. URL extraction from bio text (booking, link-hub, website)
  const urlMatches = text.match(/https?:\/\/[^\s<>"']+/gi) || [];
  for (const raw of urlMatches) {
    const cleanedUrl = raw.replace(/[),.;]+$/, '');
    const isWa = /wa\.me|whatsapp/i.test(cleanedUrl);
    const isBook = /booking|book|appointment|reserve|order|menu|calendly|fresha|square/i.test(cleanedUrl);
    const isHub = isLinkHubUrl(cleanedUrl);
    const kind = isWa ? 'whatsapp' : isBook ? 'booking' : isHub ? 'link_hub' : 'website';
    if (!contacts.some((c) => c.value === cleanedUrl)) {
      contacts.push({ kind, value: cleanedUrl, normalizedValue: cleanedUrl, sourceUrl, confidence: kind === 'website' ? 50 : 80 });
    }
  }

  return contacts;
}

function attachInstagramProfile(lead: RawLeadData, profile: any, source: 'apify' | 'instaloader_local', handle: string, sourceTrust: SocialSourceTrust = 'search'): RawLeadData {
  const assessment = profileIdentityAssessment(
    lead,
    handle,
    profile,
    sourceTrust
  );
  const now = new Date().toISOString();
  const profileUrl = `https://www.instagram.com/${handle.replace(/^@/, '')}/`;
  const combinedBioAndUrl = `${profile.bio || ''} ${profile.externalUrl || ''}`;
  const extractedContacts = extractContactsFromBio(combinedBioAndUrl, profileUrl, lead.city || lead.address || lead.country);

  // Addition 1: Shared handle across leads check
  const leadId = lead.placeId || lead.name;
  const sharedCheck = checkAndRegisterSharedSocialHandle(handle || profileUrl, leadId, 'instagram');
  if (sharedCheck.isShared) {
    assessment.evidence.push(`Shared social handle detected across multiple listings (${sharedCheck.sharedWith.join(', ')})`);
  }

  const socialProfile: SocialProfile = {
    platform: 'instagram', handle, profileUrl, canonicalUrl: profileUrl, followerCount: profile.followerCount,
    followingCount: profile.followingCount, postCount: profile.postCount, bio: profile.bio, isVerified: profile.isVerified,
    lastPostDate: profile.lastPostDate, lastPostAgeDays: profile.lastPostDate ? Math.max(0, Math.floor((Date.now() - new Date(profile.lastPostDate).getTime()) / 86_400_000)) : undefined,
    activityStatus: activityStatus(profile.lastPostDate), linkedWebsiteOrContact: profile.externalUrl, dataSource: source,
    lookupState: 'scraped', sourceTrust, provider: source, providerRunId: profile.providerRunId,
    identityStatus: assessment.status, identityConfidence: assessment.confidence, identityScoreSemantics: 'uncalibrated_evidence_score',
    identityEvidence: [...assessment.evidence, ...assessment.conflicts], scrapedAt: now,
    contacts: extractedContacts,
    sharedHandleAcrossLeads: sharedCheck.isShared,
    sharedWithLeadIds: sharedCheck.sharedWith,
    businessStatusSignal: assessment.statusSignal,
  };

  // Merge discovered bio contacts into lead contactDiscovery
  const existingEmails = lead.contactDiscovery?.emails || [];
  const existingPhones = lead.contactDiscovery?.phones || [];
  const existingWa = lead.contactDiscovery?.whatsappLinks || [];

  const newEmails = extractedContacts
    .filter((c) => c.kind === 'email' && !existingEmails.some((e) => e.value === c.value))
    .map((c) => ({ value: c.value, kind: 'email' as const, sourceUrl: profileUrl, source: 'social_bio' as const, observedAt: now, match: 'unverified' as const }));

  const newPhones = extractedContacts
    .filter((c) => (c.kind === 'phone' || c.kind === 'whatsapp') && !existingPhones.some((p) => p.value === c.normalizedValue || p.value === c.value))
    .map((c) => ({ value: c.normalizedValue || c.value, kind: 'phone' as const, sourceUrl: profileUrl, source: 'social_bio' as const, observedAt: now, match: 'unverified' as const, viaWhatsApp: c.kind === 'whatsapp' }));

  const newWaLinks = extractedContacts
    .filter((c) => c.kind === 'whatsapp')
    .map((c) => c.value);

  const updatedContactDiscovery = {
    emails: [...existingEmails, ...newEmails],
    phones: [...existingPhones, ...newPhones],
    contactPages: lead.contactDiscovery?.contactPages || [],
    contactForms: lead.contactDiscovery?.contactForms || [],
    whatsappLinks: Array.from(new Set([...existingWa, ...newWaLinks])),
    researchedAt: now,
  };

  return {
    ...lead,
    sourceObservations: [
      ...(lead.sourceObservations || []),
      {
        sourceKind: 'instagram',
        provider: source,
        sourceUrl: `https://www.instagram.com/${handle.replace(/^@/, '')}/`,
        observedAt: now,
      },
    ],
    socialProfile: socialProfile.identityStatus === 'matched' || socialProfile.identityStatus === 'probable' || socialProfile.identityStatus === 'operator_verified'
      ? socialProfile
      : lead.socialProfile,
    socialProfiles: [...(lead.socialProfiles || []).filter((item) => item.platform !== 'instagram'), socialProfile],
    socialProfileCandidates: [
      ...(lead.socialProfileCandidates || []).filter((item) => item.platform !== 'instagram'),
      ...(socialProfile.identityStatus === 'matched' || socialProfile.identityStatus === 'operator_verified' ? [] : [socialProfile]),
    ],
    contactDiscovery: updatedContactDiscovery,
    businessStatusSignal: assessment.statusSignal || lead.businessStatusSignal || null,
    sharedSocialHandle: sharedCheck.isShared || lead.sharedSocialHandle || false,
  };
}

/**
 * Enriches a lead moving from Finder into Enrichment with real social profile data (Instagram/Facebook).
 * Priority order for Instagram:
 * 1. Local Instaloader if INSTALOADER_ENABLED === 'true'
 * 2. Apify scrapeInstagramProfile if APIFY_SOCIAL_ENRICHMENT_ENABLED === 'true' and budget allows
 * 3. Fall through gracefully to existing lead / socialFinder backfill logic
 *
 * Apify social enrichment is disabled by default (APIFY_SOCIAL_ENRICHMENT_ENABLED="false")
 * to reserve Apify credits exclusively for Google Maps discovery via agents/finder.ts.
 */
export async function enrichLeadWithApifySocial(lead: RawLeadData, options?: { allowApifyForHighPriority?: boolean; priority?: SalesPriority }): Promise<RawLeadData> {
  const isInstaloaderEnabled = process.env.INSTALOADER_ENABLED === 'true';
  const isApifyEnabled = process.env.APIFY_SOCIAL_ENRICHMENT_ENABLED === 'true';
  const token = process.env.APIFY_API_TOKEN?.trim();
  const apifyMockMode = process.env.RUN_LIVE_APIFY_TESTS !== 'true' && !(process.env.NODE_ENV === 'production' && process.env.APIFY_USE_MOCKS !== 'true');
  const minimumApifyScore = Number(process.env.APIFY_SOCIAL_MIN_PREQUALIFICATION_SCORE || '75');
  const apifyAllowedForLead = Boolean(options?.allowApifyForHighPriority) || (lead.prequalificationScore || 0) >= minimumApifyScore;

  const handles = findSocialHandles(lead);
  const { instagram, facebook } = handles;
  const lobstrEnabled = process.env.LOBSTR_SOCIAL_ENRICHMENT_ENABLED === 'true';
  // Lobstr's current plan is Facebook-only. Social enrichment happens before
  // final scoring, so P1/P2/P3 candidates are eligible here; an explicit P4
  // call is skipped. The final priority remains visible in the lead record.
  const lobstrEligible = options?.priority !== 'P4';
  const selectedSocialLinks = selectSocialLinksForScrape(lead, options?.priority);

  if (!instagram && !facebook && selectedSocialLinks.length === 0) {
    return lead;
  }

  const profiles: SocialProfile[] = [...(lead.socialProfiles || [])];
  const observations: NonNullable<RawLeadData['sourceObservations']> = [];
  const lookupFailures: SocialProfile[] = [];
  const addProfile = (profile: SocialProfile) => {
    const index = profiles.findIndex((existing) => existing.platform === profile.platform && (existing.canonicalUrl || existing.handle) === (profile.canonicalUrl || profile.handle));
    if (index >= 0) profiles[index] = { ...profiles[index], ...profile };
    else profiles.push(profile);
  };
  const trustFor = (platform: SocialPlatform): SocialSourceTrust => {
    const link = lead.socialLinks?.find((item) => item.platform === platform);
    return link?.source === 'website' ? 'official_website' : link?.source === 'directory' ? 'directory' : link?.source === 'search' ? 'search' : 'imported';
  };
  const candidate = (platform: SocialPlatform, handle: string, url: string, trust: SocialSourceTrust): SocialProfile => ({
    platform, handle, profileUrl: url, canonicalUrl: url, lookupState: 'candidate_found', sourceTrust: trust,
    dataSource: platform === 'instagram' ? 'instaloader_local' : 'apify', identityStatus: 'uncertain', identityConfidence: 0,
    identityScoreSemantics: 'uncalibrated_evidence_score', identityEvidence: ['Candidate URL was observed but the profile has not been enriched or identity-checked'],
  });
  for (const link of selectedSocialLinks) {
    const handle = link.url.split('/').filter(Boolean).pop() || link.url;
    addProfile(candidate(link.platform, handle, link.url, link.source === 'website' ? 'official_website' : link.source === 'directory' ? 'directory' : 'search'));
  }
  if (instagram && !profiles.some((profile) => profile.platform === 'instagram')) addProfile(candidate('instagram', instagram, `https://www.instagram.com/${instagram}`, trustFor('instagram')));
  if (facebook && !profiles.some((profile) => profile.platform === 'facebook')) addProfile(candidate('facebook', facebook, `https://www.facebook.com/${facebook}`, trustFor('facebook')));
  const failure = (platform: SocialPlatform, handle: string, state: SocialProfile['lookupState'], error?: string): SocialProfile => ({
    platform, handle, profileUrl: `https://${platform === 'x' ? 'x.com' : `${platform}.com`}/${handle}`, canonicalUrl: `https://${platform === 'x' ? 'x.com' : `${platform}.com`}/${handle}`,
    lookupState: state, scrapeErrorCode: error, dataSource: platform === 'instagram' ? 'instaloader_local' : 'apify', identityStatus: 'uncertain', identityConfidence: 0,
    identityScoreSemantics: 'uncalibrated_evidence_score', sourceTrust: trustFor(platform), scrapedAt: new Date().toISOString(), identityEvidence: ['Profile candidate could not be enriched; it is not evidence of ownership'],
  });
  const scrapeApify = async <T extends { usageCostUsd?: number }>(account: string, fn: () => Promise<T | null>): Promise<T | null> => {
    const isMock = process.env.RUN_LIVE_APIFY_TESTS !== 'true' && !(process.env.NODE_ENV === 'production' && process.env.APIFY_USE_MOCKS !== 'true');
    if (isMock) return fn();
    const estimatedCost = apifyBudgetTracker.estimateCost(1);
    const reservation = apifyBudgetTracker.tryReserve(account, estimatedCost);
    if (!reservation) return null;
    let actual = 0;
    try {
      const result = await fn();
      actual = result?.usageCostUsd || 0;
      return result;
    } finally {
      apifyBudgetTracker.settleReservation(reservation, actual);
    }
  };
  const scrapeLobstr = async (platform: SocialPlatform, url: string) => {
    if (!hasLobstrSocialConfiguration(platform as LobstrSocialPlatform)) return null;
    const reservation = tryReserveProvider('lobstr', 1);
    if (!reservation) return null;
    try { return await scrapeLobstrSocialProfile(platform as LobstrSocialPlatform, url); }
    finally { settleProviderReservation(reservation, 1); }
  };

  try {
    if (lobstrEnabled && lobstrEligible) for (const link of selectedSocialLinks) {
      if (link.platform === 'instagram') continue;
      let result: Awaited<ReturnType<typeof scrapeLobstr>> = null;
      try {
        result = await scrapeLobstr(link.platform, link.url);
      } catch (err: any) {
        logger.warn({ platform: link.platform, err: err.message }, '[SocialEnrichment] Lobstr lookup failed; continuing with other providers');
      }
      if (!result) { lookupFailures.push(failure(link.platform, link.url.split('/').filter(Boolean).pop() || 'unknown', 'not_found')); continue; }
      const assessment = profileIdentityAssessment(lead, result.handle || link.url, { bio: result.bio, externalUrl: result.linkedWebsiteOrContact }, link.source === 'website' ? 'official_website' : link.source === 'directory' ? 'directory' : 'search');
      const leadId = lead.placeId || lead.name;
      const sharedCheck = checkAndRegisterSharedSocialHandle(result.handle || link.url, leadId, link.platform);
      if (sharedCheck.isShared) {
        assessment.evidence.push(`Shared social handle detected across multiple listings (${sharedCheck.sharedWith.join(', ')})`);
      }
      addProfile({ ...result, platform: link.platform, profileUrl: link.url, canonicalUrl: link.url, dataSource: 'lobstr', lookupState: 'scraped', sourceTrust: link.source === 'website' ? 'official_website' : link.source === 'directory' ? 'directory' : 'search', identityStatus: assessment.status, identityConfidence: assessment.confidence, identityScoreSemantics: 'uncalibrated_evidence_score', identityEvidence: [...assessment.evidence, ...assessment.conflicts], sharedHandleAcrossLeads: sharedCheck.isShared, sharedWithLeadIds: sharedCheck.sharedWith, businessStatusSignal: assessment.statusSignal, scrapedAt: new Date().toISOString() });
      observations.push({ sourceKind: link.platform, provider: 'lobstr', sourceUrl: link.url, observedAt: new Date().toISOString() });
    }
    if (instagram && isInstaloaderEnabled) {
      const localData = await scrapeInstagramProfileLocal(instagram);
      if (localData) {
        const attached = attachInstagramProfile({ ...lead, socialProfiles: profiles }, localData, 'instaloader_local', instagram, trustFor('instagram'));
        const profile = attached.socialProfiles?.find((item) => item.platform === 'instagram' && item.handle === instagram);
        if (profile) addProfile(profile);
      }
      else lookupFailures.push(failure('instagram', instagram, 'failed', 'local_lookup_failed'));
    }
    if (instagram && isApifyEnabled && (token || apifyMockMode) && apifyAllowedForLead && !profiles.some((p) => p.platform === 'instagram' && p.lookupState === 'scraped')) {
      const account = (process.env.APIFY_SOCIAL_ACCOUNT_NAME || 'ahsan').toLowerCase();
      const data = await scrapeApify(account, () => scrapeInstagramProfile(instagram));
      if (data) {
        const attached = attachInstagramProfile({ ...lead, socialProfiles: profiles }, data, 'apify', instagram, trustFor('instagram'));
        const profile = attached.socialProfiles?.find((item) => item.platform === 'instagram' && item.handle === instagram);
        if (profile) addProfile(profile);
      }
      else lookupFailures.push(failure('instagram', instagram, 'failed', 'apify_lookup_failed'));
    }
    if (facebook && isApifyEnabled && (token || apifyMockMode) && apifyAllowedForLead) {
      const account = (process.env.APIFY_SOCIAL_ACCOUNT_NAME || 'ahsan').toLowerCase();
      const data = await scrapeApify(account, () => scrapeFacebookPage(facebook));
      if (data) {
        const link = lead.socialLinks?.find((item) => item.platform === 'facebook');
        const trust = link?.source === 'website' ? 'official_website' : link?.source === 'directory' ? 'directory' : 'search';
        const assessment = profileIdentityAssessment(lead, facebook, { bio: data.about, externalUrl: data.website, phone: data.phone }, trust);
        const profileUrl = link?.url || `https://www.facebook.com/${facebook}`;
        const leadId = lead.placeId || lead.name;
        const sharedCheck = checkAndRegisterSharedSocialHandle(facebook || profileUrl, leadId, 'facebook');
        if (sharedCheck.isShared) {
          assessment.evidence.push(`Shared social handle detected across multiple listings (${sharedCheck.sharedWith.join(', ')})`);
        }
        const profile: SocialProfile = { platform: 'facebook', handle: facebook, profileUrl, canonicalUrl: profileUrl, followerCount: data.followerCount, likeCount: data.likeCount, bio: data.about, profileCategory: data.category, isVerified: data.isVerified, linkedWebsiteOrContact: data.website || data.phone, dataSource: 'apify', lookupState: 'scraped', sourceTrust: trust, provider: 'apify', providerRunId: data.providerRunId, identityStatus: assessment.status, identityConfidence: assessment.confidence, identityScoreSemantics: 'uncalibrated_evidence_score', identityEvidence: [...assessment.evidence, ...assessment.conflicts], sharedHandleAcrossLeads: sharedCheck.isShared, sharedWithLeadIds: sharedCheck.sharedWith, businessStatusSignal: assessment.statusSignal, scrapedAt: new Date().toISOString(), contacts: extractContactsFromBio(`${data.about || ''} ${data.website || ''} ${data.phone || ''}`, profileUrl, lead.city || lead.address || lead.country) };
        addProfile(profile);
        observations.push({ sourceKind: 'facebook', provider: 'apify', sourceUrl: profile.profileUrl, observedAt: new Date().toISOString() });
      } else lookupFailures.push(failure('facebook', facebook, 'failed', 'apify_lookup_failed'));
    }
  } catch (err: any) {
    logger.warn({ err: err.message, leadName: lead.name }, '[SocialEnrichment] Social profile enrichment failed gracefully');
  }

  // (c) Fall through to existing lead cleanly if both options are unavailable or return null
  if (isApifyEnabled && token && !apifyAllowedForLead) {
    logger.info({ leadName: lead.name, score: lead.prequalificationScore || 0, minimumApifyScore }, '[SocialEnrichment] Skipping Apify social fallback for non-priority lead');
  }
  const mergedContactDiscovery = {
    emails: [...(lead.contactDiscovery?.emails || [])],
    phones: [...(lead.contactDiscovery?.phones || [])],
    contactPages: [...(lead.contactDiscovery?.contactPages || [])],
    contactForms: [...(lead.contactDiscovery?.contactForms || [])],
    whatsappLinks: [...(lead.contactDiscovery?.whatsappLinks || [])],
    researchedAt: new Date().toISOString(),
  };
  for (const profile of profiles) {
    for (const contact of profile.contacts || []) {
      if (contact.kind === 'email' && !mergedContactDiscovery.emails.some((item) => item.value === contact.normalizedValue || item.value === contact.value)) mergedContactDiscovery.emails.push({ value: contact.normalizedValue || contact.value, kind: 'email', sourceUrl: contact.sourceUrl || profile.profileUrl || '', source: 'social_bio', observedAt: new Date().toISOString(), match: 'unverified' });
      if ((contact.kind === 'phone' || contact.kind === 'whatsapp') && !mergedContactDiscovery.phones.some((item) => item.value === contact.normalizedValue || item.value === contact.value)) mergedContactDiscovery.phones.push({ value: contact.normalizedValue || contact.value, kind: 'phone', sourceUrl: contact.sourceUrl || profile.profileUrl || '', source: 'social_bio', observedAt: new Date().toISOString(), match: 'unverified', viaWhatsApp: contact.kind === 'whatsapp' });
    }
  }
  // A link hub in a social bio is often the only contact surface. Expand one
  // per lead, cache the result in the expander, and preserve it as indirect
  // evidence rather than silently promoting it to an official website.
  const linkHubUrls = profiles.flatMap((profile) => (profile.contacts || []).filter((contact) => contact.kind === 'link_hub').map((contact) => contact.value)).slice(0, 1);
  for (const linkHubUrl of linkHubUrls) {
    const expanded = await expandLinkHub(linkHubUrl, lead.city || lead.address || lead.country);
    const now = new Date().toISOString();
    if (expanded.email && !mergedContactDiscovery.emails.some((item) => item.value === expanded.email)) mergedContactDiscovery.emails.push({ value: expanded.email, kind: 'email', sourceUrl: linkHubUrl, source: 'link_hub', observedAt: now, match: 'unverified' });
    if (expanded.phone && !mergedContactDiscovery.phones.some((item) => item.value === expanded.phone)) mergedContactDiscovery.phones.push({ value: expanded.phone, kind: 'phone', sourceUrl: linkHubUrl, source: 'link_hub', observedAt: now, match: 'unverified' });
    if (expanded.whatsappUrl && !mergedContactDiscovery.whatsappLinks.includes(expanded.whatsappUrl)) mergedContactDiscovery.whatsappLinks.push(expanded.whatsappUrl);
  }
  const allProfiles = [...profiles, ...lookupFailures.filter((failed) => !profiles.some((profile) => profile.platform === failed.platform && profile.handle === failed.handle))];
  const actionable = allProfiles.filter((profile) => profile.lookupState === 'scraped' && (profile.identityStatus === 'matched' || profile.identityStatus === 'operator_verified'));
  const primary = actionable.sort((a, b) => (b.identityConfidence || 0) - (a.identityConfidence || 0) || Number(Boolean(b.contacts?.length)) - Number(Boolean(a.contacts?.length)))[0]
    || allProfiles
      .filter((profile) => profile.lookupState === 'scraped' && profile.identityStatus === 'probable')
      .sort((a, b) => (b.identityConfidence || 0) - (a.identityConfidence || 0))[0];
  const detectedStatusSignal = allProfiles.find((p) => p.businessStatusSignal)?.businessStatusSignal || lead.businessStatusSignal || null;
  const isSharedHandle = allProfiles.some((p) => p.sharedHandleAcrossLeads) || lead.sharedSocialHandle || false;

  return {
    ...lead,
    sourceObservations: [...(lead.sourceObservations || []), ...observations],
    contactDiscovery: mergedContactDiscovery,
    socialProfiles: allProfiles,
    socialProfileCandidates: allProfiles.filter((profile) => profile.identityStatus !== 'matched' && profile.identityStatus !== 'operator_verified'),
    socialProfile: primary || lead.socialProfile,
    businessStatusSignal: detectedStatusSignal,
    sharedSocialHandle: isSharedHandle,
  };
}
