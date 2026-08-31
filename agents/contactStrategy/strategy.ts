import {
  BuyerIntelligenceOutput,
  ContactAssetType,
  ContactDraftAsset,
  ContactRouteSummary,
  ContactStrategyChannel,
  ContactStrategyDecision,
  ContactStrategyOutput,
  EnrichmentOutput,
  LeadTruthClaim,
  ManualOutreachAsset,
  RawLeadData,
  ScoringOutput,
} from '../../src/types';
import { canPursueLead } from '../eligibility/lib/eligibilityPolicy';
import {
  classifySafeToShareFinding,
  evaluateRouteFreshness,
  getGatekeeperAwareRole,
  destinationFor,
  labelFor,
  configuredSender,
  hasPhone,
  getEmailEvidenceStatus,
  hasEmail,
  hasSocial,
  hasContactForm,
  assetTypeFor,
  roleFor,
  evidenceIds,
  hasColdEmailRoute,
} from './classifier';

export function deterministicStrategy(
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

  const channelPrior = { preferred: ['email', 'phone'] as ContactStrategyChannel[], confidence: 70, reason: 'Default fallback prior' };
  const isSouthAsia = false;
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
  } else if (hasSocial(raw, 'instagram')) {
    recommendedChannel = 'instagram';
    channelConfidence = 78;
    approach = 'Use a short, personalized Instagram message referencing one observed opportunity; do not send a mass template.';
    if (hasPhone(raw)) alternatives.push('phone');
  } else if (hasSocial(raw, 'linkedin')) {
    recommendedChannel = 'linkedin';
    channelConfidence = 75;
    approach = 'Use a professional LinkedIn message focused on the business outcome and ask who owns the decision.';
    if (hasEmail(raw, enrichment)) alternatives.push('email');
  } else if (hasSocial(raw, 'facebook')) {
    recommendedChannel = 'facebook';
    channelConfidence = 68;
    approach = 'Use the matched business page to ask for the owner or manager; do not treat the page as an official website.';
  } else if (hasContactForm(raw, enrichment)) {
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
  // Sender configuration is an operator setup concern, not a reason to
  // misclassify a valid cold-email prospect as phone-first or nurture.
  const decision: ContactStrategyDecision = 'contact';
  if (sender.mode === 'not_configured' && hasColdEmailRoute(raw, enrichment)) {
    researchNeeded.push('Configure the sender identity before sending the approved email.');
  }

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

export function normalizeStrategy(value: any, fallback: ContactStrategyOutput): ContactStrategyOutput {
  const channels: ContactStrategyChannel[] = ['email', 'whatsapp', 'phone', 'instagram', 'facebook', 'linkedin', 'contact_form', 'website', 'avoid'];
  const decisions: ContactStrategyDecision[] = ['contact', 'research_further', 'wait', 'avoid_outreach'];
  const requestedChannel = channels.includes(value?.recommendedChannel) ? value.recommendedChannel : fallback.recommendedChannel;
  const allowedChannels = new Set<ContactStrategyChannel>([fallback.recommendedChannel, ...(fallback.alternativeChannels || [])]);
  const channel = allowedChannels.has(requestedChannel) ? requestedChannel : fallback.recommendedChannel;
  const requestedDecision: ContactStrategyDecision = decisions.includes(value?.decision) ? value.decision : fallback.decision;
  const cautionRank: Record<ContactStrategyDecision, number> = { contact: 0, research_further: 1, wait: 2, avoid_outreach: 3 };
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

export function buildManualOutreachAsset(
  raw: RawLeadData,
  enrichment: EnrichmentOutput,
  strategy: ContactStrategyOutput,
  claims: LeadTruthClaim[] = []
): ManualOutreachAsset | undefined {
  const channel = strategy.recommendedChannel;
  if (!['email', 'whatsapp', 'phone', 'instagram', 'facebook', 'linkedin', 'contact_form'].includes(channel)) return undefined;

  const rawFinding = [
    ...(enrichment.signals || []),
    ...(enrichment.commercialGaps || []),
    ...(enrichment.conversionGaps || []),
    enrichment.summary || '',
  ].find((value) => typeof value === 'string' && value.trim()) || 'a digital customer-journey opportunity';
  const { conversationalText } = classifySafeToShareFinding(rawFinding);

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

export function attachSingleFocusOutputs(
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
