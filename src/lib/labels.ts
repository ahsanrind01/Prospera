import { emailRoute } from '../../lib/leadEngine/contactRoutes';
import { MISSING_SENDER } from '../../lib/leadEngine/sender';
import { signalLabel } from '../../lib/signals/signalList';
import type { LeadRecord } from '../types';

/**
 * One place for the words the interface uses.
 *
 * The pipeline stores short internal codes (statuses, contact grades, signal
 * types). Showing those codes made people learn the system's vocabulary before
 * they could use it, and the same code was worded differently per screen.
 */

export function humanize(value: unknown): string {
  const known = signalLabel(String(value ?? ''));
  if (known) return known;
  const text = String(value ?? '').replace(/[_-]+/g, ' ').trim();
  return text ? text.charAt(0).toUpperCase() + text.slice(1) : '';
}

/** Older versions stored short codes such as "no_website_or_dead" inside a sentence. */
export function readable(text?: string | null): string {
  return (text || '').replace(/\b[a-z]+(?:_[a-z0-9]+)+\b/g, (code, at: number) => {
    const words = humanize(code);
    return at ? words.charAt(0).toLowerCase() + words.slice(1) : words;
  });
}

/** The strongest reason to write to this business, or null when there is none. */
export function problemOf(lead: Pick<LeadRecord, 'decisionSummary'>): string | null {
  const problem = readable(lead.decisionSummary?.door);
  return problem && problem !== 'No clear problem found' ? problem : null;
}

/** What the user has to answer before the app goes on, or null. */
export function openQuestionOf(lead: Pick<LeadRecord, 'status' | 'errorMessage' | 'verificationReasons'>): string | null {
  if (lead.status !== 'verification_required') return null;
  return readable(lead.errorMessage || lead.verificationReasons?.at(-1)) || 'Is this the right business? Compare its name, address and website.';
}

const STATUS_LABELS: Record<string, string> = {
  found: 'Found',
  enriching: 'Checking website',
  enriched: 'Website checked',
  scored: 'Scored',
  drafting: 'Writing draft',
  awaiting_approval: 'Message to approve',
  qualified_no_contact: 'Contact by hand',
  verification_required: 'Waits for your answer',
  approved: 'Approved',
  sent: 'Sent',
  contacted: 'Contacted',
  replied: 'Replied',
  interested: 'Interested',
  not_interested: 'Not interested',
  meeting_booked: 'Meeting booked',
  proposal_sent: 'Proposal sent',
  won: 'Won',
  lost: 'Lost',
  nurture: 'Follow up later',
  rejected: 'Not a fit',
  failed: 'Failed, needs retry',
};
export const statusLabel = (status?: string | null) => (status ? STATUS_LABELS[status] || humanize(status) : 'Unknown');

/** The priority is worked out from hot, warm and later, so it uses the same words. */
const PRIORITY_LABELS: Record<string, string> = {
  P1: 'Hot',
  P2: 'Warm, 60 points or more',
  P3: 'Warm, less than 60 points',
  P4: 'Follow up later',
  REJECT: 'Not a fit',
};
export const priorityLabel = (priority?: string | null) => (priority ? PRIORITY_LABELS[priority] || priority : 'Not ranked');

/** C1 is the best contact route and C5 the weakest; C0 means none was found. */
const CONTACT_GRADES: Record<string, { label: string; detail: string }> = {
  C1: { label: 'Personal address, checked', detail: 'The email address of one person, and it was checked (C1, best)' },
  C2: { label: 'Personal address', detail: 'The email address of one person, not checked yet (C2)' },
  C3: { label: 'Shared inbox', detail: 'An inbox that several people read, such as info@ (C3)' },
  C4: { label: 'Contact form only', detail: 'No email address, but a contact form (C4)' },
  C5: { label: 'Phone or social only', detail: 'No email address, only a phone number or a social page (C5)' },
  C0: { label: 'No contact found', detail: 'No way to contact this business was found (C0)' },
};
export const contactGrade = (grade?: string | null) =>
  (grade && CONTACT_GRADES[grade]) || { label: grade || 'Not checked', detail: 'Contact route not checked yet' };
export const CONTACT_GRADE_OPTIONS = Object.entries(CONTACT_GRADES).map(([grade, { label }]) => ({ grade, label }));

const DISPOSITION_LABELS: Record<string, string> = {
  hot: 'Hot',
  warm: 'Warm',
  nurture: 'Follow up later',
  reject: 'Not a fit',
};
export const dispositionLabel = (value?: string | null) =>
  value ? DISPOSITION_LABELS[value.toLowerCase()] || humanize(value) : 'Not decided';

