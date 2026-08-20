import { LLMClient } from '../lib/llmClient';
import {
  BuyerIntelligenceOutput,
  BuyerIntelligenceEvidence,
  EnrichmentOutput,
  RawLeadData,
} from '../src/types';
import { Type } from '@google/genai';
import { calculateBuyingTriggerStrength } from '../lib/buyingTriggers';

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

function categoryText(lead: RawLeadData): string {
  return `${lead.category || ''} ${lead.name || ''}`.toLowerCase();
}

function isExcludedEntity(lead: RawLeadData): boolean {
  return lead.commercialEligibility === 'excluded' ||
    ['government_entity', 'public_institution', 'nonprofit', 'directory'].includes(lead.entityType || '') ||
    /government|municipal|county court|public authority|water authority|\bministry\b|\bdepartment\b|\bconsulate\b|\bcourt\b/.test(categoryText(lead));
}

function hasValidPhone(phone?: string): boolean {
  return Boolean(phone && phone.replace(/\D/g, '').length >= 7 && !/^0+$/.test(phone.replace(/\D/g, '')));
}

function deterministicRole(lead: RawLeadData): { role: string | null; confidence: number; evidence: string } {
  if (isExcludedEntity(lead)) {
    return { role: 'unknown', confidence: 0, evidence: 'Entity is excluded or non-commercial; no independent buyer role is assigned.' };
  }
  const category = categoryText(lead);
  if (/dentist|dental/.test(category)) return { role: 'dentist/clinic owner', confidence: 45, evidence: 'Role inferred from the dental category; individual decision-maker name is not verified.' };
  if (/doctor|clinic|medical|health|dermat|physio|surgery/.test(category)) return { role: 'doctor/clinic owner', confidence: 45, evidence: 'Role inferred from the healthcare category; individual decision-maker name is not verified.' };
  if (/law|legal|attorney|accounting|tax/.test(category)) return { role: 'lawyer/partner', confidence: 45, evidence: 'Role inferred from the professional-services category; individual decision-maker name is not verified.' };
  if (/enterprise|logistics|freight|manufactur|wholesale|distribution/.test(category)) return { role: 'managing director/manager', confidence: 40, evidence: 'Role inferred from the operating category; individual decision-maker name is not verified.' };
  if (lead.commercialEligibility !== 'excluded') return { role: 'owner/founder', confidence: 40, evidence: 'Owner/founder is a low-confidence archetype inferred from a local business listing; individual name is not verified.' };
  return { role: 'unknown', confidence: 0, evidence: 'Available category and entity evidence is insufficient to assign a buyer role.' };
}

