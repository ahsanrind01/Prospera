import { Router, Request, Response } from 'express';
import path from 'path';
import fs from 'node:fs';
import { z } from 'zod';
import { db } from '../db/database';
import { logger } from '../../lib/core/logger';
import { analyzeReviewIntelligence } from '../services/reviews/reviewIntelligence';
import { assessClaimCorroboration } from '../../lib/leadEngine/leadTruth';
import { canTransitionLead } from '../../lib/leadEngine/leadStateMachine';
import { normalizeName } from '../../lib/leadEngine/dedupe';
import { continueLead, withBusiness } from '../../orchestrator/leadProcessor';
import { emitTrace } from '../../orchestrator/telemetryEvents';
import { requireAdminAuth } from '../middleware/auth';
import { LeadRecord, EnrichmentOutput, LeadStatus, DraftingOutput } from '../../src/types';
import { bestLeadsFirst } from '../../lib/leadEngine/leadOrder';
import { emailRoute } from '../../lib/leadEngine/contactRoutes';
import { MISSING_SENDER } from '../../lib/leadEngine/sender';
import { normalizeOutreachContact } from '../services/outreach/contactKey';
import { recheckLeads } from '../workers/recheckLeads';

export const leadsRouter = Router();

function ensureReviewIntelligence(lead: LeadRecord): LeadRecord {
  if (lead?.enrichment?.reviewIntelligence || !lead?.raw?.publicReviewSnippets?.length) return lead;
  const reviewIntelligence = analyzeReviewIntelligence(lead.raw);
  return reviewIntelligence
    ? { ...lead, enrichment: { ...(lead.enrichment as EnrichmentOutput), reviewIntelligence } }
    : lead;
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
    const items = bestLeadsFirst((await db.listLeads())
      .filter((lead) => queueable.has(lead.status))
    )
      .map(ensureReviewIntelligence);
    res.json({ items, count: items.length });
  } catch (err: any) {
    logger.error({ err: err?.message || String(err) }, 'Failed to list prospect review queue');
    res.status(503).json({ error: 'Prospect review queue is temporarily unavailable', code: 'PERSISTENCE_READ_FAILED' });
  }
});

const PUT_ASIDE: LeadStatus[] = ['verification_required', 'qualified_no_contact', 'nurture'];

/** The user wants to go on with a lead that waits for an answer or was put aside. */
leadsRouter.post('/leads/:id/queue-review', requireAdminAuth, async (req: Request, res: Response) => {
  const lead = await db.getLead(req.params.id);
  if (!lead) return res.status(404).json({ error: 'Lead not found' });
  if (lead.raw?.isSynthetic || lead.isSynthetic) return res.status(400).json({ error: 'Synthetic demo leads cannot enter the prospect review queue.' });
  if (lead.status === 'awaiting_approval') return res.json(lead);
  if (!PUT_ASIDE.includes(lead.status)) {
    return res.status(409).json({ error: `Lead cannot be queued for operator review from status ${lead.status}.`, code: 'INVALID_REVIEW_QUEUE_TRANSITION', currentStatus: lead.status });
  }
  const result = await withBusiness(lead.raw, () => continueLead(lead));
  if (!result) return res.status(409).json({ error: 'This business is being worked on right now. Try again in a minute.', code: 'LEAD_BUSY' });
  res.json(await db.getLead(lead.id));
});

