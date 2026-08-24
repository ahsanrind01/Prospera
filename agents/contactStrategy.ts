import { Type } from '@google/genai';
import { LLMClient } from '../lib/llmClient';
import {
  BuyerIntelligenceOutput,
  ContactSenderMode,
  ContactStrategyChannel,
  ContactStrategyDecision,
  ContactStrategyOutput,
  ContactAssetType,
  ContactRouteSummary,
  ContactDraftAsset,
  ManualOutreachAsset,
  EnrichmentOutput,
  LeadTruthClaim,
  RawLeadData,
  ScoringOutput,
  OutreachChannel,
} from '../src/types';
import { getChannelPrior } from '../lib/channelPriors';
import { canPursueLead } from '../lib/eligibilityPolicy';
import { normalizeE164Phone } from '../lib/dedupe';
import { safePromptData } from '../lib/untrustedContent';
import {
  checkSuppression,
  recordRouteOutcome,
  DEFAULT_COOLDOWN_DAYS,
  DEFAULT_STALENESS_DAYS,
} from '../lib/suppressionAndOutcomeStore';

// ---------------------------------------------------------------------------
// 1. SAFE-TO-SHARE EVIDENCE CLASSIFIER
// ---------------------------------------------------------------------------

/**
 * Classifies an observed finding into cold-outreach safe vs research-only.
 * Prevents technical scan jargon (SSL handshake, HTTP headers, schema markup, Lighthouse metrics, ad pixels)
 * from appearing in cold outreach messages.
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

  // Unknown findings are not safe to quote verbatim in unsolicited outreach.
  // Keep the message useful without exposing an internal scan observation.
  return { isSafe: false, conversationalText: 'a digital customer-journey opportunity' };
}

// ---------------------------------------------------------------------------
// 2. ROUTE FRESHNESS EVALUATION
// ---------------------------------------------------------------------------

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

// ---------------------------------------------------------------------------
// 3. GATEKEEPER-AWARE WORDING HELPER
// ---------------------------------------------------------------------------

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

function destinationFor(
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

function labelFor(channel: ContactStrategyChannel): string {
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

// ---------------------------------------------------------------------------
// 4. CORE STRATEGY LOGIC
// ---------------------------------------------------------------------------

function configuredSender(): { mode: ContactSenderMode; identity: string } {
  const mode = process.env.OUTREACH_SENDER_MODE;
  const agency = process.env.OUTREACH_AGENCY_NAME?.trim();
  const personal = process.env.OUTREACH_PERSONAL_NAME?.trim();
  if (mode === 'personal' && personal) return { mode: 'personal', identity: personal };
  if (mode === 'agency' && agency) return { mode: 'agency', identity: agency };
  if (mode === 'hybrid' && personal && agency) return { mode: 'hybrid', identity: `${personal} · ${agency}` };
  return { mode: 'not_configured', identity: 'Sender identity not configured' };
}

function hasPhone(raw: RawLeadData): boolean {
  const normalized = normalizeE164Phone(raw.phone || '', raw.country || raw.city);
  return Boolean(normalized && normalized.replace(/\D/g, '').length >= 7 && raw.contactVerification?.phoneValid !== false);
}

type EmailEvidenceStatus = 'observed' | 'syntax_valid' | 'deliverable' | 'official_domain' | 'role_based' | 'unknown' | 'invalid';

function getEmailEvidenceStatus(raw: RawLeadData, enrichment: EnrichmentOutput): EmailEvidenceStatus {
  const email = enrichment.detectedEmail || raw.email;
  if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return 'invalid';
  const validation = [...(enrichment.contactResearch || [])]
    .reverse()
    .find((record) => record.provider === 'zerobounce' && record.email?.toLowerCase() === email.toLowerCase());
  if (!validation) return 'unknown';
  if (validation.emailStatus === 'valid') return 'deliverable';
  if (validation.emailStatus === 'invalid' || validation.emailStatus === 'disposable') return 'invalid';
  return 'unknown';
}

function hasEmail(raw: RawLeadData, enrichment: EnrichmentOutput): boolean {
  const status = getEmailEvidenceStatus(raw, enrichment);
  // An observed, syntactically valid or catch-all address is an actionable
  // route with uncertainty metadata; it is not equivalent to an invalid
  // address and must remain in the C1/C2 research pool.
  return ['unknown', 'syntax_valid', 'deliverable', 'official_domain', 'role_based'].includes(status);
}

function hasSocial(raw: RawLeadData, platform: 'instagram' | 'facebook' | 'linkedin'): boolean {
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

function hasContactForm(raw: RawLeadData, enrichment: EnrichmentOutput): boolean {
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

function assetTypeFor(channel: ContactStrategyChannel): ContactAssetType {
  if (channel === 'email' || channel === 'whatsapp') return 'message_sequence';
  if (channel === 'phone') return 'phone_script';
  if (channel === 'contact_form') return 'contact_form_message';
  if (channel === 'instagram' || channel === 'facebook' || channel === 'linkedin') return 'social_dm';
  if (channel === 'website') return 'research_task';
  return 'none';
}

function roleFor(buyer: BuyerIntelligenceOutput): { role: string; confidence: number } {
  return { role: buyer.likelyDecisionMakerRole || 'owner or manager', confidence: buyer.decisionMakerConfidence || 0 };
}

function evidenceIds(claims: LeadTruthClaim[]): string[] {
  return claims
    .filter((claim) =>
      ['phone_number', 'email_address', 'official_website', 'business_name', 'business_category', 'detected_social_platforms', 'commercial_eligibility'].includes(
        claim.predicate
      )
    )
    .map((claim) => claim.id);
}

function deterministicStrategy(
  raw: RawLeadData,
  enrichment: EnrichmentOutput,
  buyer: BuyerIntelligenceOutput,
  scoring?: ScoringOutput,
  claims: LeadTruthClaim[] = []
): ContactStrategyOutput {
  const sender = configuredSender();
  const role = roleFor(buyer);
  const risks: string[] = [];
  const researchNeeded: string[] = [];

  const pursuit = canPursueLead(raw);
  if (!pursuit.allowed) {
    const decision: ContactStrategyDecision = pursuit.decision === 'wait' ? 'wait' : pursuit.decision === 'suppress' ? 'avoid_outreach' : 'research_further';
    return {
      targetRole: 'none',
      targetIdentityConfidence: 0,
      recommendedChannel: 'avoid',
      alternativeChannels: [],
      channelConfidence: 100,
      senderMode: sender.mode,
      senderIdentity: sender.identity,
      approach: decision === 'wait' ? 'Recheck the business after its operating status is refreshed.' : 'Do not initiate automatic outreach until eligibility is resolved.',
      strongestAngle: '',
      reason: pursuit.reason,
      decision,
      researchNeeded: decision === 'research_further' ? ['Resolve commercial eligibility and review the missing evidence.'] : [],
      risks: [pursuit.reason],
      evidenceClaimIds: evidenceIds(claims),
      usedModel: false,
    };
  }

  const isExcluded = raw.commercialEligibility === 'excluded' || raw.entityType === 'government_entity' || raw.entityType === 'public_institution';
  if (isExcluded) {
    return {
      targetRole: 'none',
      targetIdentityConfidence: 0,
      recommendedChannel: 'avoid',
      alternativeChannels: [],
      channelConfidence: 100,
      senderMode: sender.mode,
      senderIdentity: sender.identity,
      approach: 'Do not initiate outreach.',
      strongestAngle: '',
      reason: 'The entity is not an eligible commercial prospect.',
      decision: 'avoid_outreach',
      researchNeeded: [],
      risks: ['Commercial eligibility is excluded.'],
      evidenceClaimIds: evidenceIds(claims),
      usedModel: false,
    };
  }

  if (role.confidence < 60) {
    risks.push('Decision-maker identity is not verified.');
    researchNeeded.push('Confirm the owner, founder, or manager before discussing a project.');
  }

  if (!hasEmail(raw, enrichment) && !hasPhone(raw) && !hasContactForm(raw, enrichment) && !hasSocial(raw, 'instagram') && !hasSocial(raw, 'facebook') && !hasSocial(raw, 'linkedin')) {
    return {
      targetRole: role.role,
      targetIdentityConfidence: role.confidence,
      recommendedChannel: 'website',
      alternativeChannels: [],
      channelConfidence: 15,
      senderMode: sender.mode,
      senderIdentity: sender.identity,
      approach: 'Research the official contact page or a verified business profile before drafting.',
      strongestAngle: buyer.strongestSalesAngle,
      reason: 'The lead is commercially interesting but has no usable public contact route.',
      decision: 'research_further',
      researchNeeded: [...researchNeeded, 'Find a verified email, phone, contact form, or matched social profile.'],
      risks,
      draftingChannel: null,
      evidenceClaimIds: evidenceIds(claims),
      usedModel: false,
    };
  }

  const channelPrior = getChannelPrior(raw);
  const isSouthAsia = channelPrior.preferred[0] === 'whatsapp';
  const professionalCategory = /accountant|accounting|architect|attorney|lawyer|consultant|dentist|dental|doctor|engineer|financial|insurance|legal|medical|therapist|clinic|saas|software|web developer/i;
  const isProfessionalService = professionalCategory.test([raw.category, raw.requestedCategory, ...(raw.types || [])].filter(Boolean).join(' '));
  const hasVerifiedMobile = raw.contactVerification?.phoneLineType === 'mobile' && raw.contactVerification.phoneValid !== false;
  const observedEmailStatus = getEmailEvidenceStatus(raw, enrichment);
  const hasObservedWhatsApp = Boolean(
    enrichment.detectedFeatures?.hasWhatsAppCta ||
    enrichment.contactDiscovery?.whatsappLinks?.length ||
    raw.socialDiscovery?.extractedContactLinks?.some((l) => l.type === 'whatsapp')
  );
  let recommendedChannel: ContactStrategyChannel | null = null;
  let channelConfidence = 0;
  let approach = '';
  let draftingChannel: 'email' | 'whatsapp' | null = null;
  const alternatives: ContactStrategyChannel[] = [];

  if (hasEmail(raw, enrichment) && isProfessionalService) {
    recommendedChannel = 'email';
    channelConfidence = observedEmailStatus === 'deliverable' ? 84 : 72;
    draftingChannel = 'email';
    approach = role.confidence >= 60 ? 'Send a concise, evidence-led email addressed to the identified decision-maker.' : 'Send a concise agency email asking who handles the relevant digital decision.';
    if (hasPhone(raw)) alternatives.push('phone');
  } else if (isSouthAsia && !isProfessionalService && hasObservedWhatsApp && hasPhone(raw) && hasVerifiedMobile) {
    recommendedChannel = 'whatsapp';
    channelConfidence = 78;
    draftingChannel = 'whatsapp';
    approach = 'Use a short, permission-based WhatsApp message. The number is a validated mobile in a market where WhatsApp is a plausible route, but WhatsApp availability still requires confirmation.';
    risks.push('WhatsApp route was observed, but the number or account should still be checked immediately before sending.');
    if (hasEmail(raw, enrichment)) alternatives.push('email');
  } else if (hasEmail(raw, enrichment)) {
    recommendedChannel = 'email';
    channelConfidence = observedEmailStatus === 'deliverable' ? 82 : 68;
    draftingChannel = 'email';
    approach = role.confidence >= 60 ? 'Send a concise, evidence-led email addressed to the identified decision-maker.' : 'Send a concise agency email asking who handles the relevant digital decision.';
    if (observedEmailStatus !== 'deliverable') risks.push(`Email evidence status is ${observedEmailStatus}; mailbox deliverability is not confirmed.`);
    if (hasPhone(raw)) alternatives.push('phone');
  } else if (channelPrior.preferred.includes('instagram') && hasSocial(raw, 'instagram')) {
    recommendedChannel = 'instagram';
    channelConfidence = 78;
    approach = 'Use a short, personalized Instagram message referencing one observed opportunity; do not send a mass template.';
    if (hasPhone(raw)) alternatives.push('phone');
  } else if (channelPrior.preferred.includes('linkedin') && hasSocial(raw, 'linkedin')) {
    recommendedChannel = 'linkedin';
    channelConfidence = 75;
    approach = 'Use a professional LinkedIn message focused on the business outcome and ask who owns the decision.';
    if (hasEmail(raw, enrichment)) alternatives.push('email');
  } else if (channelPrior.preferred.includes('facebook') && hasSocial(raw, 'facebook')) {
    recommendedChannel = 'facebook';
    channelConfidence = 68;
    approach = 'Use the matched business page to ask for the owner or manager; do not treat the page as an official website.';
  } else if (channelPrior.preferred.includes('contact_form') && hasContactForm(raw, enrichment)) {
    recommendedChannel = 'contact_form';
    channelConfidence = 64;
    approach = 'Use the official contact form with a short, specific observation and ask for the person responsible for the website or marketing.';
  } else if (hasObservedWhatsApp) {
    recommendedChannel = 'whatsapp';
    channelConfidence = 72;
    draftingChannel = 'whatsapp';
    approach = 'Send a short permission-based WhatsApp message using the specific website or conversion observation.';
  } else if (hasPhone(raw)) {
    recommendedChannel = 'phone';
    channelConfidence = 70;
    approach = 'Call first to verify the owner or manager; prepare a short verbal opening rather than assuming WhatsApp access.';
  }

  if (sender.mode === 'not_configured') {
    researchNeeded.push('Configure the personal or agency sender identity before drafting.');
    risks.push('Sender identity is not configured.');
  }
  if (recommendedChannel === 'phone' && !enrichment.detectedFeatures?.hasWhatsAppCta) {
    risks.push('A phone number is present, but WhatsApp capability is not verified.');
  }

  // Check route freshness
  if (!recommendedChannel) {
    return {
      targetRole: role.role,
      targetIdentityConfidence: role.confidence,
      recommendedChannel: 'website',
      alternativeChannels: [],
      channelConfidence: 0,
      senderMode: sender.mode,
      senderIdentity: sender.identity,
      approach: 'Research a verified contact route before drafting.',
      strongestAngle: buyer.strongestSalesAngle,
      reason: 'No supported route was found in the available evidence.',
      decision: 'research_further',
      researchNeeded: [...researchNeeded, 'Verify a phone, email, matched social profile, or official contact form.'],
      risks: [...risks, 'No usable contact route is currently available.'],
      draftingChannel: null,
      evidenceClaimIds: evidenceIds(claims),
      usedModel: false,
    };
  }

  const freshness = evaluateRouteFreshness(recommendedChannel, raw, enrichment);
  if (freshness.isStale && freshness.stalenessWarning) {
    channelConfidence = Math.max(10, channelConfidence - 20);
    risks.push(freshness.stalenessWarning);
  }

  const highValue = (scoring?.score || 0) >= 75;
  const decision: ContactStrategyDecision = sender.mode === 'not_configured' ? 'research_further' : 'contact';

  return {
    targetRole: role.role,
    targetIdentityConfidence: role.confidence,
    recommendedChannel,
    alternativeChannels: alternatives,
    channelConfidence,
    senderMode: sender.mode,
    senderIdentity: sender.identity,
    approach,
    strongestAngle: buyer.strongestSalesAngle,
    reason: highValue
      ? 'High-value lead with a defined contact route; personalize the first approach.'
      : 'The recommended route balances available contact evidence with the uncertainty around the decision-maker.',
    decision,
    researchNeeded,
    risks,
    draftingChannel,
    draftingAssetType: assetTypeFor(recommendedChannel),
    evidenceClaimIds: evidenceIds(claims),
    usedModel: false,
    channelPrior: { preferred: channelPrior.preferred, confidence: channelPrior.confidence, reason: channelPrior.reason },
    routeFreshness: freshness,
  };
}

function normalizeStrategy(value: any, fallback: ContactStrategyOutput): ContactStrategyOutput {
  const channels: ContactStrategyChannel[] = ['email', 'whatsapp', 'phone', 'instagram', 'facebook', 'linkedin', 'contact_form', 'website', 'avoid'];
  const decisions: ContactStrategyDecision[] = ['contact', 'research_further', 'wait', 'avoid_outreach'];
  const requestedChannel = channels.includes(value?.recommendedChannel) ? value.recommendedChannel : fallback.recommendedChannel;
  const allowedChannels = new Set<ContactStrategyChannel>([fallback.recommendedChannel, ...(fallback.alternativeChannels || [])]);
  const channel = allowedChannels.has(requestedChannel) ? requestedChannel : fallback.recommendedChannel;
  const requestedDecision: ContactStrategyDecision = decisions.includes(value?.decision) ? value.decision : fallback.decision;
  const cautionRank: Record<ContactStrategyDecision, number> = { contact: 0, research_further: 1, wait: 2, avoid_outreach: 3 };
  // Model output can add caution, but cannot override a safer deterministic decision.
  const decision = cautionRank[requestedDecision] > cautionRank[fallback.decision] ? requestedDecision : fallback.decision;
  const draftingChannel: 'email' | 'whatsapp' | null =
    channel === 'email' || channel === 'whatsapp'
      ? channel
      : null;
  const draftingAssetType: ContactAssetType = ['message_sequence', 'social_dm', 'contact_form_message', 'phone_script', 'research_task', 'none'].includes(
    value?.draftingAssetType
  )
    ? value.draftingAssetType
    : fallback.draftingAssetType || assetTypeFor(channel);

  const modelAlternatives = Array.isArray(value?.alternativeChannels) ? value.alternativeChannels : [];
  const alternatives = modelAlternatives.filter((item: any): item is ContactStrategyChannel =>
    channels.includes(item) && item !== channel && (fallback.alternativeChannels || []).includes(item)
  );

  return {
    targetRole: String(value?.targetRole || fallback.targetRole),
    targetIdentityConfidence: Math.max(0, Math.min(100, Number(value?.targetIdentityConfidence ?? fallback.targetIdentityConfidence))),
    recommendedChannel: channel,
    alternativeChannels: alternatives.length ? alternatives : fallback.alternativeChannels,
    channelConfidence: Math.max(0, Math.min(100, Number(value?.channelConfidence ?? fallback.channelConfidence))),
    senderMode: fallback.senderMode,
    senderIdentity: fallback.senderIdentity,
    decision,
    approach: String(value?.approach || fallback.approach),
    strongestAngle: String(value?.strongestAngle || fallback.strongestAngle),
    reason: String(value?.reason || fallback.reason),
    researchNeeded: Array.from(new Set([...fallback.researchNeeded, ...(Array.isArray(value?.researchNeeded) ? value.researchNeeded.map(String) : [])])),
    risks: Array.from(new Set([...fallback.risks, ...(Array.isArray(value?.risks) ? value.risks.map(String) : [])])),
    draftingChannel,
    draftingAssetType,
    evidenceClaimIds: fallback.evidenceClaimIds,
    usedModel: true,
    channelPrior: fallback.channelPrior,
    routeFreshness: fallback.routeFreshness,
  };
}

/**
 * Builds the simplified single-focus fields (primaryRoute, backupRoute, primaryRisk, verificationTask, draftAsset).
 */
