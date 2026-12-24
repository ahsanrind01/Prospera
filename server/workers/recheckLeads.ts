import { randomUUID } from 'node:crypto';
import { logger } from '../../lib/core/logger';
import { nextCheckAt } from '../../lib/leadEngine/nextCheck';
import { addGoogleReviews } from '../../lib/reviews/googleReviews';
import { recheckLead, withBusiness } from '../../orchestrator/leadProcessor';
import { activeExecutingRunIds } from '../../orchestrator/telemetryEvents';
import type { LeadRecord, SalesPriority } from '../../src/types';
import { db } from '../db/database';

/**
 * Looks at saved leads again. A new complaint, a website that broke or a lower
 * rating is a reason to write now, and a lead that was not good enough in spring
 * can be good in autumn.
 */
export interface RecheckResult {
  checked: number;
  /** Leads that are also due and wait for the next check. */
  stillDue: number;
  newReviews: number;
  changes: number;
  errors: string[];
  leads: Array<{ leadId: string; name: string }>;
}

const RANK: Partial<Record<SalesPriority, number>> = { P1: 0, P2: 1, P3: 2 };
const rank = (lead: LeadRecord) => (lead.priority && RANK[lead.priority]) ?? 3;

/** Checks the leads that are due, the best ones first. */
export async function recheckDueLeads(limit: number, now = Date.now()): Promise<RecheckResult> {
  const due = (await db.listLeads())
    .map((lead) => ({ lead, at: nextCheckAt(lead) }))
    .filter((item): item is { lead: LeadRecord; at: number } => item.at !== null && item.at <= now && !activeExecutingRunIds.has(item.lead.runId))
    .sort((a, b) => rank(a.lead) - rank(b.lead) || a.at - b.at)
    .map(({ lead }) => lead);
  const batch = due.slice(0, limit);
  return { ...await recheckLeads(batch), stillDue: due.length - batch.length };
}

export async function recheckLeads(leads: LeadRecord[]): Promise<RecheckResult> {
  await db.expireTemporalTriggers();
  const result: RecheckResult = { checked: 0, stillDue: 0, newReviews: 0, changes: 0, errors: [], leads: [] };
  if (!leads.length) return result;
  // A copy, because the stored facts are what the new ones are compared with.
  const batch = leads.map((lead) => ({ lead, raw: structuredClone(lead.raw) }));

  // One purchase for all of them, and only of reviews that are newer than the last check.
  const lastChecks = leads.map((lead) => Date.parse(lead.signalHarvest?.harvestedAt || lead.createdAt));
  await addGoogleReviews(batch.map(({ raw }) => raw), 'newest', { since: new Date(Math.min(...lastChecks)).toISOString().slice(0, 10) })
    .then(async ({ added, costUsd }) => {
      result.newReviews = added;
      if (costUsd > 0) await db.recordCost({ id: randomUUID(), stage: 'enrichment', provider: 'apify', amountUsd: costUsd, units: added, metadata: { what: 'New Google reviews of saved leads' }, createdAt: new Date().toISOString() });
    })
    .catch((error: any) => { result.errors.push(`New reviews could not be read: ${error?.message || error}`); });

  for (const { lead, raw } of batch) {
    try {
      const minScore = (await db.getRun(lead.runId))?.minQualifyingScore ?? undefined;
      const startedAt = new Date().toISOString();
      const done = await withBusiness(raw, async () => {
        // The user changed it since this check began. It stays due, so the next check takes it.
        if ((await db.getLead(lead.id))?.updatedAt !== lead.updatedAt) return null;
        await recheckLead(raw, { runId: lead.runId, minScore }, lead);
        return true;
      });
      if (!done) continue;
      result.checked++;
      result.leads.push({ leadId: lead.id, name: raw.name });
      result.changes += (await db.listTemporalTriggers(lead.id)).filter((change) => change.detectedAt >= startedAt).length;
    } catch (error: any) {
      logger.warn({ leadId: lead.id, err: error?.message }, 'Could not check this lead again');
      result.errors.push(`${raw.name}: ${error?.message || error}`);
    }
  }
  return result;
}

export interface RecheckState {
  running: boolean;
  startedAt: string | null;
  completedAt: string | null;
  result: RecheckResult | null;
  error: string | null;
}

let state: RecheckState = { running: false, startedAt: null, completedAt: null, result: null, error: null };

export const recheckState = (): RecheckState => state;

/** Starts one check in the background. Returns false while another one runs. */
export function startRecheck(limit: number): boolean {
  if (state.running) return false;
  state = { running: true, startedAt: new Date().toISOString(), completedAt: null, result: null, error: null };
  void recheckDueLeads(limit).then(
    (result) => {
      state = { ...state, running: false, completedAt: new Date().toISOString(), result };
      logger.info({ ...result, leads: result.leads.length }, 'Checked saved leads again');
    },
    (error: any) => {
      state = { ...state, running: false, completedAt: new Date().toISOString(), error: error?.message || String(error) };
      logger.error({ err: error?.message }, 'The check of saved leads failed');
    },
  );
  return true;
}
