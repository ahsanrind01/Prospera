import type { LeadRecord } from '../../src/types';
export function operational(lead: LeadRecord) {
  return !lead.isSynthetic && !lead.raw.isSynthetic && !/^(?:lead_)?(?:test|calib(?:ration)?|demo)(?:_|-|$)/i.test(lead.id);
}
