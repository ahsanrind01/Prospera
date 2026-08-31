import { canPursueLead } from '../../eligibility/lib/eligibilityPolicy';
import { isNationalGeographyScope } from '../geography';
import { isGovOrEnterprise } from '../../scoring/lib/scoringGuardrails';
import {
  RawLeadData,
  EnrichmentOutput,
  ContactStrategyOutput,
  ScoringOutput,
  CandidateYieldAssessment,
  YieldBand,
} from '../../../src/types';

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

/**
 * Deterministic, zero-cost progressive qualification & yield estimation for fresh candidates.
 * Evaluates candidate viability, verified contact pathways, and expected contact-readiness
 * BEFORE expensive agent steps (Enrichment, Vision LLM, Social Scrapers, Buyer Intel, Scoring) run.
 */
export function evaluateCandidateYield(
  candidate: RawLeadData,
  request?: { category?: string; city?: string }
): CandidateYieldAssessment {
  const reasons: string[] = [];
  const availableRoutes: Array<'website' | 'phone' | 'email' | 'whatsapp' | 'social'> = [];

  // 1. Initial Commercial Eligibility Safety Gate
  const pursuit = canPursueLead(candidate);
  const isExcluded =
    isGovOrEnterprise(candidate) ||
    pursuit.decision === 'suppress' ||
    candidate.commercialEligibility === 'excluded';

  if (isExcluded) {
    const reason = pursuit.reason || 'Public-sector / enterprise / non-commercial entity excluded';
    return {
      yieldScore: 0,
      yieldBand: 'unviable',
      reasons: [`Suppressed by commercial eligibility: ${reason}`],
      hasConfirmedGeography: false,
      hasConfirmedCategory: false,
      hasConfirmedIdentity: false,
      availableRoutes: [],
      expectedContactReadiness: 0,
      priorityRank: 0,
      disqualificationReason: reason,
    };
  }

  let score = 0;

  // 2. Geography Verification (Max 20 pts)
  let hasConfirmedGeography = false;
  if (
    candidate.geographyStatus === 'outside_area' ||
    candidate.geographyStatus === 'outside_requested_area'
  ) {
    if (isNationalGeographyScope()) {
      score += 5;
      reasons.push('Outside searched geography, but retained for national prospecting');
    } else {
    return {
      yieldScore: 0,
      yieldBand: 'unviable',
      reasons: ['Candidate is outside requested geographic area'],
      hasConfirmedGeography: false,
      hasConfirmedCategory: false,
      hasConfirmedIdentity: false,
      availableRoutes: [],
      expectedContactReadiness: 0,
      priorityRank: 0,
      disqualificationReason: 'Candidate is outside requested geographic area',
    };
    }
  }

  if (
    candidate.geographyStatus === 'verified' ||
    candidate.geographyStatus === 'probable'
  ) {
    hasConfirmedGeography = true;
    score += 20;
    reasons.push(`Geography confirmed (${candidate.geographyStatus})`);
  } else if (
    request?.city &&
    candidate.city &&
    candidate.city !== candidate.searchCityContext &&
    candidate.city.toLowerCase().includes(request.city.toLowerCase())
  ) {
    hasConfirmedGeography = true;
    score += 15;
    reasons.push('Structured city field matches requested city string');
  } else {
    score += 5;
    reasons.push('Geography unverified or inferred from broad region');
  }

  // 3. Category & Commercial Match (Max 15 pts)
  let hasConfirmedCategory = false;
  if (!candidate.categoryUnverified && candidate.category) {
    hasConfirmedCategory = true;
    score += 15;
    reasons.push(`Category confirmed: ${candidate.category}`);
  } else if (candidate.category) {
    score += 5;
    reasons.push(`Category unverified: ${candidate.category}`);
  }

  // 4. Identity & Uniqueness (Max 15 pts)
  let hasConfirmedIdentity = false;
  if (candidate.possibleDuplicateUnresolved) {
    score -= 10;
    reasons.push('Unresolved potential duplicate identity');
  } else if (
    candidate.verificationStatus === 'directory_verified' ||
    candidate.verificationStatus === 'observed' ||
    candidate.candidateState === 'verified'
  ) {
    hasConfirmedIdentity = true;
    score += 15;
    reasons.push(`Identity verified (${candidate.verificationStatus || candidate.candidateState})`);
  } else {
    score += 8;
    reasons.push('Initial directory identity');
  }

  // 5. Contact Pathways Availability (Max 35 pts)
  // Website
  const hasWebsite = Boolean(
    candidate.website &&
      candidate.website.trim().length > 3 &&
      !candidate.website.toLowerCase().includes('facebook.com') &&
      !candidate.website.toLowerCase().includes('instagram.com')
  );
  if (hasWebsite) {
    availableRoutes.push('website');
    score += 15;
    reasons.push('Website present');
  }

  // Phone
  const hasPhone = Boolean(candidate.phone && candidate.phone.trim().replace(/\D/g, '').length >= 7 && candidate.phone.trim().replace(/\D/g, '').length <= 15);
  if (hasPhone) {
    availableRoutes.push('phone');
    score += 15;
    reasons.push('Direct phone present');

    // WhatsApp route plausibility
    const digits = candidate.phone!.replace(/\D/g, '');
    const whatsappObserved = Boolean(
      candidate.contactDiscovery?.whatsappLinks?.length ||
      candidate.contactDiscovery?.phones?.some((e) => e.viaWhatsApp || e.channel === 'whatsapp')
    );
    if (whatsappObserved) {
      availableRoutes.push('whatsapp');
      score += 5;
    }
  }

  // Direct Email
  if ((candidate.contactVerification?.email === 'provider_verified' || candidate.contactVerification?.email === 'operator_verified') && (candidate.email || (candidate as any).detectedEmail)) {
    availableRoutes.push('email');
    score += 10;
    reasons.push('Direct email observed');
  }

  // Social Handle
  const hasSocial = Boolean(
    candidate.socialDiscovery?.instagramHandle ||
      candidate.socialDiscovery?.facebookHandle ||
      candidate.socialProfile?.handle ||
      (candidate.socialLinks && candidate.socialLinks.length > 0)
  );
  if (hasSocial) {
    availableRoutes.push('social');
    score += 10;
    reasons.push('Matched social handle/profile present');
  }

  // 6. Market Activity & Reputation Proof (Max 15 pts)
  if (candidate.rating && (candidate.userRatingsTotal || 0) >= 10) {
    score += 15;
    reasons.push(`Strong customer volume: ${candidate.rating}★ (${candidate.userRatingsTotal} reviews)`);
  } else if (candidate.rating && (candidate.userRatingsTotal || 0) >= 3) {
    score += 10;
    reasons.push(`Active customer reviews: ${candidate.rating}★ (${candidate.userRatingsTotal} reviews)`);
  } else if (candidate.commercialEligibility === 'eligible') {
    score += 5;
  }

  const finalYieldScore = clamp(score, 0, 100);
  const expectedContactReadiness = Number((finalYieldScore / 100).toFixed(2));

  // Determine Yield Band
  let yieldBand: YieldBand;
  const hasMultipleChannels = availableRoutes.length >= 2;
  const hasDigitalPresence = availableRoutes.includes('website') || availableRoutes.includes('social');

  if (finalYieldScore >= 70 && hasMultipleChannels && hasDigitalPresence && hasConfirmedIdentity) {
    yieldBand = 'high';
  } else if (finalYieldScore >= 45 && (hasDigitalPresence || hasConfirmedIdentity)) {
    yieldBand = 'medium';
  } else if (finalYieldScore >= 20) {
    yieldBand = 'near_miss';
  } else {
    yieldBand = 'unviable';
  }

  return {
    yieldScore: finalYieldScore,
    yieldBand,
    reasons,
    hasConfirmedGeography,
    hasConfirmedCategory,
    hasConfirmedIdentity,
    availableRoutes,
    expectedContactReadiness,
    priorityRank: finalYieldScore,
  };
}

