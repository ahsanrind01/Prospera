import { checkLeadSuppression } from '../services/outreach/suppressionAndOutcomeStore';
import { firstContact, safeFirstContact } from '../services/outreach/firstContact';
import { emailEvidence, reviewableEmail, verifiedEmail } from '../../src/lib/emailEvidence';
import { validateMailbox } from '../../agents/contactStrategy/lib/contactResearch';
import { assessContactVerification } from '../../agents/enrichment';
import { Router, Request, Response } from 'express';
import path from 'path';
import fs from 'node:fs';
import { db } from '../db/database';
import { logger } from '../../lib/core/logger';
import { analyzeReviewIntelligence } from '../services/reviews/reviewIntelligence';
import { buildReputationScorecard } from '../../lib/leadEngine/reputationScorecard';
import { buildCohortBenchmark } from '../../lib/signals/cohortBenchmark';
import { verifyPlaceStatus } from '../../lib/signals/placeStatus';
import { assessClaimCorroboration } from '../../lib/leadEngine/leadTruth';
import { canTransitionLead } from '../../lib/leadEngine/leadStateMachine';
import { normalizeName, normalizePhone } from '../../lib/leadEngine/dedupe';
import { emitTrace } from '../../orchestrator/runOrchestrator';
import { requireAdminAuth } from '../middleware/auth';
import { LeadRecord, EnrichmentOutput, LeadStatus, DraftingOutput, OutreachChannel, SalesPriority } from '../../src/types';
import { sortLeadsByPriorityAndFreshness } from '../../lib/signals/changeSignals';
import { reconcileLeadState, reconciledLeadPatch } from '../../orchestrator/leadStateReconciler';

export const leadsRouter = Router();

function ensureReviewIntelligence(lead: LeadRecord): LeadRecord {
  if (lead?.enrichment?.reviewIntelligence || !lead?.raw?.publicReviewSnippets?.length) return lead;
  const reviewIntelligence = analyzeReviewIntelligence(lead.raw);
  return reviewIntelligence
    ? { ...lead, enrichment: { ...(lead.enrichment as EnrichmentOutput), reviewIntelligence } }
    : lead;
}

function sortLeadsForSalesValue<T extends { raw: any; finalScore?: number; status: LeadStatus }>(leads: T[]): T[] {
  return sortLeadsByPriorityAndFreshness(leads as any) as unknown as T[];
}

function normalizeOutreachContact(value: unknown, channel: OutreachChannel): string | null {
  if (typeof value !== 'string') return null;
  if (channel === 'email') {
    const email = value.trim().toLowerCase();
    return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ? email : null;
  }
  const phone = normalizePhone(value);
  return phone.length >= 7 ? phone : null;
}

leadsRouter.post('/lead-identities/:id/resolve', requireAdminAuth, async (req: Request, res: Response) => {
  const { resolution, reason } = req.body || {};
  if (!['confirmed_duplicate', 'confirmed_distinct'].includes(resolution)) {
    return res.status(400).json({ error: 'resolution must be confirmed_duplicate or confirmed_distinct' });
  }
  const identity = await db.resolveLeadIdentity(req.params.id, resolution, typeof reason === 'string' ? reason.slice(0, 500) : undefined);
  if (!identity) return res.status(404).json({ error: 'Lead identity not found' });
  res.json(identity);
});

/** Leads explicitly sent by an operator to the prospect review queue. */
leadsRouter.get('/leads/review-queue', requireAdminAuth, async (_req: Request, res: Response) => {
  try {
    const queueable = new Set<LeadStatus>(['awaiting_approval']);
    const candidates = sortLeadsByPriorityAndFreshness((await db.listLeads())
      .filter((lead) => queueable.has(lead.status) && reviewableEmail(lead))
    )
      .map(ensureReviewIntelligence);
    const items = [];
    for (const lead of candidates) {
      if (!(await checkLeadSuppression(lead)).isSuppressed) items.push(lead);
    }
    res.json({ items, count: items.length });
  } catch (err: any) {
    logger.error({ err: err?.message || String(err) }, 'Failed to list prospect review queue');
    res.status(503).json({ error: 'Prospect review queue is temporarily unavailable', code: 'PERSISTENCE_READ_FAILED' });
  }
});

leadsRouter.post('/leads/:id/revalidate', requireAdminAuth, async (req, res) => {
  try {
    const lead = await db.getLead(req.params.id);
    if (!lead?.enrichment) return res.status(404).json({ error: 'No saved research for this lead.' });
    const { email, state } = emailEvidence(lead.raw, lead.enrichment);
    if (!email || !['expired', 'unknown'].includes(state) || lead.isSynthetic || lead.raw.isSynthetic
        || !['verification_required', 'nurture', 'qualified_no_contact', 'awaiting_approval'].includes(lead.status)
        || lead.deliveryStatus === 'suppressed' || (await checkLeadSuppression(lead)).isSuppressed) {
      return res.status(409).json({ error: 'This address is not eligible for a fresh check.' });
    }
    const record = await validateMailbox(email);
    if (!record) return res.status(503).json({ error: 'Enable contact research and configure ZeroBounce to refresh this address.' });
    const enrichment = { ...lead.enrichment, contactResearch: [...(lead.enrichment.contactResearch || []), record] };
    const verification = lead.raw.contactVerification || assessContactVerification(lead.raw, enrichment);
    const current = emailEvidence(lead.raw, enrichment);
    const raw = { ...lead.raw, contactVerification: { ...verification } };
    raw.contactVerification.email = current.state === 'valid' ? 'provider_verified' : current.state === 'invalid' ? 'invalid' : 'present_unverified';
    raw.contactVerification.hasActuallyVerifiedPath = current.state === 'valid' || verification.phoneValid === true;
    const result = await db.transitionLeadStatus(lead.id, lead.status, lead.status, { enrichment, raw }, 'human_gate');
    if (!result.transitioned) return res.status(409).json({ error: 'Lead changed. Refresh before checking again.' });
    res.json(result.updated);
  } catch {
    res.status(503).json({error: 'Could not save the verification result.'});
  }
});

