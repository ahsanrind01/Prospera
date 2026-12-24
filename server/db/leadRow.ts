import { getTableColumns } from 'drizzle-orm';
import type { LeadRecord, RawLeadData } from '../../src/types';
import { leads } from './schema';

const COLUMNS = new Set(Object.keys(getTableColumns(leads)));

/** The part of a lead that has a column. It reads the table definition, so nobody has to keep a second list. */
export function leadValues(lead: Partial<LeadRecord>): Record<string, unknown> {
  const values = Object.fromEntries(Object.entries(lead).filter(([key, value]) => COLUMNS.has(key) && value !== undefined));
  if (!values.placeId && lead.raw?.placeId) values.placeId = lead.raw.placeId;
  return values;
}

/** Facts that are stored in `raw` only, and that screens also read from the lead itself. */
export const factsFromRaw = (raw?: RawLeadData): Partial<LeadRecord> => ({
  categoryUnverified: Boolean(raw?.categoryUnverified),
  verificationStatus: raw?.verificationStatus,
  verificationReasons: raw?.verificationReasons,
  entityType: raw?.entityType,
  commercialEligibility: raw?.commercialEligibility,
  eligibilityConfidence: raw?.eligibilityConfidence,
  eligibilityReasons: raw?.eligibilityReasons,
  eligibilityEvidence: raw?.eligibilityEvidence,
});

/** A stored row as the lead that the rest of the app works with. */
export function leadFromRow(row: Record<string, any>): LeadRecord {
  const { raw } = row;
  const stored = Object.fromEntries(Object.entries(row).filter(([, value]) => value !== null)) as unknown as LeadRecord;
  return {
    ...stored,
    ...factsFromRaw(raw),
    placeId: row.placeId || raw?.placeId || undefined,
    visualAudit: row.visualAudit || raw?.visualAudit || undefined,
    priority: row.priority || row.scoring?.priority || undefined,
    // The plan for the first contact is stored inside the bundle that it belongs to.
    contactStrategy: row.outreachBundle?.strategy,
    deliveryStatus: row.deliveryStatus || 'not_sent',
  };
}