function deterministicTriggers(lead: RawLeadData, enrichment: EnrichmentOutput): string[] {
  const triggers: string[] = [];
  const text = `${enrichment.signals.join(' ')} ${enrichment.summary}`.toLowerCase();
  if (!enrichment.hasWebsite || ['inaccessible', 'none', 'suspicious_domain'].includes(enrichment.websiteExistenceStatus || '')) triggers.push('no_website');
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
  if (enrichment.detectedSocials?.length || enrichment.socialAudit?.identityStatus === 'matched') triggers.push('active_social_media');
  if (/whatsapp|direct message|dm-based|wa\.me/.test(text) || enrichment.detectedFeatures?.hasWhatsAppCta) triggers.push('heavy_dependence_on_whatsapp');
  // Popularity estimates are discovery heuristics, not customer-review proof.
  const reputation = (lead.userRatingsTotal || 0) >= 25 || (lead.rating || 0) >= 4;
  if (reputation && (!enrichment.hasWebsite || enrichment.websiteQuality === 'poor')) triggers.push('strong_reputation_weak_web');
  for (const opportunity of enrichment.conversionOpportunities || []) triggers.push(`conversion_opportunity:${opportunity.type}`);
  for (const theme of enrichment.reviewIntelligence?.themes || []) {
    if (theme.count >= 2) triggers.push(`review_complaint:${theme.theme}`);
  }
  if ((enrichment.digitalPainOpportunity?.score || 0) >= 60) triggers.push('high_customer_pain_opportunity');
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
   * 'no_website' (if lead has no website URL or unreachable)
   * 'outdated_website' (if website exists but has stale copyright, lacks SSL, or poor layout)
   * 'poor_mobile_experience' (if missing viewport or mobile layout cues)
   * 'no_booking_or_ordering' (if customer-facing business lacks online booking/e-commerce)
   * 'heavy_dependence_on_whatsapp' (especially common in Pakistan / South Asian local commerce)
   * 'active_social_media' (if social links/profiles detected during enrichment)
   * 'strong_reputation_weak_web' (if popular/high ratings but absent or broken website)
   * 'high_value_service_category' (e.g., dental, aesthetic clinic, legal, specialized contracting, high AOV dining)
   * 'competitor_digital_disadvantage' (lacking direct digital capture while operating in competitive metro)

4. COMMERCIAL THINKING (Sales Strategy):
   - Do NOT output generic platitudes like "Business needs a modern website."
   - Instead formulate specific commercial problem statements:
     * Problem: "High-reputation clinic with no digital booking intake."
     * Business Impact: "Prospective patients from local search or referrals have no 24/7 capture funnel and may bounce to tech-enabled competitors."
     * Website Opportunity: "Modern high-converting web landing page with instant WhatsApp inquiry button and appointment request calendar."
     * Strongest Sales Angle: "Convert existing local search reputation and walk-in word-of-mouth into automated appointment bookings."

5. GOVERNMENT / NON-PROFIT / ENTERPRISE GUARDRAIL:
   - If the entity is a government department, public utility, consulate, court, or massive corporate chain franchise, mark:
     * estimatedCommercialPotential: 'low'
     * urgency: 'low'
     * reasoning: Explicitly note that public sector or corporate enterprise entities buy via formal government tenders or centralized IT, making them unsuitable for independent agency outreach.

==================================================
LEAD & ENRICHMENT CONTEXT
==================================================
- Business Name: ${lead.name}
- Category: ${lead.category || 'Local Business'}
- Entity Type: ${lead.entityType || 'unknown'}
- Commercial Eligibility: ${lead.commercialEligibility || 'unknown'} (${lead.eligibilityConfidence ?? 0}% confidence)
- Eligibility Reasons: ${(lead.eligibilityReasons || []).join('; ') || 'None recorded'}
- City / Address: ${lead.address}
- Phone: ${lead.phone || 'None listed'}
- Stated Website: ${lead.website || 'NONE'}
- Regional Nuance: ${isPakistan ? 'Pakistan (WhatsApp is primary commercial channel)' : 'International (Email/Phone/Web)'}
- Directory Sourcing Signals: ${popInfo}

ENRICHMENT FINDINGS & DEEP AUDIT:
- Has Website: ${enrichment.hasWebsite} (Status: ${enrichment.websiteExistenceStatus || 'exists'})
- Evaluated Quality: ${enrichment.websiteQuality}
- SSL Status: ${enrichment.sslStatus || 'none'}
- Mobile Optimized: ${enrichment.mobileOptimizedHint ? 'Yes' : 'No'}
- Stale Copyright Year: ${enrichment.staleYearDetected || 'None detected'}
- Online Booking / Payment: ${enrichment.hasBookingOrPayment ? 'Yes' : 'No'}
- Social Links Detected: ${enrichment.detectedSocials?.join(', ') || 'None'}
- Social Profile Audit: ${enrichment.socialAudit ? `${enrichment.socialAudit.identityStatus} identity (${enrichment.socialAudit.identityConfidence}% confidence), ${enrichment.socialAudit.followerCount ?? 'unknown'} followers, last post ${enrichment.socialAudit.lastPostAgeDays === null || enrichment.socialAudit.lastPostAgeDays === undefined ? 'unknown' : `${enrichment.socialAudit.lastPostAgeDays} days ago`}, signals: ${enrichment.socialAudit.commercialSignals.join('; ') || 'none'}` : 'No scraped social profile'}
- Verified Direct Email: ${enrichment.detectedEmail || 'None'}
- Commercial Gaps Identified: ${enrichment.commercialGaps?.join('; ') || 'None noted'}
- Conversion Gaps: ${enrichment.conversionGaps?.join('; ') || 'None noted'}
- Customer Intent Signals: ${enrichment.customerIntentSignals?.map((item) => `${item.intent} (${item.confidence}) — ${item.evidence.join('; ')}`).join(' | ') || 'None observed'}
- Review Intelligence: ${enrichment.reviewIntelligence?.themes.map((theme) => `${theme.theme} (${theme.count} reviews) — ${theme.examples[0] || ''}`).join(' | ') || 'No review text analyzed'}
- Technical Gaps: ${enrichment.technicalGaps?.join('; ') || 'None noted'}
- Web Opportunity Summary: "${enrichment.websiteOpportunitySummary || enrichment.summary}"
- Enrichment Signals:
${enrichment.signals.map((s) => `  * ${s}`).join('\n')}
- Technical Summary: ${enrichment.summary}

==================================================
OUTPUT SCHEMA REQUIREMENTS
==================================================
Provide a complete, rigorously validated BuyerIntelligenceOutput JSON object matching all required fields.
`;

  if (retryFeedback) {
    prompt += `\n\n[SYSTEM RETRY NOTICE]: Your previous response was invalid because:\n${retryFeedback}\nCorrect this specific issue and return strictly valid JSON matching the schema.`;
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
      decisionMakerEvidence: {
        type: Type.ARRAY,
        items: { type: Type.STRING },
        description: 'Empirical justification for the decision maker role without hallucinating individual names',
      },
      likelyContactChannels: {
        type: Type.ARRAY,
        items: { type: Type.STRING },
        description: 'Best outreach channels ranked by reachability (e.g. ["whatsapp", "phone", "email", "walk-in"])',
      },
      contactChannelConfidence: {
        type: Type.INTEGER,
        description: 'Confidence score (0-100) in reaching the decision maker via these channels',
      },
      businessMaturity: {
        type: Type.STRING,
        enum: ['new', 'growing', 'established', 'unknown'],
        description: 'Estimated stage of business maturity',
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
      estimatedProjectComplexity: {
        type: Type.STRING,
        enum: ['simple', 'standard', 'advanced', 'unknown'],
        description: 'Estimated build complexity for a freelancer/agency',
      },
      estimatedCommercialPotential: {
        type: Type.STRING,
        enum: ['low', 'medium', 'high', 'very_high'],
        description: 'Overall commercial attractiveness and buying capacity of the lead',
      },
      urgency: {
        type: Type.STRING,
        enum: ['low', 'medium', 'high', 'unknown'],
        description: 'Estimated buying urgency',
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
      strongestSalesAngle: {
        type: Type.STRING,
        description: 'The single most compelling, high-converting value proposition for outreach',
      },
      recommendedNextAction: {
        type: Type.STRING,
        description: 'Actionable next sales step for the agency/freelancer',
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
      'decisionMakerEvidence',
      'likelyContactChannels',
      'contactChannelConfidence',
      'businessMaturity',
      'buyingTriggers',
      'commercialProblems',
      'websiteOpportunity',
      'likelyServiceType',
      'estimatedProjectComplexity',
      'estimatedCommercialPotential',
      'urgency',
      'likelyObjections',
      'objectionResponses',
      'strongestSalesAngle',
      'recommendedNextAction',
      'reasoning',
      'evidence',
    ],
  };

  const rawResult = await LLMClient.generate<BuyerIntelligenceOutput>(
    'buyer_intelligence',
    prompt,
    schema,
    {
      temperature: 0.2,
      systemInstruction:
        'You are the BUYER INTELLIGENCE agent in Prospera. You analyze business buying propensity, decision-maker archetypes, commercial problems, and strategic sales angles without hallucinating facts. Always return strictly valid JSON matching the schema.',
    }
  );

  // Robust post-processing and guardrails
  const decisionMakerConfidence = clamp(rawResult.decisionMakerConfidence, 0, 100, 0);
  const contactChannelConfidence = clamp(rawResult.contactChannelConfidence, 0, 100, 0);

  const businessMaturity = ['new', 'growing', 'established', 'unknown'].includes(
    rawResult.businessMaturity
  )
    ? rawResult.businessMaturity
    : 'unknown';

  const estimatedProjectComplexity = ['simple', 'standard', 'advanced', 'unknown'].includes(
    rawResult.estimatedProjectComplexity
  )
    ? rawResult.estimatedProjectComplexity
    : 'unknown';

  const estimatedCommercialPotential = ['low', 'medium', 'high', 'very_high'].includes(
    rawResult.estimatedCommercialPotential
  )
    ? rawResult.estimatedCommercialPotential
    : 'unknown';

  const urgency = ['low', 'medium', 'high', 'unknown'].includes(rawResult.urgency)
    ? rawResult.urgency
    : 'unknown';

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
          sourceUrl: lead.website || null,
          observedAt: new Date().toISOString(),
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
          sourceUrl: lead.website || null,
          observedAt: new Date().toISOString(),
          confidence: 'high',
        },
      ];
  const allowedTriggers = new Set<string>([
    ...(!enrichment.hasWebsite || ['inaccessible', 'none', 'suspicious_domain'].includes(enrichment.websiteExistenceStatus || '') ? ['no_website'] : []),
    ...(enrichment.staleYearDetected || enrichment.websiteQuality === 'poor' ? ['outdated_website'] : []),
    ...(enrichment.mobileOptimizedHint === false && enrichment.mobileDetectionStatus !== 'uncertain' ? ['poor_mobile_experience'] : []),
    ...(enrichment.hasBookingOrPayment === false && enrichment.bookingDetectionStatus !== 'uncertain' ? ['no_booking_or_ordering'] : []),
    ...(enrichment.detectedSocials?.length ? ['active_social_media'] : []),
    'heavy_dependence_on_whatsapp',
    'strong_reputation_weak_web',
    'high_value_service_category',
    ...(enrichment.detectedFeatures?.hasContactForm === false && enrichment.detectedFeatures?.hasQuoteRequest === false && /gym|fitness|athletic|crossfit|yoga|pilates|wellness/.test(categoryText(lead)) ? ['conversion_opportunity:lead_capture'] : []),
    ...(enrichment.conversionOpportunities || []).map((opportunity) => `conversion_opportunity:${opportunity.type}`),
    ...(enrichment.reviewIntelligence?.themes || []).map((theme) => `review_complaint:${theme.theme}`),
    ...(enrichment.digitalPainOpportunity && enrichment.digitalPainOpportunity.score >= 60 ? ['high_customer_pain_opportunity'] : []),
  ]);
  const verifiedTriggers = deterministicTriggers(lead, enrichment);
  const buyingTriggerStrength = calculateBuyingTriggerStrength(verifiedTriggers);
  const roleAssessment = deterministicRole(lead);
  const channelAssessment = deterministicChannels(lead, enrichment, isPakistan);
  const excluded = isExcludedEntity(lead);
  const activeSignals = Number(Boolean(lead.phone && hasValidPhone(lead.phone))) + Number(Boolean(lead.rating || lead.userRatingsTotal)) + Number(Boolean(enrichment.detectedSocials?.length)) + Number(Boolean(enrichment.detectedAdSpend || enrichment.hiringSignal));
  const verifiedActivity = (lead.userRatingsTotal || 0) >= 25 || (lead.rating || 0) >= 4 || Boolean(enrichment.detectedAdSpend || enrichment.hiringSignal);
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
    : buyingTriggerStrength.score >= 7 && (enrichment.detectedAdSpend || enrichment.hiringSignal) && hasMaterialGap
    ? 'high'
    : buyingTriggerStrength.score >= 4 && hasMaterialGap && activeSignals >= 2
    ? 'medium'
    : hasMaterialGap
    ? 'unknown'
    : 'low';
  const deterministicMaturity: BuyerIntelligenceOutput['businessMaturity'] =
    (lead.userRatingsTotal || 0) >= 50 || ((lead.rating || 0) >= 4 && hasValidPhone(lead.phone))
      ? 'established'
      : enrichment.detectedAdSpend || enrichment.hiringSignal || (enrichment.detectedSocials?.length || 0) >= 2
      ? 'growing'
      : 'unknown';
  const deterministicComplexity: BuyerIntelligenceOutput['estimatedProjectComplexity'] =
    enrichment.detectedEcommercePlatform || enrichment.hasBookingOrPayment ? 'advanced' : enrichment.hasWebsite ? 'standard' : 'simple';
  const deterministicAngle = verifiedTriggers.includes('no_booking_or_ordering')
    ? 'Review an online booking or enquiry flow based on the detected absence of a verified booking path.'
    : verifiedTriggers.includes('no_website')
    ? 'Discuss an owned digital presence based on the verified absence of an accessible website.'
    : verifiedTriggers.includes('outdated_website')
    ? 'Discuss a focused website modernization based on the observed technical and conversion signals.'
    : 'Review the existing digital journey and validate whether a focused improvement would support current business goals.';
  const deterministicNextAction = excluded
    ? 'Do not pursue standard outbound; review the relevant public-sector, nonprofit, or procurement pathway first.'
    : enrichment.websiteExistenceStatus === 'js_rendered_uncertain' || enrichment.socialAudit?.identityStatus === 'uncertain'
    ? 'Perform manual verification before making a personalized sales claim.'
    : channelAssessment.channels.includes('whatsapp')
    ? 'Send a concise WhatsApp message referencing one verified finding and ask whether the relevant owner or manager handles digital projects.'
    : channelAssessment.channels.includes('email')
    ? 'Send a short evidence-based email and ask whether the owner or manager is responsible for the digital presence.'
    : hasValidPhone(lead.phone)
    ? 'Call the listed business number and verify the appropriate owner or manager before discussing the opportunity.'
    : 'Verify a reachable business contact before outreach.';

  return {
    likelyDecisionMakerRole: excluded ? 'unknown' : roleAssessment.role,
    decisionMakerConfidence: excluded ? 0 : Math.min(decisionMakerConfidence, roleAssessment.confidence),
    decisionMakerEvidence: [roleAssessment.evidence],
    likelyContactChannels: channelAssessment.channels,
    contactChannelConfidence: channelAssessment.confidence,
    businessMaturity: deterministicMaturity,
    buyingTriggers: verifiedTriggers.filter((trigger) => allowedTriggers.has(trigger)),
    buyingTriggerStrength,
    commercialProblems: Array.isArray(rawResult.commercialProblems) && rawResult.commercialProblems.map(String).filter((item) => !unsupportedCommercialClaim(item)).length > 0
      ? rawResult.commercialProblems.map(String).filter((item) => !unsupportedCommercialClaim(item)).slice(0, 6)
      : ['Lacks a dedicated digital acquisition funnel to convert online visitors.'],
    websiteOpportunity: safeNarrative(rawResult.websiteOpportunity, 'Launch a fast, conversion-oriented business landing page with direct contact funnels.'),
    likelyServiceType:
      rawResult.likelyServiceType ||
      (enrichment.hasWebsite
        ? 'Website Modernization & Mobile Optimization'
        : 'New Business Website & Local SEO Setup'),
    estimatedProjectComplexity: deterministicComplexity,
    estimatedCommercialPotential: deterministicPotential,
    urgency: deterministicUrgency,
    likelyObjections:
      Array.isArray(rawResult.likelyObjections) && rawResult.likelyObjections.length > 0
        ? rawResult.likelyObjections
        : ['"We get most of our business through word of mouth."', '"A website is too expensive or unnecessary right now."'],
    objectionResponses:
      Array.isArray(rawResult.objectionResponses) && rawResult.objectionResponses.length > 0
        ? rawResult.objectionResponses
        : [
            'Word of mouth is crucial, but a website ensures referrals can find and contact you instantly instead of losing them to competitors.',
            'A lightweight, high-converting presence can be evaluated against the business’s existing enquiry volume and goals.',
          ],
    strongestSalesAngle: deterministicAngle,
    recommendedNextAction: deterministicNextAction,
    reasoning: safeNarrative(rawResult.reasoning, 'Commercial buying propensity was assessed from the available directory and enrichment evidence.'),
    evidence,
  };
}