leadsRouter.post('/leads/:id/queue-review', requireAdminAuth, async (req: Request, res: Response) => {
  const lead = await db.getLead(req.params.id);
  if (!lead) return res.status(404).json({ error: 'Lead not found' });
  if (lead.raw?.isSynthetic || lead.isSynthetic) return res.status(400).json({ error: 'Synthetic demo leads cannot enter the prospect review queue.' });

  if (!verifiedEmail(lead.raw, lead.enrichment) || (await checkLeadSuppression(lead)).isSuppressed) {
    return res.status(409).json({error: 'A current verified address with no opt-out or cooldown is required.'});
  }
  const draft = req.body?.observation ? firstContact(lead, req.body) : lead.draft;
  if (!draft || !reviewableEmail({ ...lead, draft })) {
    return res.status(409).json({error: 'Confirm business identity, intake role and one factual observation from the official site. Leave out links, technical jargon and financial claims.'});
  }
  if (lead.status === 'awaiting_approval' && draft === lead.draft) return res.json(lead);

  const queueableStatuses = new Set<LeadStatus>(['verification_required', 'qualified_no_contact', 'nurture', 'awaiting_approval']);
  if (!queueableStatuses.has(lead.status) || !canTransitionLead(lead.status, 'awaiting_approval')) {
    return res.status(409).json({
      error: `Lead cannot be queued for operator review from status ${lead.status}.`,
      code: 'INVALID_REVIEW_QUEUE_TRANSITION',
      currentStatus: lead.status,
    });
  }

  const transition = await db.transitionLeadStatus(lead.id, lead.status, 'awaiting_approval', {
    draft, manualOutreachAsset: null, outreachBundle: null,
    errorMessage: null,
    rejectedAt: null,
    rejectionReason: null,
  }, 'human_gate');
  if (!transition.transitioned || !transition.updated) return res.status(409).json({ error: 'Lead changed before it could be queued.', code: 'STATE_CONFLICT' });

  emitTrace({
    runId: lead.runId,
    leadId: lead.id,
    leadName: lead.raw.name,
    agent: 'human_gate',
    status: 'completed',
    message: `👤 OPERATOR REVIEW REQUESTED: "${lead.raw.name}" was added to the prospect review queue.`,
    data: { dataFlow: { kind: 'state_transition', stage: 'operator_queue' }, before: lead.status, after: 'awaiting_approval' },
  });
  res.json(transition.updated);
});

leadsRouter.get('/leads', async (req: Request, res: Response) => {
  try {
    const runId = req.query.runId as string | undefined;
    const page = Math.max(1, Number(req.query.page) || 1);
    const pageSize = Math.min(100, Math.max(1, Number(req.query.pageSize || req.query.limit) || 50));
    const status = typeof req.query.status === 'string' ? req.query.status : undefined;
    const priority = typeof req.query.priority === 'string' ? req.query.priority : undefined;
    const category = typeof req.query.category === 'string' ? req.query.category.toLowerCase() : undefined;
    const minScore = req.query.minScore !== undefined ? Number(req.query.minScore) : undefined;
    const sort = req.query.sort === 'createdAt' ? 'createdAt' : 'salesValue';
    const direction = req.query.direction === 'asc' ? 1 : -1;
    let leads = (await db.listLeads(runId)).filter((lead) =>
      (!status || lead.status === status) &&
      (!priority || lead.priority === priority || lead.scoring?.priority === priority) &&
      (!category || (lead.raw.category || '').toLowerCase().includes(category)) &&
      (minScore === undefined || (lead.finalScore ?? 0) >= minScore)
    );
    leads = sort === 'createdAt'
      ? [...leads].sort((a, b) => direction * (new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime()))
      : sortLeadsForSalesValue(leads).map((lead, index, all) => direction === -1 ? lead : all[all.length - index - 1]);
    const total = leads.length;
    const paginated = req.query.page !== undefined || req.query.pageSize !== undefined || req.query.limit !== undefined;
    const items = leads.slice((page - 1) * pageSize, page * pageSize).map(ensureReviewIntelligence);
    res.setHeader('x-total-count', String(total));
    res.json(paginated ? { items, page, pageSize, total, hasMore: page * pageSize < total } : items);
  } catch (err: any) {
    logger.error({ err: err?.message || String(err) }, 'Failed to list leads');
    res.status(503).json({ error: 'Leads are temporarily unavailable', code: 'PERSISTENCE_READ_FAILED' });
  }
});

leadsRouter.get('/leads/:id', async (req: Request, res: Response) => {
  const lead = await db.getLead(req.params.id);
  if (!lead) return res.status(404).json({ error: 'Lead not found' });
  res.json(ensureReviewIntelligence(lead));
});

