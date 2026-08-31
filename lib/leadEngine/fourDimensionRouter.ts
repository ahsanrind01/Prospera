import {
  ContactabilityRung,
  ContactRoute,
  HarvestedSignal,
  LeadDisposition,
  LeadRecord,
  PainSignalType,
  RawLeadData,
  SalesPriority,
  ScoringBreakdown,
  ScoringOutput,
} from '../../src/types';

/**
 * Four-Dimension Conservative Routing Model (§5.4, §11.2)
 *
 * Deterministically derives 4 routing dimensions from verified evidence and LLM sub-scores:
 * 1. identityConfidence (0-100)
 * 2. commercialFit (0-100)
 * 3. painEvidence (0-100)
 * 4. contactability (C0-C5)
 *
 * Then applies deterministic routing rules: HOT, WARM, NURTURE, REJECT.
 */

export interface FourDimensionProfile {
  identityConfidence: number;        // 0-100
  commercialFit: number;             // 0-100
  painEvidence: number;              // 0-100
  contactability: ContactabilityRung;// C0-C5
  disposition: LeadDisposition;
  priority: SalesPriority;
  nurtureReason?: string | null;
  recheckAfter?: string | null;      // ISO date
  routingReason: string;
}

const ROLE_PREFIXES = ['info', 'contact', 'admin', 'office', 'hello', 'enquiries', 'inquiry', 'support', 'help', 'team', 'sales', 'reception', 'frontdesk', 'appointments'];

/**
 * A phone is "dialable for cold outreach" only when it is verified AND a
 * real human or switchboard is expected to answer. VOIP/landline flags are
 * not by themselves disqualifying, but a route that the caller cannot drive
 * must never reach C2 — downgrade those to C4.
 */
function isUsablePhoneForOutreach(route: ContactRoute): boolean {
  if (route.type !== 'phone') return true;
  if (route.confidence !== 'verified') return true;
  const meta = (route as any).metadata || {};
  const lineType = String(meta.lineType || '').toLowerCase();
  if (lineType === 'voip') return false;
  return true;
}

export function determineContactabilityRung(routes: ContactRoute[] = []): ContactabilityRung {
  if (!routes || routes.length === 0) return 'C0';

  const emails = routes.filter((r) => r.type === 'email');
  const phones = routes.filter((r) => r.type === 'phone');
  const usablePhones = phones.filter(isUsablePhoneForOutreach);
  const hasUsablePhone = usablePhones.length > 0;

  // C1: Named, provider-verified direct inbox
  for (const emailRoute of emails) {
    const emailVal = emailRoute.value.toLowerCase();
    const localPart = emailVal.split('@')[0] || '';
    const isRole = ROLE_PREFIXES.some((p) => localPart === p || localPart.startsWith(`${p}.`) || localPart.startsWith(`${p}_`));
    const isVerified = emailRoute.confidence === 'verified';
    if (isVerified && !isRole) {
      return 'C1';
    }
  }

  // C2: Named inferred, verified role email, USABLE direct phone, or verified direct WhatsApp.
  // A VOIP/non-dialable phone route is intentionally excluded from C2 because
  // it cannot drive an outbound call, so it should not imply Strong Outbound.
  if (hasUsablePhone || routes.some((r) => r.type === 'whatsapp' && r.confidence === 'verified')) {
    return 'C2';
  }
  for (const emailRoute of emails) {
    const isVerified = emailRoute.confidence === 'verified';
    if (isVerified) {
      return 'C2';
    }
  }
  for (const emailRoute of emails) {
    const emailVal = emailRoute.value.toLowerCase();
    const localPart = emailVal.split('@')[0] || '';
    const isRole = ROLE_PREFIXES.some((p) => localPart === p || localPart.startsWith(`${p}.`) || localPart.startsWith(`${p}_`));
    if (!isRole) {
      return 'C2';
    }
  }

  // C3: Role inbox on domain, contact form / booking form / quote form, or observed direct WhatsApp,
  //     OR a VOIP-only phone (still surfaced but treated as research, not outbound).
  const hasRoleEmail = emails.length > 0;
  const hasForm = routes.some((r) => r.type === 'contact_form' || r.type === 'booking_form' || r.type === 'quote_form');
  const hasWhatsApp = routes.some((r) => r.type === 'whatsapp');
  const hasVoipOnlyPhone = phones.length > 0 && !hasUsablePhone;
  if (hasRoleEmail || hasForm || hasWhatsApp || hasVoipOnlyPhone) {
    return 'C3';
  }

  // C4: Secondary directory or aggregator route
  const hasDirectory = routes.some((r) => r.type === 'directory');
  if (hasDirectory) {
    return 'C4';
  }

  // C5: Social profile only
  const hasSocial = routes.some((r) => r.type === 'social');
  if (hasSocial) {
    return 'C5';
  }

  return 'C0';
}