const WEBSITE_LABELS: Record<string, string> = {
  none: 'No working website',
  poor: 'Weak website',
  decent: 'Decent website',
  good: 'Good website',
  excellent: 'Excellent website',
  unknown: 'Website not read',
};
export const websiteLabel = (quality?: string | null) =>
  quality ? WEBSITE_LABELS[quality] || `Website: ${humanize(quality)}` : 'Website not checked';

const STEP_LABELS: Record<string, string> = {
  finder: 'Find businesses',
  enrichment: 'Check website',
  signal_harvest: 'Collect signals',
  contact_strategy: 'Find address',
  scoring: 'Score',
  drafting: 'Write draft',
  human_gate: 'Your decisions',
};
export const stepLabel = (agent?: string | null) => (agent ? STEP_LABELS[agent] || humanize(agent) : 'System');

const CHANNEL_LABELS: Record<string, string> = {
  email: 'Email',
  whatsapp: 'WhatsApp',
  contact_form: 'Contact form',
  booking_form: 'Booking form',
  phone: 'Phone',
  instagram: 'Instagram',
  facebook: 'Facebook',
  linkedin: 'LinkedIn',
};
export const channelLabel = (channel?: string | null) =>
  channel ? CHANNEL_LABELS[channel.toLowerCase()] || humanize(channel) : 'None';

/** Why the server would refuse to approve this text, or null when it can be approved. */
export function approvalBlocker(lead: LeadRecord): string | null {
  if (lead.raw?.isSynthetic || lead.isSynthetic) return 'This is a sample lead, so it cannot be approved.';
  if (!lead.draft) return 'There is no draft to approve yet.';
  if (lead.draft.channel !== 'email') return `Only email drafts can be approved here. This one is for ${channelLabel(lead.draft.channel)}.`;
  if (!emailRoute(lead.raw, lead.enrichment)) return 'There is no email address that works, so the draft cannot be approved.';
  if (Object.values(lead.draft.sequence || {}).some((touch) => touch?.message.includes(MISSING_SENDER))) {
    return `The text still says "${MISSING_SENDER}". Write your name there first.`;
  }
  return null;
}

export type Tone = 'good' | 'info' | 'warn' | 'bad';

/** Where the email address comes from. An address that the business publishes itself gets the most answers. */
export function emailSource(lead: LeadRecord): { label: string; note: string; tone: Tone } | null {
  const address = (lead.enrichment?.detectedEmail || lead.raw?.email)?.toLowerCase();
  if (!address) return null;
  if (lead.raw.contactVerification?.email === 'invalid') return { label: 'Dead address', note: 'The mail server says that this address does not exist.', tone: 'bad' };
  // Older leads use other names for the same places.
  const source: string | undefined = lead.enrichment?.contactDiscovery?.emails?.find((email) => email.value.toLowerCase() === address)?.source;
  switch (source) {
    case 'official_site': case 'json_ld': case 'link_hub': case 'prospera_deep_crawl':
      return { label: 'From their website', note: 'The business publishes this address itself.', tone: 'good' };
    case 'directory':
      return { label: 'From their Google listing', note: 'The business publishes this address itself.', tone: 'good' };
    case 'social_bio': case 'prospera_social_bio':
      return { label: 'From their social page', note: 'It stands on their public social page.', tone: 'info' };
    case 'web_search': case 'search':
      return { label: 'Found online', note: 'It stands on another page about this business.', tone: 'info' };
    case 'hunter':
      return { label: 'From Hunter', note: 'Hunter lists this address for their website.', tone: 'info' };
    case 'prospera_inference':
      return { label: 'Guessed and checked', note: 'A usual inbox name that the email checker confirmed. The business does not publish it.', tone: 'warn' };
    default:
      return lead.raw.discoverySources?.includes('apify_contact_email')
        ? { label: 'From their Google listing', note: 'The business publishes this address itself.', tone: 'good' }
        : { label: 'Source not saved', note: 'We did not save where this address came from.', tone: 'info' };
  }
}

/** Shows any stored value as readable text instead of raw JSON. */
export function formatValue(value: unknown): string {
  if (value === null || value === undefined || value === '') return 'None';
  if (typeof value === 'boolean') return value ? 'Yes' : 'No';
  if (typeof value === 'string') return /^[a-z0-9]+(_[a-z0-9]+)+$/.test(value) ? humanize(value) : value;
  if (typeof value === 'number') return String(value);
  if (Array.isArray(value)) return value.map(formatValue).join(', ') || 'None';
  return Object.entries(value as Record<string, unknown>)
    .map(([key, entry]) => `${humanize(key.replace(/([A-Z])/g, ' $1').toLowerCase())}: ${formatValue(entry)}`)
    .join(' · ');
}

export const leadCount = (count: number) => `${count} ${count === 1 ? 'lead' : 'leads'}`;

/** A star rating with one digit after the point, as Google shows it. */
export const starRating = (rating: number) => `${rating.toFixed(1)}★`;