leadsRouter.get('/leads/:id/scorecard', requireAdminAuth, async (req: Request, res: Response) => {
  const lead = await db.getLead(req.params.id);
  if (!lead) return res.status(404).json({ error: 'Lead not found' });
  const run = await db.getRun(lead.runId);
  const candidates = run ? await db.getRunCandidatesForCohort(run.id) : [];
  const cohort = run ? buildCohortBenchmark(candidates, run.category, run.city) : {
    available: false, category: lead.raw.category || 'unknown', city: lead.raw.city || 'unknown', cohortSize: 0,
    medianRating: null, medianReviewCount: null, topThreeMedianRating: null, topThreeMedianReviewCount: null,
  };
  const verifiedPlace = await verifyPlaceStatus(lead.raw.placeId);
  res.json(buildReputationScorecard({
    enrichment: ensureReviewIntelligence(lead).enrichment || {} as EnrichmentOutput,
    place: verifiedPlace.available ? verifiedPlace : null,
    cohort,
    reviewSnippets: lead.raw.publicReviewSnippets,
  }));
});

leadsRouter.get('/leads/:id/truth', async (req: Request, res: Response) => {
  const storedLead = await db.getLead(req.params.id);
  const lead = storedLead ? ensureReviewIntelligence(storedLead) : null;
  if (!lead) return res.status(404).json({ error: 'Lead not found' });
  const claims = await db.listTruthClaims(req.params.id);
  const activeOnly = req.query.activeOnly !== 'false';
  const now = Date.now();
  const filtered = activeOnly
    ? claims.filter((claim) => claim.status === 'active' && (!claim.expiresAt || Date.parse(claim.expiresAt) >= now))
    : claims;
  res.json({ leadId: req.params.id, claims: filtered, total: filtered.length, activeOnly });
});

leadsRouter.get('/leads/:id/visual-screenshot/:viewport', requireAdminAuth, async (req: Request, res: Response) => {
  const lead = await db.getLead(req.params.id);
  if (!lead) return res.status(404).json({ error: 'Lead not found' });
  const visual = lead.raw.visualAudit || (lead as any).visualAudit;
  const viewport = req.params.viewport;
  let referenced: string | null | undefined = null;

  if (viewport === 'mobile' || viewport === 'desktop') {
    referenced = visual?.screenshotPaths?.[viewport];
  } else if (/^\d+$/.test(viewport)) {
    const idx = parseInt(viewport, 10);
    referenced = visual?.screenshotPaths?.additional?.[idx]?.desktop;
  }

  if (!referenced) return res.status(404).json({ error: 'Screenshot unavailable' });
  const screenshotRoots = [path.resolve(process.cwd(), 'data', 'visual-audits'), path.resolve(process.cwd(), '.cache', 'screenshots')];
  const resolved = path.resolve(String(referenced));
  if (!screenshotRoots.some((root) => resolved.startsWith(`${root}${path.sep}`)) || !fs.existsSync(resolved)) return res.status(404).json({ error: 'Screenshot unavailable' });
  res.setHeader('Cache-Control', 'private, no-cache, must-revalidate');
  res.setHeader('X-Screenshot-Storage', 'local_artifact_storage');
  res.sendFile(resolved);
});

leadsRouter.get('/leads/:id/visual-screenshot/additional/:index', requireAdminAuth, async (req: Request, res: Response) => {
  const lead = await db.getLead(req.params.id);
  if (!lead) return res.status(404).json({ error: 'Lead not found' });
  const visual = lead.raw.visualAudit || (lead as any).visualAudit;
  const idx = parseInt(req.params.index, 10);
  if (isNaN(idx)) return res.status(400).json({ error: 'Invalid index parameter' });
  const additional = visual?.screenshotPaths?.additional || [];
  const referenced = additional[idx]?.desktop || additional[idx]?.mobile;
  if (!referenced) return res.status(404).json({ error: 'Screenshot unavailable' });
  const screenshotRoots = [path.resolve(process.cwd(), 'data', 'visual-audits'), path.resolve(process.cwd(), '.cache', 'screenshots')];
  const resolved = path.resolve(String(referenced));
  if (!screenshotRoots.some((root) => resolved.startsWith(`${root}${path.sep}`)) || !fs.existsSync(resolved)) return res.status(404).json({ error: 'Screenshot unavailable' });
  res.setHeader('Cache-Control', 'private, no-cache, must-revalidate');
  res.setHeader('X-Screenshot-Storage', 'local_artifact_storage');
  res.sendFile(resolved);
});

leadsRouter.get('/leads/:id/visual-screenshot-meta/:viewport', requireAdminAuth, async (req: Request, res: Response) => {
  const lead = await db.getLead(req.params.id);
  if (!lead) return res.status(404).json({ error: 'Lead not found' });
  const visual = lead.raw.visualAudit || (lead as any).visualAudit;
  const viewport = req.params.viewport;
  let meta: any = null;
  let referenced: string | null | undefined = null;

  if (viewport === 'mobile' || viewport === 'desktop') {
    meta = visual?.screenshotMetadata?.[viewport];
    referenced = visual?.screenshotPaths?.[viewport];
  } else if (/^\d+$/.test(viewport)) {
    const idx = parseInt(viewport, 10);
    meta = visual?.screenshotMetadata?.additional?.[idx];
    referenced = visual?.screenshotPaths?.additional?.[idx]?.desktop;
  }

  if (meta) return res.json(meta);
  if (!referenced) return res.status(404).json({ error: 'Screenshot unavailable' });
  const resolved = path.resolve(String(referenced));
  const screenshotRoots = [path.resolve(process.cwd(), 'data', 'visual-audits'), path.resolve(process.cwd(), '.cache', 'screenshots')];
  if (!screenshotRoots.some((root) => resolved.startsWith(`${root}${path.sep}`)) || !fs.existsSync(resolved)) return res.status(404).json({ error: 'Screenshot unavailable' });
  const stat = fs.statSync(resolved);
  return res.json({
    leadId: lead.id,
    viewport,
    filePath: referenced,
    fileSizeBytes: stat.size,
    storageBackend: 'local_artifact_storage',
    visualAuditVersion: '1.0.0',
  });
});

