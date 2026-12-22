import { db } from '../server/db/database';
import { containsPromptInjection, runEnrichmentAgent, assessContactVerification } from '../agents/enrichment';
import { checkLeadSuppression } from '../server/services/outreach/suppressionAndOutcomeStore';
import { safeFirstContact } from '../server/services/outreach/firstContact';
import { runVisualAuditAgent } from '../agents/visualAudit';
import { extractVerifiedDecisionMaker, runBuyerIntelligenceAgent } from '../agents/buyerIntelligence';
import { buildManualOutreachAsset, runContactStrategyAgent } from '../agents/contactStrategy';
import { runScoringAgent, calculateSalesPriority, computeEvidenceTier, classifyLeadDisposition, isGovOrEnterprise } from '../agents/scoring';
import { reviewableEmail, verifiedEmail, emailEvidence } from '../src/lib/emailEvidence';
import { hasColdEmailRoute } from '../agents/contactStrategy/classifier';
import { runArbiterAgent } from '../agents/arbiter';
import { runDraftingAgent } from '../agents/drafting';
import { runOfferStrategyAgent } from '../agents/offerStrategy';
import { runEligibilityAgent, canPursueLead } from '../agents/eligibility';
import { enrichLeadWithApifySocial } from '../agents/socialEnrichment';
import { withRetryAndReason } from './retry';
import { beginAgentTelemetry, finishAgentTelemetry, runInAgentTelemetryContext } from '../lib/telemetry/agentTelemetry';
import { logger } from '../lib/core/logger';
import { getIndustryProfile, getBaseDealValue } from '../lib/leadEngine/industryProfiles';
import { harvestSignals } from '../lib/signals/signalHarvester';
import { evaluateGates } from '../lib/signals/moneyPainGates';
import { evaluateFourDimensionRouting } from '../lib/leadEngine/fourDimensionRouter';
import { buildDecisionSummary } from '../lib/leadEngine/decisionSummary';
import { getModeDefinition, DEFAULT_MODE } from '../lib/leadEngine/leadGenModes';
import { assessClaimCorroboration, buildLeadTruthClaims, hasStaleCriticalEvidence } from '../lib/leadEngine/leadTruth';
import { validateScoringOutput } from '../agents/drafting';
import { researchContacts, researchDecisionMaker } from '../agents/contactStrategy';
import type { ContactResearchResult } from '../agents/contactStrategy';
import { reconcileLeadState, reconciledLeadPatch } from './leadStateReconciler';
import {
  shouldPerformDeepVisualAudit,
  canDraftLead,
} from '../agents/finder';
import { validateCategoryRelevance } from '../agents/finder/category';
import { isNationalGeographyScope } from '../agents/finder/geography';
import { buildDemoAgent } from '../server/services/proof/demoAgentBuilder';
import { renderProofAsset } from '../server/services/proof/proofAssetRenderer';
import { getSnippetForCategory } from '../agents/drafting';
import {
  DraftingOutput,
  EnrichmentOutput,
  BuyerIntelligenceOutput,
  LeadRecord,
  LeadStatus,
  OrchestratorRunRequest,
  OutreachChannel,
  RawLeadData,
  RunRecord,
  ScoringBreakdown,
  ScoringOutput,
  ArbiterOutput,
  ContactStrategyOutput,
  OutreachBundle,
  LeadGenMode,
  OfferAssessment,
  DecisionSummary,
  SignalHarvestOutput,
  ScoringDimension,
} from '../src/types';
import { REJECT_BELOW_SCORE, TIER_S_MIN, LOW_CONFIDENCE_GATE, MIN_SALES_VALUE_SCORE, checkpointRank } from './types';

function buildScoringTimeoutFallback(raw: RawLeadData, enrichment: EnrichmentOutput, harvest: SignalHarvestOutput, routes: any[], scoringFloor: number): ScoringOutput {
  const dimension = (score: number, max: number, reasoning: string, evidence: string[]): ScoringDimension => ({
    score: Math.min(max, Math.max(0, Math.round(score))), max, reasoning,
    evidence: evidence.slice(0, 4), confidence: evidence.length > 1 ? 'medium' : 'low',
  });
  const routeCount = routes.length;
  const websiteOpportunityScore = Math.min(25, Math.round(harvest.painScore * 0.25));
  const commercialValueScore = Math.min(20, Math.round(harvest.moneyScore * 0.2));
  const abilityToPayScore = Math.min(15, Math.round(harvest.moneyScore * 0.15));
  const buyingIntentTimingScore = Math.min(15, Math.round(harvest.painScore * 0.15));
  const directReachabilityScore = Math.min(10, routeCount > 0 ? 8 : raw.phone ? 5 : 0);
  const decisionMakerAccessScore = raw.website || raw.phone ? 4 : 2;
  const serviceFitScore = raw.category ? 3 : 0;
  const breakdown: ScoringBreakdown = {
    websiteOpportunity: dimension(websiteOpportunityScore, 25, 'Derived from observed pain and website evidence while the scoring model was unavailable.', harvest.signals.map((s) => s.detail)),
    commercialValue: dimension(commercialValueScore, 20, 'Derived from the deterministic money-signal score.', [`Money evidence score: ${harvest.moneyScore}/100`]),
    abilityToPay: dimension(abilityToPayScore, 15, 'Conservative proxy derived from observed commercial signals.', [`Money evidence score: ${harvest.moneyScore}/100`]),
    buyingIntentTiming: dimension(buyingIntentTimingScore, 15, 'Derived from observed pain signals, without inferring urgency.', [`Pain evidence score: ${harvest.painScore}/100`]),
    reachability: dimension(directReachabilityScore, 10, 'Derived from currently observed contact routes.', routeCount ? [`${routeCount} contact route(s) observed`] : ['No contact route observed']),
    decisionMakerAccess: dimension(decisionMakerAccessScore, 10, 'Conservative fallback; decision-maker identity was not independently scored.', raw.website || raw.phone ? ['Website or phone observed'] : []),
    serviceFit: dimension(serviceFitScore, 5, 'Category fit is carried forward from the qualified discovery candidate.', raw.category ? [`Category: ${raw.category}`] : []),
  };
  const score = Object.values(breakdown).reduce((sum, item) => sum + item.score, 0);
  const routing = evaluateFourDimensionRouting({ raw, moneyScore: harvest.moneyScore, painScore: harvest.painScore, routes, breakdown });
  const evidenceConfidence = 50;
  return {
    needScore: Math.min(35, websiteOpportunityScore + buyingIntentTimingScore), viabilityScore: Math.min(20, commercialValueScore + abilityToPayScore),
    reachabilityScore: Math.min(15, directReachabilityScore + 5), fitScore: Math.min(15, serviceFitScore * 2 + Math.round((decisionMakerAccessScore / 10) * 5)), timingScore: buyingIntentTimingScore,
    websiteOpportunityScore, commercialValueScore, abilityToPayScore, buyingIntentTimingScore, directReachabilityScore, decisionMakerAccessScore, serviceFitScore,
    breakdown, score, evidenceConfidence, evidenceTier: computeEvidenceTier(evidenceConfidence), confidenceSemantics: 'evidence_strength_uncalibrated',
    identityConfidence: routing.identityConfidence, commercialFit: routing.commercialFit, painEvidence: routing.painEvidence, contactability: routing.contactability,
    nurtureReason: routing.nurtureReason, recheckAfter: routing.recheckAfter, priority: calculateSalesPriority(score, evidenceConfidence, isGovOrEnterprise(raw), scoringFloor),
    reasoning: `Deterministic scoring fallback used because the scoring model timed out. ${routing.routingReason}`,
    industryProfile: getIndustryProfile(raw.category || '')?.categoryKeywords?.[0],
  };
}
import { emitTrace } from './telemetryEvents';
import {
  invalidScoringEvidenceIds,
  evidenceIdsForDimension,
  evidenceIdsForText,
  attachBuyerClaimEvidence,
  computeSalesValueScore,
  computeTier,
  adjustEvidenceConfidenceAfterArbitration,
} from './helpers';
import {
  enrichmentSchema,
  buyerIntelligenceSchema,
  scoringSchema,
  arbiterSchema,
  contactStrategySchema,
  draftingSchema,
} from './schemas';

export interface LeadProcessingState {
  contactReadyCount: number;
  manualReadyCount: number;
  leadsProcessed: number;
  disagreementsCount: number;
  manualAssetCount: number;
  avoidedCount: number;
  heldCount: number;
  researchOnlyCount: number;
  failedCount: number;
}

