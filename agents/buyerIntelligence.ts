import { LLMClient } from '../lib/llmClient';
import {
  BuyerIntelligenceOutput,
  BuyerIntelligenceEvidence,
  EnrichmentOutput,
  RawLeadData,
} from '../src/types';
import { Type } from '@google/genai';
import { calculateBuyingTriggerStrength } from '../lib/buyingTriggers';
import { safePromptData } from '../lib/untrustedContent';
import { canPursueLead } from './eligibility';

function clamp(val: any, min: number, max: number, fallback: number = min): number {
  const num = typeof val === 'number' && !isNaN(val) ? val : Number(val);
  if (isNaN(num)) return fallback;
  return Math.max(min, Math.min(max, Math.round(num)));
}

function unsupportedCommercialClaim(text: string): boolean {
  return /\b(?:guarantee|will definitely|\d+%|\d+x|\d+ times|\$\s?\d+|revenue|customers? gained|customers? lost|competitors? (?:are|will)|pays for itself)\b/i.test(text);
}

function evidenceClaimType(claim: string): 'observed_fact' | 'inference' | 'hypothesis' {
  if (/\b(may|might|could|likely|potential|appears|suggests)\b/i.test(claim)) return 'hypothesis';
  if (/\b(therefore|means|relies|causes|results|indicates)\b/i.test(claim)) return 'inference';
  return 'observed_fact';
}

function safeNarrative(value: unknown, fallback: string): string {
  const text = String(value || '').trim();
  return text && !unsupportedCommercialClaim(text) ? text : fallback;
}

