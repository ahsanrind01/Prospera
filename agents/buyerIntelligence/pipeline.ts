import { LLMClient } from '../../lib/core/llmClient';
import { MODEL } from '../../lib/models';
import {
  BuyerIntelligenceOutput,
  BuyerIntelligenceEvidence,
  EnrichmentOutput,
  RawLeadData,
} from '../../src/types';
import { Type } from '@google/genai';
import { calculateBuyingTriggerStrength } from './lib/buyingTriggers';
import { safePromptData } from '../enrichment/lib/untrustedContent';
import {
  clamp,
  unsupportedCommercialClaim,
  evidenceClaimType,
  safeNarrative,
  evidenceBoundObjections,
  isExcludedEntity,
  hasValidPhone,
  deterministicRole,
  deterministicTriggers,
  deterministicChannels,
  inferredEvidenceSourceUrl,
  evidenceObservedAt,
  generateVerificationQuestion,
} from './helpers';
import { buildStrongestSalesAngle } from './salesAngle';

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
        model: MODEL.SMART,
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
    ...(enrichment.detectedFeatures?.hasContactForm === false && enrichment.detectedFeatures?.hasQuoteRequest === false && /gym|fitness|athletic|crossfit|yoga|pilates|wellness/.test(lead.category || '') ? ['conversion_opportunity:lead_capture'] : []),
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
