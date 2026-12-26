import { randomUUID } from 'node:crypto';
import { manualMessage, planContact } from '../agents/contactStrategy/contactPlan';
import { applyContactResearch, researchContacts } from '../agents/contactStrategy/lib/contactResearch';
import { getSnippetForCategory, runDraftingAgent } from '../agents/drafting';
import { runEnrichmentAgent } from '../agents/enrichment/pipeline';
import { logger } from '../lib/core/logger';
import { emailRoute } from '../lib/leadEngine/contactRoutes';
import { buildDecisionSummary } from '../lib/leadEngine/decisionSummary';
import { decideLead, decisionFields, reasonToStop, type LeadDecision, type NextStep } from '../lib/leadEngine/leadDecision';
import { DEFAULT_MODE } from '../lib/leadEngine/leadGenModes';
import { buildLeadTruthClaims, evidenceIdsForText } from '../lib/leadEngine/leadTruth';
import { publicBaseUrl } from '../lib/leadEngine/sender';
import { findChanges } from '../lib/signals/changeSignals';
import { applyPlaceFacts } from '../lib/signals/placeStatus';
import { harvestSignals } from '../lib/signals/signalHarvester';
import { withAgentTelemetry } from '../lib/telemetry/agentTelemetry';
import { db } from '../server/db/database';
import { checkSuppression } from '../server/services/outreach/suppressionAndOutcomeStore';
import { buildDemoAgent } from '../server/services/proof/demoAgentBuilder';
import { renderProofAsset } from '../server/services/proof/proofAssetRenderer';
import type {
  AgentRole, ContactStrategyOutput, DraftingOutput, EnrichmentOutput, LeadRecord, LeadStatus, ManualOutreachAsset, RawLeadData, ServiceId, SignalHarvestOutput, TraceEvent,
} from '../src/types';
import { emitTrace } from './telemetryEvents';

/**
 * Takes one business from the first fact to the next step. A new search, the
 * "check again" job and the user's own "go on" all use it, so a lead gets the
 * same treatment wherever it comes from:
 *
 *   hard facts -> website, reviews, register -> signals -> decision
 *     -> address (only when it can still change the decision) -> next step
 *
 * AI is used once, for the wording of the email, and the lead does not wait
 * for it.
 */
export interface ProcessContext {
  runId: string;
  /** The lowest score that the user wants to see. */
  minScore?: number;
  /** The user decided to go on with this lead. */
  goOn?: boolean;
  /** The facts are known and stay: only the decision and the texts are made again. */
  keepFacts?: boolean;
  /** Throws when the run was cancelled or another worker took it over. */
  ensureActive?: () => Promise<void>;
}

/**
 * Runs the work on one business. Returns null when another search, a check or
 * the user has it already: two searches can find the same business.
 */
export async function withBusiness<T>(raw: RawLeadData, work: () => Promise<T>): Promise<T | null> {
  const key = raw.placeId || raw.name;
  const claim = randomUUID();
  if (!await db.claimLeadStage(key, 'full_pipeline', claim, 15 * 60_000)) return null;
  try {
    return await work();
  } finally {
    await db.releaseLeadStage(key, 'full_pipeline', claim);
  }
}

/** Where a lead ended up. */
export type LeadResult = 'email_ready' | 'by_hand' | 'question' | 'later' | 'rejected' | 'failed';

const FACTS_STAY_FRESH_DAYS = 7;
/** Somebody who looked at the page long ago does not wait for a message any more. */
const INTEREST_COUNTS_DAYS = 45;
const DAY = 86_400_000;

function factsAreOld(raw: RawLeadData): boolean {
  const newest = Math.max(0, ...(raw.sourceObservations || []).map((item) => Date.parse(item.observedAt || '') || 0));
  return Date.now() - newest > FACTS_STAY_FRESH_DAYS * DAY;
}

/** The log and the status changes of one lead. */
function leadLog(runId: string, leadId: string, leadName: string) {
  const say = (agent: AgentRole, status: TraceEvent['status'], message: string, data?: Record<string, unknown>) =>
    emitTrace({ runId, leadId, leadName, agent, status, message, data });
  const move = async (status: LeadStatus, extra: Partial<LeadRecord> = {}): Promise<LeadRecord> => {
    const updated = await db.updateLeadStatus(leadId, status, { errorMessage: null, ...extra }, 'pipeline');
    if (!updated) throw new Error(`The lead could not be saved as "${status}".`);
    return updated;
  };
  return { say, move };
}