function evidenceBoundObjections(values: unknown, lead: RawLeadData, fallback: string[]): string[] {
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

function categoryText(lead: RawLeadData): string {
  return `${lead.category || ''} ${lead.name || ''}`.toLowerCase();
}

function isExcludedEntity(lead: RawLeadData): boolean {
  const pursuit = canPursueLead(lead);
  if (pursuit.decision === 'suppress') return true;
  return (
    lead.commercialEligibility === 'excluded' ||
    ['government_entity', 'public_institution'].includes(lead.entityType || '') ||
    /government|municipal|county court|public authority|water authority|\bministry\b|\bconsulate\b|\b(?:district|supreme|municipal|magistrates?)\s+court\b|\bdepartment\s+of\s+[a-z]/.test(categoryText(lead))
  );
}

function hasValidPhone(phone?: string): boolean {
  return Boolean(phone && phone.replace(/\D/g, '').length >= 7 && !/^0+$/.test(phone.replace(/\D/g, '')));
}

function deterministicRole(lead: RawLeadData): { role: string | null; confidence: number; evidence: string } {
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
 * states the person's name and role in a public owner response. A review
 * author's name or an inferred category role is not sufficient.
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

function deterministicTriggers(lead: RawLeadData, enrichment: EnrichmentOutput): string[] {
  const triggers: string[] = [];
  const text = `${enrichment.signals.join(' ')} ${enrichment.summary}`.toLowerCase();
  if (enrichment.websiteExistenceStatus === 'none') triggers.push('no_website');
  else if (['inaccessible', 'suspicious_domain', 'js_rendered_uncertain'].includes(enrichment.websiteExistenceStatus || '')) triggers.push('website_status_uncertain');
  if (enrichment.websiteQuality === 'poor' || enrichment.sslStatus === 'http_only' || enrichment.staleYearDetected) triggers.push('outdated_website');
  if (enrichment.mobileOptimizedHint === false && enrichment.mobileDetectionStatus !== 'uncertain') triggers.push('poor_mobile_experience');
  if (enrichment.hasBookingOrPayment === false && enrichment.bookingDetectionStatus !== 'uncertain') triggers.push('no_booking_or_ordering');
  // Fitness and other high-consideration services can have a valid website
  // without a booking flow. This is a deterministic conversion observation,
  // not an LLM interpretation of the site's prose.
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
  // Popularity estimates are discovery heuristics, not customer-review proof.
  const reviewIntelligence = enrichment.reviewIntelligence;
  const reputation = reviewIntelligence
    ? (reviewIntelligence.entityMatchConfidence ?? 0) >= 80 &&
      (reviewIntelligence.reviewCount >= 25 || reviewIntelligence.analyzedReviewCount >= 5) &&
      ((reviewIntelligence.rating || 0) >= 4 || reviewIntelligence.reviewCount >= 50)
    : (lead.userRatingsTotal || 0) >= 25 || ((lead.rating || 0) >= 4 && (lead.userRatingsTotal || 0) >= 5);
  if (reputation && (enrichment.websiteExistenceStatus === 'none' || enrichment.websiteQuality === 'poor' || ['inaccessible', 'suspicious_domain'].includes(enrichment.websiteExistenceStatus || ''))) triggers.push('strong_reputation_weak_web');
  for (const opportunity of enrichment.conversionOpportunities || []) triggers.push(`conversion_opportunity:${opportunity.type}`);
  for (const theme of enrichment.reviewIntelligence?.themes || []) {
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

function deterministicChannels(lead: RawLeadData, enrichment: EnrichmentOutput, isPakistan: boolean): { channels: string[]; confidence: number } {
  const channels: string[] = [];
  if (enrichment.detectedEmail) channels.push('email');
  if (hasValidPhone(lead.phone)) channels.push('phone');
  if (enrichment.detectedFeatures?.hasWhatsAppCta || enrichment.detectedSocials?.includes('WhatsApp')) channels.push('whatsapp');
  if (!channels.length && lead.address) channels.push('walk-in');
  if (!channels.length) return { channels: ['unknown'], confidence: 0 };
  const confidence = Math.min(85, 25 + channels.length * 20 + (isPakistan && channels.includes('whatsapp') ? 10 : 0));
  return { channels, confidence };
}

function inferredEvidenceSourceUrl(source: string, lead: RawLeadData, enrichment: EnrichmentOutput): string | null {
  const lower = source.toLowerCase();
  if (/(review|google)/.test(lower)) return lead.googleMapsUrl || null;
  if (/(social|instagram|facebook|linkedin|tiktok|youtube|twitter|\bx\b)/.test(lower)) return null;
  if (/(website|crawl|firecrawl|enrichment_audit|site)/.test(lower)) return lead.website || null;
  if (/(directory|maps|apify)/.test(lower)) return lead.googleMapsUrl || null;
  return null;
}

function evidenceObservedAt(ev: any, source: string, enrichment: EnrichmentOutput): string {
  if (typeof ev?.observedAt === 'string' && !Number.isNaN(Date.parse(ev.observedAt))) return ev.observedAt;
  if (/(review|google)/i.test(source) && enrichment.reviewIntelligence?.observedAt) return enrichment.reviewIntelligence.observedAt;
  const sourceEvidence = (enrichment.evidence || []).find((item) => item.source.toLowerCase() === source.toLowerCase());
  if (sourceEvidence?.observedAt) return sourceEvidence.observedAt;
  // BuyerIntelligenceEvidence has no separate generatedAt field; when the
  // underlying observation has no timestamp, this is explicitly generation time.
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

  // If decision-maker is already verified with high confidence (e.g. named verified research >= 65)
  // and channel confidence is high (>= 75), no opening verification question is required.
  if (decisionMakerConfidence >= 65 && channelAssessment.confidence >= 75) {
    return null;
  }

  // 1. Uncertain or mismatched social profile
  const socialIdentity = enrichment.socialAudit?.identityStatus;
  if (socialIdentity === 'uncertain' || socialIdentity === 'mismatched' || socialIdentity === 'conflict') {
    const platform = enrichment.socialAudit?.source ? enrichment.socialAudit.source.replace(/_/g, ' ') : 'social';
    return `Ask whether this ${platform} account is officially managed by the business owner or clinic director.`;
  }

  // 2. JS-rendered or uncertain website status
  if (enrichment.websiteExistenceStatus === 'js_rendered_uncertain' || enrichment.websiteExistenceStatus === 'inaccessible') {
    return 'Ask whether the business is actively maintaining their current website or relying on direct calls and referrals.';
  }

  // 3. Category-inferred role with low confidence (<= 30)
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

  // 4. Channel is unverified or only walk-in / generic directory number
  if (channelAssessment.confidence < 50 || channelAssessment.channels.includes('walk-in')) {
    return 'Ask for the direct email or mobile number of the primary business owner.';
  }

  // Do not manufacture a verification task when both role and contact evidence
  // are already reasonably strong; the field is reserved for real uncertainty.
  if (decisionMakerConfidence >= 50 && roleAssessment.confidence > 30 && channelAssessment.confidence >= 50) {
    return null;
  }
  return 'Ask who oversees digital marketing and customer appointment intake for the business.';
}

/**
 * Synthesizes the highest-leverage sales angle. Grounds in verified review-intelligence
 * complaint themes (with concrete examples) before falling back to trigger-based templates.
 */
export function buildStrongestSalesAngle(
  lead: RawLeadData,
  enrichment: EnrichmentOutput,
  verifiedTriggers: string[],
  excluded: boolean
): string {
  if (excluded) {
    return 'No standard sales angle: entity is excluded from ordinary commercial outreach.';
  }

  // 1. Check for verified review-complaint themes with concrete examples
  const reviewIntel = enrichment.reviewIntelligence;
  if (
    reviewIntel &&
    (reviewIntel.entityMatchConfidence ?? 0) >= 70 &&
    (reviewIntel.coverageConfidence ?? 0) >= 0.65 &&
    Array.isArray(reviewIntel.themes) &&
    reviewIntel.themes.length > 0
  ) {
    const qualifyingTheme = reviewIntel.themes.find(
      (t) => t.confidence >= 0.65 && t.count >= 2 && Array.isArray(t.examples) && t.examples.length > 0
    );
    if (qualifyingTheme) {
      const exampleSnippet = qualifyingTheme.examples[0]
        ? ` ("${qualifyingTheme.examples[0].slice(0, 80)}${qualifyingTheme.examples[0].length > 80 ? '...' : ''}")`
        : '';

      switch (qualifyingTheme.theme) {
        case 'booking_friction':
        case 'wait_time':
          return `Reference recent customer review feedback on appointment booking friction${exampleSnippet} to propose 24/7 direct online scheduling.`;
        case 'unanswered_phone':
          return `Reference customer review feedback regarding missed calls${exampleSnippet} to offer instant automated WhatsApp enquiry capture.`;
        case 'outdated_website':
          return `Reference customer review mentions of outdated business hours/info${exampleSnippet} to propose a modern, accurate web profile.`;
        case 'online_ordering':
          return `Reference customer review demand for online ordering${exampleSnippet} to pitch a direct commission-free digital menu funnel.`;
        case 'pricing_clarity':
          return `Reference customer review confusion around service pricing${exampleSnippet} to suggest a transparent service and pricing intake page.`;
        default:
          return `Reference verified customer review themes regarding ${qualifyingTheme.theme.replace(/_/g, ' ')}${exampleSnippet} to propose a conversion-focused web solution.`;
      }
    }
  }

  // 2. Check if enrichment has a personalized outreach hook
  if (enrichment.personalizedOutreachHook) {
    return `Lead with verified customer feedback: "${enrichment.personalizedOutreachHook}"`;
  }

  // 3. Fall back to existing trigger-based templates
  if (verifiedTriggers.includes('no_booking_or_ordering')) {
    return 'Review an online booking or enquiry flow based on the detected absence of a verified booking path.';
  }
  if (verifiedTriggers.includes('no_website')) {
    return 'Discuss an owned digital presence based on the verified absence of an accessible website.';
  }
  if (verifiedTriggers.includes('outdated_website')) {
    return 'Discuss a focused website modernization based on the observed technical and conversion signals.';
  }
  return 'Review the existing digital journey and validate whether a focused improvement would support current business goals.';
}

/**
 * Buyer Intelligence / Sales Intelligence Agent:
 * Evaluates commercial buying opportunity, decision-maker pathways, verified buying triggers,
 * commercial pain points, project complexity, sales angles, and objections.
 */
export async function runBuyerIntelligenceAgent(
  lead: RawLeadData,
  enrichment: EnrichmentOutput,
  retryFeedback?: string
): Promise<BuyerIntelligenceOutput> {
  const isPakistan =
    /pakistan|lahore|karachi|islamabad|rawalpindi|faisalabad|multan|peshawar|quetta|\+92/i.test(
      `${lead.address} ${lead.phone} ${lead.city || ''}`
    );

  const popInfo =
    lead.rating
      ? `${lead.rating}★ (${lead.userRatingsTotal || 0} reviews)`
      : lead.estimatedPopularity !== undefined && lead.estimatedPopularity !== null
      ? `Estimated directory popularity index: ${lead.estimatedPopularity}/100 (not verified review volume)`
      : 'No directory rating listed';
  const hasVerifiedCompetitiveContext = Boolean(lead.competitiveContext && lead.competitiveContext.cohortSize >= 3);
  const competitiveImpactExample = hasVerifiedCompetitiveContext
    ? 'Same-run comparison evidence shows that a majority of peers had a listed website; frame this as a peer gap, not proof that anyone lost customers.'
    : 'No verified competitor comparison is available; describe only the observed digital gap and its possible effect on enquiries.';
  const promptData = (label: string, value: unknown, maxLength = 2000) => safePromptData(label, value, maxLength);

  let prompt = `
You are the BUYER INTELLIGENCE & SALES STRATEGY agent for Prospera.
Your job is NOT merely to note whether this business "needs a website", but to analyze whether they are a viable, high-potential commercial prospect to BUY a web solution, who decides, how to reach them, what commercial problem to solve, and what sales angle will close the deal.

==================================================
CRITICAL EVIDENCE RULES (Zero Hallucination)
==================================================
1. Distinguish between:
   - OBSERVED FACT: Directly confirmed by the data (e.g. "No website listed in directory profile", "Has valid phone number", "Copyright year 2018").
   - INFERENCE: Logical deduction directly tied to observed facts (e.g. "Business relies exclusively on foot traffic and phone calls").
   - HYPOTHESIS: Commercial thesis to validate (e.g. "Business may be losing high-intent searchers to nearby competitors").
   NEVER turn hypotheses into observed facts. NEVER invent revenue numbers, customer counts, or private staff names.

2. DECISION-MAKER ROLE LOGIC:
   - Having a phone number or generic info email does NOT mean the decision-maker has been identified.
   - Choose a realistic role archetype based on business category:
     * 'owner/founder' (e.g. boutique, salon, local restaurant, contractor, retail store)
     * 'doctor/clinic owner' (medical practice, polyclinic)
     * 'dentist' (dental clinic)
     * 'lawyer/partner' (legal firm, accounting practice)
     * 'managing director' / 'manager' (small enterprise, automotive dealership, hospitality)
     * 'marketing manager' (medium established brand)
     * 'receptionist' / 'generic business contact' (front desk or call answering staff)
     * 'unknown'
   - If the specific individual person is NOT explicitly named in verified records, YOU MUST state in decisionMakerEvidence:
     "Likely [Role] — inferred from business category; individual name not directly verified in directory data."
   - NEVER fabricate or guess a person's first or last name.

3. BUYING TRIGGERS DETECTION:
   Only select triggers that are strictly supported by the empirical data:
   * 'no_website' (only when website status is confirmed 'none'; inaccessible or uncertain is not confirmed absence)
   * 'outdated_website' (if website exists but has stale copyright, lacks SSL, or poor layout)
   * 'poor_mobile_experience' (if missing viewport or mobile layout cues)
   * 'no_booking_or_ordering' (if customer-facing business lacks online booking/e-commerce)
   * 'heavy_dependence_on_whatsapp' (especially common in Pakistan / South Asian local commerce)
   * 'active_social_media' (only when a matched profile has a recent last post; mere presence is 'social_presence_observed')
   * 'strong_reputation_weak_web' (if popular/high ratings but absent or broken website)
   * 'high_value_service_category' (e.g., dental, aesthetic clinic, legal, specialized contracting, high AOV dining)
   * 'competitor_digital_disadvantage' ONLY when the supplied same-run cohort has at least 3 peers and directly shows this lead lacks a capability that most peers have. Otherwise do not use it.

4. COMMERCIAL THINKING (Sales Strategy):
   - Do NOT output generic platitudes like "Business needs a modern website."
   - Instead formulate specific commercial problem statements:
     * Problem: "High-reputation clinic with no digital booking intake."
     * Business Impact: "Prospective patients from local search or referrals may have no 24/7 capture funnel." ${competitiveImpactExample}
     * Website Opportunity: "Modern high-converting web landing page with instant WhatsApp inquiry button and appointment request calendar."
     * Strongest Sales Angle: "Convert existing local search reputation and walk-in word-of-mouth into automated appointment bookings."

5. GOVERNMENT / PUBLIC-INSTITUTION / ENTERPRISE GUARDRAIL:
   - If the entity is a government department, public utility, consulate, court, or massive corporate chain franchise, mark:
     * estimatedCommercialPotential: 'low'
     * urgency: 'low'
      * reasoning: Explicitly note that public sector or corporate enterprise entities buy via formal government tenders or centralized IT, making them unsuitable for independent agency outreach.

6. OBJECTION LOGIC:
   - Derive likelyObjections from this lead's actual evidence, not generic sales clichés.
   - Each objection must describe a plausible reason this specific business may decline or delay: existing referrals, staff handling enquiries manually, budget/timing, uncertainty about demand, or formal procurement.
   - Each objectionResponse must acknowledge the objection and propose a low-risk next step tied to an observed gap. Do not promise revenue, conversion lifts, customer losses, or competitor displacement.
   - If evidence is insufficient, say that the objection is unknown rather than inventing a confident objection.
   - A high review count is observed activity, not independently confirmed ability to pay; prefer review intelligence with entity-match and coverage confidence when available.
   - Phone, email, and WhatsApp are observed contact routes, not verified decision-maker access.

==================================================
LEAD & ENRICHMENT CONTEXT
==================================================
- Business Name: ${promptData('lead.name', lead.name)}
- Category: ${promptData('lead.category', lead.category || 'Local Business')}
- Entity Type: ${promptData('lead.entityType', lead.entityType || 'unknown')}
- Commercial Eligibility: ${promptData('lead.commercialEligibility', `${lead.commercialEligibility || 'unknown'} (${lead.eligibilityConfidence ?? 0}% confidence)`)}
- Eligibility Reasons: ${promptData('lead.eligibilityReasons', (lead.eligibilityReasons || []).join('; ') || 'None recorded')}
- City / Address: ${promptData('lead.address', lead.address)}
- Phone: ${promptData('lead.phone', lead.phone || 'None listed')}
- Stated Website: ${promptData('lead.website', lead.website || 'NONE')}
- Regional Nuance: ${isPakistan ? 'Pakistan (WhatsApp is primary commercial channel)' : 'International (Email/Phone/Web)'}
- Directory Sourcing Signals: ${promptData('lead.directorySignals', popInfo)}

ENRICHMENT FINDINGS & DEEP AUDIT:
- Has Website: ${enrichment.hasWebsite} (Status: ${promptData('enrichment.websiteExistenceStatus', enrichment.websiteExistenceStatus || 'exists')})
- Evaluated Quality: ${promptData('enrichment.websiteQuality', enrichment.websiteQuality)}
- SSL Status: ${promptData('enrichment.sslStatus', enrichment.sslStatus || 'none')}
- Mobile Optimized: ${enrichment.mobileOptimizedHint ? 'Yes' : 'No'}
- Stale Copyright Year: ${promptData('enrichment.staleYearDetected', enrichment.staleYearDetected || 'None detected')}
- Online Booking / Payment: ${enrichment.hasBookingOrPayment ? 'Yes' : 'No'}
- Social Links Detected: ${promptData('enrichment.detectedSocials', enrichment.detectedSocials?.join(', ') || 'None')}
- Social Profile Audit: ${promptData('enrichment.socialAudit', enrichment.socialAudit ? `${enrichment.socialAudit.identityStatus} identity (${enrichment.socialAudit.identityConfidence}% confidence), ${enrichment.socialAudit.followerCount ?? 'unknown'} followers, last post ${enrichment.socialAudit.lastPostAgeDays === null || enrichment.socialAudit.lastPostAgeDays === undefined ? 'unknown' : `${enrichment.socialAudit.lastPostAgeDays} days ago`}, signals: ${enrichment.socialAudit.commercialSignals.join('; ') || 'none'}` : 'No scraped social profile')}
- Verified Direct Email: ${promptData('enrichment.detectedEmail', enrichment.detectedEmail || 'None')}
- Commercial Gaps Identified: ${promptData('enrichment.commercialGaps', enrichment.commercialGaps?.join('; ') || 'None noted')}
- Conversion Gaps: ${promptData('enrichment.conversionGaps', enrichment.conversionGaps?.join('; ') || 'None noted')}
- Customer Intent Signals: ${promptData('enrichment.customerIntentSignals', enrichment.customerIntentSignals?.map((item) => `${item.intent} (${item.confidence}) — ${item.evidence.join('; ')}`).join(' | ') || 'None observed')}
- Review Intelligence: ${promptData('enrichment.reviewIntelligence', enrichment.reviewIntelligence?.themes.map((theme) => `${theme.theme} (${theme.count} reviews) — ${theme.examples[0] || ''}`).join(' | ') || 'No review text analyzed')}
- Review response evidence: ${promptData('enrichment.reviewResponses', enrichment.reviewIntelligence?.ownerResponseEvidence?.join('; ') || 'No owner-response sample analyzed')}
- Verified decision-maker research: ${promptData('lead.decisionMakerResearch', lead.decisionMakerResearch ? `${lead.decisionMakerResearch.name} (${lead.decisionMakerResearch.role}, ${lead.decisionMakerResearch.confidence}% confidence) — ${lead.decisionMakerResearch.evidence} — ${lead.decisionMakerResearch.sourceUrl || 'no URL'}` : 'No named decision-maker was verified')}
- Competitive context: ${promptData('lead.competitiveContext', lead.competitiveContext?.comparisonEvidence.join('; ') || 'No same-run comparison available')}
- Technical Gaps: ${promptData('enrichment.technicalGaps', enrichment.technicalGaps?.join('; ') || 'None noted')}
- Web Opportunity Summary: ${promptData('enrichment.websiteOpportunitySummary', enrichment.websiteOpportunitySummary || enrichment.summary)}
- Enrichment Signals:
${promptData('enrichment.signals', enrichment.signals.map((s) => `* ${s}`).join('\n'))}
- Technical Summary: ${promptData('enrichment.summary', enrichment.summary)}

==================================================
OUTPUT SCHEMA REQUIREMENTS
==================================================
Provide a complete, rigorously validated BuyerIntelligenceOutput JSON object matching all required fields.
`;

  if (retryFeedback) {
    prompt += `\n\n[SYSTEM RETRY NOTICE]: Your previous response was invalid because:\n${promptData('retryFeedback', retryFeedback, 500)}\nCorrect this specific issue and return strictly valid JSON matching the schema.`;
  }

  const schema = {
    type: Type.OBJECT,
    properties: {
      likelyDecisionMakerRole: {
        type: Type.STRING,
        description: 'Archetype role of the decision maker (e.g. "owner/founder", "clinic owner", "managing director", "unknown")',
      },
      decisionMakerConfidence: {
        type: Type.INTEGER,
        description: 'Confidence score (0-100) in the decision-maker role identification',
      },
      buyingTriggers: {
        type: Type.ARRAY,
        items: { type: Type.STRING },
        description: 'Specific verified buying triggers identified from evidence',
      },
      commercialProblems: {
        type: Type.ARRAY,
        items: { type: Type.STRING },
        description: 'Specific commercial bottlenecks caused by current digital deficit',
      },
      websiteOpportunity: {
        type: Type.STRING,
        description: 'Specific web/digital solution tailored to solve their commercial problem',
      },
      likelyServiceType: {
        type: Type.STRING,
        description: 'Recommended scope of work (e.g. "Conversion Landing Page + WhatsApp Booking Funnel", "Complete Redesign & SEO")',
      },
      likelyObjections: {
        type: Type.ARRAY,
        items: { type: Type.STRING },
        description: 'Top 2-3 objections the business owner is likely to raise in a sales conversation',
      },
      objectionResponses: {
        type: Type.ARRAY,
        items: { type: Type.STRING },
        description: 'Concrete, persuasive sales responses to counter each objection',
      },
      reasoning: {
        type: Type.STRING,
        description: '2-3 sentences synthesizing the buyer profile and sales strategy',
      },
      evidence: {
        type: Type.ARRAY,
        items: {
          type: Type.OBJECT,
          properties: {
            claim: { type: Type.STRING, description: 'Specific factual claim or inference' },
            source: { type: Type.STRING, description: 'Data source (e.g. "directory_profile", "website_crawl", "enrichment_audit")' },
            evidence: { type: Type.STRING, description: 'Exact observed fact supporting the claim; do not leave this implicit' },
            claimType: { type: Type.STRING, enum: ['observed_fact', 'inference', 'hypothesis'] },
            confidence: { type: Type.STRING, enum: ['low', 'medium', 'high'] },
          },
            required: ['claim', 'source', 'evidence', 'claimType', 'confidence'],
        },
        description: 'Evidence audit trail supporting the buyer intelligence conclusions',
      },
    },
    required: [
      'likelyDecisionMakerRole',
      'decisionMakerConfidence',
      'buyingTriggers',
      'commercialProblems',
      'websiteOpportunity',
      'likelyServiceType',
      'likelyObjections',
      'objectionResponses',
      'reasoning',
      'evidence',
    ],
  };

  let rawResult: Partial<BuyerIntelligenceOutput> = {};
  let llmUnavailable = false;
  try {
    rawResult = await LLMClient.generate<BuyerIntelligenceOutput>(
      'buyer_intelligence',
      prompt,
      schema,
      {
        temperature: 0.2,
        systemInstruction:
          'You are the BUYER INTELLIGENCE agent in Prospera. You analyze business buying propensity, decision-maker archetypes, commercial problems, and strategic sales angles without hallucinating facts. Always return strictly valid JSON matching the schema.',
      }
    );
  } catch {
    llmUnavailable = true;
  }

  // Robust post-processing and guardrails
  const decisionMakerConfidence = clamp(rawResult.decisionMakerConfidence, 0, 100, 0);

  const evidenceCorpus = [
    lead.name, lead.category, lead.address, lead.website, lead.phone,
    enrichment.summary, ...(enrichment.signals || []), ...(enrichment.commercialGaps || []),
    ...(enrichment.conversionGaps || []), ...(enrichment.technicalGaps || []),
    ...(enrichment.evidence || []).flatMap((item) => [item.claim, item.evidence]),
  ].filter(Boolean).join(' ').toLowerCase();
  const validatedEvidence: BuyerIntelligenceEvidence[] = Array.isArray(rawResult.evidence)
    ? rawResult.evidence.map((ev: any) => {
        const claim = String(ev?.claim || '').trim();
        const evidenceText = String(ev?.evidence || '').trim();
        const tokens = claim.toLowerCase().match(/[a-z0-9]{4,}/g) || [];
        const overlap = tokens.filter((token: string) => evidenceCorpus.includes(token)).length;
        if (!claim || !evidenceText || unsupportedCommercialClaim(`${claim} ${evidenceText}`) || overlap < Math.min(2, tokens.length || 2)) return null;
        return {
          claim,
          source: String(ev?.source || 'enrichment_audit'),
          evidence: evidenceText,
          claimType: ['observed_fact', 'inference', 'hypothesis'].includes(ev?.claimType) ? ev.claimType : evidenceClaimType(claim),
          sourceUrl: inferredEvidenceSourceUrl(String(ev?.source || 'enrichment_audit'), lead, enrichment),
          observedAt: evidenceObservedAt(ev, String(ev?.source || 'enrichment_audit'), enrichment),
          confidence: ['low', 'medium', 'high'].includes(ev?.confidence) ? ev.confidence : 'low',
        };
      }).filter(Boolean) as BuyerIntelligenceEvidence[]
    : [];
  const evidence: BuyerIntelligenceEvidence[] = validatedEvidence.length > 0
    ? validatedEvidence
    : [
        {
          claim: enrichment.hasWebsite
            ? `Website evaluated with ${enrichment.websiteQuality} quality score`
            : 'No official website domain detected in directory listing',
          source: 'enrichment_audit',
          evidence: enrichment.summary,
          claimType: 'observed_fact',
          sourceUrl: enrichment.websiteExistenceStatus === 'none' ? null : lead.website || null,
          observedAt: new Date().toISOString(),
          confidence: enrichment.websiteExistenceStatus === 'none' ? 'high' : 'medium',
        },
      ];
  const allowedTriggers = new Set<string>([
    ...(enrichment.websiteExistenceStatus === 'none' ? ['no_website'] : []),
    ...(['inaccessible', 'suspicious_domain', 'js_rendered_uncertain'].includes(enrichment.websiteExistenceStatus || '') ? ['website_status_uncertain'] : []),
    ...(enrichment.staleYearDetected || enrichment.websiteQuality === 'poor' ? ['outdated_website'] : []),
    ...(enrichment.mobileOptimizedHint === false && enrichment.mobileDetectionStatus !== 'uncertain' ? ['poor_mobile_experience'] : []),
    ...(enrichment.hasBookingOrPayment === false && enrichment.bookingDetectionStatus !== 'uncertain' ? ['no_booking_or_ordering'] : []),
    ...(enrichment.detectedSocials?.length || enrichment.socialAudit?.identityStatus === 'matched' ? ['social_presence_observed'] : []),
    ...(typeof enrichment.socialAudit?.lastPostAgeDays === 'number' && enrichment.socialAudit.lastPostAgeDays < 90 ? ['active_social_media'] : []),
    'heavy_dependence_on_whatsapp',
    'strong_reputation_weak_web',
    'high_value_service_category',
    ...(enrichment.detectedFeatures?.hasContactForm === false && enrichment.detectedFeatures?.hasQuoteRequest === false && /gym|fitness|athletic|crossfit|yoga|pilates|wellness/.test(categoryText(lead)) ? ['conversion_opportunity:lead_capture'] : []),
    ...(enrichment.conversionOpportunities || []).map((opportunity) => `conversion_opportunity:${opportunity.type}`),
    ...(enrichment.reviewIntelligence?.themes || []).map((theme) => `review_complaint:${theme.theme}`),
    ...(enrichment.digitalPainOpportunity && enrichment.digitalPainOpportunity.score >= 60 ? ['high_customer_pain_opportunity'] : []),
    ...(lead.competitiveContext && lead.competitiveContext.cohortSize >= 3 && (lead.competitiveContext.websitePresenceRate || 0) >= 60 && !lead.competitiveContext.leadWebsitePresence ? ['competitor_digital_disadvantage'] : []),
  ]);
  const verifiedTriggers = deterministicTriggers(lead, enrichment);
  const buyingTriggerStrength = calculateBuyingTriggerStrength(verifiedTriggers);
  const roleAssessment = deterministicRole(lead);
  const channelAssessment = deterministicChannels(lead, enrichment, isPakistan);
  const excluded = isExcludedEntity(lead);
  // Research confidence is trusted only when the upstream record retains a
  // source URL and a recent, parseable observation timestamp. Without that
  // provenance it is treated as unverified rather than merged into the role score.
  const researchObservedAt = lead.decisionMakerResearch?.observedAt ? Date.parse(lead.decisionMakerResearch.observedAt) : NaN;
  const researchFresh = Number.isFinite(researchObservedAt) && researchObservedAt <= Date.now() && Date.now() - researchObservedAt <= 180 * 24 * 60 * 60 * 1000;
  const trustedDecisionMakerResearch = Boolean(lead.decisionMakerResearch?.sourceUrl && researchFresh);
  const activeSignals = Number(Boolean(lead.phone && hasValidPhone(lead.phone))) + Number(Boolean(lead.rating || lead.userRatingsTotal)) + Number(Boolean(enrichment.detectedSocials?.length)) + Number(Boolean(enrichment.detectedAdSpend || enrichment.hiringSignal));
  const verifiedActivity = (lead.userRatingsTotal || 0) >= 25 || ((lead.rating || 0) >= 4 && (lead.userRatingsTotal || 0) >= 5);
  const hasMaterialGap = verifiedTriggers.some((trigger) => ['no_website', 'outdated_website', 'poor_mobile_experience', 'no_booking_or_ordering'].includes(trigger)) || (enrichment.conversionOpportunities || []).some((opportunity) => opportunity.severity === 'high');
  const deterministicPotential: BuyerIntelligenceOutput['estimatedCommercialPotential'] = excluded
    ? 'low'
    : activeSignals === 0
    ? 'low'
    : hasMaterialGap && buyingTriggerStrength.score >= 6 && activeSignals >= 3 && verifiedActivity
    ? 'high'
    : activeSignals >= 2
    ? 'medium'
    : 'low';
  const deterministicUrgency: BuyerIntelligenceOutput['urgency'] = excluded
    ? 'low'
    : enrichment.websiteExistenceStatus === 'js_rendered_uncertain' || enrichment.mobileDetectionStatus === 'uncertain'
    ? 'unknown'
    : buyingTriggerStrength.score >= 7 && enrichment.hiringSignal === true && hasMaterialGap
    ? 'high'
    : buyingTriggerStrength.score >= 4 && hasMaterialGap && activeSignals >= 2
    ? 'medium'
    : hasMaterialGap
    ? 'unknown'
    : 'low';
  const deterministicMaturity: BuyerIntelligenceOutput['businessMaturity'] =
    (lead.userRatingsTotal || 0) >= 50 || ((lead.rating || 0) >= 4 && hasValidPhone(lead.phone))
      ? 'established'
      : enrichment.hiringSignal || (enrichment.detectedSocials?.length || 0) >= 2
      ? 'growing'
      : 'unknown';
  const deterministicComplexity: BuyerIntelligenceOutput['estimatedProjectComplexity'] =
    enrichment.detectedEcommercePlatform || enrichment.hasBookingOrPayment ? 'advanced' : enrichment.hasWebsite ? 'standard' : 'simple';
  const deterministicAngle = buildStrongestSalesAngle(lead, enrichment, verifiedTriggers, excluded);
  const deterministicNextAction = excluded
    ? 'Do not pursue standard outbound; review the relevant public-sector or procurement pathway first.'
    : enrichment.websiteExistenceStatus === 'js_rendered_uncertain' || enrichment.socialAudit?.identityStatus === 'uncertain'
    ? 'Perform manual verification before making a personalized sales claim.'
    : channelAssessment.channels.includes('whatsapp')
    ? 'Send a concise WhatsApp message referencing one verified finding and ask whether the relevant owner or manager handles digital projects.'
    : channelAssessment.channels.includes('email')
    ? 'Send a short evidence-based email and ask whether the owner or manager is responsible for the digital presence.'
    : hasValidPhone(lead.phone)
    ? 'Call the listed business number and verify the appropriate owner or manager before discussing the opportunity.'
    : 'Verify a reachable business contact before outreach.';

  const finalDecisionMakerConfidence = excluded
    ? 0
    : trustedDecisionMakerResearch
    ? Math.max(decisionMakerConfidence, clamp(lead.decisionMakerResearch?.confidence, 0, 100, 0))
    : Math.min(llmUnavailable ? roleAssessment.confidence : decisionMakerConfidence, roleAssessment.confidence);
  const verificationQuestion = generateVerificationQuestion(lead, enrichment, roleAssessment, channelAssessment, finalDecisionMakerConfidence);

  return {
    likelyDecisionMakerRole: excluded ? 'unknown' : roleAssessment.role,
    decisionMakerName: excluded || !trustedDecisionMakerResearch ? null : lead.decisionMakerResearch?.name || null,
    decisionMakerNameConfidence: excluded || !trustedDecisionMakerResearch ? 0 : clamp(lead.decisionMakerResearch?.confidence, 0, 100, 0),
    decisionMakerConfidence: finalDecisionMakerConfidence,
    decisionMakerEvidence: [roleAssessment.evidence, ...(trustedDecisionMakerResearch && lead.decisionMakerResearch ? [`${lead.decisionMakerResearch.name} identified as ${lead.decisionMakerResearch.role} in ${lead.decisionMakerResearch.sourceUrl}: ${lead.decisionMakerResearch.evidence}`] : [])],
    likelyContactChannels: channelAssessment.channels,
    contactChannelConfidence: channelAssessment.confidence,
    verificationQuestion,
    businessMaturity: deterministicMaturity,
    buyingTriggers: verifiedTriggers.filter((trigger) => allowedTriggers.has(trigger)),
    buyingTriggerStrength,
    commercialProblems: excluded ? [] : Array.isArray(rawResult.commercialProblems) && rawResult.commercialProblems.map(String).filter((item) => !unsupportedCommercialClaim(item)).length > 0
      ? rawResult.commercialProblems.map(String).filter((item) => !unsupportedCommercialClaim(item)).slice(0, 6)
      : ['Lacks a dedicated digital acquisition funnel to convert online visitors.'],
    websiteOpportunity: excluded ? 'Not applicable — entity is excluded from standard outreach.' : safeNarrative(rawResult.websiteOpportunity, 'Launch a fast, conversion-oriented business landing page with direct contact funnels.'),
    likelyServiceType:
      rawResult.likelyServiceType ||
      (enrichment.hasWebsite
        ? 'Website Modernization & Mobile Optimization'
        : 'New Business Website & Local SEO Setup'),
    estimatedProjectComplexity: deterministicComplexity,
    estimatedCommercialPotential: deterministicPotential,
    urgency: deterministicUrgency,
    likelyObjections: evidenceBoundObjections(rawResult.likelyObjections, lead, [
      'The business may rely mainly on referrals or repeat customers.',
      'The owner may question whether a digital change is urgent enough to prioritize now.',
    ]),
    objectionResponses: evidenceBoundObjections(rawResult.objectionResponses, lead, [
      'Acknowledge the existing referral strength and offer to review one specific contact or booking gap without assuming lost customers.',
      'Suggest a small, evidence-based first step focused on the observed digital gap and let the owner decide whether it is worth expanding.',
    ]),
    strongestSalesAngle: deterministicAngle,
    recommendedNextAction: deterministicNextAction,
    reasoning: `${excluded ? 'Entity is excluded from standard commercial outreach; procurement or public-sector constraints should be handled separately.' : safeNarrative(rawResult.reasoning, 'Commercial buying propensity was assessed from the available directory and enrichment evidence.')}${llmUnavailable ? ' LLM buyer-intelligence pass was unavailable; deterministic fallback values were used and manual review is recommended.' : ''}`,
    evidence,
  };
}