leadsRouter.get('/leads/:id/review-packet', requireAdminAuth, async (req: Request, res: Response) => {
  const storedLead = await db.getLead(req.params.id);
  const lead = storedLead ? ensureReviewIntelligence(storedLead) : null;
  if (!lead) return res.status(404).json({ error: 'Lead not found' });

  const leadIdentity = lead.placeId ? await db.getLeadIdentityByPlaceId(lead.placeId) : null;
  const [truthClaims, statusTransitions, humanReviews, traceEvents, outreachAttempts, latestSnapshot, temporalTriggers, identities, leadCosts] = await Promise.all([
    db.listTruthClaims(lead.id),
    db.listStatusTransitions(),
    db.listHumanReviews(),
    db.listEventsForLead(lead.id, 250),
    db.listOutreachAttemptsForLead(lead.id),
    db.getLatestTemporalSnapshot(lead.id, leadIdentity?.id || undefined),
    db.listTemporalTriggers(lead.id, leadIdentity?.id || undefined),
    db.listLeadIdentities(),
    db.listCosts(),
  ]);

  const normalizedNameStr = normalizeName(lead.raw.name);
  const normalizedCity = (lead.raw.city || '').trim().toLowerCase();
  const placeId = lead.raw.placeId || lead.placeId;
  const identityCandidates = identities.filter((identity) =>
    (placeId && (identity.firstSeenPlaceId === placeId || identity.allKnownPlaceIds.includes(placeId))) ||
    (identity.normalizedName === normalizedNameStr && identity.city.trim().toLowerCase() === normalizedCity)
  );
  const phone = normalizeOutreachContact(lead.raw.phone, 'whatsapp');
  const email = normalizeOutreachContact(lead.enrichment?.detectedEmail || lead.raw.email, 'email');
  const [whatsappControl, emailControl] = await Promise.all([
    phone ? db.getOutreachControl(`whatsapp:${phone}`) : null,
    email ? db.getOutreachControl(`email:${email}`) : null,
  ]);

  const now = Date.now();
  const claimSummary = {
    total: truthClaims.length,
    active: truthClaims.filter((claim) => claim.status === 'active' && (!claim.expiresAt || Date.parse(claim.expiresAt) >= now)).length,
    expired: truthClaims.filter((claim) => Boolean(claim.expiresAt && Date.parse(claim.expiresAt) < now)).length,
    superseded: truthClaims.filter((claim) => claim.status === 'superseded').length,
    conflicted: truthClaims.filter((claim) => claim.polarity === 'contradicted').length,
  };
  const claimValidation = truthClaims.map((claim) => {
    const assessment = assessClaimCorroboration(claim, truthClaims);
    const expired = Boolean(claim.expiresAt && Date.parse(claim.expiresAt) < now);
    return {
      claimId: claim.id,
      predicate: claim.predicate,
      sourceKind: claim.source.kind,
      sourceUrl: claim.source.url || null,
      status: expired ? 'stale' : claim.polarity === 'contradicted' ? 'conflicted' : assessment.required && !assessment.corroborated ? 'single_source' : 'corroborated',
      requiredIndependentSources: assessment.required ? 2 : 1,
      independentSourceKinds: [claim.source.kind, ...assessment.supportingClaims.map((supporting) => supporting.source.kind)].filter((value, index, values) => values.indexOf(value) === index),
      supportingClaimIds: assessment.supportingClaims.map((supporting) => supporting.id),
      confidence: assessment.confidence,
      expired,
    };
  });

  res.json({
    leadId: lead.id,
    generatedAt: new Date().toISOString(),
    lead,
    sourceObservations: lead.raw.sourceObservations || [],
    truthClaims,
    claimValidation,
    claimSummary,
    identityCandidates,
    statusTransitions: statusTransitions.filter((transition) => transition.leadId === lead.id),
    humanReviews: humanReviews.filter((review) => review.leadId === lead.id),
    traceEvents,
    outreachAttempts,
    costs: {
      totalUsd: Number(leadCosts.filter((entry) => entry.leadId === lead.id).reduce((sum, entry) => sum + entry.amountUsd, 0).toFixed(6)),
      entries: leadCosts.filter((entry) => entry.leadId === lead.id),
    },
    outreachControls: { whatsapp: whatsappControl, email: emailControl },
    temporal: { latestSnapshot, triggers: temporalTriggers },
    reviewChecks: {
      identity: lead.raw.identityReconciliation || null,
      geography: lead.raw.geographyStatus || 'unknown',
      category: lead.raw.categoryMatchStatus || 'unknown',
      eligibility: {
        status: lead.raw.commercialEligibility || 'unknown',
        confidence: lead.raw.eligibilityConfidence ?? null,
        reasons: lead.raw.eligibilityReasons || [],
        evidence: lead.raw.eligibilityEvidence || [],
      },
      contact: {
        phoneObserved: Boolean(lead.raw.phone),
        phoneNormalized: lead.raw.contactVerification?.phoneNormalized || phone,
        phoneProviderValid: lead.raw.contactVerification?.phoneValid ?? null,
        phoneReachability: lead.raw.contactVerification?.phoneReachability || 'unknown',
        phoneLineType: lead.raw.contactVerification?.phoneLineType || 'unknown',
        emailObserved: Boolean(lead.enrichment?.detectedEmail),
        emailNormalized: email,
        phoneVerification: lead.raw.contactVerification?.phone || 'missing',
        emailVerification: lead.raw.contactVerification?.email || 'missing',
        whatsappVerification: lead.raw.contactVerification?.whatsapp || 'missing',
        whatsappConfirmed: lead.raw.contactVerification?.whatsapp === 'provider_verified' || lead.raw.contactVerification?.whatsapp === 'operator_verified',
      },
      website: {
        listedUrl: lead.raw.website || null,
        existence: lead.enrichment?.websiteExistenceStatus || (lead.enrichment?.hasWebsite ? 'exists' : 'none'),
        directExistence: lead.enrichment?.directWebsiteExistenceStatus || null,
        secondaryCrawlConfirmed: Boolean((lead.enrichment?.websiteCrawl?.pagesInspected || 0) > 0 && lead.enrichment?.websiteCrawl?.provider === 'firecrawl'),
        secondaryCrawl: lead.enrichment?.websiteCrawl ? {
          provider: lead.enrichment.websiteCrawl.provider,
          status: lead.enrichment.websiteCrawl.status,
          pagesInspected: lead.enrichment.websiteCrawl.pagesInspected,
          reason: lead.enrichment.websiteCrawl.reason || null,
        } : null,
        quality: lead.enrichment?.websiteQuality || 'unknown',
        auditScore: lead.enrichment?.websiteAudit?.score ?? null,
        auditCoverage: lead.enrichment?.websiteAudit?.coverage ?? null,
        booking: lead.enrichment?.inquiryPathAudit?.bookingStatus || lead.enrichment?.bookingDetectionStatus || 'unknown',
        form: lead.enrichment?.inquiryPathAudit?.formStatus || 'unknown',
        quote: lead.enrichment?.inquiryPathAudit?.quoteStatus || 'unknown',
        inquiryOverall: lead.enrichment?.inquiryPathAudit?.overallStatus || 'unknown',
        inquiryEvidence: lead.enrichment?.inquiryPathAudit?.evidence || [],
        mobile: lead.enrichment?.mobileDetectionStatus || 'unknown',
        ssl: lead.enrichment?.sslStatus || 'unknown',
        crawlerWarnings: lead.enrichment?.securityWarnings || [],
      },
    },
  });
});

