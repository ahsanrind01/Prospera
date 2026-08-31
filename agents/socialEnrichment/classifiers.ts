import { RawLeadData, SalesPriority, SocialIdentityStatus, SocialPlatform, SocialProfile, SocialSourceTrust } from '../../src/types';
import { normalizeName, normalizeWebsiteHost } from '../../lib/leadEngine/dedupe';
import { isLinkHubUrl } from './lib/linkHubExpander';
import { extractWhatsAppNumber } from '../../server/services/outreach/whatsappNormalization';
import { normalizeE164Phone } from '../../lib/leadEngine/dedupe';

export const CLOSED_MOVED_PATTERNS: RegExp[] = [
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

export const CATEGORY_VOCABULARY: Record<string, RegExp> = {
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
  if (!leadCluster) return { isConsistent: true };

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

  const statusSignal = detectBusinessStatusSignalInBio(profile.bio);
  if (statusSignal === 'possibly_closed_or_moved') {
    conflicts.push('Bio indicates business may be permanently closed or relocated');
  }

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

export const SOCIAL_PLATFORM_ORDER: SocialPlatform[] = ['facebook', 'linkedin', 'youtube', 'tiktok', 'x', 'instagram'];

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

export function activityStatus(lastPostDate?: string): SocialProfile['activityStatus'] {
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