/**
 * Deterministically decides whether to trigger deep, expensive Playwright + Vision LLM audit.
 * Avoids launching headless browsers or vision models for unambiguous, broken, or low-leverage sites.
 */
export function shouldPerformDeepVisualAudit(
  candidate: RawLeadData,
  enrichment: EnrichmentOutput
): boolean {
  const renderedPageEvidence = Boolean(
    enrichment.websiteCrawl?.pages?.some((page) => (page.contentLength || 0) > 0) ||
    ((enrichment.websiteCrawl?.pagesInspected || 0) > 0 && enrichment.websiteCrawl?.status === 'partial')
  );

  // 1. Hard skips: must have a reachable website and no prompt injection
  if (
    !enrichment.hasWebsite ||
    !candidate.website ||
    (enrichment.websiteQuality === 'none' && !renderedPageEvidence) ||
    (enrichment.websiteExistenceStatus === 'inaccessible' && !renderedPageEvidence) ||
    enrichment.promptInjectionDetected
  ) {
    return false;
  }

  // 2. High-leverage / high-yield prospects
  const yieldBand = candidate.yieldAssessment?.yieldBand;
  if (yieldBand === 'high' || (candidate.prequalificationScore || 0) >= 60) {
    return true;
  }

  // 3. Borderline/dated sites where visual proof differentiates opportunity
  if (enrichment.websiteQuality === 'poor' || enrichment.websiteQuality === 'decent') {
    return true;
  }

  // 4. Digital pain or conversion opportunity signals detected in text crawl
  if (
    enrichment.digitalPainOpportunity &&
    enrichment.digitalPainOpportunity.score >= 40
  ) {
    return true;
  }
  if (enrichment.conversionOpportunities && enrichment.conversionOpportunities.length > 0) {
    return true;
  }

  // 5. High-ticket vertical keywords where visual design drives customer booking
  const highTicketKeywords = [
    'dentist',
    'dental',
    'clinic',
    'doctor',
    'medspa',
    'lawyer',
    'attorney',
    'legal',
    'hvac',
    'roofing',
    'contractor',
    'remodel',
    'plumber',
    'luxury',
    'architect',
  ];
  const cat = (candidate.category || '').toLowerCase();
  if (highTicketKeywords.some((kw) => cat.includes(kw))) {
    return true;
  }

  return false;
}