leadsRouter.post('/leads/:id/review/start', requireAdminAuth, async (req: Request, res: Response) => {
  const lead = await db.getLead(req.params.id);
  if (!lead) return res.status(404).json({ error: 'Lead not found' });
  const review = await db.startHumanReview(lead.id, lead.runId, String(req.header('x-reviewer-id') || 'operator'));
  res.json(review);
});

leadsRouter.post('/leads/:id/review/finish', requireAdminAuth, async (req: Request, res: Response) => {
  const action = req.body?.action;
  if (!['approved', 'rejected', 'score_overridden', 'draft_edited', 'closed'].includes(action)) {
    return res.status(400).json({ error: 'Invalid review action', code: 'VALIDATION_ERROR' });
  }
  const reviewId = String(req.body?.reviewId || '').slice(0, 200);
  const reason = typeof req.body?.reason === 'string' ? req.body.reason.slice(0, 500) : undefined;
  const review = await db.finishHumanReview(reviewId, action, reason, req.body?.beforeState, req.body?.afterState);
  if (!review) return res.status(404).json({ error: 'Review session not found' });
  res.json(review);
});

leadsRouter.post('/leads/:id/approve', requireAdminAuth, async (req: Request, res: Response) => {
  const lead = await db.getLead(req.params.id);
  if (!lead) return res.status(404).json({ error: 'Lead not found' });

  if (lead.raw?.isSynthetic || lead.isSynthetic) {
    return res
      .status(400)
      .json({ error: 'Cannot approve or send outreach to a synthetic demo lead' });
  }

  if (lead.status !== 'awaiting_approval') {
    return res.status(400).json({ error: 'Only leads awaiting approval can be approved.' });
  }

  if (!reviewableEmail(lead) || !safeFirstContact(lead.draft?.sequence.touch1.subject, lead.draft?.sequence.touch1.message) || (await checkLeadSuppression(lead)).isSuppressed) {
    return res.status(409).json({
      error: 'Only a valid cold-email draft can be approved in this workflow.',
      code: 'EMAIL_APPROVAL_REQUIRED',
    });
  }

  const transition = await db.transitionLeadStatus(lead.id, 'awaiting_approval', 'approved', {
    approvedAt: new Date().toISOString(),
  }, 'human_gate');
  if (!transition.transitioned) return res.status(409).json({ error: 'Lead approval state changed concurrently', code: 'STATE_CONFLICT' });
  const updated = transition.updated;
  await db.finishHumanReview(String(req.body?.reviewId || ''), 'approved', undefined, { status: lead.status }, { status: 'approved' });

  emitTrace({
    runId: lead.runId,
    leadId: lead.id,
    leadName: lead.raw.name,
    agent: 'human_gate',
    status: 'completed',
    message: `👤 MANUAL APPROVAL: User approved draft for "${lead.raw.name}". Ready to send via ${
      lead.draft?.channel.toUpperCase() || 'email'
    }.`,
    data: { leadId: lead.id, status: 'approved' },
  });

  res.json(updated);
});