type Log = ReturnType<typeof leadLog>;
type Save = (step: 'enriched' | 'scored', fields: Partial<LeadRecord>) => Promise<unknown>;

/**
 * From the website to the decision. `save` says where the facts go, because a
 * lead that waits for the user keeps its place while it is checked again.
 */
async function research(raw: RawLeadData, context: ProcessContext, leadId: string, say: Log['say'], save: Save, existing?: LeadRecord) {
  const { runId, ensureActive = async () => {} } = context;
  const enrichment = await withAgentTelemetry('enrichment', { runId, leadId }, () =>
    runEnrichmentAgent(raw, (message, data) => say('enrichment', 'info', message, data)));
  if (raw.bouncedEmails?.includes(enrichment.detectedEmail?.toLowerCase() || '')) enrichment.detectedEmail = null;
  await ensureActive();
  await save('enriched', { raw, enrichment });
  say('enrichment', 'completed', enrichment.summary, { websiteQuality: enrichment.websiteQuality, evidence: enrichment.evidence });

  if (existing?.enrichment && existing.signalHarvest) {
    const before = { raw: existing.raw, enrichment: existing.enrichment, checkedAt: existing.signalHarvest.harvestedAt };
    for (const change of findChanges(leadId, before, { raw, enrichment })) await db.createTemporalTrigger(change);
  }
  // A visit to the page that we made is saved on the lead only, so a new look at the business cannot find it again.
  const interest = ((await db.getLead(leadId))?.signalHarvest?.signals || [])
    .filter((signal) => signal.kind === 'engagement' && Date.now() - Date.parse(signal.observedAt) < INTEREST_COUNTS_DAYS * DAY);
  const harvest = await harvestSignals({ runId, leadId, mode: DEFAULT_MODE, raw, enrichment, triggers: existing ? await db.listTemporalTriggers(leadId) : [], interest });
  const decide = () => decideLead({ raw, enrichment, harvest, minScore: context.minScore, goOn: context.goOn });
  let decision = decide();
  if (decision.worthFindingEmail) {
    const found = await withAgentTelemetry('contact_strategy', { runId, leadId }, () => researchContacts(raw, enrichment));
    applyContactResearch(raw, enrichment, found);
    decision = decide();
    const checked = { valid: 'checked', invalid: 'dead', catch_all: 'likely', unknown: 'not checked' }[String(found.emailStatus)] || 'not checked';
    say('contact_strategy', 'info', found.email ? `Best address for "${raw.name}": ${found.email} (${checked}).` : `Found no email address for "${raw.name}".`,
      { records: found.records.map(({ provider, status, emailStatus }) => ({ provider, status, emailStatus })) });
  }

  const claims = buildLeadTruthClaims(leadId, raw, enrichment);
  enrichment.truthClaimIds = claims.map((claim) => claim.id);
  await db.appendTruthClaims(claims);
  await db.saveLeadSignals(leadId, runId, DEFAULT_MODE, harvest);
  await saveDecision(raw, { enrichment, harvest, decision }, say, save);
  await ensureActive();
  return { enrichment, harvest, decision };
}

async function saveDecision(raw: RawLeadData, { enrichment, harvest, decision }: { enrichment: EnrichmentOutput; harvest: SignalHarvestOutput; decision: LeadDecision }, say: Log['say'], save: Save) {
  await save('scored', {
    raw, enrichment, signalHarvest: harvest, moneyScore: harvest.moneyScore, painScore: harvest.painScore,
    decisionSummary: buildDecisionSummary(decision, raw, harvest), ...decisionFields(decision),
  });
  say('scoring', 'completed', `"${raw.name}": ${decision.score} of 100, ${decision.disposition}. Offer: ${decision.service?.short || 'not clear yet'}. ${decision.reason}`,
    { score: decision.score, service: decision.service?.id || null, breakdown: decision.breakdown, adjustments: decision.adjustments, nextStep: decision.nextStep });
}