/**
 * Independent deterministic verification gate before the LLM Drafting Agent runs.
 * Guarantees that only leads with actionable, verified contact routes and safe content proceed to drafting.
 */
export function canDraftLead(
  candidate: RawLeadData,
  enrichment: EnrichmentOutput,
  contactStrategy: ContactStrategyOutput,
  scoring: ScoringOutput
): { allowed: boolean; reason?: string } {
  if (enrichment.promptInjectionDetected) {
    return { allowed: false, reason: 'Prompt injection detected in crawled website content' };
  }

  if (candidate.categoryUnverified) {
    return { allowed: false, reason: 'Business category remains unverified' };
  }

  if (candidate.verificationStatus === 'web_unverified' || candidate.verificationStatus === 'social_unverified') {
    return { allowed: false, reason: 'Business identity remains unverified' };
  }

  if (contactStrategy.decision === 'avoid_outreach') {
    return { allowed: false, reason: 'Contact strategy designated this lead as avoid_outreach' };
  }

  if (contactStrategy.decision === 'research_further') {
    return { allowed: false, reason: 'Contact strategy requires further research before outreach' };
  }

  if (contactStrategy.decision === 'wait') {
    return { allowed: false, reason: 'Contact strategy recommended waiting for later follow-up' };
  }

  if (scoring.priority === 'REJECT' || scoring.priority === 'P4') {
    return { allowed: false, reason: `Scoring priority (${scoring.priority}) is below drafting threshold` };
  }

  // Route verification check
  const channel = contactStrategy.recommendedChannel;
  if (channel === 'email') {
    const hasValidEmail =
      ['present_unverified', 'syntactically_valid', 'provider_verified', 'operator_verified'].includes(candidate.contactVerification?.email || '') &&
      Boolean(enrichment.detectedEmail || candidate.email);
    if (!hasValidEmail) {
      return { allowed: false, reason: 'Recommended email channel lacks an actionable email address' };
    }
  } else if (channel === 'whatsapp' || channel === 'phone') {
    const hasValidPhone =
      ['present_unverified', 'syntactically_valid', 'provider_verified', 'operator_verified'].includes(candidate.contactVerification?.phone || '') &&
      Boolean(candidate.contactVerification?.phoneNormalized || candidate.phone);
    if (!hasValidPhone) return { allowed: false, reason: 'Recommended phone/whatsapp channel lacks verified phone number' };
    return { allowed: true };
  }

  return { allowed: true };
}
