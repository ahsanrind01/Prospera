import {
  BuyerIntelligenceOutput,
  ContactSenderMode,
  ContactStrategyChannel,
  ContactAssetType,
  EnrichmentOutput,
  LeadTruthClaim,
  RawLeadData,
} from '../../src/types';
import { normalizeE164Phone } from '../../lib/leadEngine/dedupe';
import { DEFAULT_STALENESS_DAYS } from '../../server/services/outreach/suppressionAndOutcomeStore';
import { EmailEvidenceStatus } from './types';

/**
 * Classifies an observed finding into cold-outreach safe vs research-only.
 * Prevents technical scan jargon from appearing in cold outreach messages.
 */
export function classifySafeToShareFinding(finding: string): { isSafe: boolean; conversationalText: string } {
  if (!finding || typeof finding !== 'string') {
    return { isSafe: false, conversationalText: 'a digital customer-journey opportunity' };
  }

  const lower = finding.toLowerCase();

  // Technical / Internal Blocklist (Research-Only)
  const technicalPatterns = [
    /\bssl\b|certificate|tls\b|https handshake/i,
    /\bmeta tag|opengraph|og:|schema\.org|json-ld|microdata\b/i,
    /\bhttp header|hsts|csp\b|server header|nginx|apache\b/i,
    /\blcp\b|\bcls\b|\binp\b|\bfcp\b|lighthouse|core web vitals score|dom depth/i,
    /\bmeta pixel|facebook pixel|google tag manager|gtm|ad tracking|analytics snippet\b/i,
    /\bvulnerability|cve-|exploit|malware|sql injection|xss\b/i,
    /\bviewport meta|robots\.txt|sitemap\.xml|canonical tag\b/i,
    /\bpassword|api key|token|secret|database|internal|admin panel|crawl report|scan result\b/i,
  ];

  for (const pattern of technicalPatterns) {
    if (pattern.test(lower)) {
      return { isSafe: false, conversationalText: 'an opportunity to improve online customer conversion' };
    }
  }

  // Conversational Clean-ups for Safe Findings
  if (lower.includes('mobile') || lower.includes('phone view') || lower.includes('responsive')) {
    return { isSafe: true, conversationalText: 'that your website layout can be difficult for customers to use on mobile phones' };
  }
  if (lower.includes('booking') || lower.includes('appointment') || lower.includes('schedule')) {
    return { isSafe: true, conversationalText: 'that customers currently cannot book or schedule directly from your website' };
  }
  if (lower.includes('whatsapp') || lower.includes('wa.me')) {
    return { isSafe: true, conversationalText: 'that your social profiles use WhatsApp ordering rather than a direct website checkout' };
  }
  if (lower.includes('linktree') || lower.includes('bio link')) {
    return { isSafe: true, conversationalText: 'that your bio link uses a multi-link hub rather than an integrated branded booking page' };
  }
  if (lower.includes('contact form') || lower.includes('form error')) {
    return { isSafe: true, conversationalText: 'that the contact form on your site is hard to complete quickly' };
  }
  if (lower.includes('copyright') || lower.includes('stale') || lower.includes('outdated')) {
    return { isSafe: true, conversationalText: 'that some business details on your site appear to need a quick refresh' };
  }
  if (lower.includes('slow') || lower.includes('load time') || lower.includes('takes a long time to load') || lower.includes('speed')) {
    return { isSafe: true, conversationalText: 'that your website takes a bit of time to load when opened on a mobile network' };
  }

  return { isSafe: false, conversationalText: 'a digital customer-journey opportunity' };
}

/**
 * Checks whether a contact route was last observed more than the staleness threshold (90 days).
 */
