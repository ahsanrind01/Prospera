import { manualMessage } from '../../agents/contactStrategy/contactPlan';
import { getSnippetForCategory, runDraftingAgent } from '../../agents/drafting';
import { logger } from '../../lib/core/logger';
import { WEBSITE } from '../../lib/leadEngine/sender';
import type { LeadRecord } from '../../src/types';
import { db } from '../db/database';

/**
 * After an update of the app: texts that nobody used yet get the new words.
 * It looks nothing up again. What the user approved, changed or sent stays,
 * and a second run finds nothing to do, because every new text passes the test.
 */
export async function refreshOldTexts(leads?: LeadRecord[]): Promise<number> {
  let changed = 0;
  for (const lead of leads || await db.listLeads()) {
    try {
      const fields = lead.status === 'qualified_no_contact' ? newManualText(lead) : lead.status === 'awaiting_approval' ? await newEmail(lead) : null;
      if (!fields) continue;
      // The AI needs a few seconds, and the user may have approved or changed the text by now.
      const now = await db.getLead(lead.id);
      if (now?.status !== lead.status || now.draft?.editedAt || now.draft?.message !== lead.draft?.message) continue;
      await db.updateLead(lead.id, fields);
      changed++;
    } catch (error: any) {
      logger.warn({ leadId: lead.id, err: error?.message }, 'The old text of this lead stays');
    }
  }
  if (changed) logger.info({ changed }, 'Wrote old messages again with the new words');
  return changed;
}

function newManualText({ raw, signalHarvest, manualOutreachAsset: old }: LeadRecord): Partial<LeadRecord> | null {
  const text = old && signalHarvest && manualMessage(raw, signalHarvest.signals, { recommendedChannel: old.channel });
  if (!text || text.message === old.message) return null;
  return { manualOutreachAsset: { ...text, evidenceClaimIds: old.evidenceClaimIds } };
}

async function newEmail({ raw, signalHarvest, draft: old }: LeadRecord): Promise<Partial<LeadRecord> | null> {
  if (!old?.message || old.channel !== 'email' || old.editedAt || !signalHarvest || old.message.includes(WEBSITE)) return null;
  const caseStudy = (await getSnippetForCategory(raw.category || '', raw.city || '').catch(() => null))?.metricSentence;
  const draft = await runDraftingAgent({
    raw, signals: signalHarvest.signals, kind: old.sequence.touch2 ? 'sequence' : 'single', caseStudy,
    proofUrl: old.message.match(/https?:\/\/\S+\/proof\/\S+/)?.[0],
  });
  return { draft: { ...draft, truthClaimIds: old.truthClaimIds, evidenceClaimIds: old.evidenceClaimIds } };
}
