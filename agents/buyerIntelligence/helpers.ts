import {
  RawLeadData,
  EnrichmentOutput,
} from '../../src/types';
import { canPursueLead } from '../eligibility';
import { ClaimType } from './types';
import { hasSufficientReviewEvidence } from '../../server/services/reviews/reviewIntelligence';

export function clamp(val: any, min: number, max: number, fallback: number = min): number {
  const num = typeof val === 'number' && !isNaN(val) ? val : Number(val);
  if (isNaN(num)) return fallback;
  return Math.max(min, Math.min(max, Math.round(num)));
}

export function unsupportedCommercialClaim(text: string): boolean {
  return /\b(?:guarantee|will definitely|\d+%|\d+x|\d+ times|\$\s?\d+|revenue|customers? gained|customers? lost|competitors? (?:are|will)|pays for itself)\b/i.test(text);
}

export function evidenceClaimType(claim: string): ClaimType {
  if (/\b(may|might|could|likely|potential|appears|suggests)\b/i.test(claim)) return 'hypothesis';
  if (/\b(therefore|means|relies|causes|results|indicates)\b/i.test(claim)) return 'inference';
  return 'observed_fact';
}

export function safeNarrative(value: unknown, fallback: string): string {
  const text = String(value || '').trim();
  return text && !unsupportedCommercialClaim(text) ? text : fallback;
}

export function evidenceBoundObjections(values: unknown, lead: RawLeadData, fallback: string[]): string[] {
  const competitiveEvidence = Boolean(lead.competitiveContext && lead.competitiveContext.cohortSize >= 3);
  const items = Array.isArray(values)
    ? values.map(String).map((item) => item.trim()).filter((item) => item.length >= 8 && item.length <= 500)
    : [];
  const safe = items.filter((item) => {
    if (unsupportedCommercialClaim(item)) return false;
    if (!competitiveEvidence && /\bcompetitors?|lost customers?|lost leads?|revenue|conversion lift|increase bookings\b/i.test(item)) return false;
    return true;
  });
  return (safe.length ? safe : fallback).slice(0, 4);
}

export function categoryText(lead: RawLeadData): string {
  return `${lead.category || ''} ${lead.name || ''}`.toLowerCase();
}

export function isExcludedEntity(lead: RawLeadData): boolean {
  const pursuit = canPursueLead(lead);
  if (pursuit.decision === 'suppress') return true;
  return (
    lead.commercialEligibility === 'excluded' ||
    ['government_entity', 'public_institution'].includes(lead.entityType || '') ||
    /government|municipal|county court|public authority|water authority|\bministry\b|\bconsulate\b|\b(?:district|supreme|municipal|magistrates?)\s+court\b|\bdepartment\s+of\s+[a-z]/.test(categoryText(lead))
  );
}

export function hasValidPhone(phone?: string): boolean {
  return Boolean(phone && phone.replace(/\D/g, '').length >= 7 && !/^0+$/.test(phone.replace(/\D/g, '')));
}

export function deterministicRole(lead: RawLeadData): { role: string | null; confidence: number; evidence: string } {
  if (isExcludedEntity(lead)) {
    return { role: 'unknown', confidence: 0, evidence: 'Entity is excluded or non-commercial; no independent buyer role is assigned.' };
  }
  const category = categoryText(lead);
  if (/dentist|dental/.test(category)) return { role: 'dentist/clinic owner', confidence: 20, evidence: 'Role inferred from the dental category; individual decision-maker name is not verified.' };
  if (/doctor|clinic|medical|health|dermat|physio|surgery/.test(category)) return { role: 'doctor/clinic owner', confidence: 20, evidence: 'Role inferred from the healthcare category; individual decision-maker name is not verified.' };
  if (/law|legal|attorney|accounting|tax/.test(category)) return { role: 'lawyer/partner', confidence: 20, evidence: 'Role inferred from the professional-services category; individual decision-maker name is not verified.' };
  if (/enterprise|logistics|freight|manufactur|wholesale|distribution/.test(category)) return { role: 'managing director/manager', confidence: 20, evidence: 'Role inferred from the operating category; individual decision-maker name is not verified.' };
  if (lead.commercialEligibility !== 'excluded') return { role: 'owner/founder', confidence: 20, evidence: 'Owner/founder is a low-confidence archetype inferred from a local business listing; individual name is not verified.' };
  return { role: 'unknown', confidence: 0, evidence: 'Available category and entity evidence is insufficient to assign a buyer role.' };
}

/**
 * Extracts a named decision-maker only when the business itself explicitly
 * states the person's name and role in a public owner response.
 */