export function evaluateRouteFreshness(
  channel: ContactStrategyChannel,
  raw: RawLeadData,
  enrichment: EnrichmentOutput
): { isStale: boolean; observedDaysAgo: number | null; stalenessWarning: string | null } {
  let observedDateStr: string | null | undefined = null;

  if (channel === 'phone' || channel === 'whatsapp') {
    observedDateStr = raw.fieldProvenance?.phone?.observedAt || raw.sourceObservations?.[0]?.observedAt;
  } else if (channel === 'email') {
    observedDateStr = enrichment.contactDiscovery?.researchedAt || raw.sourceObservations?.[0]?.observedAt;
  } else if (channel === 'instagram' || channel === 'facebook') {
    observedDateStr = raw.socialDiscovery?.lastActivityDate || enrichment.socialAudit?.lastPostDate || raw.socialProfile?.scrapedAt;
  } else if (channel === 'website' || channel === 'contact_form') {
    observedDateStr = raw.fieldProvenance?.website?.observedAt || enrichment.websiteCrawl?.observedAt;
  }

  if (!observedDateStr) {
    return { isStale: false, observedDaysAgo: null, stalenessWarning: null };
  }

  const timestamp = new Date(observedDateStr).getTime();
  if (isNaN(timestamp)) {
    return { isStale: false, observedDaysAgo: null, stalenessWarning: null };
  }

  const daysAgo = Math.floor((Date.now() - timestamp) / (1000 * 60 * 60 * 24));
  const isStale = daysAgo > DEFAULT_STALENESS_DAYS;

  return {
    isStale,
    observedDaysAgo: daysAgo,
    stalenessWarning: isStale
      ? `Contact route (${channel}) was last observed ${daysAgo} days ago and has not been recently reconfirmed.`
      : null,
  };
}

export function getGatekeeperAwareRole(
  buyer: BuyerIntelligenceOutput,
  targetIdentityConfidence: number
): { roleLabel: string; isDirectVerified: boolean; addressIntro: string } {
  const isDirectVerified = targetIdentityConfidence >= 70 && Boolean(buyer.decisionMakerName);
  if (isDirectVerified) {
    return {
      roleLabel: buyer.decisionMakerName!,
      isDirectVerified: true,
      addressIntro: buyer.decisionMakerName!,
    };
  }

  return {
    roleLabel: 'the person who handles customer enquiries or website decisions',
    isDirectVerified: false,
    addressIntro: 'the person responsible for the website or digital enquiries',
  };
}

export function destinationFor(
  channel: ContactStrategyChannel,
  raw: RawLeadData,
  enrichment: EnrichmentOutput
): string | null {
  if (channel === 'phone') return raw.phone || null;
  if (channel === 'whatsapp') {
    const wa = raw.socialDiscovery?.extractedContactLinks?.find((l) => l.type === 'whatsapp')?.url || enrichment.contactDiscovery?.whatsappLinks?.[0];
    return wa || raw.phone || null;
  }
  if (channel === 'email') return enrichment.detectedEmail || raw.email || null;
  if (channel === 'instagram') return raw.socialDiscovery?.instagramHandle ? `@${raw.socialDiscovery.instagramHandle}` : null;
  if (channel === 'facebook') return raw.socialDiscovery?.facebookHandle || raw.socialDiscovery?.facebookPageUrl || null;
  if (channel === 'website' || channel === 'contact_form') return raw.website || null;
  return null;
}

export function labelFor(channel: ContactStrategyChannel): string {
  const labels: Record<ContactStrategyChannel, string> = {
    phone: 'Direct Telephone Call',
    whatsapp: 'WhatsApp Direct Message',
    email: 'Personalized Agency Email',
    instagram: 'Instagram Direct Message',
    facebook: 'Facebook Business Page Message',
    linkedin: 'LinkedIn InMail / Message',
    contact_form: 'Website Contact Form',
    website: 'Official Website Research',
    avoid: 'Suppress Outreach',
  };
  return labels[channel] || channel;
}

export function configuredSender(): { mode: ContactSenderMode; identity: string } {
  const mode = process.env.OUTREACH_SENDER_MODE as ContactSenderMode;
  const agency = process.env.OUTREACH_AGENCY_NAME?.trim();
  const personal = process.env.OUTREACH_PERSONAL_NAME?.trim();
  if (mode === 'personal' && personal) return { mode: 'personal', identity: personal };
  if (mode === 'agency' && agency) return { mode: 'agency', identity: agency };
  if (mode === 'hybrid' && personal && agency) return { mode: 'hybrid', identity: `${personal} · ${agency}` };
  return { mode: 'not_configured', identity: 'Sender identity not configured' };
}

export function hasPhone(raw: RawLeadData): boolean {
  const normalized = normalizeE164Phone(raw.phone || '', raw.country || raw.city);
  return Boolean(normalized && normalized.replace(/\D/g, '').length >= 7 && raw.contactVerification?.phoneValid !== false);
}