export function calculateIdentityConfidence(raw: RawLeadData): number {
  if (raw.businessStatus === 'CLOSED_PERMANENTLY' || raw.businessStatus === 'CLOSED_TEMPORARILY') {
    return 10;
  }
  if (raw.entityType === 'directory' || raw.commercialEligibility === 'excluded') {
    return 15;
  }
  // Verification status from the finder pipeline is the second source of
  // truth. When the directory pipeline marked this lead as `needs_review`
  // or `unverified`, identity confidence MUST NOT exceed 70 — even if all
  // other signals look strong — otherwise the UI shows contradictory
  // "Identity Conf 100%" / "Identity: Unknown" badges.
  if (raw.verificationStatus === 'needs_review' || raw.verificationStatus === 'unverified' || raw.verificationStatus === 'web_unverified' || raw.verificationStatus === 'social_unverified') {
    return 65;
  }
  if (raw.categoryUnverified) {
    return 45;
  }
  if (raw.possibleDuplicateUnresolved) {
    return 55;
  }
  let score = 80;
  if (raw.placeId || raw.googleMapsUrl) score += 10;
  if (raw.website) score += 5;
  if (raw.phone) score += 5;
  return Math.min(100, score);
}

function extractScore(val: any): number {
  if (typeof val === 'number') return val;
  if (val && typeof val.score === 'number') return val.score;
  return 0;
}

export function calculateCommercialFit(
  breakdown?: Partial<Record<keyof ScoringBreakdown, any>>,
  moneyScore = 0
): number {
  if (!breakdown) {
    return Math.min(100, Math.max(0, moneyScore));
  }
  const abilityToPay = extractScore(breakdown.abilityToPay);        // 0-15
  const commercialValue = extractScore(breakdown.commercialValue);  // 0-20
  const serviceFit = extractScore(breakdown.serviceFit);            // 0-5

  const atpNorm = (abilityToPay / 15) * 40;
  const cvNorm = (commercialValue / 20) * 40;
  const sfNorm = (serviceFit / 5) * 20;

  return Math.min(100, Math.max(0, Math.round(atpNorm + cvNorm + sfNorm)));
}

export function calculatePainEvidence(
  breakdown?: Partial<Record<keyof ScoringBreakdown, any>>,
  painScore = 0,
  harvestedSignals: HarvestedSignal[] = []
): number {
  // Pain-evidence is the MAX of three independent inputs:
  //   (a) harvested pain-signal score (concrete observed facts);
  //   (b) LLM-scoring-derived combined website-opportunity + buying-intent;
  //   (c) caller-supplied scalar painScore (legacy).
  // The LLM score alone has been observed to produce false positives when
  // it is anchored to website quality rather than to a concrete felt pain.
  const harvestedPain = harvestedSignals
    .filter((s) => s.kind === 'pain')
    .reduce((sum, s) => sum + (typeof s.weight === 'number' ? s.weight : 0), 0);

  if (!breakdown && harvestedPain === 0) {
    return Math.min(100, Math.max(0, Math.max(painScore, harvestedPain)));
  }
  const webOpp = extractScore(breakdown?.websiteOpportunity);   // 0-25
  const intent = extractScore(breakdown?.buyingIntentTiming);   // 0-15

  const webNorm = (webOpp / 25) * 60;
  const intentNorm = (intent / 15) * 40;
  const directScore = Math.round(webNorm + intentNorm);

  const combined = Math.max(painScore, harvestedPain, directScore);
  return Math.min(100, Math.max(0, combined));
}

/**
 * Returns the list of pain signal types that this lead actually carries AND
 * that match the supplied candidate catalogue (e.g. the mode's
 * `painGate.anyOf`). Use this to drive verdicts on whether a lead is
 * Nurture for `gate_failed_pain` vs `no_current_pain_trigger`.
 */
export function matchingPainSignals(
  harvestedSignals: HarvestedSignal[],
  candidateTypes: readonly PainSignalType[]
): HarvestedSignal[] {
  if (!harvestedSignals?.length || !candidateTypes?.length) return [];
  const set = new Set<PainSignalType>(candidateTypes);
  return harvestedSignals.filter((s) => s.kind === 'pain' && set.has(s.type as PainSignalType));
}

/**
 * Evaluates the Four-Dimension Routing Model and returns the full profile.
 */