export function extractVerifiedDecisionMaker(lead: RawLeadData): { name: string; role: string; confidence: number; evidence: string } | null {
  const responses = (lead.publicReviewSnippets || []).map((review) => review.ownerResponse || '').filter(Boolean);
  const rolePattern = '(?:owner|founder|director|manager|principal|doctor|partner|ceo|managing director)';
  for (const response of responses) {
    const match = response.match(new RegExp(`\\b(?:i am|i'm|this is)\\s+([A-Z][a-z]{2,}(?:\\s+[A-Z][a-z]{2,}){1,2})\\s*[,\\-]?\\s*(?:the\\s+)?${rolePattern}\\b`, 'i'))
      || response.match(new RegExp(`\\b([A-Z][a-z]{2,}(?:\\s+[A-Z][a-z]{2,}){1,2})\\s*[,\\-]\\s*(?:the\\s+)?(${rolePattern})\\b`, 'i'));
    if (!match) continue;
    const name = match[1].trim().replace(/\s+/g, ' ');
    const role = (match[2] || response.match(new RegExp(`(?:${rolePattern})`, 'i'))?.[0] || 'decision maker').toLowerCase();
    if (name.split(' ').length >= 2) {
      return { name, role, confidence: 65, evidence: `Business response identified ${name} as ${role}; author's exact identity within the business is not independently confirmed.` };
    }
  }
  return null;
}

export function deterministicTriggers(lead: RawLeadData, enrichment: EnrichmentOutput): string[] {
  const triggers: string[] = [];
  const text = `${enrichment.signals.join(' ')} ${enrichment.summary}`.toLowerCase();
  if (enrichment.websiteExistenceStatus === 'none') triggers.push('no_website');
  else if (['inaccessible', 'suspicious_domain', 'js_rendered_uncertain'].includes(enrichment.websiteExistenceStatus || '')) triggers.push('website_status_uncertain');
  if (enrichment.websiteQuality === 'poor' || enrichment.sslStatus === 'http_only' || enrichment.staleYearDetected) triggers.push('outdated_website');
  if (enrichment.mobileOptimizedHint === false && enrichment.mobileDetectionStatus !== 'uncertain') triggers.push('poor_mobile_experience');
  if (enrichment.hasBookingOrPayment === false && enrichment.bookingDetectionStatus !== 'uncertain') triggers.push('no_booking_or_ordering');
  if (
    enrichment.websiteExistenceStatus !== 'js_rendered_uncertain' &&
    enrichment.websiteExistenceStatus !== 'inaccessible' &&
    enrichment.hasWebsite &&
    enrichment.detectedFeatures?.hasContactForm === false &&
    enrichment.detectedFeatures?.hasQuoteRequest === false &&
    /gym|fitness|athletic|crossfit|yoga|pilates|wellness/.test(categoryText(lead))
  ) {
    triggers.push('conversion_opportunity:lead_capture');
  }
  const hasSocialPresence = Boolean(enrichment.detectedSocials?.length || enrichment.socialAudit?.identityStatus === 'matched');
  if (hasSocialPresence) triggers.push('social_presence_observed');
  if (hasSocialPresence && typeof enrichment.socialAudit?.lastPostAgeDays === 'number' && enrichment.socialAudit.lastPostAgeDays < 90) triggers.push('active_social_media');
  if (/whatsapp|direct message|dm-based|wa\.me/.test(text) || enrichment.detectedFeatures?.hasWhatsAppCta) triggers.push('heavy_dependence_on_whatsapp');
  const reviewIntelligence = enrichment.reviewIntelligence;
  const reputation = reviewIntelligence
    ? (reviewIntelligence.entityMatchConfidence ?? 0) >= 80 &&
      (reviewIntelligence.reviewCount >= 25 || reviewIntelligence.analyzedReviewCount >= 5) &&
      ((reviewIntelligence.rating || 0) >= 4 || reviewIntelligence.reviewCount >= 50)
    : (lead.userRatingsTotal || 0) >= 25 || ((lead.rating || 0) >= 4 && (lead.userRatingsTotal || 0) >= 5);
  if (reputation && (enrichment.websiteExistenceStatus === 'none' || (enrichment.websiteQuality === 'poor' && (enrichment.websiteAudit?.coverage || 0) >= 70))) triggers.push('strong_reputation_weak_web');
  for (const opportunity of enrichment.conversionOpportunities || []) triggers.push(`conversion_opportunity:${opportunity.type}`);
  for (const theme of hasSufficientReviewEvidence(enrichment.reviewIntelligence) ? enrichment.reviewIntelligence?.themes || [] : []) {
    if (theme.count >= 2) triggers.push(`review_complaint:${theme.theme}`);
  }
  if ((enrichment.digitalPainOpportunity?.score || 0) >= 60) triggers.push('high_customer_pain_opportunity');
  const competitive = lead.competitiveContext;
  if (competitive && competitive.cohortSize >= 3 && (competitive.websitePresenceRate || 0) >= 60 && !competitive.leadWebsitePresence) {
    triggers.push('competitor_digital_disadvantage');
  }
  if (/dentist|dental|medical|clinic|law|legal|hvac|roof|plumb|aesthetic|surgery/.test(categoryText(lead))) triggers.push('high_value_service_category');
  return Array.from(new Set(triggers));
}

