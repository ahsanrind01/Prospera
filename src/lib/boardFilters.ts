import type { LeadRecord, LeadStatus, RunRecord } from '../types';
import { buildContactRoutes } from '../../lib/leadEngine/contactRoutes';
import { marketOf } from '../../lib/leadEngine/permission';
import { serviceOf, SERVICES, servicesOf } from '../../lib/leadEngine/services';
import { SIGNALS } from '../../lib/signals/signalList';
import { findTrade } from '../../lib/leadEngine/trades';
import { readable } from './labels';
import { newsOf } from './leadFacts';

/** What the board shows: the columns, the filters and the text search. No React, so it can be tested. */

export interface StageColumn {
  status: string;
  label: string;
  text: string;
  desc: string;
  statuses: LeadStatus[];
}

export const STAGE_COLUMNS: StageColumn[] = [
  {
    status: 'in_progress', label: '1. Finding and checking', text: 'text-[#5C7690]',
    desc: 'Prospera is still working on these',
    statuses: ['found', 'enriching', 'enriched', 'intelligence_gathered', 'scoring', 'scored', 'arbitrating', 'arbitrated', 'drafting', 'drafted'],
  },
  {
    status: 'awaiting_approval', label: '2. Needs you', text: 'text-[#A8763F]',
    desc: 'Approve an email, contact them by hand, or answer a question',
    statuses: ['awaiting_approval', 'qualified_no_contact', 'verification_required'],
  },
  {
    status: 'approved_sent', label: '3. Approved and sent', text: 'text-[#4B6B53]',
    desc: 'You approved these, or already contacted them',
    statuses: ['approved', 'sent', 'contacted'],
  },
  {
    status: 'in_pipeline', label: '4. In conversation', text: 'text-[#7A6683]',
    desc: 'They replied, booked a meeting or got a proposal',
    statuses: ['replied', 'interested', 'meeting_booked', 'proposal_sent'],
  },
  {
    status: 'follow_up', label: '5. Follow up later', text: 'text-[#8A6427]',
    desc: 'Nothing to do now. Prospera checks these again and tells you when something changes',
    statuses: ['nurture'],
  },
  {
    status: 'closed_outcomes', label: '6. Won or lost', text: 'text-[#4B6B53]',
    desc: 'Finished: won, lost or not interested',
    statuses: ['won', 'lost', 'not_interested'],
  },
  {
    status: 'not_fit', label: '7. Not a fit', text: 'text-[#A85F4F]',
    desc: 'Rejected by you or by the checks',
    statuses: ['rejected'],
  },
  {
    status: 'errors', label: '8. Needs retry', text: 'text-[#8A6427]',
    desc: 'Something went wrong while checking these',
    statuses: ['failed'],
  },
];

const column = (status: string) => STAGE_COLUMNS.find((item) => item.status === status)!.statuses;
export const NEEDS_YOU = 'needs_you';
export const APPROVED_OR_LATER = 'approved_or_later';

/** The values are also in the address bar and in the saved view, so the old ones stay as they are. */
export const STAGE_FILTERS: Array<{ value: string; label: string; statuses?: LeadStatus[] }> = [
  { value: 'all', label: 'All stages' },
  { value: NEEDS_YOU, label: 'Needs you', statuses: column('awaiting_approval') },
  { value: 'awaiting_approval', label: 'Message to approve', statuses: ['awaiting_approval'] },
  { value: 'qualified_no_contact', label: 'Contact by hand', statuses: ['qualified_no_contact'] },
  { value: 'verification_required', label: 'Waits for your answer', statuses: ['verification_required'] },
  { value: APPROVED_OR_LATER, label: 'Approved or later', statuses: ['approved', 'sent', 'contacted', 'replied', 'interested', 'meeting_booked', 'proposal_sent', 'won', 'lost', 'not_interested'] },
  { value: 'approved', label: 'Approved, not sent', statuses: ['approved'] },
  { value: 'sent', label: 'Sent or contacted', statuses: ['sent', 'contacted'] },
  { value: 'pipeline', label: 'In conversation', statuses: column('in_pipeline') },
  { value: 'won', label: 'Won', statuses: ['won'] },
  { value: 'lost', label: 'Lost or not interested', statuses: ['lost', 'not_interested'] },
  { value: 'nurture', label: 'Follow up later', statuses: ['nurture'] },
  { value: 'rejected', label: 'Not a fit', statuses: ['rejected'] },
  { value: 'in_progress', label: 'Still being checked', statuses: column('in_progress') },
  { value: 'failed', label: 'Needs retry', statuses: ['failed'] },
];

/** The options that hold several others. Without them every lead stands in exactly one. */
const WIDE_STAGES = ['all', NEEDS_YOU, APPROVED_OR_LATER];

/** How many leads stand where. The numbers add up to all leads, and stages without leads are left out. */
export function leadsByStage(leads: readonly LeadRecord[]): Array<{ stage: string; label: string; count: number }> {
  return STAGE_FILTERS.filter((option) => !WIDE_STAGES.includes(option.value))
    .map(({ value, label }) => ({ stage: value, label, count: leads.filter((lead) => inStage(lead.status, value)).length }))
    .filter((stage) => stage.count > 0);
}

/** A stage that nobody knows, for example from an old link, hides nothing. */
export function inStage(status: LeadStatus, stage: string): boolean {
  const statuses = STAGE_FILTERS.find((option) => option.value === stage)?.statuses;
  return !statuses || statuses.includes(status);
}