leadsRouter.post('/leads/:id/reject', requireAdminAuth, async (req: Request, res: Response) => {
  const lead = await db.getLead(req.params.id);
  if (!lead) return res.status(404).json({ error: 'Lead not found' });

  if (!canTransitionLead(lead.status, 'rejected')) {
    return res.status(409).json({
      error: `Lead cannot be rejected from status ${lead.status}`,
      code: 'INVALID_LEAD_TRANSITION',
      currentStatus: lead.status,
      requestedStatus: 'rejected',
    });
  }

  const rejectionReason = typeof req.body?.reason === 'string' ? req.body.reason.trim().slice(0, 500) : '';
  const transition = await db.transitionLeadStatus(lead.id, lead.status, 'rejected', {
    rejectedAt: new Date().toISOString(),
    errorMessage: rejectionReason || 'Rejected by human reviewer',
  }, 'human_gate');
  if (!transition.transitioned) return res.status(409).json({ error: 'Lead rejection state changed concurrently', code: 'STATE_CONFLICT' });
  const updated = transition.updated;

  emitTrace({
    runId: lead.runId,
    leadId: lead.id,
    leadName: lead.raw.name,
    agent: 'human_gate',
    status: 'info',
    message: `🚫 MANUAL REJECTION: User rejected lead "${lead.raw.name}". Outreach discarded.`,
    data: { leadId: lead.id, status: 'rejected', reason: rejectionReason || null },
  });
  await db.finishHumanReview(String(req.body?.reviewId || ''), 'rejected', rejectionReason, { status: lead.status }, { status: 'rejected', reason: rejectionReason || null });

  res.json(updated);
});

leadsRouter.post('/leads/:id/override-score', requireAdminAuth, async (req: Request, res: Response) => {
  const lead = await db.getLead(req.params.id);
  if (!lead) return res.status(404).json({ error: 'Lead not found' });
  if (!['awaiting_approval', 'approved'].includes(lead.status)) {
    return res.status(409).json({ error: 'Scores can only be overridden before outreach is sent', code: 'REVIEW_STATE_REQUIRED' });
  }
  const score = Number(req.body?.score);
  if (!Number.isFinite(score) || score < 0 || score > 100) return res.status(400).json({ error: 'score must be between 0 and 100', code: 'VALIDATION_ERROR' });
  const before = { finalScore: lead.finalScore ?? null, priority: lead.priority || lead.scoring?.priority || null };
  const updatedScoring = lead.scoring ? { ...lead.scoring, score: Math.round(score), reasoning: `${lead.scoring.reasoning} [Human score override]` } : undefined;
  const updated = await db.updateLead(lead.id, { finalScore: Math.round(score), scoring: updatedScoring, priority: req.body?.priority || lead.priority });
  if (!updated) return res.status(404).json({ error: 'Lead not found' });
  const after = { finalScore: updated.finalScore ?? null, priority: updated.priority || updated.scoring?.priority || null };
  emitTrace({ runId: lead.runId, leadId: lead.id, leadName: lead.raw.name, agent: 'human_gate', status: 'info', message: `✏️ HUMAN SCORE OVERRIDE: ${before.finalScore ?? '—'} → ${after.finalScore}`, data: { before, after, reason: req.body?.reason || null } });
  await db.finishHumanReview(String(req.body?.reviewId || ''), 'score_overridden', req.body?.reason, before, after);
  res.json(updated);
});