export async function processLead(raw: RawLeadData, context: ProcessContext, existing?: LeadRecord): Promise<LeadResult> {
  const { runId } = context;
  const leadId = existing?.id || `lead_${Date.now()}_${randomUUID().slice(0, 5)}`;
  const { say, move } = leadLog(runId, leadId, raw.name);

  await context.ensureActive?.();
  // A closed shop or a public office costs nothing: it is known before the website is read.
  if (factsAreOld(raw)) await applyPlaceFacts(raw);
  const stop = reasonToStop(raw);
  if (stop && !existing) {
    // There is no lead for this message to belong to.
    emitTrace({ runId, leadName: raw.name, agent: 'finder', status: 'info', message: `Left out "${raw.name}". ${stop}` });
    return 'rejected';
  }

  let saved = Boolean(existing);
  try {
    if (!existing) {
      const now = new Date().toISOString();
      const created = await db.createLead({
        id: leadId, runId, mode: DEFAULT_MODE, placeId: raw.placeId, status: 'found', raw,
        isSynthetic: Boolean(raw.isSynthetic), createdAt: now, updatedAt: now,
      });
      if (!created) throw new Error('The lead could not be saved.');
      saved = true;
      say('finder', 'completed', `Saved "${raw.name}" as a lead.`, { dataFlow: { kind: 'raw_ingest', stage: 'sourcing' }, normalizedRawLeadData: raw });
    }
    await move('enriching', { raw, possibleDuplicateUnresolved: Boolean(raw.possibleDuplicateUnresolved) });
    if (stop) return await finishLead({ id: leadId, runId, raw }, null, context, stop);
    const known = context.keepFacts && existing?.enrichment && existing.signalHarvest
      ? { enrichment: existing.enrichment, harvest: existing.signalHarvest, decision: decideLead({ raw, enrichment: existing.enrichment, harvest: existing.signalHarvest, goOn: context.goOn }) }
      : null;
    if (known) {
      await move('enriched');
      await saveDecision(raw, known, say, move);
    }
    const { enrichment, harvest, decision } = known || await research(raw, context, leadId, say, move, existing);
    return await finishLead({ id: leadId, runId, raw, enrichment, harvest }, decision, context);
  } catch (error: any) {
    if (context.ensureActive && await db.isRunCancelled(runId)) throw error;
    logger.error({ err: error?.message, lead: raw.name, runId }, 'Could not process this lead');
    say('human_gate', 'failed', `Could not finish "${raw.name}": ${error?.message || error}`);
    if (saved) await move('failed', { errorMessage: error?.message || 'The work on this lead failed.' }).catch(() => undefined);
    return 'failed';
  }
}

/** The user has something ready to use for these leads. */
const READY: LeadStatus[] = ['awaiting_approval', 'approved', 'qualified_no_contact'];

/**
 * The user wants to go on with a lead that waits for an answer or was put
 * aside. That answers the question who the business is, and a low score does
 * not stop the lead again.
 */
export async function continueLead(lead: LeadRecord): Promise<LeadResult> {
  const raw = structuredClone(lead.raw);
  raw.answeredQuestions = [...new Set([...(raw.answeredQuestions || []), ...(raw.verificationReasons || [])])];
  raw.possibleDuplicateUnresolved = false;
  raw.verificationStatus = 'operator_verified';
  raw.verificationReasons = [];
  return processLead(raw, { runId: lead.runId, goOn: true }, lead);
}

/**
 * The user chose what to offer this business, or leaves it to the app again
 * (null). The facts stay as they are; the decision, the email and the words
 * for a call are made again for that service.
 */
export async function offerService(lead: LeadRecord, service: ServiceId | null): Promise<LeadResult> {
  const raw = { ...structuredClone(lead.raw), pickedService: service };
  return processLead(raw, { runId: lead.runId, goOn: Boolean(service) || READY.includes(lead.status), keepFacts: true }, lead);
}

/**
 * The email came back, so nobody at this business has read it. That address is
 * not used again, the contact does not count, and the lead gets an email to
 * another address or, without one, words for a call.
 */
export async function replaceDeadAddress(lead: LeadRecord, address: string): Promise<LeadResult> {
  const dead = address.toLowerCase();
  const raw = { ...structuredClone(lead.raw), bouncedEmails: [...new Set([...(lead.raw.bouncedEmails || []), dead])] };
  await db.failOutreachAttempts(lead.id, `email:${dead}`);
  const { say, move } = leadLog(lead.runId, lead.id, raw.name);
  say('contact_strategy', 'info', `The email to ${dead} came back. Looking for another way to reach "${raw.name}".`);
  const waiting = await move('nurture', { raw, sentAt: null });
  return processLead(raw, { runId: lead.runId, goOn: true }, waiting);
}

/**
 * Checks a stored lead again. A lead that was put aside goes through every
 * step. A lead that the user works on keeps its place and its texts, and only
 * its facts and its score are renewed. It starts again when its text is not
 * right any more, or when something new happened after the last contact.
 */