export function getEmailEvidenceStatus(raw: RawLeadData, enrichment: EnrichmentOutput): EmailEvidenceStatus {
  const email = enrichment.detectedEmail || raw.email;
  if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return 'invalid';
  if (raw.contactVerification?.email === 'invalid') return 'invalid';
  const website = raw.website || '';
  if (website) {
    try {
      const websiteHost = new URL(website.startsWith('http') ? website : `https://${website}`).hostname.replace(/^www\./i, '').toLowerCase();
      const emailHost = email.split('@')[1]?.toLowerCase() || '';
      const free = /^(gmail|yahoo|hotmail|outlook|icloud|aol|mail|zoho|protonmail)\.com$/.test(emailHost);
      if (!free && websiteHost && emailHost !== websiteHost && !emailHost.endsWith(`.${websiteHost}`)) return 'invalid';
    } catch { return 'invalid'; }
  }
  const validation = [...(enrichment.contactResearch || [])]
    .reverse()
    .find((record) => record.email?.toLowerCase() === email.toLowerCase() && record.emailStatus && record.emailStatus !== 'unknown');
  if (!validation) return 'unknown';
  if (validation.emailStatus === 'valid') return 'deliverable';
  if (validation.emailStatus === 'invalid' || validation.emailStatus === 'disposable') return 'invalid';
  return 'unknown';
}

export function hasEmail(raw: RawLeadData, enrichment: EnrichmentOutput): boolean {
  const status = getEmailEvidenceStatus(raw, enrichment);
  // Unknown is usable for research/drafting, but provider-invalid and
  // domain-conflicted addresses must never become the primary route.
  return ['unknown', 'syntax_valid', 'deliverable', 'official_domain', 'role_based'].includes(status) && status !== 'invalid';
}

/** Cold-email readiness is intentionally stricter than general reachability. */
export function hasColdEmailRoute(raw: RawLeadData, enrichment: EnrichmentOutput): boolean {
  const email = enrichment.detectedEmail || raw.email;
  return Boolean(email && getEmailEvidenceStatus(raw, enrichment) !== 'invalid' && hasEmail(raw, enrichment));
}

export function hasSocial(raw: RawLeadData, platform: 'instagram' | 'facebook' | 'linkedin'): boolean {
  const discoveryStatus = raw.socialDiscovery?.identityStatus;
  if (discoveryStatus === 'matched') {
    if (platform === 'instagram' && raw.socialDiscovery?.instagramHandle) return true;
    if (platform === 'facebook' && (raw.socialDiscovery?.facebookHandle || raw.socialDiscovery?.facebookPageUrl)) return true;
  }
  const profiles = [raw.socialProfile, ...(raw.socialProfiles || [])].filter(Boolean);
  return profiles.some(
    (profile) =>
      profile?.platform === platform &&
      Boolean(profile.canonicalUrl || profile.profileUrl) &&
      (profile.identityStatus === 'matched' || profile.identityStatus === 'operator_verified') &&
      profile.lookupState !== 'private' &&
      profile.lookupState !== 'blocked' &&
      profile.lookupState !== 'failed'
  );
}

export function hasContactForm(raw: RawLeadData, enrichment: EnrichmentOutput): boolean {
  const officialHost = (() => {
    try { return raw.website ? new URL(raw.website).hostname.replace(/^www\./, '').toLowerCase() : null; } catch { return null; }
  })();
  const forms = enrichment.contactDiscovery?.contactForms || [];
  return forms.some((form) => {
    try {
      const host = new URL(form, raw.website || undefined).hostname.replace(/^www\./, '').toLowerCase();
      return Boolean(officialHost && host === officialHost);
    } catch { return false; }
  });
}

export function assetTypeFor(channel: ContactStrategyChannel): ContactAssetType {
  if (channel === 'email' || channel === 'whatsapp') return 'message_sequence';
  if (channel === 'phone') return 'phone_script';
  if (channel === 'contact_form') return 'contact_form_message';
  if (channel === 'instagram' || channel === 'facebook' || channel === 'linkedin') return 'social_dm';
  if (channel === 'website') return 'research_task';
  return 'none';
}

export function roleFor(buyer: BuyerIntelligenceOutput): { role: string; confidence: number } {
  return { role: buyer.likelyDecisionMakerRole || 'owner or manager', confidence: buyer.decisionMakerConfidence || 0 };
}

export function evidenceIds(claims: LeadTruthClaim[]): string[] {
  return claims
    .filter((claim) =>
      ['phone_number', 'email_address', 'official_website', 'business_name', 'business_category', 'detected_social_platforms', 'commercial_eligibility'].includes(
        claim.predicate
      )
    )
    .map((claim) => claim.id);
}
