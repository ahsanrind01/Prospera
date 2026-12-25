import type { LeadRecord } from '../../src/types';
import { answered, answeredWell, wasContacted } from '../leadEngine/leadStateMachine';

/** What came of a group of leads. Every report counts with this, so two screens never show two truths. */
export interface Results {
  key: string;
  leads: number;
  contacted: number;
  /** Any answer from a person, also a no. */
  answered: number;
  /** An answer that was not a no. */
  good: number;
  meetings: number;
  won: number;
}

/** One row for each key, the most contacted first. A lead can count for several keys, for example for each of its signals. */
export function resultsBy(leads: readonly LeadRecord[], keysOf: (lead: LeadRecord) => readonly string[]): Results[] {
  const rows = new Map<string, Results>();
  for (const lead of leads) {
    for (const key of new Set(keysOf(lead))) {
      const row = rows.get(key) || { key, leads: 0, contacted: 0, answered: 0, good: 0, meetings: 0, won: 0 };
      row.leads++;
      if (wasContacted(lead)) row.contacted++;
      if (answered(lead)) row.answered++;
      if (answeredWell(lead)) row.good++;
      if (lead.salesOutcome?.meetingAt || ['meeting_booked', 'proposal_sent', 'won'].includes(lead.status)) row.meetings++;
      if (lead.status === 'won') row.won++;
      rows.set(key, row);
    }
  }
  return [...rows.values()].sort((a, b) => b.contacted - a.contacted || b.leads - a.leads);
}

/**
 * The range in which the real rate lies with 95% certainty (Wilson score).
 * One answer from ten emails is 10%, but the real rate can be 2% or 40%.
 */
export function rateRange(hits: number, of: number): { low: number; high: number } {
  if (of <= 0) return { low: 0, high: 1 };
  const z = 1.96;
  const rate = hits / of;
  const middle = rate + z * z / (2 * of);
  const spread = z * Math.sqrt((rate * (1 - rate) + z * z / (4 * of)) / of);
  const scale = 1 + z * z / of;
  return { low: Math.max(0, (middle - spread) / scale), high: Math.min(1, (middle + spread) / scale) };
}