export async function recheckLead(raw: RawLeadData, context: ProcessContext, lead: LeadRecord): Promise<void> {
  const contacted = ['sent', 'contacted'].includes(lead.status);
  if (!contacted && !READY.includes(lead.status)) {
    await processLead(raw, context, lead);
    return;
  }
  const { say, move } = leadLog(lead.runId, lead.id, raw.name);
  const before = lead.enrichment && lead.signalHarvest ? decideLead({ raw: lead.raw, enrichment: lead.enrichment, harvest: lead.signalHarvest }) : null;
  if (factsAreOld(raw)) await applyPlaceFacts(raw);
  const { harvest, decision } = await research(raw, context, lead.id, say, (_step, fields) => db.updateLead(lead.id, fields), lead);
  if (decision.nextStep === 'stop' && !contacted) {
    await finishLead({ id: lead.id, runId: lead.runId, raw }, null, context, decision.reason);
    return;
  }
  const oldReason = before?.topProblem?.type;
  const notTrueAnyMore = Boolean(oldReason) && !harvest.signals.some((signal) => signal.type === oldReason);
  // A text that the user approved or changed is only replaced when it says something that is not true any more.
  const usersText = lead.status === 'approved' || Boolean(lead.draft?.editedAt);
  const betterNow = oldReason !== decision.topProblem?.type || (before?.nextStep === 'contact_by_hand' && decision.nextStep === 'write_email');
  const noText = lead.status === 'awaiting_approval' && !lead.draft;
  const startAgain = contacted
    ? !(await checkSuppression({ leadId: lead.id, phone: raw.phone, website: raw.website })).isSuppressed && await hasNewReason(lead.id, harvest)
    : noText || notTrueAnyMore || (!usersText && betterNow);
  if (!startAgain) return;
  say('scoring', 'info', contacted ? `Something new happened at "${raw.name}" since you contacted them.`
    : noText ? `"${raw.name}" had no message yet, so one is written now.`
    : notTrueAnyMore ? `The reason in the text for "${raw.name}" is not true any more, so the text is written again.`
      : `There is a better reason to contact "${raw.name}" now, so the text is written again.`);
  if (contacted) await move('nurture');
  await processLead(raw, context, await db.getLead(lead.id) || lead);
}

/** Something happened after the last contact: a new fact, or a visit to the demo. True when there was no contact. */
async function hasNewReason(leadId: string, harvest: SignalHarvestOutput): Promise<boolean> {
  const contacts = (await db.listOutreachAttemptsForLead(leadId))
    .filter((attempt) => attempt.status !== 'failed').map((attempt) => Date.parse(String(attempt.createdAt))).filter(Number.isFinite);
  if (!contacts.length) return true;
  const last = Math.max(...contacts);
  return harvest.signals.some((signal) => ['change', 'engagement'].includes(signal.kind) && Date.parse(signal.observedAt) > last);
}

export interface ResearchedLead {
  id: string;
  runId: string;
  raw: RawLeadData;
  enrichment?: EnrichmentOutput;
  harvest?: SignalHarvestOutput;
}

/**
 * From the decision to something that the user can act on: an email to approve,
 * words for a call, a question to answer, or a date to look again.
 */
