import { LLMClient } from '../lib/llmClient';
import {
  BuyerIntelligenceOutput,
  BuyerIntelligenceEvidence,
  EnrichmentOutput,
  RawLeadData,
} from '../src/types';
import { Type } from '@google/genai';

function clamp(val: any, min: number, max: number, fallback: number = min): number {
  const num = typeof val === 'number' && !isNaN(val) ? val : Number(val);
  if (isNaN(num)) return fallback;
  return Math.max(min, Math.min(max, Math.round(num)));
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
    lead.estimatedPopularity !== undefined && lead.estimatedPopularity !== null
      ? `Estimated directory popularity index: ${lead.estimatedPopularity}/100`
      : lead.rating
      ? `${lead.rating}★ (${lead.userRatingsTotal || 0} reviews)`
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
- Verified Direct Email: ${enrichment.detectedEmail || 'None'}
- Commercial Gaps Identified: ${enrichment.commercialGaps?.join('; ') || 'None noted'}
- Conversion Gaps: ${enrichment.conversionGaps?.join('; ') || 'None noted'}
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
            confidence: { type: Type.STRING, enum: ['low', 'medium', 'high'] },
          },
          required: ['claim', 'source', 'confidence'],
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

  const evidence: BuyerIntelligenceEvidence[] = Array.isArray(rawResult.evidence) && rawResult.evidence.length > 0
    ? rawResult.evidence.map((ev) => ({
        claim: String(ev.claim || 'Lead digital presence evaluated'),
        source: String(ev.source || 'enrichment_audit'),
        confidence: ['low', 'medium', 'high'].includes(ev.confidence) ? ev.confidence : 'medium',
      }))
    : [
        {
          claim: enrichment.hasWebsite
            ? `Website evaluated with ${enrichment.websiteQuality} quality score`
            : 'No official website domain detected in directory listing',
          source: 'enrichment_audit',
          confidence: 'high',
        },
      ];

  return {
    likelyDecisionMakerRole: rawResult.likelyDecisionMakerRole || null,
    decisionMakerConfidence,
    decisionMakerEvidence:
      Array.isArray(rawResult.decisionMakerEvidence) && rawResult.decisionMakerEvidence.length > 0
        ? rawResult.decisionMakerEvidence
        : ['Inferred from business category; individual name not directly verified.'],
    likelyContactChannels:
      Array.isArray(rawResult.likelyContactChannels) && rawResult.likelyContactChannels.length > 0
        ? rawResult.likelyContactChannels
        : isPakistan
        ? ['whatsapp', 'phone']
        : ['email', 'phone'],
    contactChannelConfidence,
    businessMaturity,
    buyingTriggers:
      Array.isArray(rawResult.buyingTriggers) && rawResult.buyingTriggers.length > 0
        ? rawResult.buyingTriggers
        : enrichment.hasWebsite
        ? ['website_improvement_needed']
        : ['no_website_presence'],
    commercialProblems:
      Array.isArray(rawResult.commercialProblems) && rawResult.commercialProblems.length > 0
        ? rawResult.commercialProblems
        : ['Lacks a dedicated digital acquisition funnel to convert online visitors.'],
    websiteOpportunity:
      rawResult.websiteOpportunity ||
      'Launch a fast, conversion-oriented business landing page with direct contact funnels.',
    likelyServiceType:
      rawResult.likelyServiceType ||
      (enrichment.hasWebsite
        ? 'Website Modernization & Mobile Optimization'
        : 'New Business Website & Local SEO Setup'),
    estimatedProjectComplexity,
    estimatedCommercialPotential,
    urgency,
    likelyObjections:
      Array.isArray(rawResult.likelyObjections) && rawResult.likelyObjections.length > 0
        ? rawResult.likelyObjections
        : ['"We get most of our business through word of mouth."', '"A website is too expensive or unnecessary right now."'],
    objectionResponses:
      Array.isArray(rawResult.objectionResponses) && rawResult.objectionResponses.length > 0
        ? rawResult.objectionResponses
        : [
            'Word of mouth is crucial, but a website ensures referrals can find and contact you instantly instead of losing them to competitors.',
            'A lightweight, high-converting presence pays for itself with just 1-2 new clients each month.',
          ],
    strongestSalesAngle:
      rawResult.strongestSalesAngle ||
      (enrichment.hasWebsite
        ? `Fix key friction points (${enrichment.signals.slice(0, 2).join('; ')}) to maximize customer conversion.`
        : 'Establish an official digital presence to capture high-intent local searchers.'),
    recommendedNextAction:
      rawResult.recommendedNextAction ||
      (isPakistan
        ? 'Send concise WhatsApp pitch highlighting specific missing conversion features.'
        : 'Send tailored email outreach referencing specific enrichment findings.'),
    reasoning:
      rawResult.reasoning ||
      'Evaluated commercial buying propensity and structured strategic sales angle based on empirical signals.',
    evidence,
  };
}