/** Reads the website, the reviews and the address of one lead again, now. */
leadsRouter.post('/leads/:id/check-again', requireAdminAuth, async (req: Request, res: Response) => {
  const lead = await db.getLead(req.params.id);
  if (!lead) return res.status(404).json({ error: 'Lead not found' });
  if (lead.raw?.isSynthetic || lead.isSynthetic) return res.status(400).json({ error: 'This is a sample lead, so there is nothing to check.' });
  const { checked, changes, newReviews, errors } = await recheckLeads([lead]);
  if (!checked) return res.status(409).json({ error: errors[0] || 'This business is being worked on right now. Try again in a minute.', code: 'LEAD_NOT_CHECKED' });
  res.json({ lead: await db.getLead(lead.id), changes, newReviews, errors });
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
      : bestLeadsFirst(leads as LeadRecord[]).map((lead, index, all) => direction === -1 ? lead : all[all.length - index - 1]);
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

leadsRouter.get('/leads/:id/review-packet', requireAdminAuth, async (req: Request, res: Response) => {
  const storedLead = await db.getLead(req.params.id);
  const lead = storedLead ? ensureReviewIntelligence(storedLead) : null;
  if (!lead) return res.status(404).json({ error: 'Lead not found' });

  const leadIdentity = lead.placeId ? await db.getLeadIdentityByPlaceId(lead.placeId) : null;
  const [truthClaims, statusTransitions, humanReviews, traceEvents, outreachAttempts, temporalTriggers, identities, leadCosts] = await Promise.all([
    db.listTruthClaims(lead.id),
    db.listStatusTransitions(),
    db.listHumanReviews(),
    db.listEventsForLead(lead.id, 250),
    db.listOutreachAttemptsForLead(lead.id),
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
  const email = normalizeOutreachContact(lead.enrichment?.detectedEmail, 'email');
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
    temporal: { triggers: temporalTriggers },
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

  if (!emailRoute(lead.raw, lead.enrichment) || lead.draft?.channel !== 'email') {
    return res.status(409).json({
      error: 'Only a valid cold-email draft can be approved in this workflow.',
      code: 'EMAIL_APPROVAL_REQUIRED',
    });
  }
  if (Object.values(lead.draft.sequence).some((touch) => touch?.message.includes(MISSING_SENDER))) {
    return res.status(409).json({ error: `The text still says "${MISSING_SENDER}". Write your name there first.`, code: 'SENDER_NAME_MISSING' });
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
    message: `You approved the text for "${lead.raw.name}". Send it from your own mailbox, then mark it as sent.`,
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
    message: `You rejected "${lead.raw.name}".`,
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
  const updatedScoring = lead.scoring ? { ...lead.scoring, score: Math.round(score), reasoning: `${lead.scoring.reasoning} (You set this score.)` } : undefined;
  const updated = await db.updateLead(lead.id, { finalScore: Math.round(score), scoring: updatedScoring, priority: req.body?.priority || lead.priority });
  if (!updated) return res.status(404).json({ error: 'Lead not found' });
  const after = { finalScore: updated.finalScore ?? null, priority: updated.priority || updated.scoring?.priority || null };
  emitTrace({ runId: lead.runId, leadId: lead.id, leadName: lead.raw.name, agent: 'human_gate', status: 'info', message: `You changed the score of "${lead.raw.name}" from ${before.finalScore ?? 'none'} to ${after.finalScore}.`, data: { before, after, reason: req.body?.reason || null } });
  await db.finishHumanReview(String(req.body?.reviewId || ''), 'score_overridden', req.body?.reason, before, after);
  res.json(updated);
});

const touchSchema = z.object({
  subject: z.string().trim().max(200).nullish(),
  message: z.string().trim().max(10_000),
  delayDays: z.coerce.number().int().min(0).max(90),
});
const draftEditSchema = z.object({
  sequence: z.object({ touch1: touchSchema, touch2: touchSchema.optional(), touch3: touchSchema.optional(), touch4: touchSchema.optional() }),
});

leadsRouter.post('/leads/:id/edit-draft', requireAdminAuth, async (req: Request, res: Response) => {
  const lead = await db.getLead(req.params.id);
  if (!lead) return res.status(404).json({ error: 'Lead not found' });
  if (!lead.draft) return res.status(409).json({ error: 'There is no draft to change yet.', code: 'NO_DRAFT' });
  const parsed = draftEditSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: 'The text is too long or a message is missing.', code: 'VALIDATION_ERROR', fields: parsed.error.flatten().fieldErrors });
  // An emptied follow-up is one that the user does not want. The first message must stay.
  const sequence = Object.fromEntries(Object.entries(parsed.data.sequence)
    .filter(([, touch]) => touch?.message)
    .map(([key, touch]) => [key, { ...touch!, subject: touch!.subject || null }])) as unknown as DraftingOutput['sequence'];
  if (!sequence.touch1) return res.status(400).json({ error: 'The first message cannot be empty.', code: 'VALIDATION_ERROR' });

  const draft: DraftingOutput = { ...lead.draft, sequence, subject: sequence.touch1.subject, message: sequence.touch1.message, editedAt: new Date().toISOString() };
  const updated = await db.updateLead(lead.id, { draft });
  emitTrace({ runId: lead.runId, leadId: lead.id, leadName: lead.raw.name, agent: 'human_gate', status: 'info', message: `You changed the text for "${lead.raw.name}".`, data: { draft } });
  res.json(updated);
});
