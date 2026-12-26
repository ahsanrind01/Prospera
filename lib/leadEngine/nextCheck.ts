import type { LeadRecord, LeadStatus, SalesPriority } from '../../src/types';
import { isSample } from './leadStateMachine';
import { marketOf } from './permission';
import { publicBodyReason } from './publicBody';

const DAY = 86_400_000;
/** The facts of a lead are read again after this many days, the best leads most often. */
const CHECK_AFTER_DAYS: Partial<Record<SalesPriority, number>> = { P1: 7, P2: 14, P3: 30 };
const OTHERS_AFTER_DAYS = 60;
/** The user works with these leads, or can. */
const IN_USE: LeadStatus[] = ['awaiting_approval', 'approved', 'qualified_no_contact', 'sent', 'contacted'];
/** These wait for a date, when one is known. */
const WAITING: LeadStatus[] = ['nurture', 'verification_required'];
/** Nobody needs a new check: the business answered, or it was turned down. */
const CLOSED: LeadStatus[] = ['replied', 'interested', 'not_interested', 'meeting_booked', 'proposal_sent', 'won', 'lost', 'rejected'];

/** When the app looks at this lead again, or null for never. */
export function nextCheckAt(lead: LeadRecord): number | null {
  if (isSample(lead) || CLOSED.includes(lead.status)) return null;
  // A check costs money. The app searches in the US and the UK only, and a public body buys nothing.
  if (marketOf(lead.raw) === 'other' || publicBodyReason(lead.raw)) return null;
  const planned = WAITING.includes(lead.status) ? Date.parse(lead.recheckAfter || lead.nextReviewAt || '') : NaN;
  if (Number.isFinite(planned)) return planned;
  if (IN_USE.includes(lead.status) || WAITING.includes(lead.status)) {
    return Date.parse(lead.signalHarvest?.harvestedAt || lead.updatedAt) + ((lead.priority && CHECK_AFTER_DAYS[lead.priority]) || OTHERS_AFTER_DAYS) * DAY;
  }
  // The work on this lead failed, or a restart cut it off.
  return Date.parse(lead.updatedAt) + DAY;
}