export function evaluateFourDimensionRouting(input: {
  raw: RawLeadData;
  breakdown?: Partial<ScoringBreakdown>;
  moneyScore?: number;
  painScore?: number;
  routes?: ContactRoute[];
  harvestedSignals?: HarvestedSignal[];
  painGateAnyOf?: readonly PainSignalType[];
}): FourDimensionProfile {
  const identityConfidence = calculateIdentityConfidence(input.raw);
  const commercialFit = calculateCommercialFit(input.breakdown, input.moneyScore || 0);
  const painEvidence = calculatePainEvidence(input.breakdown, input.painScore || 0, input.harvestedSignals || []);
  const routeEvidence = input.routes?.length ? input.routes : [
    ...(input.raw.phone ? [{
      type: 'phone' as const,
      value: input.raw.phone,
      confidence: input.raw.contactVerification?.phoneValid === false ? 'unverified' as const : 'verified' as const,
      metadata: input.raw.contactVerification?.phoneLineType ? { lineType: input.raw.contactVerification.phoneLineType } : undefined,
    }] : []),
    ...(input.raw.contactVerification?.email === 'provider_verified' || input.raw.contactVerification?.email === 'operator_verified'
      ? [{ type: 'email', value: input.raw.email || '', confidence: 'verified' }]
      : []),
  ] as ContactRoute[];
  const contactability = determineContactabilityRung(routeEvidence);

  // Are there ANY harvested pain signals whose type matches the mode's
  // painGate? This is what `gate_failed_pain` should mean. If the lead has
  // a non-mode pain signal (e.g. `inquiry_path_mobile_failure` for a mode
  // whose gate allows it), this is NOT a gate fail.
  const matchingPain = input.painGateAnyOf
    ? matchingPainSignals(input.harvestedSignals || [], input.painGateAnyOf).length
    : 0;
  const hasAnyPain = (input.harvestedSignals || []).some((s) => s.kind === 'pain');

  const raw = input.raw;
  const isHardExclusion =
    raw.businessStatus === 'CLOSED_PERMANENTLY' ||
    raw.entityType === 'directory' ||
    raw.commercialEligibility === 'excluded' ||
    identityConfidence < 40 ||
    false;

  if (isHardExclusion) {
    return {
      identityConfidence,
      commercialFit,
      painEvidence,
      contactability,
      disposition: 'reject',
      priority: 'REJECT',
      nurtureReason: null,
      recheckAfter: null,
      routingReason: 'Excluded by identity confidence floor, business closure, or directory status',
    };
  }

  // 1. HOT: the spec requires C2 or better, commercial fit >=50 and pain >=60.
  const isDirectlyContactable = contactability === 'C1' || contactability === 'C2';
  if (
    identityConfidence >= 70 &&
    commercialFit >= 50 &&
    painEvidence >= 60 &&
    isDirectlyContactable
  ) {
    return {
      identityConfidence,
      commercialFit,
      painEvidence,
      contactability,
      disposition: 'hot',
      priority: 'P1',
      nurtureReason: null,
      recheckAfter: null,
      routingReason: 'Strong pain evidence, high commercial fit, verified identity, and direct contact route',
    };
  }

  // 2. WARM: C3 or better, commercial fit >=40 and pain evidence >=40.
  const isUsableContactable = isDirectlyContactable || contactability === 'C3';
  if (
    commercialFit >= 40 &&
    painEvidence >= 40 &&
    isUsableContactable
  ) {
    const priority: SalesPriority = painEvidence >= 40 ? 'P2' : 'P3';
    return {
      identityConfidence,
      commercialFit,
      painEvidence,
      contactability,
      disposition: 'warm',
      priority,
      nurtureReason: null,
      recheckAfter: new Date(Date.now() + 30 * 86400000).toISOString(),
      routingReason: 'Viable commercial fit with moderate pain evidence or usable contact route; researchable',
    };
  }

  // 3. NURTURE Route: Genuine business with commercial value, but lacks current pain trigger or contact route
  if (identityConfidence >= 50 && commercialFit >= 35) {
    let nurtureReason: string;
    if (contactability === 'C0' || contactability === 'C5') {
      nurtureReason = 'unreachable_contact_route';
    } else if (matchingPain === 0 && input.painGateAnyOf?.length) {
      // Lead has pain signals, but NONE match the active mode's pain gate.
      nurtureReason = 'gate_failed_pain_mode_mismatch';
    } else if (painEvidence < 25) {
      nurtureReason = 'insufficient_pain_evidence';
    } else {
      nurtureReason = hasAnyPain ? 'pain_below_threshold' : 'no_current_pain_trigger';
    }

    return {
      identityConfidence,
      commercialFit,
      painEvidence,
      contactability,
      disposition: 'nurture',
      priority: 'P4',
      nurtureReason,
      recheckAfter: new Date(Date.now() + 60 * 86400000).toISOString(),
      routingReason: `Good candidate retained in Nurture queue (${nurtureReason}); scheduled for refresh`,
    };
  }

  // Missing evidence is a recheckable NURTURE state, not a terminal reject.
  return {
    identityConfidence,
    commercialFit,
    painEvidence,
    contactability,
    disposition: 'nurture',
    priority: 'P4',
    nurtureReason: 'insufficient_current_evidence',
    recheckAfter: new Date(Date.now() + 60 * 86400000).toISOString(),
    routingReason: 'Candidate retained for recheck because required commercial, pain, or contact evidence is not yet observed',
  };
}