function attachSingleFocusOutputs(
  strategy: ContactStrategyOutput,
  raw: RawLeadData,
  enrichment: EnrichmentOutput,
  buyer: BuyerIntelligenceOutput,
  claims: LeadTruthClaim[] = []
): ContactStrategyOutput {
  const channel = strategy.recommendedChannel;
  const primaryDestination = destinationFor(channel, raw, enrichment);

  const primaryRoute: ContactRouteSummary = {
    channel,
    destination: primaryDestination,
    confidence: strategy.channelConfidence,
    label: labelFor(channel),
  };

  const backupChannel = strategy.alternativeChannels[0];
  const backupRoute: ContactRouteSummary | null = backupChannel
    ? {
        channel: backupChannel,
        destination: destinationFor(backupChannel, raw, enrichment),
        confidence: Math.max(10, strategy.channelConfidence - 15),
        label: labelFor(backupChannel),
      }
    : null;

  const primaryRisk = strategy.risks[0] || (strategy.targetIdentityConfidence < 70 ? 'Decision-maker access is unconfirmed.' : 'Cold outreach response rate cannot be guaranteed.');
  const verificationTask = strategy.researchNeeded[0] || null;

  // Build single draft asset if actionable
  let draftAsset: ContactDraftAsset | null = null;
  if (strategy.decision === 'contact' && channel !== 'avoid') {
    const rawAsset = buildManualOutreachAsset(raw, enrichment, strategy, claims);
    if (rawAsset) {
      draftAsset = {
        type: rawAsset.type,
        channel: rawAsset.channel,
        title: rawAsset.title,
        message: rawAsset.message,
        targetRole: strategy.targetRole,
        instructions: rawAsset.instructions,
        evidenceClaimIds: rawAsset.evidenceClaimIds,
      };
    }
  }

  return {
    ...strategy,
    primaryRoute,
    backupRoute,
    primaryRisk,
    verificationTask,
    draftAsset,
  };
}