leadsRouter.post('/leads/:id/edit-draft', requireAdminAuth, async (req: Request, res: Response) => {
  const lead = await db.getLead(req.params.id);
  if (!lead) return res.status(404).json({ error: 'Lead not found' });

  if (lead.status !== 'awaiting_approval' || !lead.draft) return res.status(409).json({error: 'Only drafts awaiting approval can be edited.'});
  const { message, subject, channel, sequence, touchIndex } = req.body;
  if (sequence !== undefined && (typeof sequence !== 'object' || sequence === null || Array.isArray(sequence) || JSON.stringify(sequence).length > 50000)) {
    return res.status(400).json({ error: 'sequence must be a plain object under 50KB', code: 'VALIDATION_ERROR' });
  }
  if (channel !== undefined && !['email', 'whatsapp'].includes(channel)) {
    return res.status(400).json({ error: 'channel must be email or whatsapp', code: 'VALIDATION_ERROR' });
  }
  if (touchIndex !== undefined && (!Number.isInteger(Number(touchIndex)) || Number(touchIndex) < 1 || Number(touchIndex) > 4)) {
    return res.status(400).json({ error: 'touchIndex must be 1, 2, 3, or 4', code: 'VALIDATION_ERROR' });
  }
  if (message !== undefined && (typeof message !== 'string' || message.length > 10000)) {
    return res.status(400).json({ error: 'message must be a string under 10000 characters', code: 'VALIDATION_ERROR' });
  }

  let updatedSequence = sequence ? { ...sequence } : lead.draft?.sequence ? { ...lead.draft.sequence } : undefined;
  if (!updatedSequence) {
    updatedSequence = {
      touch1: { subject: subject || lead.draft?.subject || null, message: message || lead.draft?.message || '', delayDays: 0 },
      touch2: { subject: null, message: '', delayDays: 3 },
      touch3: { subject: null, message: '', delayDays: 8 },
      touch4: { subject: null, message: '', delayDays: 15 },
    };
  }

  if (touchIndex && message) {
    const key = `touch${touchIndex}` as 'touch1' | 'touch2' | 'touch3';
    if (updatedSequence[key]) {
      updatedSequence[key] = {
        ...updatedSequence[key],
        message: String(message),
        subject: subject !== undefined ? subject : updatedSequence[key].subject,
      };
    }
  }

  if (!safeFirstContact(updatedSequence.touch1?.subject, updatedSequence.touch1?.message)) {
    return res.status(400).json({error: 'Use a first subject and message without links, technical jargon or financial claims.'});
  }
  const updatedDraft: DraftingOutput = {
    ...lead.draft,
    channel: channel || lead.draft?.channel || 'email',
    sequence: updatedSequence,
    languageNotes: lead.draft?.languageNotes || 'Edited by user.',
    subject: updatedSequence?.touch1?.subject ?? subject ?? null,
    message: updatedSequence?.touch1?.message ?? message ?? '',
  };

  const edit = await db.transitionLeadStatus(lead.id, 'awaiting_approval', 'awaiting_approval', {draft: updatedDraft}, 'human_gate');
  if (!edit.transitioned) return res.status(409).json({error: 'Draft changed while editing.'});
  const updated = edit.updated;

  emitTrace({
    runId: lead.runId,
    leadId: lead.id,
    leadName: lead.raw.name,
    agent: 'human_gate',
    status: 'info',
    message: `✏️ MANUAL EDIT: User modified outreach sequence for "${lead.raw.name}".`,
    data: { leadId: lead.id, draft: updatedDraft },
  });

  res.json(updated);
});

/**
 * Reconcile a single lead's persisted record state.
 *
 * This endpoint exists to repair the symptom where the customer-facing
 * LeadBoard shows contradictory fields such as:
 *   - priority: P1 + disposition: hot + status: verification_required + finalScore: null
 *
 * Run on demand to force the four dependent fields into a single
 * internally-consistent state without re-running the full pipeline.
 *
 * URL: POST /api/leads/:id/reconcile
 */
leadsRouter.post('/leads/:id/reconcile', requireAdminAuth, async (req: Request, res: Response) => {
  const lead = await db.getLead(req.params.id);
  if (!lead) return res.status(404).json({ error: 'Lead not found' });

  const before = {
    status: lead.status,
    priority: lead.priority,
    disposition: lead.disposition,
    finalScore: lead.finalScore,
    tier: lead.tier,
  };

  const freshnessBlocked = (req.body?.freshnessBlocked === true);

  const reconciled = reconcileLeadState({
    priority: lead.priority,
    disposition: lead.disposition,
    finalScore: lead.finalScore,
    contactability: lead.contactability,
    scoringComplete: lead.scoring !== undefined && lead.scoring !== null && lead.finalScore !== null,
    hasActionableRoute: Boolean(reviewableEmail(lead)),
    freshnessBlocked,
  });

  const patches: Record<string, unknown> = {};
  if (lead.status !== reconciled.status) patches.status = reconciled.status;
  if (lead.priority !== reconciled.priority) patches.priority = reconciled.priority;
  if (lead.disposition !== reconciled.disposition) patches.disposition = reconciled.disposition;
  if (lead.finalScore !== reconciled.derivedFinalScore) patches.finalScore = reconciled.derivedFinalScore;
  if ((lead.tier || null) !== reconciled.tier) patches.tier = reconciled.tier;

  if (Object.keys(patches).length === 0) {
    return res.json({ lead: lead.id, changed: false, reason: reconciled.reason });
  }

  const updated = await db.updateLead(lead.id, patches);
  emitTrace({
    runId: lead.runId,
    leadId: lead.id,
    leadName: lead.raw.name,
    agent: 'human_gate',
    status: 'info',
    message: `Reconciled lead state for "${lead.raw.name}": ${Object.keys(patches).join(', ')}`,
    data: { before, after: patches, reason: reconciled.reason, freshnessBlocked },
  });

  res.json({ lead: lead.id, changed: true, before, after: patches, reason: reconciled.reason });
});

/**
 * Reconcile ALL leads in the database. Useful after Fix 6 ships — existing
 * rows with contradictory state can be brought into a consistent form in one
 * sweep.
 *
 * URL: POST /api/leads/reconcile-all  body: { "runId"?: string, "limit"?: number }
 */