export function deterministicChannels(lead: RawLeadData, enrichment: EnrichmentOutput, isPakistan: boolean): { channels: string[]; confidence: number } {
  const channels: string[] = [];
  if (enrichment.detectedEmail) channels.push('email');
  if (hasValidPhone(lead.phone)) channels.push('phone');
  if (enrichment.detectedFeatures?.hasWhatsAppCta || enrichment.detectedSocials?.includes('WhatsApp')) channels.push('whatsapp');
  if (!channels.length && lead.address) channels.push('walk-in');
  if (!channels.length) return { channels: ['unknown'], confidence: 0 };
  const confidence = Math.min(85, 25 + channels.length * 20 + (isPakistan && channels.includes('whatsapp') ? 10 : 0));
  return { channels, confidence };
}

export function inferredEvidenceSourceUrl(source: string, lead: RawLeadData, enrichment: EnrichmentOutput): string | null {
  const lower = source.toLowerCase();
  if (/(review|google)/.test(lower)) return lead.googleMapsUrl || null;
  if (/(social|instagram|facebook|linkedin|tiktok|youtube|twitter|\bx\b)/.test(lower)) return null;
  if (/(website|crawl|firecrawl|enrichment_audit|site)/.test(lower)) return lead.website || null;
  if (/(directory|maps|apify)/.test(lower)) return lead.googleMapsUrl || null;
  return null;
}

export function evidenceObservedAt(ev: any, source: string, enrichment: EnrichmentOutput): string {
  if (typeof ev?.observedAt === 'string' && !Number.isNaN(Date.parse(ev.observedAt))) return ev.observedAt;
  if (/(review|google)/i.test(source) && enrichment.reviewIntelligence?.observedAt) return enrichment.reviewIntelligence.observedAt;
  const sourceEvidence = (enrichment.evidence || []).find((item) => item.source.toLowerCase() === source.toLowerCase());
  if (sourceEvidence?.observedAt) return sourceEvidence.observedAt;
  return new Date().toISOString();
}

/**
 * Generates a targeted opening verification question when buyer-access or decision-maker
 * identification is weak/inferred. Converts uncertainty into an immediate opening question.
 */
export function generateVerificationQuestion(
  lead: RawLeadData,
  enrichment: EnrichmentOutput,
  roleAssessment: { role: string | null; confidence: number },
  channelAssessment: { channels: string[]; confidence: number },
  decisionMakerConfidence: number
): string | null {
  if (isExcludedEntity(lead)) {
    return null;
  }

  if (decisionMakerConfidence >= 65 && channelAssessment.confidence >= 75) {
    return null;
  }

  const socialIdentity = enrichment.socialAudit?.identityStatus;
  if (socialIdentity === 'uncertain' || socialIdentity === 'mismatched' || socialIdentity === 'conflict') {
    const platform = enrichment.socialAudit?.source ? enrichment.socialAudit.source.replace(/_/g, ' ') : 'social';
    return `Ask whether this ${platform} account is officially managed by the business owner or clinic director.`;
  }

  if (enrichment.websiteExistenceStatus === 'js_rendered_uncertain' || enrichment.websiteExistenceStatus === 'inaccessible') {
    return 'Ask whether the business is actively maintaining their current website or relying on direct calls and referrals.';
  }

  const category = categoryText(lead);
  if (roleAssessment.confidence <= 30) {
    if (/dentist|dental/.test(category)) {
      return 'Ask for the principal dentist or practice manager who oversees patient bookings and the website.';
    }
    if (/doctor|clinic|medical|health|dermat|physio|surgery/.test(category)) {
      return 'Ask for the clinic director or practice manager handling new patient inquiries and digital operations.';
    }
    if (/law|legal|attorney|accounting|tax/.test(category)) {
      return 'Ask for the managing partner or office administrator who handles firm marketing and client intake.';
    }
    if (/restaurant|cafe|bakery|dining|food/.test(category)) {
      return 'Ask for the owner or general manager who oversees reservations and online orders.';
    }
    if (/gym|fitness|salon|spa|barber/.test(category)) {
      return 'Ask for the owner or studio manager handling client appointments and social media.';
    }
    if (channelAssessment.channels.includes('whatsapp')) {
      return 'Ask if this WhatsApp number connects directly with the business owner or the front-desk coordinator.';
    }
    return 'Ask who manages appointment inquiries and digital/vendor decisions for the business.';
  }

  if (channelAssessment.confidence < 50 || channelAssessment.channels.includes('walk-in')) {
    return 'Ask for the direct email or mobile number of the primary business owner.';
  }

  if (decisionMakerConfidence >= 50 && roleAssessment.confidence > 30 && channelAssessment.confidence >= 50) {
    return null;
  }
  return 'Ask who oversees digital marketing and customer appointment intake for the business.';
}