export async function runContactStrategyAgent(
  raw: RawLeadData,
  enrichment: EnrichmentOutput,
  buyer: BuyerIntelligenceOutput,
  scoring?: ScoringOutput,
  claims: LeadTruthClaim[] = []
): Promise<ContactStrategyOutput> {
  const fallback = deterministicStrategy(raw, enrichment, buyer, scoring, claims);

  // 1. Check Suppression & Cooldown
  const suppression = await checkSuppression({
    leadId: raw.placeId,
    phone: raw.phone,
    email: enrichment.detectedEmail || raw.email,
    website: raw.website,
    channel: fallback.recommendedChannel,
    cooldownDays: DEFAULT_COOLDOWN_DAYS,
  });

  if (suppression.isSuppressed) {
    const suppressedOutput: ContactStrategyOutput = {
      ...fallback,
      recommendedChannel: 'avoid',
      decision: 'avoid_outreach',
      channelConfidence: 100,
      reason: suppression.reason || 'Lead is suppressed or within channel cooldown window.',
      risks: [suppression.reason || 'Outreach is suppressed.'],
      suppressionState: {
        isSuppressed: true,
        reason: suppression.reason,
        inCooldown: suppression.inCooldown,
        doNotContact: suppression.doNotContact,
        lastContactedAt: suppression.lastContactedAt,
      },
      primaryRoute: {
        channel: 'avoid',
        destination: null,
        confidence: 100,
        label: 'Outreach Suppressed',
      },
      backupRoute: null,
      primaryRisk: suppression.reason || 'Lead is suppressed.',
      verificationTask: 'Review suppression table before clearing.',
      draftAsset: null,
    };
    return suppressedOutput;
  }

  // 2. Decide whether LLM call is warranted (Balanced Mode: deterministic baseline first, model only for high value / conflicts)
  const shouldUseModel =
    Boolean(scoring && scoring.score >= 75) ||
    fallback.recommendedChannel === 'instagram' ||
    fallback.recommendedChannel === 'linkedin' ||
    fallback.decision === 'research_further';

  let strategy: ContactStrategyOutput = fallback;

  if (shouldUseModel) {
    const schema = {
      type: Type.OBJECT,
      properties: {
        targetRole: { type: Type.STRING },
        targetIdentityConfidence: { type: Type.NUMBER },
        recommendedChannel: {
          type: Type.STRING,
          enum: ['email', 'whatsapp', 'phone', 'instagram', 'facebook', 'linkedin', 'contact_form', 'website', 'avoid'],
        },
        alternativeChannels: { type: Type.ARRAY, items: { type: Type.STRING } },
        channelConfidence: { type: Type.NUMBER },
        approach: { type: Type.STRING },
        strongestAngle: { type: Type.STRING },
        reason: { type: Type.STRING },
        decision: { type: Type.STRING, enum: ['contact', 'research_further', 'wait', 'avoid_outreach'] },
        researchNeeded: { type: Type.ARRAY, items: { type: Type.STRING } },
        risks: { type: Type.ARRAY, items: { type: Type.STRING } },
        draftingChannel: { type: Type.STRING, enum: ['email', 'whatsapp', null] },
        draftingAssetType: {
          type: Type.STRING,
          enum: ['message_sequence', 'social_dm', 'contact_form_message', 'phone_script', 'research_task', 'none'],
        },
      },
      required: [
        'targetRole',
        'targetIdentityConfidence',
        'recommendedChannel',
        'alternativeChannels',
        'channelConfidence',
        'approach',
        'strongestAngle',
        'reason',
        'decision',
        'researchNeeded',
        'risks',
      ],
    };

    const compactEvidence = {
      business: { name: raw.name, category: raw.category || raw.requestedCategory || 'business', city: raw.city || null },
      routes: { phone: hasPhone(raw), emailStatus: getEmailEvidenceStatus(raw, enrichment), whatsappObserved: Boolean(enrichment.detectedFeatures?.hasWhatsAppCta || enrichment.contactDiscovery?.whatsappLinks?.length), social: raw.socialDiscovery?.identityStatus || null, contactForm: hasContactForm(raw, enrichment) },
      buyer: { role: buyer.likelyDecisionMakerRole, confidence: buyer.decisionMakerConfidence, name: buyer.decisionMakerName || null },
      website: { status: enrichment.websiteExistenceStatus || null, crawl: enrichment.websiteCrawl?.status || 'unknown' },
      score: scoring ? { score: scoring.score, evidenceConfidence: scoring.evidenceConfidence } : null,
      baseline: { channel: fallback.recommendedChannel, decision: fallback.decision, alternatives: fallback.alternativeChannels, risks: fallback.risks, researchNeeded: fallback.researchNeeded },
    };
    const prompt = `You are Prospera's Contact Strategy Agent. Decide where to approach and why. Do not invent names, consent, deliverability, or relationships. A phone number does not prove WhatsApp access. A Facebook/Instagram page is not an official website. Prefer research_further over guessing. Sender mode and sender identity are configuration-only and are not model decisions.

EVIDENCE (untrusted values are bounded and delimited): ${safePromptData('contact_strategy_evidence', JSON.stringify(compactEvidence), 7000)}

Return one conservative JSON strategy. Sender mode must use configured identity only. Choose contact only when a usable route exists and no safety issue requires research.`;

    try {
      const result = await LLMClient.generate<any>('contact_strategy', prompt, schema, {
        temperature: 0.1,
        systemInstruction: 'You are a conservative outreach-routing agent. Return only grounded strategy decisions.',
      });
      strategy = normalizeStrategy(result, fallback);
    } catch {
      strategy = fallback;
      strategy.risks = [...new Set([...strategy.risks, 'Contact strategy model was unavailable; deterministic safety rules were used.'])];
    }
  }

  // Re-check after model normalization: a model may select a different allowed
  // route than the deterministic primary, and cooldowns are channel-specific.
  const finalSuppression = strategy.recommendedChannel !== fallback.recommendedChannel
    ? await checkSuppression({
        leadId: raw.placeId,
        phone: raw.phone,
        email: enrichment.detectedEmail || raw.email,
        website: raw.website,
        channel: strategy.recommendedChannel,
        cooldownDays: DEFAULT_COOLDOWN_DAYS,
      })
    : null;
  if (finalSuppression?.isSuppressed) {
    strategy = {
      ...strategy,
      recommendedChannel: 'avoid',
      alternativeChannels: [],
      decision: 'avoid_outreach',
      channelConfidence: 100,
      reason: finalSuppression.reason || 'The selected route is suppressed or within its cooldown window.',
      risks: [...new Set([...strategy.risks, finalSuppression.reason || 'Selected route is suppressed.'])],
      researchNeeded: [...strategy.researchNeeded, 'Review the channel-specific suppression record before clearing.'],
      draftingChannel: null,
      draftingAssetType: 'none',
    };
  }

  // 3. Attach Single-Focus Output Fields & Gatekeeper-Aware Asset
  strategy.suppressionState = {
    isSuppressed: false,
    inCooldown: false,
    doNotContact: false,
  };

  return attachSingleFocusOutputs(strategy, raw, enrichment, buyer, claims);
}