leadsRouter.post('/leads/reconcile-all', requireAdminAuth, async (req: Request, res: Response) => {
  const filterRunId: string | undefined = typeof req.body?.runId === 'string' ? req.body.runId : undefined;
  const leads = await db.listLeads(filterRunId);
  const summary = { totalCandidates: leads.length, changed: 0, unchanged: 0, errors: [] as string[] };

  for (const lead of leads) {
    try {
      const reconciled = reconcileLeadState({
        priority: lead.priority,
        disposition: lead.disposition,
        finalScore: lead.finalScore,
        contactability: lead.contactability,
        scoringComplete: lead.scoring !== undefined && lead.scoring !== null && lead.finalScore !== null,
        hasActionableRoute: Boolean(reviewableEmail(lead)),
        freshnessBlocked: false,
      });
      const patches: Record<string, unknown> = {};
      if (lead.status !== reconciled.status) patches.status = reconciled.status;
      if (lead.priority !== reconciled.priority) patches.priority = reconciled.priority;
      if (lead.disposition !== reconciled.disposition) patches.disposition = reconciled.disposition;
      if (lead.finalScore !== reconciled.derivedFinalScore) patches.finalScore = reconciled.derivedFinalScore;
      if ((lead.tier || null) !== reconciled.tier) patches.tier = reconciled.tier;

      if (Object.keys(patches).length === 0) {
        summary.unchanged++;
        continue;
      }
      await db.updateLead(lead.id, patches);
      summary.changed++;
      emitTrace({
        runId: lead.runId,
        leadId: lead.id,
        leadName: lead.raw.name,
        agent: 'human_gate',
        status: 'info',
        message: `Reconciled (sweep): "${lead.raw.name}" → ${Object.keys(patches).join(', ')}`,
        data: { fromState: lead.status, toState: reconciled.status, priority: reconciled.priority, disposition: reconciled.disposition, reason: reconciled.reason, sweep: true },
      });
    } catch (err: any) {
      summary.errors.push(`${lead.id}: ${err.message}`);
    }
  }

  res.json(summary);
});

/**
 * Re-classify a single lead's status by reconciling against the canonical rules.
 * This is the "data correction policy" endpoint — the operator confirms that
 * the lead record's outward-facing four fields (status, priority, disposition,
 * finalScore, tier) should be made internally consistent. The endpoint writes
 * ONLY the fields that change and emits an audit trail entry explaining why.
 *
 * URL: POST /api/leads/:id/reclassify
 * Body: { "policy"?: "reconcile-only" | "stage-priority" }
 */
leadsRouter.post('/leads/:id/reclassify', requireAdminAuth, async (req: Request, res: Response) => {
  const lead = await db.getLead(req.params.id);
  if (!lead) return res.status(404).json({ error: 'Lead not found' });
  if (!['verification_required', 'qualified_no_contact', 'nurture', 'drafted', 'drafting', 'arbitrated'].includes(lead.status)) {
    return res.status(409).json({ error: 'Reclassification only applies to non-final states', code: 'STAGE_NOT_RECLASSIFIABLE' });
  }

  const policy = req.body?.policy === 'stage-priority' ? 'stage-priority' : 'reconcile-only';

  // Reconciliation is the canonical fix. The "stage-priority" policy additionally
  // ALIGNS the lead's priority to the highest stage it has reached, so a lead
  // that completed arbitration should display a priority consistent with its
  // arbiter output rather than its nudging-baseline priority.
  const stageMaxPriority: Record<string, string> = {
    found:      'P4',
    enriching:  'P4',
    enriched:   'P3',
    intelligence_gathered: 'P3',
    scoring:    'P3',
    scored:     'P3',
    arbitrating: 'P3',
    arbitrated: 'P3',
    drafting:   'P2',
    drafted:    'P2',
    awaiting_approval: 'P2',
    verification_required: 'P3',
    nurture: 'P4',
    qualified_no_contact: 'P3',
  };
  const stageCap = stageMaxPriority[lead.status];
  const before = {
    status: lead.status,
    priority: lead.priority,
    disposition: lead.disposition,
    finalScore: lead.finalScore,
    tier: lead.tier,
  };
  const reconciled = reconcileLeadState({
    priority: (policy === 'stage-priority' && stageCap
      ? leadPriorityCappedAt(lead.priority, stageCap)
      : lead.priority) as SalesPriority,
    disposition: lead.disposition,
    finalScore: lead.finalScore,
    contactability: lead.contactability,
    scoringComplete: lead.scoring !== undefined && lead.scoring !== null && lead.finalScore !== null,
    hasActionableRoute: Boolean(reviewableEmail(lead)),
    freshnessBlocked: false,
  });
  const patches: Record<string, unknown> = {};
  if (lead.status !== reconciled.status) patches.status = reconciled.status;
  if (lead.priority !== reconciled.priority) patches.priority = reconciled.priority;
  if (lead.disposition !== reconciled.disposition) patches.disposition = reconciled.disposition;
  if (lead.finalScore !== reconciled.derivedFinalScore) patches.finalScore = reconciled.derivedFinalScore;
  if ((lead.tier || null) !== reconciled.tier) patches.tier = reconciled.tier;

  if (Object.keys(patches).length === 0) {
    return res.json({ lead: lead.id, changed: false, reason: reconciled.reason });
  }

  const updated = await db.updateLead(lead.id, patches);
  emitTrace({
    runId: lead.runId,
    leadId: lead.id,
    leadName: lead.raw.name,
    agent: 'human_gate',
    status: 'info',
    message: `Reclassified "${lead.raw.name}" with policy="${policy}": ${Object.keys(patches).join(', ')}`,
    data: { before, after: patches, reason: reconciled.reason, policy, stageCap },
  });
  res.json({ lead: lead.id, changed: true, before, after: patches, reason: reconciled.reason, policy });
});

/**
 * Cap a priority at a lower-rank stage maximum.
 *   P1 < P2 < P3 < P4 < REJECT
 */
function leadPriorityCappedAt(priority: string | null | undefined, stageCap: string): string {
  if (!priority) return stageCap;
  const rank: Record<string, number> = { P1: 1, P2: 2, P3: 3, P4: 4, REJECT: 5 };
  const cur = rank[priority] ?? 4;
  const cap = rank[stageCap] ?? 4;
  if (cur < cap) return stageCap;
  return priority;
}