export async function finishLead(lead: ResearchedLead, decision: LeadDecision | null, context: Pick<ProcessContext, 'ensureActive' | 'goOn'> = {}, stop?: string): Promise<LeadResult> {
  const { raw, enrichment, harvest } = lead;
  const { say, move } = leadLog(lead.runId, lead.id, raw.name);
  const reject = async (reason: string): Promise<LeadResult> => {
    await move('rejected', { raw, disposition: 'reject', priority: 'REJECT', rejectedAt: new Date().toISOString(), errorMessage: reason });
    say('human_gate', 'info', `Rejected "${raw.name}". ${reason}`);
    return 'rejected';
  };
  const later = async (reason: string, recheckAfter: string | null, plan?: ContactStrategyOutput): Promise<LeadResult> => {
    await move('nurture', { contactStrategy: plan, disposition: 'nurture', priority: 'P4', nurtureReason: reason, recheckAfter, nextReviewAt: recheckAfter });
    say('human_gate', 'info', `Keeps "${raw.name}" for later. ${reason}`, { recheckAfter });
    return 'later';
  };

  if (!decision || !enrichment || !harvest) return reject(stop || 'There are no facts about this business.');
  const suppression = await checkSuppression({ leadId: lead.id, phone: raw.phone, email: emailRoute(raw, enrichment), website: raw.website });
  const plan = planContact({ raw, decision, suppression });
  if (decision.nextStep === 'stop') return reject(decision.reason);
  if (suppression.doNotContact) return reject('This business asked not to be contacted.');
  if (decision.nextStep === 'wait') return later(decision.reason, decision.recheckAfter, plan);
  const inDays = (days: number) => new Date(Date.now() + days * DAY).toISOString();
  if (suppression.inCooldown) return later('You contacted this business in the last 30 days.', inDays(30), plan);
  if (!context.goOn && !await hasNewReason(lead.id, harvest)) return later('You contacted this business before, and nothing new happened since.', inDays(60), plan);
  if (decision.nextStep === 'check_identity' || suppression.isSuppressed) {
    const question = suppression.isSuppressed ? 'The do-not-contact list could not be read, so check this business by hand.' : decision.reason;
    await move('verification_required', {
      contactStrategy: plan, errorMessage: question, recheckAfter: decision.recheckAfter, nextReviewAt: decision.recheckAfter,
    });
    say('human_gate', 'info', `One open question about "${raw.name}". ${question}`);
    return 'question';
  }

  const step: NextStep = decision.nextStep;
  if (step === 'contact_by_hand') {
    const asset = manualMessage(raw, harvest.signals, plan);
    if (asset) asset.evidenceClaimIds = decision.topProblem?.truthClaimIds || [];
    await move('qualified_no_contact', { contactStrategy: plan, manualOutreachAsset: asset, outreachBundle: bundle(plan, { manualAsset: asset }) });
    say('drafting', 'completed', `"${raw.name}" is ready for you to contact by hand. ${plan.approach}`, { channel: plan.recommendedChannel, asset });
    return 'by_hand';
  }

  await move('drafting', { contactStrategy: plan });
  // Only a hot lead is worth a page of its own, and only when other people can open it.
  const hot = decision.disposition === 'hot';
  const site = publicBaseUrl();
  const proofUrl = hot && site && decision.topProblem ? await proofLink(lead.id, site, decision.service?.id === 'assistant') : null;
  const caseStudy = (await getSnippetForCategory(raw.category || '', raw.city || '').catch(() => null))?.metricSentence;
  const draft = await withAgentTelemetry('drafting', { runId: lead.runId, leadId: lead.id }, () => runDraftingAgent({
    raw, signals: harvest.signals, kind: hot ? 'sequence' : 'single', proofUrl, caseStudy,
  }));
  await context.ensureActive?.();
  const claims = await db.listTruthClaims(lead.id);
  draft.truthClaimIds = claims.map((claim) => claim.id);
  draft.evidenceClaimIds = evidenceIdsForText(Object.values(draft.sequence).map((touch) => touch?.message || '').join(' '), claims);
  await move('awaiting_approval', { draft, contactStrategy: plan, outreachBundle: bundle(plan, { draft }) });
  const count = Object.keys(draft.sequence).length;
  say('drafting', 'completed', `${count === 1 ? 'One short email' : `${count} emails`} for "${raw.name}" ${count === 1 ? 'waits' : 'wait'} for your approval. The app never sends by itself.`, { draft });
  return 'email_ready';
}

/** One page with what we found, and a chat to try when that is what we offer. The email also works without it. */
async function proofLink(leadId: string, site: string, withChat: boolean): Promise<string | null> {
  try {
    const demo = withChat ? await buildDemoAgent({ leadId }).catch(() => null) : null;
    const page = await renderProofAsset({ leadId, demoUrl: demo && `${site}/demo/${demo.slug}` });
    return `${site}/proof/${page.slug}`;
  } catch (error: any) {
    logger.warn({ leadId, err: error?.message }, 'No proof page for this lead; the email goes without a link');
    return null;
  }
}

function bundle(plan: ContactStrategyOutput, parts: { draft?: DraftingOutput; manualAsset?: ManualOutreachAsset }): LeadRecord['outreachBundle'] {
  return {
    recommendedChannel: plan.recommendedChannel, channelConfidence: plan.channelConfidence, targetRole: plan.targetRole, strategy: plan,
    ...parts, evidenceClaimIds: parts.draft?.evidenceClaimIds || parts.manualAsset?.evidenceClaimIds || [], createdAt: new Date().toISOString(),
  };
}