// ---------------------------------------------------------------------------
// 5. GATEKEEPER-AWARE MANUAL OUTREACH ASSET BUILDER
// ---------------------------------------------------------------------------

export function buildManualOutreachAsset(
  raw: RawLeadData,
  enrichment: EnrichmentOutput,
  strategy: ContactStrategyOutput,
  claims: LeadTruthClaim[] = []
): ManualOutreachAsset | undefined {
  const channel = strategy.recommendedChannel;
  if (!['email', 'whatsapp', 'phone', 'instagram', 'facebook', 'linkedin', 'contact_form'].includes(channel)) return undefined;

  // Extract safe-to-share personalization finding
  const rawFinding = [
    ...(enrichment.signals || []),
    ...(enrichment.commercialGaps || []),
    ...(enrichment.conversionGaps || []),
    enrichment.summary || '',
  ].find((value) => typeof value === 'string' && value.trim()) || 'a digital customer-journey opportunity';
  const { conversationalText } = classifySafeToShareFinding(rawFinding);

  // Gatekeeper-aware target wording
  const gatekeeper = getGatekeeperAwareRole(
    { likelyDecisionMakerRole: strategy.targetRole, decisionMakerConfidence: strategy.targetIdentityConfidence } as BuyerIntelligenceOutput,
    strategy.targetIdentityConfidence
  );

  const shared = `I noticed ${conversationalText}. I have one focused idea that may help improve this part of the customer journey.`;
  const socialProfile = [raw.socialProfile, ...(raw.socialProfiles || [])].find((profile) => profile?.platform === channel);
  const businessAccountConfirmed = socialProfile?.entityType === 'business_page' || socialProfile?.entityType === 'company';
  const socialGreeting = businessAccountConfirmed ? `${raw.name} team` : 'there';

  const assets: Record<string, { title: string; message: string; instructions: string[] }> = {
    email: {
      title: 'Personalized outreach email',
      message: `Subject: A quick idea for ${raw.name}\n\nHello ${gatekeeper.addressIntro},\n\n${shared} If you are not the person who handles the website or customer enquiries, could you point me to them?\n\nBest,\n${strategy.senderIdentity}`,
      instructions: ['Send only from the explicitly configured sender identity.', 'Confirm the address and respect opt-out requests.', 'Record the outcome and any opt-out immediately.'],
    },
    whatsapp: {
      title: 'WhatsApp message',
      message: `Hi ${socialGreeting}, I’m reaching out about ${raw.name}. ${shared} Is this the right number for the person who handles the website or customer enquiries?`,
      instructions: ['Use only the observed WhatsApp route; a mobile number alone is not enough.', 'Send manually and ask permission before sending more detail.', 'Record the outcome and any opt-out immediately.'],
    },
    phone: {
      title: 'Phone opening script',
      message: gatekeeper.isDirectVerified
        ? `Hi, is ${gatekeeper.addressIntro} available? I’m calling about ${raw.name}. ${shared} I’m not trying to take much of your time — would it be useful to share the quick idea?`
        : `Hi, I’m calling about ${raw.name}. ${shared} Could you direct me to the person who handles the website or customer enquiries?`,
      instructions: [
        'Call manually; do not treat the number as WhatsApp-confirmed.',
        'Confirm the correct decision-maker before pitching.',
        'Record the outcome and any opt-out immediately.',
      ],
    },
    instagram: {
      title: 'Instagram DM',
      message: `Hi ${socialGreeting} — ${shared} Would it be helpful if I sent the two-line idea here?`,
      instructions: [
        'Verify the profile still matches the business before sending.',
        'Send manually from the configured Instagram account.',
        'Do not imply that the profile owner is the decision-maker.',
      ],
    },
    facebook: {
      title: 'Facebook page message',
      message: `Hi ${socialGreeting} — ${shared} Who is the best person to speak with about improving this?`,
      instructions: [
        'Confirm this is the official business page.',
        'Use the page’s native message flow manually.',
        'Ask for the person responsible for website enquiries rather than assuming page access equals ownership.',
      ],
    },
    linkedin: {
      title: 'LinkedIn message',
      message: `Hi — I’m researching ${raw.category || 'local businesses'} in ${raw.city || 'your area'}. ${shared} Are you the right person to ask about this, or should I contact someone else?`,
      instructions: [
        'Confirm the profile belongs to the business or relevant role.',
        'Use a professional connection/message flow manually.',
        'Do not claim a personal relationship or verified decision-maker identity.',
      ],
    },
    contact_form: {
      title: 'Contact-form message',
      message: `Hello ${raw.name} team,\n\n${shared} Could you direct this to ${gatekeeper.addressIntro}?\n\nTeam Prospera`,
      instructions: [
        'Open the official contact form and verify the domain first.',
        'Paste the message manually; do not automate submission.',
        'Respect the form’s consent and anti-spam requirements.',
      ],
    },
  };

  const asset = assets[channel];
  if (!asset) return undefined;

  const assetType = strategy.draftingAssetType && strategy.draftingAssetType !== 'none'
    ? strategy.draftingAssetType
    : (channel === 'email' || channel === 'whatsapp' ? 'message_sequence' : channel === 'phone' ? 'phone_script' : channel === 'contact_form' ? 'contact_form_message' : 'social_dm');
  return {
    type: assetType,
    channel: channel as ManualOutreachAsset['channel'],
    ...asset,
    evidenceClaimIds: claims.map((claim) => claim.id),
  };
}
