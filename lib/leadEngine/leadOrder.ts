import type { LeadDisposition, LeadRecord } from '../../src/types';

const GROUP: Record<LeadDisposition, number> = { hot: 0, warm: 1, nurture: 2, reject: 3 };

/** Best lead first: by group, then by score, then by the newest change. */
export function bestLeadsFirst<T extends LeadRecord>(leads: T[]): T[] {
  const group = (lead: T) => GROUP[lead.disposition || 'nurture'] ?? GROUP.nurture;
  const newestChange = (lead: T) => Math.max(0, ...(lead.signalHarvest?.signals || []).filter((signal) => signal.kind === 'change').map((signal) => signal.freshness || 0));
  return [...leads].sort((a, b) => group(a) - group(b) || (b.finalScore || 0) - (a.finalScore || 0) || newestChange(b) - newestChange(a));
}