/** Also in the address bar and in the saved view. */
export const NO_SERVICE = 'none';
export const SERVICE_FILTERS: Array<{ value: string; label: string }> = [
  { value: 'all', label: 'All services' },
  ...SERVICES.map((service) => ({ value: service.id as string, label: service.short })),
  { value: NO_SERVICE, label: 'No service found yet' },
];
/** The problems that the app can find, and the signs that the business runs software of its own. */
export const CLUE_FILTERS: Array<{ value: string; label: string }> = [
  { value: 'all', label: 'Any' },
  ...Object.entries(SIGNALS).filter(([type, info]) => info.kind === 'pain' || type === 'own_software').map(([value, info]) => ({ value, label: info.label })),
];
export const tradeOf = (lead: LeadRecord): string | null => (findTrade(lead.raw.category) || findTrade(lead.raw.requestedCategory))?.name || null;

export const isLeadSuppressed = (lead: LeadRecord) =>
  Boolean(lead.contactStrategy?.suppressionState?.isSuppressed || (lead.raw as { suppressionState?: { isSuppressed?: boolean } })?.suppressionState?.isSuppressed);

export interface BoardFilters {
  runId: string;
  text: string;
  stage: string;
  interest: string;
  service: string;
  /** Also show leads for which the service is only the second choice. */
  alsoFits: boolean;
  clue: string;
  trade: string;
  country: string;
  website: string;
  contact: string;
  evidence: string;
  address: string;
  age: string;
  allowed: string;
  newsOnly: boolean;
}

export const DEFAULT_FILTERS: BoardFilters = {
  runId: 'all', text: '', stage: 'all', interest: 'all', service: 'all', alsoFits: false, clue: 'all', trade: 'all', country: 'all', website: 'all', contact: 'all', evidence: 'all', address: 'all', age: 'all', allowed: 'all', newsOnly: false,
};
/** These stand behind "More filters". */
export const ADVANCED_FILTERS: Array<keyof BoardFilters> = ['clue', 'trade', 'country', 'website', 'contact', 'evidence', 'address', 'age', 'allowed', 'newsOnly'];

/** Facts older than this are old. */
const OLD_FACTS_MS = 30 * 86_400_000;
const digits = (text: string) => text.replace(/\D/g, '');

function matchesText(lead: LeadRecord, text: string): boolean {
  const query = text.trim().toLowerCase();
  if (!query) return true;
  const { raw, enrichment } = lead;
  const words = [
    raw.name, raw.address, raw.category, raw.city, raw.phone, raw.website, raw.email, enrichment?.detectedEmail, raw.socialProfile?.handle, raw.socialDiscovery?.instagramHandle,
    raw.decisionMakerResearch?.name, readable(lead.decisionSummary?.door), ...(raw.socialLinks || []).map((link) => `${link.platform} ${link.url}`),
  ];
  // "512 555 0111" finds +1 (512) 555-0111.
  const isNumber = /^[\d\s()+.-]{5,}$/.test(query);
  return words.some((word) => word?.toLowerCase().includes(query)) || (isNumber && digits(raw.phone || '').includes(digits(query)));
}

function offers(lead: LeadRecord, { service, alsoFits }: BoardFilters): boolean {
  if (service === 'all') return true;
  const main = serviceOf(lead) || NO_SERVICE;
  return main === service || (alsoFits && servicesOf(lead).some((match) => match.id === service));
}

export function filterLeads(leads: LeadRecord[], filters: BoardFilters, now = Date.now()): LeadRecord[] {
  const is = (wanted: string, value: string | null | undefined) => wanted === 'all' || wanted === value;
  return leads.filter((lead) => {
    const addressChecked = () => buildContactRoutes(lead.raw, lead.enrichment, now).some((route) => route.type === 'email' && route.confidence === 'verified');
    const isOld = now - Date.parse(lead.signalHarvest?.harvestedAt || lead.updatedAt) > OLD_FACTS_MS;
    return is(filters.runId, lead.runId)
      && inStage(lead.status, filters.stage)
      && is(filters.interest, lead.disposition?.toLowerCase())
      && offers(lead, filters)
      && (filters.clue === 'all' || Boolean(lead.signalHarvest?.signals.some((signal) => signal.type === filters.clue)))
      && is(filters.trade, tradeOf(lead))
      && is(filters.country, marketOf(lead.raw))
      && is(filters.website, lead.enrichment?.websiteQuality)
      && is(filters.contact, lead.contactabilityGrade || 'C0')
      && is(filters.evidence, lead.scoring?.evidenceTier)
      && (filters.address === 'all' || filters.address === (addressChecked() ? 'checked' : 'unchecked'))
      && is(filters.age, isOld ? 'stale_only' : 'fresh_only')
      && is(filters.allowed, isLeadSuppressed(lead) ? 'suppressed' : 'clear')
      && (!filters.newsOnly || newsOf(lead, now) !== null)
      && matchesText(lead, filters.text);
  });
}

/**
 * What the board shows first: the search in the link, the search that runs now,
 * or all leads. The newest search is no good choice: it may be cancelled or
 * empty, and then nothing on the screen says how many leads wait for the user.
 */
export function searchToOpen(linked: string | null, runs: RunRecord[]): string {
  if (linked === 'all' || runs.some((run) => run.id === linked)) return linked!;
  return runs.find((run) => run.status === 'running')?.id || 'all';
}