export async function processCandidateWork(
  raw: RawLeadData,
  candidateIndex: number,
  run: RunRecord,
  request: OrchestratorRunRequest,
  ensureActive: () => Promise<void>,
  freshCandidates: RawLeadData[],
  targetQualified: number,
  processAllCandidates: boolean,
  requestedFloor: number | undefined,
  cooldownSince: string,
  resumableByPlaceId: Map<string, LeadRecord>,
  isResume: boolean,
  cohortBenchmark: any,
  state: LeadProcessingState
): Promise<void> {
  const runId = run.id;
  await ensureActive();
  if (!processAllCandidates && !run.researchOnly && state.contactReadyCount >= targetQualified) {
    emitTrace({
      runId,
      agent: 'human_gate',
      status: 'info',
      message: `Reached target of ${targetQualified} qualifying leads. Skipping remaining ${freshCandidates.length - candidateIndex} unprocessed candidates in the pool.`,
    });
    return;
  }

  const initialPursuit = canPursueLead(raw);
  if (initialPursuit.decision === 'suppress') {
    emitTrace({
      runId,
      agent: 'finder',
      status: 'info',
      message: `Excluded non-commercial candidate "${raw.name}" before agent processing: ${initialPursuit.reason}`,
      data: { eligibility: raw.commercialEligibility, reasons: raw.eligibilityReasons || [] },
    });
    return;
  }

  const existingResumeLead = isResume
    ? resumableByPlaceId.get(raw.placeId)
    : undefined;
  const leadId = existingResumeLead?.id || `lead_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`;
  const initialLead: LeadRecord = {
    id: leadId,
    runId,
    mode: run.mode || request.mode || DEFAULT_MODE,
    placeId: raw.placeId,
    status: 'found',
    raw,
    yieldScore: raw.yieldAssessment?.yieldScore,
    yieldBand: raw.yieldAssessment?.yieldBand,
    isSynthetic: Boolean(raw.isSynthetic),
    possibleDuplicateUnresolved: Boolean(raw.possibleDuplicateUnresolved),
    categoryUnverified: Boolean(raw.categoryUnverified),
    verificationStatus: raw.verificationStatus,
    verificationReasons: raw.verificationReasons,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };

  const updateLeadStatusChecked = async (lId: string, status: LeadStatus, extra?: Partial<LeadRecord>, source = 'system') => {
    const before = await db.getLead(lId);
    const updated = await db.updateLeadStatus(lId, status, extra, source);
    if (!updated) throw new Error(`Lead status write did not persist for ${lId} -> ${status}`);
    emitTrace({
      runId,
      leadId: lId,
      leadName: updated.raw?.name || raw.name,
      agent: 'human_gate',
      status: 'info',
      message: `Lead state changed to "${status}" (${source}).`,
      data: {
        dataFlow: { kind: 'state_transition', stage: 'persistence', source },
        before: before
          ? { status: before.status, ...Object.fromEntries(Object.keys(extra || {}).map((key) => [key, before[key as keyof LeadRecord]])) }
          : null,
        after: { status: updated.status, ...extra },
      },
    });
    return updated;
  };
  const updateLeadChecked = async (lId: string, updates: Partial<LeadRecord>) => {
    const before = await db.getLead(lId);
    const updated = await db.updateLead(lId, updates);
    if (!updated) throw new Error(`Lead update did not persist for ${lId}`);
    const changed: Record<string, { before: unknown; after: unknown }> = {};
    for (const [key, after] of Object.entries(updates)) {
      const prior = before ? before[key as keyof LeadRecord] : undefined;
      if (JSON.stringify(prior) !== JSON.stringify(after)) changed[key] = { before: prior, after };
    }
    emitTrace({
      runId,
      leadId: lId,
      leadName: updated.raw?.name || raw.name,
      agent: 'human_gate',
      status: 'info',
      message: `Lead data updated (${Object.keys(changed).length} changed field${Object.keys(changed).length === 1 ? '' : 's'}).`,
      data: { dataFlow: { kind: 'data_mutation', stage: 'persistence' }, changed },
    });
    return updated;
  };

  if (!existingResumeLead) {
    const created = await db.createLead(initialLead);
    if (!created) throw new Error(`Lead creation did not persist for ${leadId}`);
    emitTrace({
      runId,
      leadId,
      leadName: raw.name,
      agent: 'finder',
      status: 'completed',
      message: `Raw candidate persisted as a lead record: "${raw.name}".`,
      data: {
        dataFlow: { kind: 'raw_ingest', stage: 'sourcing' },
        rawProviderPayload: null,
        normalizedRawLeadData: raw,
      },
    });
  } else {
    await updateLeadChecked(leadId, { errorMessage: null, raw });
    if (existingResumeLead.status === 'failed') {
      await updateLeadStatusChecked(leadId, 'enriching', { errorMessage: null }, 'recovery');
    }
  }
  await db.appendTruthClaims(buildLeadTruthClaims(leadId, raw));

  if ((raw.geographyStatus === 'outside_requested_area' || raw.geographyStatus === 'outside_area') && !isNationalGeographyScope()) {
    const reason = raw.geographyStatus === 'outside_requested_area' || raw.geographyStatus === 'outside_area'
      ? 'Candidate is outside the requested geographic area'
      : 'Candidate geography could not be verified from the discovery evidence';
    await updateLeadStatusChecked(leadId, 'verification_required', {
      verificationStatus: 'needs_review',
      verificationReasons: [...(raw.verificationReasons || []), reason],
      errorMessage: reason,
    });
    emitTrace({
      runId,
      leadId,
      leadName: raw.name,
      agent: 'human_gate',
      status: 'info',
      message: `Review required for "${raw.name}" before enrichment: ${reason}.`,
      data: { gateReason: 'geography_verification', geographyStatus: raw.geographyStatus },
    });
    return;
  }
  if ((raw.geographyStatus === 'outside_requested_area' || raw.geographyStatus === 'outside_area') && isNationalGeographyScope()) {
    emitTrace({
      runId,
      leadId,
      leadName: raw.name,
      agent: 'finder',
      status: 'info',
      message: `Retaining "${raw.name}" because this is a national campaign; geography is shown as a warning rather than a rejection.`,
      data: { geographyStatus: raw.geographyStatus, geographyScope: 'national' },
    });
  }

  const identityConflict = Boolean(
    (raw.eligibilityConflicts || []).length > 0 ||
    raw.identityReconciliation?.status === 'needs_review' ||
    raw.possibleDuplicateUnresolved
  );
  if (identityConflict) {
    const reason = (raw.eligibilityConflicts || []).length > 0
      ? `Identity or eligibility conflict: ${(raw.eligibilityConflicts || []).slice(0, 2).join('; ')}`
      : raw.possibleDuplicateUnresolved
      ? 'Possible duplicate identity requires manual resolution'
      : 'Identity sources disagree and require manual verification';
    await updateLeadStatusChecked(leadId, 'verification_required', {
      verificationStatus: 'needs_review',
      verificationReasons: [...(raw.verificationReasons || []), reason],
      errorMessage: reason,
    });
    emitTrace({
      runId,
      leadId,
      leadName: raw.name,
      agent: 'human_gate',
      status: 'info',
      message: `Review required for "${raw.name}" before enrichment: identity evidence conflicts.`,
      data: { gateReason: 'identity_conflict', conflicts: raw.eligibilityConflicts || [], reconciliation: raw.identityReconciliation || null },
    });
    return;
  }

  const recoveredRank = checkpointRank(existingResumeLead?.status === 'failed' ? 'enriching' : existingResumeLead?.status);

  const externalLeadText = [
    raw.name,
    raw.category,
    raw.address,
    raw.website,
    ...(raw.discoveryEvidence || []),
    ...(raw.eligibilityReasons || []),
    ...(raw.socialProfile ? [raw.socialProfile.bio, raw.socialProfile.linkedWebsiteOrContact] : []),
  ];
  if (externalLeadText.some((value) => containsPromptInjection(value))) {
    const reason = 'Instruction-like text detected in external lead metadata; manual verification required';
    await updateLeadStatusChecked(leadId, 'verification_required', {
      verificationStatus: 'needs_review',
      verificationReasons: [...(raw.verificationReasons || []), reason],
      errorMessage: reason,
    });
    emitTrace({
      runId,
      leadId,
      leadName: raw.name,
      agent: 'human_gate',
      status: 'info',
      message: 'Instruction-like external lead metadata detected. Expensive agents skipped pending manual verification.',
      data: { securityWarning: reason },
    });
    return;
  }

  emitTrace({
    runId,
    leadId,
    leadName: raw.name,
    agent: 'finder',
    status: 'completed',
    message: `Candidate registered: "${raw.name}" (${raw.address})`,
    data: { lead: raw },
  });

  if (raw.possibleDuplicateUnresolved) {
    emitTrace({
      runId,
      leadId,
      leadName: raw.name,
      agent: 'finder',
      status: 'info',
      message: `Possible duplicate of an existing lead — flagged for review, not auto-merged`,
      data: { candidate: raw.name, city: raw.city },
    });

    await updateLeadStatusChecked(leadId, 'verification_required', {
      errorMessage: 'Possible duplicate identity requires human resolution before agent processing',
    });
    emitTrace({
      runId,
      leadId,
      leadName: raw.name,
      agent: 'human_gate',
      status: 'info',
      message: `Possible duplicate "${raw.name}" held for human identity resolution; expensive agents were skipped.`,
      data: { possibleDuplicateUnresolved: true },
    });
    return;
  }

  const isDirectoryCandidate =
    raw.discoverySource === 'apify_google_maps' ||
    raw.discoverySource === 'directory' ||
    raw.discoverySource === 'google_maps' ||
    (raw.discoverySources || []).some((source) => source === 'apify_google_maps' || source === 'google_maps' || source === 'directory');
  const isAmbiguousDirectoryCandidate =
    raw.commercialEligibility === 'needs_review' &&
    isDirectoryCandidate;

  if (isAmbiguousDirectoryCandidate) {
    emitTrace({
      runId,
      leadId,
      leadName: raw.name,
      agent: 'finder',
      status: 'started',
      message: `Resolving commercial eligibility for ambiguous directory candidate "${raw.name}"...`,
    });
    const eligibilityTelemetry = beginAgentTelemetry('eligibility', 1, 1, runId, leadId);
    let eligibility;
    try {
      eligibility = await runInAgentTelemetryContext(eligibilityTelemetry, () => runEligibilityAgent(raw));
      finishAgentTelemetry(eligibilityTelemetry, 'success');
    } catch (error) {
      finishAgentTelemetry(eligibilityTelemetry, 'failure', error);
      const reason = 'Commercial eligibility verification failed; manual review is required before expensive agents can run';
      await updateLeadStatusChecked(leadId, 'verification_required', {
        errorMessage: reason,
        verificationStatus: 'needs_review',
        verificationReasons: [...(raw.verificationReasons || []), reason],
      });
      emitTrace({
        runId,
        leadId,
        leadName: raw.name,
        agent: 'human_gate',
        status: 'info',
        message: `Review required for "${raw.name}" because commercial eligibility could not be resolved.`,
        data: { gateReason: 'eligibility_resolution_failed', error: error instanceof Error ? error.message : String(error) },
      });
      return;
    }
    Object.assign(raw, {
      entityType: eligibility.entityType,
      commercialEligibility: eligibility.commercialEligibility,
      eligibilityConfidence: eligibility.confidence,
      eligibilityReasons: eligibility.reasons,
      eligibilityEvidence: eligibility.evidence,
      eligibilityDecision: eligibility.decision,
      operatingStatus: eligibility.operatingStatus,
      procurementModel: eligibility.procurementModel,
      eligibilityReasonCodes: eligibility.reasonCodes,
      eligibilityStructuredEvidence: eligibility.structuredEvidence,
      eligibilityMissingEvidence: eligibility.missingEvidence,
      eligibilityConflicts: eligibility.conflicts,
      eligibilityRecheckAfter: eligibility.recheckAfter,
    });
    await updateLeadChecked(leadId, { raw });
    await db.appendTruthClaims(buildLeadTruthClaims(leadId, raw));
    emitTrace({
      runId,
      leadId,
      leadName: raw.name,
      agent: 'finder',
      status: 'completed',
      message: `Eligibility resolved as [${raw.commercialEligibility}] for "${raw.name}" (${eligibility.confidence}% confidence).`,
      data: { eligibility },
    });
  }

  const postPursuit = canPursueLead(raw);
  if (postPursuit.decision === 'suppress') {
    await updateLeadStatusChecked(leadId, 'rejected', {
      errorMessage: `Excluded before expensive agents: ${postPursuit.reason}`,
      rejectedAt: new Date().toISOString(),
    });
    emitTrace({
      runId,
      leadId,
      leadName: raw.name,
      agent: 'human_gate',
      status: 'info',
      message: `Excluded "${raw.name}" after eligibility review; enrichment and sales agents were skipped (${postPursuit.reason}).`,
      data: { eligibility: raw.commercialEligibility, reasons: raw.eligibilityReasons || [] },
    });
    return;
  }

  if (postPursuit.decision === 'wait') {
    await updateLeadStatusChecked(leadId, 'verification_required', {
      errorMessage: postPursuit.reason,
    });
    emitTrace({
      runId,
      leadId,
      leadName: raw.name,
      agent: 'human_gate',
      status: 'info',
      message: `Outreach paused for "${raw.name}" (${postPursuit.reason}).`,
      data: { gateReason: 'temporarily_closed', eligibility: raw.commercialEligibility },
    });
    return;
  }

  const eligibilityEvidenceInsufficient =
    raw.commercialEligibility === 'eligible' &&
    (raw.entityType === 'unknown' || (raw.eligibilityConfidence ?? 0) < 70 || !(raw.eligibilityEvidence || []).length);
  let gateReason:
    | 'commercial_eligibility_unresolved'
    | 'eligibility_evidence_insufficient'
    | 'category_unverified'
    | 'web_identity_unverified'
    | 'social_identity_unverified'
    | undefined;
  if (raw.commercialEligibility === 'needs_review') gateReason = 'commercial_eligibility_unresolved';
  else if (eligibilityEvidenceInsufficient) gateReason = 'eligibility_evidence_insufficient';
  else if (raw.categoryUnverified) gateReason = 'category_unverified';
  else if (raw.verificationStatus === 'web_unverified') gateReason = 'web_identity_unverified';
  else if (raw.verificationStatus === 'social_unverified') gateReason = 'social_identity_unverified';

  const canBeResolvedByEnrichment = gateReason === 'category_unverified' || gateReason === 'web_identity_unverified' || gateReason === 'social_identity_unverified';
  if (gateReason && !canBeResolvedByEnrichment) {
    await updateLeadStatusChecked(leadId, 'verification_required', {
      errorMessage: eligibilityEvidenceInsufficient
        ? 'Commercial eligibility lacks sufficient confidence or evidence for pipeline entry'
        : 'Commercial eligibility or source identity requires manual verification before agent processing',
    });
    emitTrace({
      runId,
      leadId,
      leadName: raw.name,
      agent: 'human_gate',
      status: 'info',
      message: `Review required for "${raw.name}". Expensive agents were skipped until commercial eligibility is confirmed.`,
      data: {
        gateReason,
        eligibility: raw.commercialEligibility,
        entityType: raw.entityType,
        reasons: raw.eligibilityReasons || raw.verificationReasons || [],
        evidence: raw.eligibilityEvidence || [],
      },
    });
    return;
  }
  if (canBeResolvedByEnrichment) {
    emitTrace({
      runId,
      leadId,
      leadName: raw.name,
      agent: 'enrichment',
      status: 'info',
      message: `Continuing enrichment for "${raw.name}" so website/social/category uncertainty can be resolved before final gating.`,
      data: { gateReason },
    });
  }

  try {
    // ----------------------------------------------------
    // 2. ENRICHMENT AGENT
    // ----------------------------------------------------
    if (recoveredRank < checkpointRank('enriching')) {
      await updateLeadStatusChecked(leadId, 'enriching', { errorMessage: null });
    }
    emitTrace({
      runId,
      leadId,
      leadName: raw.name,
      agent: 'enrichment',
      status: 'started',
      message: `Inspecting digital presence and technical signals for "${raw.name}"...`,
    });

    const enrichment = existingResumeLead?.enrichment || await withRetryAndReason<EnrichmentOutput>(
      async (feedback) => {
        if (feedback) {
          logger.info({ agent: 'enrichment', lead: raw.name, feedback }, 'Retrying with feedback');
        }
        return runEnrichmentAgent(raw, feedback, (message, data) => emitTrace({
          runId,
          leadId,
          leadName: raw.name,
          agent: 'enrichment',
          status: 'info',
          message,
          data,
        }), run.researchOnly);
      },
      {
        agentName: 'enrichment',
        schema: enrichmentSchema as any,
        onRetry: (attempt, reason) => {
          emitTrace({
            runId,
            leadId,
            leadName: raw.name,
            agent: 'enrichment',
            status: 'retrying',
            message: `Enrichment retry attempt ${attempt}: ${reason}`,
          });
        },
      }
    );
    await ensureActive();

    let truthClaims = buildLeadTruthClaims(leadId, raw, enrichment);
    enrichment.truthClaimIds = truthClaims.map((claim) => claim.id);
    await db.appendTruthClaims(truthClaims);
    if (recoveredRank < checkpointRank('enriched')) await updateLeadStatusChecked(leadId, 'enriched', { enrichment });

    emitTrace({
      runId,
      leadId,
      leadName: raw.name,
      agent: 'enrichment',
      status: 'completed',
      message: `Enrichment complete. Quality: [${enrichment.websiteQuality.toUpperCase()}]. ${enrichment.summary}`,
      data: { enrichment },
    });

    const reviewIntel = enrichment.reviewIntelligence;
    if (reviewIntel) {
      const themeSummary = reviewIntel.themes.length
        ? reviewIntel.themes.slice(0, 3).map((theme) => `${theme.theme} (${theme.count})`).join(', ')
        : 'no complaint themes detected';
      emitTrace({
        runId,
        leadId,
        leadName: raw.name,
        agent: 'enrichment',
        status: 'info',
        message: `Google Reviews analyzed: ${reviewIntel.analyzedReviewCount} sampled review(s); ${themeSummary}. ${reviewIntel.unansweredNegativeReviewCount} negative review(s) had no observed owner response.`,
        data: {
          reviewIntelligence: reviewIntel,
          digitalPainOpportunity: enrichment.digitalPainOpportunity || null,
        },
      });
    }

    if (enrichment.promptInjectionDetected) {
      await updateLeadStatusChecked(leadId, 'verification_required', {
        enrichment,
        verificationStatus: 'needs_review',
        verificationReasons: [
          ...(raw.verificationReasons || []),
          ...(enrichment.securityWarnings || ['Instruction-like external content detected during crawl']),
        ],
      });
      emitTrace({
        runId,
        leadId,
        leadName: raw.name,
        agent: 'human_gate',
        status: 'info',
        message: 'External content contained instruction-like text. Lead held for manual verification; downstream agents skipped.',
        data: { securityWarnings: enrichment.securityWarnings || [] },
      });
      return;
    }

    const websiteSocialLinks = (enrichment.detectedSocialUrls || []).map((url) => {
      const lower = url.toLowerCase();
      const platform = lower.includes('facebook.com') ? 'facebook'
        : lower.includes('instagram.com') ? 'instagram'
        : lower.includes('linkedin.com') ? 'linkedin'
        : lower.includes('youtube.com') ? 'youtube'
        : lower.includes('tiktok.com') ? 'tiktok'
        : (lower.includes('twitter.com') || lower.includes('x.com')) ? 'x'
        : null;
      return platform ? { platform, url, source: 'website' as const } : null;
    }).filter(Boolean) as NonNullable<RawLeadData['socialLinks']>;
    if (!enrichment.researchOnly && websiteSocialLinks.length > 0) {
      raw.socialLinks = Array.from(new Map([...(raw.socialLinks || []), ...websiteSocialLinks].map((link) => [`${link.platform}:${link.url}`, link])).values());
      const socialUpdated = await enrichLeadWithApifySocial(raw, { priority: (raw.prequalificationScore || 0) >= 75 ? 'P1' : 'P2' });
      Object.assign(raw, socialUpdated);
      await updateLeadChecked(leadId, { raw });
      emitTrace({
        runId,
        leadId,
        leadName: raw.name,
        agent: 'enrichment',
        status: 'info',
        message: `Website-linked social profile(s) found for "${raw.name}"; selected social enrichment was applied.`,
        data: { provider: 'website_links', socialLinks: raw.socialLinks.map((link) => ({ platform: link.platform, url: link.url })) },
      });
    }

    // Provider categories are often generic (for example, "establishment")
    // even when the business name and website clearly identify the requested
    // niche. Resolve that uncertainty from already-collected evidence before
    // sending the lead to the manual gate. This keeps the safety gate for
    // conflicting or genuinely ambiguous identities.
    if (raw.categoryUnverified && raw.requestedCategory) {
      const websiteEvidence = [
        enrichment.summary,
        ...(enrichment.signals || []),
        enrichment.websiteCrawl?.pages?.map((page) => page.title || page.url).join(' '),
        enrichment.serviceOfferings?.join(' '),
        enrichment.jsonLdData ? JSON.stringify(enrichment.jsonLdData) : null,
        raw.website,
      ].filter(Boolean).join(' ');
      const categoryEvidence = validateCategoryRelevance(
        [websiteEvidence],
        raw.requestedCategory,
        raw.name,
      );
      if (categoryEvidence.isMatch && !categoryEvidence.isDisqualified) {
        raw.categoryUnverified = false;
        raw.categoryMatchStatus = 'matched';
        raw.categoryConfidence = Math.max(raw.categoryConfidence || 0, categoryEvidence.confidence);
        raw.categoryMatchedTerms = Array.from(new Set([
          ...(raw.categoryMatchedTerms || []),
          ...categoryEvidence.matchedTerms,
        ]));
        raw.verificationReasons = (raw.verificationReasons || []).filter((reason) => !/category/i.test(reason));
        await updateLeadChecked(leadId, { raw });
        emitTrace({
          runId,
          leadId,
          leadName: raw.name,
          agent: 'enrichment',
          status: 'info',
          message: `Category uncertainty resolved from business-name/website evidence for "${raw.name}".`,
          data: { requestedCategory: raw.requestedCategory, confidence: raw.categoryConfidence, matchedTerms: raw.categoryMatchedTerms },
        });
      }
    }

    const unresolvedIdentityOrCategory = raw.categoryUnverified ||
      raw.verificationStatus === 'web_unverified' ||
      raw.verificationStatus === 'social_unverified';
    if (unresolvedIdentityOrCategory) {
      const reason = raw.categoryUnverified
        ? 'Business category remains unverified after enrichment'
        : 'Business identity remains unverified after enrichment';
      await updateLeadStatusChecked(leadId, 'verification_required', {
        verificationStatus: 'needs_review',
        verificationReasons: [...(raw.verificationReasons || []), reason],
        errorMessage: reason,
        raw,
        enrichment,
      });
      emitTrace({
        runId,
        leadId,
        leadName: raw.name,
        agent: 'human_gate',
        status: 'info',
        message: `Review required for "${raw.name}" after enrichment: ${reason}.`,
        data: { gateReason: raw.categoryUnverified ? 'category_unverified' : 'identity_unverified' },
      });
      return;
    }

    // Browser + vision work is intentionally after the identity/category
    // gate. A deep visual audit can take over a minute and must not run for a
    // lead that is about to be held for verification.
    // ----------------------------------------------------
    // 2b. CONTACT & DECISION-MAKER RESEARCH (Prior to Buyer Intel & Scoring)
    // ----------------------------------------------------
    await ensureActive();
    if (!enrichment.researchOnly && !raw.decisionMakerResearch) {
      try {
        const researchedDecisionMaker = await researchDecisionMaker(raw);
        if (researchedDecisionMaker) {
          raw.decisionMakerResearch = researchedDecisionMaker;
          await updateLeadChecked(leadId, { raw });
        }
      } catch (error) {
        logger.warn({ lead: raw.name, err: error instanceof Error ? error.message : String(error) }, '[BuyerIntel] Decision-maker research failed gracefully');
      }
    }

    raw.contactVerification = assessContactVerification(raw, enrichment);
    emitTrace({
      runId,
      leadId,
      leadName: raw.name,
      agent: 'contact_strategy',
      status: 'info',
      message: `Researching contact routes for "${raw.name}" (official-site evidence first, paid fallbacks only when eligible).`,
      data: { provider: 'contact_research', score: raw.prequalificationScore || 50, minimumScore: Number(process.env.CONTACT_RESEARCH_MIN_SCORE || 35) },
    });

    // ----------------------------------------------------
    // 2c. EMAIL-SEARCH PIPELINE (published contact pages and profiles)
    // Runs BEFORE the paid Hunter/Snov path so the cheaper free strategies get
    // a chance first. Each new channel appends to contactDiscovery so the
    // truth-claim builder records the provenance.
    // ----------------------------------------------------
    await ensureActive();
    try {
      const { runEmailSearch, enrichWithEmailSearch } = await import('../lib/leadEngine/emailSearchPipeline');
      const emailSearch = await runEmailSearch({ raw, enrichment });
      const newEnrichment = enrichWithEmailSearch(enrichment, emailSearch);
      // Only update detectedEmail if the search pipeline produced a verified answer.
      if (emailSearch.detectedEmail && emailSearch.deliverable && emailSearch.detectedEmail !== enrichment.detectedEmail) {
        newEnrichment.detectedEmail = emailSearch.detectedEmail;
        raw.email = emailSearch.detectedEmail;
        // Promote contactVerification to the new email source.
        raw.contactVerification = assessContactVerification(raw, newEnrichment);
      }
      enrichment.contactDiscovery = newEnrichment.contactDiscovery;
      enrichment.detectedEmail = newEnrichment.detectedEmail;
      emitTrace({
        runId,
        leadId,
        leadName: raw.name,
        agent: 'email_search',
        status: emailSearch.detectedEmail ? 'completed' : 'info',
        message: emailSearch.detectedEmail
          ? `Email-search found ${emailSearch.detectedEmail} via ${emailSearch.provenance} (deliverable: ${emailSearch.deliverable}) in ${emailSearch.durationMs}ms`
          : `Email-search ran for ${emailSearch.durationMs}ms without finding a verified email`,
        data: {
          provenance: emailSearch.provenance,
          deliverable: emailSearch.deliverable,
          verification: emailSearch.verification,
          contactPagesFetched: emailSearch.contactPages?.pagesFetched || 0,
          socialBiosScanned: emailSearch.socialBios?.platformsScanned || [],
          patternsTested: emailSearch.inferred.tested,
        },
      });
    } catch (err: any) {
      logger.warn({ lead: raw.name, err: err?.message || String(err) }, '[LeadProcessor] email-search pipeline failed gracefully');
    }
    await ensureActive();
    const persistedContactResearch = existingResumeLead?.enrichment?.contactResearch;
    const selected = emailEvidence(raw, enrichment);
    const reusablePersistedResearch = Boolean(persistedContactResearch?.length && selected.state === 'valid');
    const contactResearch: ContactResearchResult = reusablePersistedResearch
      ? {
          records: persistedContactResearch!,
          email: selected.email,
          emailStatus: 'valid',
          phoneLineType: raw.contactVerification.phoneLineType || null,
          phoneValid: raw.contactVerification.phoneValid ?? null,
          phoneNormalized: raw.contactVerification.phoneNormalized || null,
        }
      : await researchContacts(raw, enrichment, raw.prequalificationScore || 50);
    await ensureActive();
    emitTrace({
      runId,
      leadId,
      leadName: raw.name,
      agent: 'contact_strategy',
      status: 'info',
      message: contactResearch.records.length
        ? `${reusablePersistedResearch ? 'Reused persisted' : 'Contact research completed'} for "${raw.name}": ${contactResearch.records.map((record) => `${record.provider} ${record.status}`).join(', ')}.`
        : `No additional contact provider was used for "${raw.name}".`,
      data: { provider: 'contact_research', reusedFromCheckpoint: Boolean(reusablePersistedResearch), records: contactResearch.records.map((record) => ({ provider: record.provider, status: record.status, emailStatus: record.emailStatus, phoneValid: record.phoneValid, phoneLineType: record.phoneLineType })) },
    });
    if (contactResearch.records.length) {
      enrichment.contactResearch = reusablePersistedResearch
        ? persistedContactResearch!
        : [...(enrichment.contactResearch || []), ...contactResearch.records];
      if (contactResearch.email && contactResearch.email !== enrichment.detectedEmail) {
        enrichment.detectedEmail = contactResearch.email;
        const emailProvider = contactResearch.records.find((record) => record.email === contactResearch.email)?.provider || 'contact research provider';
        enrichment.emailEvidence = [...(enrichment.emailEvidence || []), `Email discovered by ${emailProvider} for the confirmed business domain; validation status: ${contactResearch.emailStatus || 'unknown'}.`];
        enrichment.contactDiscovery = enrichment.contactDiscovery || { emails: [], phones: [], contactPages: [], contactForms: [], whatsappLinks: [], researchedAt: new Date().toISOString() };
        enrichment.contactDiscovery.emails.push({ value: contactResearch.email, kind: 'email', sourceUrl: raw.website || '', source: 'search', observedAt: new Date().toISOString(), match: 'official_domain' });
      }
      const evidence = emailEvidence(raw, enrichment);
      raw.contactVerification.email = evidence.state === 'valid' ? 'provider_verified'
        : evidence.state === 'invalid' ? 'invalid' : evidence.email ? 'present_unverified' : 'missing';
      if (evidence.email) {
        raw.email = evidence.email;
        raw.contactVerification.emailDomain = evidence.email.split('@')[1];
      }
      if (evidence.state === 'valid') raw.contactVerification.hasUsablePath = true;
      if (contactResearch.phoneLineType) raw.contactVerification.phoneLineType = contactResearch.phoneLineType;
      if (contactResearch.phoneNormalized) raw.contactVerification.phoneNormalized = contactResearch.phoneNormalized;
      if (typeof contactResearch.phoneValid === 'boolean') {
        raw.contactVerification.phoneValid = contactResearch.phoneValid;
        raw.contactVerification.phone = contactResearch.phoneValid ? 'provider_verified' : 'invalid';
        raw.contactVerification.phoneReachability = contactResearch.phoneValid ? 'likely_valid' : 'unknown';
        if (contactResearch.phoneValid) raw.contactVerification.hasUsablePath = true;
      }
      raw.contactVerification.hasActuallyVerifiedPath = Boolean(verifiedEmail(raw, enrichment)) || contactResearch.phoneValid === true;
      const refreshedClaims = buildLeadTruthClaims(leadId, raw, enrichment).filter((claim) => !truthClaims.some((existing) => existing.id === claim.id));
      if (refreshedClaims.length) {
        truthClaims = [...truthClaims, ...refreshedClaims];
        await db.appendTruthClaims(refreshedClaims);
      }
      enrichment.truthClaimIds = truthClaims.map((claim) => claim.id);
    }
    await updateLeadChecked(leadId, { raw, enrichment });

    // ----------------------------------------------------
    const blocked = await checkLeadSuppression({ ...initialLead, raw, enrichment });
    if (blocked.isSuppressed) {
      await updateLeadStatusChecked(leadId, 'verification_required', {
        deliveryStatus: blocked.doNotContact ? 'suppressed' : 'not_sent',
        errorMessage: blocked.reason || 'Contact control review required.',
      });
      state.heldCount++;
      return;
    }
    if (run.researchOnly || enrichment.researchOnly) {
      const evidence = emailEvidence(raw, enrichment);
      const reason = verifiedEmail(raw, enrichment)
        ? 'Confirm the intake role and one callback observation to prepare a first email.'
        : `Email evidence is ${evidence.state.replace(/_/g, ' ')}. Check the official site and verify a relevant address.`;
      await updateLeadStatusChecked(leadId, 'verification_required', { raw, enrichment, errorMessage: reason });
      state.researchOnlyCount++;
      return;
    }

    let visualAudit = raw.visualAudit;
    if (!visualAudit) {
      if (process.env.ENABLE_SHORTLIST_VISION === 'true' && shouldPerformDeepVisualAudit(raw, enrichment)) {
        visualAudit = await runVisualAuditAgent(raw, enrichment);
      } else {
        visualAudit = {
          status: 'skipped',
          analyzedAt: new Date().toISOString(),
          websiteUrl: raw.website || 'none',
          screenshotPaths: {},
          visualQuality: 'unknown',
          visualQualityReason: 'Deep visual inspection skipped (unambiguous crawl or low-yield candidate)',
          maintenanceStatus: 'unknown',
          maintenanceReason: 'Visual audit skipped to conserve resources',
          layoutUsabilityIssues: [],
          mobileSpecificProblems: [],
          textBakedIntoImages: [],
          photographyType: 'unknown',
          photographyReason: 'Visual audit skipped',
          brandingConsistency: 'unknown',
          brandingReason: 'Visual audit skipped',
          visualTrustBadges: [],
          visualDeficiencies: [],
          evidenceSummary: 'Visual audit skipped to conserve browser and vision LLM resources.',
        };
      }
    }
    raw.visualAudit = visualAudit;
    await updateLeadChecked(leadId, { raw, enrichment, visualAudit });
    emitTrace({
      runId,
      leadId,
      leadName: raw.name,
      agent: 'enrichment',
      status: 'info',
      message: `Visual website audit ${visualAudit.status} for "${raw.name}".`,
      data: { visualAudit },
    });

    // 2. SIGNAL HARVEST + MONEY/PAIN GATES (before expensive LLM agents)
    // ----------------------------------------------------
    const mode = (run.mode || request.mode || DEFAULT_MODE) as LeadGenMode;
    const preStage2OutreachCount = await db.countRecentMarketOutreach(raw.city || request.city, cooldownSince, raw.category || request.category);
    const preStage2OutreachLimit = Math.max(1, Number(process.env.MARKET_MAX_RECENT_OUTREACH || 75));
    const harvest = await harvestSignals({ runId, leadId, mode, raw, enrichment, cohort: cohortBenchmark, allowMetered: preStage2OutreachCount !== null && preStage2OutreachCount < preStage2OutreachLimit });
    await db.saveLeadSignals(leadId, runId, mode, harvest);
    const harvestedDisposition = classifyLeadDisposition({ raw, enrichment, harvest });
    await updateLeadChecked(leadId, {
      raw,
      enrichment,
      mode,
      moneyScore: harvest.moneyScore,
      painScore: harvest.painScore,
      signalHarvest: harvest,
      disposition: harvestedDisposition.disposition,
      contactabilityGrade: harvestedDisposition.contactabilityGrade,
      contactRoutes: harvestedDisposition.routes,
      nextReviewAt: harvestedDisposition.nextReviewAt,
      currentTrigger: harvestedDisposition.reason,
    });
    const gateEvaluation = evaluateGates({
      mode,
      signals: harvest.signals,
      harvest,
      enrichment,
      raw,
      estimatedDealValue: Number.MAX_SAFE_INTEGER,
      placeBusinessStatus: raw.businessStatus || null,
    });
    if (!gateEvaluation.allPassed) {
      const definition = getModeDefinition(mode);
      const failingGate = gateEvaluation.gateResults.find((gate) => !gate.passed);
      const assessment: OfferAssessment = {
        mode,
        verdict: 'deprioritize',
        offerTier: null,
        primaryOffer: definition.primaryOfferFamily,
        pitchAngle: '',
        proofAssetSpec: null,
        estimatedDealValue: getBaseDealValue(raw.category),
        monthlyFeeTarget: definition.monthlyFeeTarget,
        moneyScore: harvest.moneyScore,
        painScore: harvest.painScore,
        gateResults: gateEvaluation.gateResults,
        confidence: 0,
        reasoning: `Deprioritized at the ${failingGate?.gate || 'qualification'} gate: ${failingGate?.reason || 'gate failed'}`,
        evidenceUsed: failingGate?.evidence || [],
        assessedAt: new Date().toISOString(),
      };
      await db.saveOfferAssessment(leadId, runId, assessment);
      // Gate failure protects expensive work; it must not erase the cheap,
      // reversible routing answer. Persist a deterministic four-dimension
      // baseline so the operator can see what is known and what is missing
      // even when LLM scoring/arbitration is intentionally skipped.
      const baselineRouting = evaluateFourDimensionRouting({
        raw,
        moneyScore: harvest.moneyScore,
        painScore: harvest.painScore,
        routes: harvestedDisposition.routes,
      });
      const decisionSummary = buildDecisionSummary({
        raw,
        enrichment,
        harvest,
        contactability: baselineRouting.contactability,
        estimatedDealValue: getBaseDealValue(raw.category),
        monthlyFee: getModeDefinition(mode).monthlyFeeTarget,
      });
      const routedDisposition = baselineRouting.disposition;
      const retainedStatus: LeadStatus = routedDisposition === 'nurture' ? 'nurture' : 'verification_required';
      if (routedDisposition === 'reject') {
        await updateLeadStatusChecked(leadId, 'rejected', { mode, offerAssessment: assessment, decisionSummary, disposition: 'reject', contactabilityGrade: harvestedDisposition.contactabilityGrade, contactRoutes: harvestedDisposition.routes, identityConfidence: baselineRouting.identityConfidence, commercialFit: baselineRouting.commercialFit, painEvidence: baselineRouting.painEvidence, contactability: baselineRouting.contactability, rejectedAt: new Date().toISOString(), errorMessage: assessment.reasoning }, 'disposition');
      } else {
        await updateLeadStatusChecked(leadId, retainedStatus, {
          mode,
          offerAssessment: assessment,
          disposition: routedDisposition,
          contactabilityGrade: harvestedDisposition.contactabilityGrade,
          contactRoutes: harvestedDisposition.routes,
          priority: baselineRouting.priority,
          identityConfidence: baselineRouting.identityConfidence,
          commercialFit: baselineRouting.commercialFit,
          painEvidence: baselineRouting.painEvidence,
          contactability: baselineRouting.contactability,
          nurtureReason: baselineRouting.nurtureReason || `gate_failed_${failingGate?.gate || 'qualification'}`,
          recheckAfter: baselineRouting.recheckAfter,
          nextReviewAt: harvestedDisposition.nextReviewAt,
          currentTrigger: harvestedDisposition.reason,
          decisionSummary,
          errorMessage: assessment.reasoning,
        }, 'disposition');
      }
      state.avoidedCount++;
      emitTrace({ runId, leadId, leadName: raw.name, agent: 'signal_harvest', status: 'info', message: `Qualification routed "${raw.name}" to ${harvestedDisposition.disposition} rather than deleting it. Deterministic four-dimension baseline saved; expensive scoring skipped.`, data: { gateResults: gateEvaluation.gateResults, disposition: harvestedDisposition, baselineRouting } });
      return;
    }

    emitTrace({
      runId,
      leadId,
      leadName: raw.name,
      agent: 'buyer_intelligence',
      status: 'started',
      message: `Analyzing commercial buying triggers, decision-maker pathways & sales angle for "${raw.name}"...`,
    });

    const buyerIntelligence = existingResumeLead?.buyerIntelligence || await withRetryAndReason<BuyerIntelligenceOutput>(
      async (feedback) => {
        if (feedback) {
          logger.info({ agent: 'buyer_intelligence', lead: raw.name, feedback }, 'Retrying with feedback');
        }
        return runBuyerIntelligenceAgent(raw, enrichment, feedback);
      },
      {
        agentName: 'buyer_intelligence',
        schema: buyerIntelligenceSchema as any,
        onRetry: (attempt, reason) => {
          emitTrace({
            runId,
            leadId,
            leadName: raw.name,
            agent: 'buyer_intelligence',
            status: 'retrying',
            message: `Buyer Intelligence retry attempt ${attempt}: ${reason}`,
          });
        },
      }
    );
    await ensureActive();
    const verifiedDecisionMaker = extractVerifiedDecisionMaker(raw);
    if (verifiedDecisionMaker) {
      buyerIntelligence.decisionMakerName = verifiedDecisionMaker.name;
      buyerIntelligence.decisionMakerNameConfidence = verifiedDecisionMaker.confidence;
      buyerIntelligence.likelyDecisionMakerRole = verifiedDecisionMaker.role;
      buyerIntelligence.decisionMakerConfidence = Math.max(buyerIntelligence.decisionMakerConfidence || 0, verifiedDecisionMaker.confidence);
      buyerIntelligence.decisionMakerEvidence = Array.from(new Set([...(buyerIntelligence.decisionMakerEvidence || []), verifiedDecisionMaker.evidence]));
    }
    buyerIntelligence.truthClaimIds = truthClaims.map((claim) => claim.id);
    attachBuyerClaimEvidence(buyerIntelligence, truthClaims);

    if (recoveredRank < checkpointRank('intelligence_gathered')) await updateLeadStatusChecked(leadId, 'intelligence_gathered', { buyerIntelligence });

    emitTrace({
      runId,
      leadId,
      leadName: raw.name,
      agent: 'buyer_intelligence',
      status: 'completed',
      message: `Buyer Intelligence gathered. Maturity: [${buyerIntelligence.businessMaturity.toUpperCase()}], Potential: [${buyerIntelligence.estimatedCommercialPotential.toUpperCase()}], Decision Maker: [${buyerIntelligence.likelyDecisionMakerRole || 'Owner/Manager'} (${buyerIntelligence.decisionMakerConfidence}% conf)]. Angle: "${buyerIntelligence.strongestSalesAngle}"`,
      data: { buyerIntelligence },
    });

    // ----------------------------------------------------
    // 3. SCORING AGENT (Optimistic / Opportunity-focused)
    // ----------------------------------------------------
    await ensureActive();
    if (recoveredRank < checkpointRank('scoring')) {
      await updateLeadStatusChecked(leadId, 'scoring', { errorMessage: null });
    }
    emitTrace({
      runId,
      leadId,
      leadName: raw.name,
      agent: 'scoring',
      status: 'started',
      message: `Scoring agent evaluating commercial conversion opportunity for "${raw.name}"...`,
    });

    let scoringFallback = false;
    let scoring: ScoringOutput;
    if (existingResumeLead?.scoring) {
      scoring = existingResumeLead.scoring;
    } else {
      try {
        // A second 45-second model call does not improve a timeout outcome and
        // blocks the worker pool. Validation still happens, but failures now
        // immediately use the deterministic evidence already harvested.
        scoring = await withRetryAndReason<ScoringOutput>(
          async (feedback) => runScoringAgent(raw, enrichment, buyerIntelligence, feedback),
          { agentName: 'scoring', maxAttempts: 1, schema: scoringSchema as any }
        );
      } catch (error: any) {
        scoringFallback = true;
        const scoringFloor = requestedFloor ?? getIndustryProfile(raw.category || '')?.minViableScore ?? REJECT_BELOW_SCORE;
        scoring = buildScoringTimeoutFallback(raw, enrichment, harvest, harvestedDisposition.routes, scoringFloor);
        emitTrace({
          runId, leadId, leadName: raw.name, agent: 'scoring', status: 'info',
          message: `Scoring model unavailable; deterministic fallback preserved this lead for routing. ${error?.message || 'Model timeout'}`,
          data: { fallback: true, reason: error?.message || String(error), scoring },
        });
      }
    }
    await ensureActive();

    const webOpp = Math.min(Math.max(scoring.websiteOpportunityScore ?? 0, 0), 25);
    const commVal = Math.min(Math.max(scoring.commercialValueScore ?? 0, 0), 20);
    const payAbil = Math.min(Math.max(scoring.abilityToPayScore ?? 0, 0), 15);
    const buyTiming = Math.min(Math.max(scoring.buyingIntentTimingScore ?? 0, 0), 15);
    const directReach = Math.min(Math.max(scoring.directReachabilityScore ?? 0, 0), 10);
    const dmAccess = Math.min(Math.max(scoring.decisionMakerAccessScore ?? 0, 0), 10);
    const srvFit = Math.min(Math.max(scoring.serviceFitScore ?? 0, 0), 5);

    const invalidModelEvidenceIds = invalidScoringEvidenceIds(scoring, truthClaims);
    scoring.websiteOpportunityScore = webOpp;
    scoring.commercialValueScore = commVal;
    scoring.abilityToPayScore = payAbil;
    scoring.buyingIntentTimingScore = buyTiming;
    scoring.directReachabilityScore = directReach;
    scoring.decisionMakerAccessScore = dmAccess;
    scoring.serviceFitScore = srvFit;
    scoring.truthClaimIds = truthClaims.map((claim) => claim.id);

    if (scoring.breakdown) {
      (Object.keys(scoring.breakdown) as Array<keyof ScoringBreakdown>).forEach((dimension) => {
        scoring.breakdown![dimension].evidenceClaimIds = evidenceIdsForDimension(truthClaims, dimension);
      });
    }

    const evidenceChecks = validateScoringOutput(raw, enrichment, scoring);
    const corroborationWarnings = truthClaims
      .filter((claim) => ['phone_number', 'official_website', 'business_name'].includes(claim.predicate))
      .map((claim) => ({ claim, result: assessClaimCorroboration(claim, truthClaims) }))
      .filter(({ result }) => result.required && !result.corroborated)
      .map(({ claim }) => `${claim.predicate} is supported by only one independent source`);
    const unsupportedDimensions = scoring.breakdown
      ? (Object.entries(scoring.breakdown) as Array<[keyof ScoringBreakdown, ScoringBreakdown[keyof ScoringBreakdown]]>)
        .filter(([dimension, value]) => dimension !== 'decisionMakerAccess' && value.score >= Math.ceil((value.max * 3) / 4) && !value.evidenceClaimIds?.length)
        .map(([dimension]) => dimension)
      : [];
    const evidenceWarnings = [
      ...evidenceChecks.map((check) => check.claim),
      ...corroborationWarnings,
      ...(invalidModelEvidenceIds.length
        ? [`Model supplied evidence IDs that do not exist for this lead: ${invalidModelEvidenceIds.join(', ')}`]
        : []),
      ...(unsupportedDimensions.length ? [`High-impact dimensions lack linked observations: ${unsupportedDimensions.join(', ')}`] : []),
    ];
    if (evidenceWarnings.length) {
      scoring.evidenceWarnings = evidenceWarnings;
      if (evidenceChecks.some((check) => check.severity === 'critical') || unsupportedDimensions.length) {
        scoring.evidenceConfidence = Math.min(scoring.evidenceConfidence ?? 0, 40);
      }
    }

    const scoringFloor = requestedFloor ?? getIndustryProfile(raw.category || '')?.minViableScore ?? REJECT_BELOW_SCORE;
    scoring.priority = calculateSalesPriority(scoring.score, scoring.evidenceConfidence, isGovOrEnterprise(raw), scoringFloor);
    scoring.needScore = Math.round((webOpp / 25) * 35);
    scoring.viabilityScore = Math.min(20, payAbil + Math.round((commVal / 20) * 5));
    scoring.reachabilityScore = Math.round((directReach / 10) * 15);
    scoring.fitScore = Math.min(15, srvFit * 2 + Math.round((dmAccess / 10) * 5));
    scoring.timingScore = buyTiming;

    const deterministicRouting = evaluateFourDimensionRouting({
      raw,
      moneyScore: harvest.moneyScore,
      painScore: harvest.painScore,
      routes: harvestedDisposition.routes,
      breakdown: scoring.breakdown,
    });
    scoring.identityConfidence = deterministicRouting.identityConfidence;
    scoring.commercialFit = deterministicRouting.commercialFit;
    scoring.painEvidence = deterministicRouting.painEvidence;
    scoring.contactability = deterministicRouting.contactability;
    if (deterministicRouting.nurtureReason) scoring.nurtureReason = deterministicRouting.nurtureReason;
    if (deterministicRouting.recheckAfter) scoring.recheckAfter = deterministicRouting.recheckAfter;

    const decisionSummary = buildDecisionSummary({
      raw,
      enrichment,
      harvest,
      scoring,
      buyerIntelligence,
      contactability: deterministicRouting.contactability,
      estimatedDealValue: getBaseDealValue(raw.category),
      monthlyFee: getModeDefinition(mode).monthlyFeeTarget,
    });

    if (recoveredRank < checkpointRank('scored')) await updateLeadStatusChecked(leadId, 'scored', {
      scoring,
      finalScore: scoring.score,
      priority: scoring.priority,
      identityConfidence: scoring.identityConfidence,
      commercialFit: scoring.commercialFit,
      painEvidence: scoring.painEvidence,
      contactability: scoring.contactability,
      nurtureReason: scoring.nurtureReason,
      recheckAfter: scoring.recheckAfter,
      decisionSummary,
    });

    emitTrace({
      runId,
      leadId,
      leadName: raw.name,
      agent: 'scoring',
      status: 'completed',
      message: `Scoring agent assigned ${scoring.score}/100 [Priority: ${scoring.priority || 'P3'}, Opp: ${scoring.websiteOpportunityScore ?? scoring.needScore}/25, Comm: ${scoring.commercialValueScore ?? 10}/20, Pay: ${scoring.abilityToPayScore ?? scoring.viabilityScore}/15, Timing: ${scoring.buyingIntentTimingScore ?? scoring.timingScore}/15, Reach: ${scoring.directReachabilityScore ?? 8}/10, DM: ${scoring.decisionMakerAccessScore ?? 8}/10, Fit: ${scoring.serviceFitScore ?? 5}/5] · Evidence Confidence: ${scoring.evidenceConfidence ?? 50}%. Reasoning: "${scoring.reasoning}"`,
      data: { scoring },
    });

    // ----------------------------------------------------
    // 4. ARBITER AGENT (Selective skeptical / risk-focused pass)
    // ----------------------------------------------------
    if (recoveredRank < checkpointRank('arbitrating')) {
      await updateLeadStatusChecked(leadId, 'arbitrating', { errorMessage: null });
    }
    const profileForArbitration = getIndustryProfile(raw.category || '');
    const arbitrationFloor = requestedFloor ?? profileForArbitration?.minViableScore ?? REJECT_BELOW_SCORE;
    const shouldArbitrate =
      scoring.score >= Math.max(0, arbitrationFloor - 10) ||
      scoring.score >= 75 ||
      (scoring.evidenceConfidence ?? 0) < 60;

    let arbiter: ArbiterOutput;
    if (existingResumeLead?.arbiter) {
      arbiter = existingResumeLead.arbiter;
    } else if (scoringFallback) {
      arbiter = {
        agrees: true,
        adjustedScore: null,
        flags: ['Scoring model unavailable; deterministic fallback retained and LLM arbitration skipped.'],
        reasoning: 'Arbitration was skipped because scoring used a deterministic timeout fallback. Manual review remains available.',
      };
      emitTrace({
        runId, leadId, leadName: raw.name, agent: 'arbiter', status: 'info',
        message: 'Arbiter skipped for deterministic scoring fallback; continuing with evidence-based routing.',
        data: { skipped: true, scoringFallback: true },
      });
    } else if (!shouldArbitrate) {
      arbiter = {
        agrees: true,
        adjustedScore: null,
        flags: ['Selective arbitration skipped: score is clearly below the qualification band'],
        reasoning: 'Deterministic triage identified a clearly low-opportunity eligible candidate; independent LLM arbitration was not required.',
      };
      emitTrace({
        runId,
        leadId,
        leadName: raw.name,
        agent: 'arbiter',
        status: 'info',
        message: `Arbiter skipped for clearly low score (${scoring.score}/100); deterministic triage will reject or retain for review.`,
        data: { skipped: true, score: scoring.score, threshold: arbitrationFloor },
      });
    } else {
      emitTrace({
        runId,
        leadId,
        leadName: raw.name,
        agent: 'arbiter',
        status: 'started',
        message: `Arbiter independently auditing score (${scoring.score}/100, Priority: ${scoring.priority || 'P3'}) and checking risk constraints for "${raw.name}"...`,
      });

      arbiter = await withRetryAndReason<ArbiterOutput>(
        async (feedback) => {
          if (feedback) {
            logger.info({ agent: 'arbiter', lead: raw.name, feedback }, 'Retrying with feedback');
          }
          return runArbiterAgent(raw, enrichment, scoring, feedback, buyerIntelligence, arbitrationFloor);
        },
        {
          agentName: 'arbiter',
          schema: arbiterSchema as any,
          onRetry: (attempt, reason) => {
            emitTrace({
              runId,
              leadId,
              leadName: raw.name,
              agent: 'arbiter',
              status: 'retrying',
              message: `Arbiter retry attempt ${attempt}: ${reason}`,
            });
          },
        }
      );
    }

    await ensureActive();
    const hasDisagreement = !arbiter.agrees;
    arbiter.truthClaimIds = truthClaims.map((claim) => claim.id);
    let finalScore = scoring.score;

    if (hasDisagreement) {
      finalScore =
        arbiter.adjustedScore !== null && arbiter.adjustedScore !== undefined
          ? arbiter.adjustedScore
          : scoring.score;
    }

    if (hasDisagreement) {
      state.disagreementsCount++;
      emitTrace({
        runId,
        leadId,
        leadName: raw.name,
        agent: 'arbiter',
        status: 'completed',
        message: `⚠️ ARBITRATION DISAGREEMENT: Arbiter OVERTURNED score from ${scoring.score} to ${finalScore}! Reason: "${arbiter.reasoning}"`,
        data: {
          scoringScore: scoring.score,
          arbitratedScore: finalScore,
          reasoning: arbiter.reasoning,
          disagreement: true,
          flags: arbiter.flags,
        },
      });
    } else {
      emitTrace({
        runId,
        leadId,
        leadName: raw.name,
        agent: 'arbiter',
        status: 'completed',
        message: `Arbiter validated score of ${scoring.score}/100. Reason: "${arbiter.reasoning}"`,
        data: {
          scoringScore: scoring.score,
          arbitratedScore: finalScore,
          reasoning: arbiter.reasoning,
          disagreement: false,
        },
      });
    }

    const adjustedEvidenceConfidence = adjustEvidenceConfidenceAfterArbitration(scoring.evidenceConfidence ?? 0, arbiter);
    if (adjustedEvidenceConfidence < (scoring.evidenceConfidence ?? 0)) {
      scoring.evidenceConfidence = adjustedEvidenceConfidence;
      scoring.evidenceWarnings = Array.from(new Set([...(scoring.evidenceWarnings || []), 'Arbiter identified an evidence-support problem; confidence capped pending manual verification.']));
    }
    scoring.evidenceTier = computeEvidenceTier(scoring.evidenceConfidence ?? 0);

    // ----------------------------------------------------
    // OFFER STRATEGY DECIDER (deterministic gates/tier/value, LLM angle last)
    // ----------------------------------------------------
    const offerMode = (run.mode || request.mode || DEFAULT_MODE) as LeadGenMode;
    let offerAssessment = existingResumeLead?.offerAssessment;
    if (!offerAssessment) {
      const offerTelemetry = beginAgentTelemetry('offer_strategy', 1, 2, runId, leadId);
      try {
        const persistedLead = await db.getLead(leadId);
        offerAssessment = await runInAgentTelemetryContext(offerTelemetry, () => runOfferStrategyAgent(persistedLead || initialLead, enrichment, buyerIntelligence, scoring, harvest, cohortBenchmark, offerMode));
        finishAgentTelemetry(offerTelemetry, 'success');
      } catch (error) {
        finishAgentTelemetry(offerTelemetry, 'failure', error);
        throw error;
      }
    }
    await db.saveOfferAssessment(leadId, runId, offerAssessment);
    await updateLeadChecked(leadId, { mode: offerMode, offerAssessment, moneyScore: offerAssessment.moneyScore, painScore: offerAssessment.painScore });
    emitTrace({ runId, leadId, leadName: raw.name, agent: 'offer_strategy', status: 'completed', message: `Offer strategy assessed ${offerAssessment.verdict} with Tier ${offerAssessment.offerTier || '—'} at ${offerAssessment.confidence}% confidence.`, data: { offerAssessment } });

    // S/A/B/C CONVERSION TIER GATING (Part 2)
    // ----------------------------------------------------
    const profile = getIndustryProfile(raw.category || '');
    const rejectFloor = requestedFloor ?? profile?.minViableScore ?? REJECT_BELOW_SCORE;
    const tier = computeTier(finalScore, scoring.evidenceConfidence ?? 50, rejectFloor);
    const finalPriority = calculateSalesPriority(finalScore, scoring.evidenceConfidence ?? 50, isGovOrEnterprise(raw), rejectFloor);
    scoring.priority = finalPriority;
    scoring.evidenceTier = computeEvidenceTier(scoring.evidenceConfidence ?? 0);
    if (arbiter.adjustedScore !== null && arbiter.adjustedScore !== undefined) {
      arbiter.adjustedPriority = calculateSalesPriority(arbiter.adjustedScore, scoring.evidenceConfidence ?? 0, isGovOrEnterprise(raw), rejectFloor);
    }
    await updateLeadChecked(leadId, { scoring, arbiter });

    if (tier === null || finalPriority === 'REJECT') {
      const hardDisqualification = Boolean(
        isGovOrEnterprise(raw) ||
        raw.businessStatus === 'CLOSED_PERMANENTLY' ||
        raw.entityType === 'directory' ||
        raw.identityReconciliation?.status === 'needs_review' ||
        raw.possibleDuplicateUnresolved
      );
      const reason = isGovOrEnterprise(raw)
        ? 'government/enterprise/public-sector disqualification policy'
        : raw.businessStatus === 'CLOSED_PERMANENTLY'
        ? 'business is permanently closed'
        : raw.entityType === 'directory'
        ? 'directory or aggregator entity'
        : raw.identityReconciliation?.status === 'needs_review' || raw.possibleDuplicateUnresolved
        ? 'identity conflict or unresolved duplicate'
        : `below the industry qualifying floor (${rejectFloor} pts)`;

      if (hardDisqualification) {
        await updateLeadStatusChecked(leadId, 'rejected', {
          finalScore,
          tier: null,
          priority: 'REJECT',
          rejectedAt: new Date().toISOString(),
          rejectionReason: reason,
        });
        emitTrace({
          runId,
          leadId,
          leadName: raw.name,
          agent: 'arbiter',
          status: 'info',
          message: `Lead "${raw.name}" was terminally rejected: ${reason}.`,
          data: { finalScore, threshold: rejectFloor, rejected: true, hardDisqualification: true, rejectionReason: reason },
        });
      } else {
        // A low score, missing pain, weak confidence, or poor contactability is
        // an observation gap—not proof that the business is a bad fit. Preserve
        // the lead in Nurture so future reviews, ads, or change signals can
        // promote it back into Warm/Hot routing.
        const nurtureReason = finalPriority === 'REJECT'
          ? 'below_industry_floor_but_not_hard_disqualified'
          : 'insufficient_current_evidence';
        const recheckAfter = new Date(Date.now() + 60 * 86400000).toISOString();
        await updateLeadStatusChecked(leadId, 'nurture', {
          finalScore,
          tier: null,
          priority: 'P4',
          disposition: 'nurture',
          nurtureReason,
          recheckAfter,
          nextReviewAt: recheckAfter,
          rejectionReason: null,
          errorMessage: `Retained for recheck: ${reason}`,
        }, 'disposition');
        emitTrace({
          runId,
          leadId,
          leadName: raw.name,
          agent: 'arbiter',
          status: 'info',
          message: `Lead "${raw.name}" retained in nurture after soft qualification failure; no hard disqualification found.`,
          data: { finalScore, threshold: rejectFloor, rejected: false, hardDisqualification: false, nurtureReason, recheckAfter },
        });
      }
      return;
    }

    raw.salesValueScore = computeSalesValueScore(
      finalScore,
      scoring.evidenceConfidence ?? 0,
      buyerIntelligence.decisionMakerConfidence ?? 0,
      raw.contactVerification.hasActuallyVerifiedPath
    );
    await updateLeadChecked(leadId, { raw, enrichment });

    // ----------------------------------------------------
    // CONTACT STRATEGY AGENT
    // ----------------------------------------------------
    await ensureActive();
    emitTrace({
      runId,
      leadId,
      leadName: raw.name,
      agent: 'contact_strategy',
      status: 'started',
      message: `Choosing the best person, channel, sender, and opening angle for "${raw.name}"...`,
    });
    const contactStrategy: ContactStrategyOutput = existingResumeLead?.contactStrategy || await withRetryAndReason<ContactStrategyOutput>(
      async () => runContactStrategyAgent(raw, enrichment, buyerIntelligence, scoring, truthClaims),
      {
        agentName: 'contact_strategy',
        schema: contactStrategySchema as any,
        onRetry: (attempt, reason) => emitTrace({
          runId,
          leadId,
          leadName: raw.name,
          agent: 'contact_strategy',
          status: 'retrying',
          message: `Contact strategy retry attempt ${attempt}: ${reason}`,
        }),
      }
    );
    await ensureActive();
    contactStrategy.evidenceClaimIds = truthClaims.map((claim) => claim.id);
    const disposition = classifyLeadDisposition({ raw, enrichment, harvest });
    await updateLeadChecked(leadId, {
      disposition: disposition.disposition,
      contactabilityGrade: disposition.contactabilityGrade,
      contactRoutes: disposition.routes,
      nextReviewAt: disposition.nextReviewAt,
      currentTrigger: disposition.reason,
    });
    if (recoveredRank < checkpointRank('arbitrated')) await updateLeadStatusChecked(leadId, 'arbitrated', { contactStrategy, raw });
    emitTrace({
      runId,
      leadId,
      leadName: raw.name,
      agent: 'contact_strategy',
      status: 'completed',
      message: `Contact strategy: ${contactStrategy.decision} via ${contactStrategy.recommendedChannel} as ${contactStrategy.senderMode} (${contactStrategy.channelConfidence}% channel confidence).`,
      data: { contactStrategy },
    });

    if (contactStrategy.decision === 'avoid_outreach') {
      await updateLeadStatusChecked(leadId, 'qualified_no_contact', { contactStrategy, raw, finalScore, tier, priority: finalPriority, errorMessage: 'Contact strategy marked this lead as do-not-contact' });
      emitTrace({ runId, leadId, leadName: raw.name, agent: 'human_gate', status: 'info', message: `Lead "${raw.name}" qualified but outreach was avoided by Contact Strategy.`, data: { contactStrategy } });
      state.avoidedCount++;
      return;
    }
    if (contactStrategy.decision === 'research_further' || contactStrategy.decision === 'wait') {
      await updateLeadStatusChecked(leadId, contactStrategy.decision === 'research_further' ? 'verification_required' : 'qualified_no_contact', { contactStrategy, raw, finalScore, tier, priority: finalPriority, errorMessage: contactStrategy.researchNeeded.join('; ') || 'Contact strategy requires further research before drafting' });
      emitTrace({ runId, leadId, leadName: raw.name, agent: 'human_gate', status: 'info', message: `Lead "${raw.name}" requires ${contactStrategy.decision === 'research_further' ? 'more contact research' : 'a later follow-up'} before drafting.`, data: { contactStrategy } });
      if (contactStrategy.decision === 'wait') state.heldCount++;
      else state.researchOnlyCount++;
      return;
    }

    // Prospera contactability ladder (C1-C5) determines reachability.
    // We allow drafting for C1 (direct), C2 (inferred/phone), C3 (role inbox/form/whatsapp),
    // or when contact strategy recommends an actionable proceed route.
    const isContactable =
      ['C1', 'C2', 'C3'].includes(disposition.contactabilityGrade) ||
      hasColdEmailRoute(raw, enrichment) ||
      (contactStrategy.decision === 'contact' &&
        ['whatsapp', 'contact_form', 'phone', 'instagram', 'facebook', 'linkedin'].includes(contactStrategy.recommendedChannel));
    
    if (!isContactable) {
      await updateLeadStatusChecked(leadId, finalPriority === 'P1' || finalPriority === 'P2' ? 'qualified_no_contact' : 'nurture', {
        contactStrategy,
        raw,
        finalScore,
        tier,
        priority: finalPriority === 'P1' || finalPriority === 'P2' ? finalPriority : 'P4',
        disposition: finalPriority === 'P1' || finalPriority === 'P2' ? 'warm' : 'nurture',
        nurtureReason: finalPriority === 'P1' || finalPriority === 'P2' ? 'cold_email_route_unavailable' : 'no_current_pain_trigger',
        recheckAfter: new Date(Date.now() + 30 * 86400000).toISOString(),
        nextReviewAt: new Date(Date.now() + 30 * 86400000).toISOString(),
        errorMessage: `Contactability is ${disposition.contactabilityGrade}; C1, C2, or C3 is required before approval.`,
      });
      emitTrace({ runId, leadId, leadName: raw.name, agent: 'human_gate', status: 'info', message: `Lead "${raw.name}" retained outside approval: contactability grade ${disposition.contactabilityGrade} is insufficient.`, data: { finalPriority, contactabilityGrade: disposition.contactabilityGrade, recommendedChannel: contactStrategy.recommendedChannel } });
      return;
    }

    if (getModeDefinition(offerMode).manualSendOnly) {
      const manualOutreachAsset = buildManualOutreachAsset(raw, enrichment, contactStrategy, truthClaims);
      await updateLeadStatusChecked(leadId, manualOutreachAsset ? 'verification_required' : 'qualified_no_contact', {
        finalScore, raw, contactStrategy, manualOutreachAsset,
        outreachBundle: {
          recommendedChannel: contactStrategy.recommendedChannel,
          channelConfidence: contactStrategy.channelConfidence,
          targetRole: contactStrategy.targetRole,
          strategy: contactStrategy,
          manualAsset: manualOutreachAsset,
          evidenceClaimIds: manualOutreachAsset?.evidenceClaimIds || contactStrategy.evidenceClaimIds || [],
          createdAt: new Date().toISOString(),
        } satisfies OutreachBundle,
        errorMessage: manualOutreachAsset ? 'Manual mode asset prepared; operator action required' : 'Manual mode has no supported outreach asset',
      });
      if (manualOutreachAsset) { state.leadsProcessed++; state.manualAssetCount++; state.manualReadyCount++; }
      else state.researchOnlyCount++;
      emitTrace({ runId, leadId, leadName: raw.name, agent: 'drafting', status: 'info', message: `Manual-send-only ${offerMode} mode asset prepared for "${raw.name}".`, data: { manualOutreachAsset } });
      return;
    }

    if (hasStaleCriticalEvidence(raw)) {
      await updateLeadStatusChecked(leadId, 'verification_required', {
        arbiter,
        finalScore,
        tier,
        priority: finalPriority,
        raw,
        contactStrategy,
        errorMessage: 'Critical source evidence is older than 90 days; refresh contact and identity data before drafting',
      });
      emitTrace({
        runId,
        leadId,
        leadName: raw.name,
        agent: 'human_gate',
        status: 'info',
        message: `Lead "${raw.name}" requires fresh source verification before drafting because critical evidence is stale.`,
        data: { verificationRequired: true, staleEvidence: true, maxAgeDays: 90 },
      });
      return;
    }

    if ((scoring.evidenceConfidence ?? 0) < LOW_CONFIDENCE_GATE || raw.salesValueScore < MIN_SALES_VALUE_SCORE) {
      const reason = (scoring.evidenceConfidence ?? 0) < LOW_CONFIDENCE_GATE
        ? `Evidence confidence ${scoring.evidenceConfidence ?? 0}% is below the ${LOW_CONFIDENCE_GATE}% drafting gate`
        : `Sales value ${raw.salesValueScore} is below the ${MIN_SALES_VALUE_SCORE} drafting gate`;
      const reconciled = reconciledLeadPatch({
        priority: finalPriority,
        disposition: disposition.disposition,
        finalScore,
        contactability: disposition.contactabilityGrade,
        scoringComplete: true,
        hasActionableRoute: (disposition.contactabilityGrade === 'C1' || disposition.contactabilityGrade === 'C2' || disposition.contactabilityGrade === 'C3') && hasColdEmailRoute(raw, enrichment),
        freshnessBlocked: false,
      });
      await updateLeadStatusChecked(leadId, reconciled.status || 'verification_required', {
        arbiter,
        ...(reconciled.finalScore !== undefined ? { finalScore: reconciled.finalScore } : {}),
        ...(reconciled.tier !== undefined ? { tier: reconciled.tier } : {}),
        ...(reconciled.priority !== undefined ? { priority: reconciled.priority } : {}),
        ...(reconciled.disposition !== undefined ? { disposition: reconciled.disposition } : {}),
        raw,
        contactStrategy,
        errorMessage: reason,
      });
      emitTrace({
        runId,
        leadId,
        leadName: raw.name,
        agent: 'human_gate',
        status: 'info',
        message: `Lead "${raw.name}" requires verification before drafting: ${reason}.`,
        data: { verificationRequired: true, evidenceConfidence: scoring.evidenceConfidence, salesValueScore: raw.salesValueScore, reconciledState: reconciled },
      });
      return;
    }

    if (raw.categoryUnverified) {
      const reconciled = reconciledLeadPatch({
        priority: finalPriority,
        disposition: disposition.disposition,
        finalScore,
        contactability: disposition.contactabilityGrade,
        scoringComplete: true,
        hasActionableRoute: (disposition.contactabilityGrade === 'C1' || disposition.contactabilityGrade === 'C2' || disposition.contactabilityGrade === 'C3'),
        freshnessBlocked: false,
      });
      await updateLeadStatusChecked(leadId, reconciled.status || 'verification_required', {
        arbiter,
        ...(reconciled.finalScore !== undefined ? { finalScore: reconciled.finalScore } : {}),
        ...(reconciled.tier !== undefined ? { tier: reconciled.tier } : {}),
        ...(reconciled.priority !== undefined ? { priority: reconciled.priority } : {}),
        ...(reconciled.disposition !== undefined ? { disposition: reconciled.disposition } : {}),
        raw,
        errorMessage: 'Business identity or category requires manual verification before outreach preparation',
      });
      emitTrace({
        runId,
        leadId,
        leadName: raw.name,
        agent: 'human_gate',
        status: 'info',
        message: `Lead "${raw.name}" qualified at ${finalScore}/100 but requires identity/category verification before drafting.`,
        data: { verificationRequired: true, reasons: raw.verificationReasons || [], reconciledState: reconciled },
      });
      return;
    }

    const isCappedS = tier === 'A' && finalScore >= TIER_S_MIN;
    await updateLeadStatusChecked(leadId, 'arbitrated', {
      arbiter,
      finalScore,
      tier,
      priority: finalPriority,
      raw,
      contactStrategy,
    });

    emitTrace({
      runId,
      leadId,
      leadName: raw.name,
      agent: 'arbiter',
      status: 'info',
      message: `Lead "${raw.name}" scored ${finalScore}/100 → Tier ${tier} (Priority: ${finalPriority})${isCappedS ? ' [S-range score, capped at Tier A due to evidence confidence]' : ''}.`,
      data: { finalScore, tier, priority: finalPriority, evidenceConfidence: scoring.evidenceConfidence },
    });

    // ----------------------------------------------------
    // 5. CONTACT-VERIFIED CHANNEL SELECTION (B5)
    // ----------------------------------------------------
    const hasPhone = ['provider_verified', 'operator_verified'].includes(raw.contactVerification.phone);
    const marketOutreachCount = await db.countRecentMarketOutreach(raw.city || request.city, cooldownSince, raw.category || request.category);
    const marketOutreachLimit = Math.max(1, Number(process.env.MARKET_MAX_RECENT_OUTREACH || 75));
    if (marketOutreachCount === null) {
      const reason = 'Market outreach history could not be verified because persistence is unavailable';
      await updateLeadStatusChecked(leadId, 'verification_required', {
        finalScore,
        raw,
        errorMessage: reason,
      });
      emitTrace({ runId, leadId, leadName: raw.name, agent: 'human_gate', status: 'info', message: `${reason}; drafting was blocked.`, data: { marketOutreachUnavailable: true } });
      state.heldCount++;
      return;
    }
    if (marketOutreachCount >= marketOutreachLimit) {
      await updateLeadStatusChecked(leadId, 'qualified_no_contact', {
        finalScore,
        raw,
        errorMessage: `Market outreach cooldown active: ${marketOutreachCount} recent contacts in this city within 90 days`,
      });
      emitTrace({
        runId,
        leadId,
        leadName: raw.name,
        agent: 'human_gate',
        status: 'info',
        message: `Lead "${raw.name}" qualified but drafting was paused because this local market has reached its recent outreach limit.`,
        data: { marketOutreachCount, marketOutreachLimit, cooldownDays: 90 },
      });
      return;
    }

    const draftCheck = canDraftLead(raw, enrichment, contactStrategy, scoring);
    if (!draftCheck.allowed) {
      const manualOutreachAsset = buildManualOutreachAsset(raw, enrichment, contactStrategy, truthClaims);
      await updateLeadStatusChecked(leadId, manualOutreachAsset ? 'verification_required' : 'qualified_no_contact', {
        finalScore,
        raw,
        contactStrategy,
        manualOutreachAsset,
        outreachBundle: {
          recommendedChannel: contactStrategy.recommendedChannel,
          channelConfidence: contactStrategy.channelConfidence,
          targetRole: contactStrategy.targetRole,
          strategy: contactStrategy,
          manualAsset: manualOutreachAsset,
          evidenceClaimIds: manualOutreachAsset?.evidenceClaimIds || contactStrategy.evidenceClaimIds || [],
          createdAt: new Date().toISOString(),
        } satisfies OutreachBundle,
        errorMessage: draftCheck.reason || (manualOutreachAsset ? 'Manual outreach asset prepared; operator action required' : 'Qualified lead not ready for automated drafting'),
      });

      emitTrace({
        runId,
        leadId,
        leadName: raw.name,
        agent: 'drafting',
        status: 'info',
        message: manualOutreachAsset
          ? `Automated drafting skipped (${draftCheck.reason}). Prepared a ${manualOutreachAsset.title.toLowerCase()} for manual review.`
          : `Automated drafting skipped (${draftCheck.reason}). Kept for research.`,
        data: { reason: draftCheck.reason, manualOutreachAsset, contactStrategy },
      });
      if (manualOutreachAsset) {
        state.leadsProcessed++;
        state.manualAssetCount++;
        state.manualReadyCount++;
      } else {
        state.researchOnlyCount++;
      }
      return;
    }

    let targetChannel: OutreachChannel;
    // C3 role inboxes are actionable for an approval-stage draft. Deliverability
    // uncertainty is recorded and handled by the operator; invalid or
    // domain-conflicted addresses are still rejected by hasColdEmailRoute().
    const hasEmail = hasColdEmailRoute(raw, enrichment);

    if (contactStrategy.draftingChannel === 'email' && hasEmail) {
      targetChannel = 'email';
    } else if (contactStrategy.draftingChannel === 'whatsapp' && hasPhone) {
      targetChannel = 'whatsapp';
    } else {
      const manualOutreachAsset = buildManualOutreachAsset(raw, enrichment, contactStrategy, truthClaims);
      await updateLeadStatusChecked(leadId, manualOutreachAsset ? 'verification_required' : 'qualified_no_contact', {
        finalScore,
        raw,
        contactStrategy,
        manualOutreachAsset,
        outreachBundle: {
          recommendedChannel: contactStrategy.recommendedChannel,
          channelConfidence: contactStrategy.channelConfidence,
          targetRole: contactStrategy.targetRole,
          strategy: contactStrategy,
          manualAsset: manualOutreachAsset,
          evidenceClaimIds: manualOutreachAsset?.evidenceClaimIds || contactStrategy.evidenceClaimIds || [],
          createdAt: new Date().toISOString(),
        } satisfies OutreachBundle,
        errorMessage: manualOutreachAsset ? 'Manual outreach asset prepared; operator action required' : 'Qualified lead has no supported outreach asset; research required',
      });

      emitTrace({
        runId,
        leadId,
        leadName: raw.name,
        agent: 'drafting',
        status: 'info',
        message: manualOutreachAsset
          ? `Lead "${raw.name}" qualified. Prepared a ${manualOutreachAsset.title.toLowerCase()} for manual operator review.`
          : `Lead "${raw.name}" qualified but has no supported outreach asset. Kept for research.`,
        data: { contactMissing: !manualOutreachAsset, reason: manualOutreachAsset ? 'manual_channel_asset_ready' : 'channel_requires_manual_outreach', contactStrategy, manualOutreachAsset },
      });
      if (manualOutreachAsset) {
        state.leadsProcessed++;
        state.manualAssetCount++;
        state.manualReadyCount++;
      } else {
        state.researchOnlyCount++;
      }
      return;
    }

    // ----------------------------------------------------
    // 5b. DRAFTING AGENT
    // ----------------------------------------------------
    await ensureActive();
    if (recoveredRank < checkpointRank('drafting')) {
      await updateLeadStatusChecked(leadId, 'drafting', { errorMessage: null, contactStrategy });
    }
    emitTrace({
      runId,
      leadId,
      leadName: raw.name,
      agent: 'drafting',
      status: 'started',
      message: `Drafting hyper-personalized pitch for "${raw.name}" via ${targetChannel.toUpperCase()} (Final score: ${finalScore})...`,
    });

    let proofAssetUrl: string | undefined;
    let demoAgentUrl: string | undefined;
    let caseStudySnippet: string | undefined;
    const publicBaseUrl = process.env.PUBLIC_BASE_URL || 'http://localhost:3000';
    if (process.env.AUTO_PROOF_ASSETS === 'true' && offerAssessment?.proofAssetSpec?.assetType === 'demo_agent_transcript') {
      try {
        const demoAgent = await buildDemoAgent({ leadId });
        demoAgentUrl = `${publicBaseUrl}/demo/${demoAgent.slug}`;
      } catch (error: any) {
        logger.warn({ leadId, err: error.message }, 'Demo proof generation failed; drafting without demo link');
      }
    } else if (process.env.AUTO_PROOF_ASSETS === 'true' && offerAssessment?.proofAssetSpec?.assetType) {
      try {
        const proofAsset = await renderProofAsset({ leadId, assetType: offerAssessment.proofAssetSpec.assetType });
        proofAssetUrl = `${publicBaseUrl}/proof/${proofAsset.slug}`;
      } catch (error: any) {
        logger.warn({ leadId, err: error.message }, 'Proof asset generation failed; drafting without proof link');
      }
    }
    const snippet = await getSnippetForCategory(raw.category || '', raw.city || '');
    caseStudySnippet = snippet?.metricSentence || undefined;

    const draft = existingResumeLead?.draft || await withRetryAndReason<DraftingOutput>(
      async (feedback) => {
        if (feedback) {
          logger.info({ agent: 'drafting', lead: raw.name, feedback }, 'Retrying with feedback');
        }
        return runDraftingAgent(
          raw,
          enrichment,
          finalScore,
          [hasDisagreement ? arbiter.reasoning : scoring.reasoning, offerAssessment ? `Offer family: ${offerAssessment.primaryOffer}. Evidence-bound pitch angle: ${offerAssessment.pitchAngle}. Proof asset: ${offerAssessment.proofAssetSpec?.assetType || 'none'}.` : ''].filter(Boolean).join(' '),
          feedback,
          targetChannel,
          buyerIntelligence,
          undefined,
          contactStrategy,
          proofAssetUrl,
          demoAgentUrl,
          caseStudySnippet
        );
      },
      {
        agentName: 'drafting',
        schema: draftingSchema as any,
        onRetry: (attempt, reason) => {
          emitTrace({
            runId,
            leadId,
            leadName: raw.name,
            agent: 'drafting',
            status: 'retrying',
            message: `Drafting retry attempt ${attempt}: ${reason}`,
          });
        },
      }
    );
    await ensureActive();

    // ----------------------------------------------------
    // 6. HUMAN APPROVAL GATE (Awaiting Approval)
    // ----------------------------------------------------
    if (draft.channel === 'email') draft.recipient = verifiedEmail(raw, enrichment) || undefined;
    draft.truthClaimIds = truthClaims.map((claim) => claim.id);
    draft.evidenceClaimIds = truthClaims
      .filter((claim) => evidenceIdsForText(`${draft.sequence.touch1.message} ${draft.sequence.touch2.message} ${draft.sequence.touch3.message}`, [claim]).length > 0)
      .map((claim) => claim.id);
    if (recoveredRank < checkpointRank('awaiting_approval')) {
      // Final reconciliation: by this point we have finalScore, dispose,
      // priority, and contactability all valid. They MUST agree.
      const reconciled = reconciledLeadPatch({
        priority: finalPriority,
        disposition: 'hot', // 4-touch draft only ever generates for hot/warm; we pick 'hot' to surface the strongest case
        finalScore,
        contactability: disposition.contactabilityGrade,
        scoringComplete: true,
        hasActionableRoute: true,
        freshnessBlocked: false,
      });
      const ready = reviewableEmail({ ...initialLead, raw, enrichment, draft }) &&
        safeFirstContact(draft.sequence.touch1.subject, draft.sequence.touch1.message);
      if (!ready) {
        await updateLeadStatusChecked(leadId, 'verification_required', {
          raw, enrichment, contactStrategy, errorMessage: 'Confirm a verified recipient and one factual opening before review.',
        });
        state.researchOnlyCount++;
        return;
      }
      await updateLeadStatusChecked(leadId, reconciled.status || 'awaiting_approval', {
        draft,
        contactStrategy,
        ...(reconciled.finalScore !== undefined ? { finalScore: reconciled.finalScore } : {}),
        ...(reconciled.tier !== undefined ? { tier: reconciled.tier } : {}),
        ...(reconciled.priority !== undefined ? { priority: reconciled.priority } : {}),
        ...(reconciled.disposition !== undefined ? { disposition: reconciled.disposition } : {}),
        outreachBundle: {
          recommendedChannel: contactStrategy.recommendedChannel,
          channelConfidence: contactStrategy.channelConfidence,
          targetRole: contactStrategy.targetRole,
          strategy: contactStrategy,
          draft,
          evidenceClaimIds: draft.evidenceClaimIds || [],
          createdAt: new Date().toISOString(),
        } satisfies OutreachBundle,
      });
    }

    emitTrace({
      runId,
      leadId,
      leadName: raw.name,
      agent: 'drafting',
      status: 'completed',
      message: `4-touch sequence drafted for [${draft.channel.toUpperCase()}] — awaiting approval.`,
      data: { draft },
    });

    emitTrace({
      runId,
      leadId,
      leadName: raw.name,
      agent: 'human_gate',
      status: 'info',
      message: `🛑 HUMAN GATE: 4-touch sequence drafted for [${draft.channel.toUpperCase()}] — awaiting approval. Autonomous sending is strictly disabled.`,
      data: { leadId, finalScore, channel: draft.channel },
    });

    state.leadsProcessed++;
    if ((await db.getLead(leadId))?.status === 'awaiting_approval' && draft.channel === 'email') state.contactReadyCount++;
  } catch (leadError: any) {
    if (await db.isRunCancelled(runId)) throw leadError;
    logger.error({ err: leadError.message, lead: raw.name, runId }, 'Error processing lead');
    state.failedCount++;
    await updateLeadStatusChecked(leadId, 'failed', {
      errorMessage: leadError.message || 'Agent pipeline failed on this lead',
    });
    emitTrace({
      runId,
      leadId,
      leadName: raw.name,
      agent: 'human_gate',
      status: 'failed',
      message: `Lead pipeline failed: ${leadError.message || leadError}`,
    });
  }
}
