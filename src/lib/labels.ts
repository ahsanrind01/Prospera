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

const STATUS_LABELS: Record<string, string> = {
  found: 'Found',
  enriching: 'Checking website',
  enriched: 'Website checked',
  intelligence_gathered: 'Business researched',
  scoring: 'Scoring',
  scored: 'Scored',
  arbitrating: 'Double-checking score',
  arbitrated: 'Score double-checked',
  drafting: 'Writing draft',
  drafted: 'Draft written',
  awaiting_approval: 'Waiting for your review',
  qualified_no_contact: 'Good fit, no email found',
  verification_required: 'Needs re-checking',
  approved: 'Approved',
  sent: 'Marked as sent',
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

const PRIORITY_LABELS: Record<string, string> = {
  P1: 'Highest priority',
  P2: 'Strong',
  P3: 'Moderate',
  P4: 'Low',
  REJECT: 'Not a fit',
};
export const priorityLabel = (priority?: string | null) => (priority ? PRIORITY_LABELS[priority] || priority : 'Not ranked');

/** C1 is the best contact route and C5 the weakest; C0 means none was found. */
const CONTACT_GRADES: Record<string, { label: string; detail: string }> = {
  C1: { label: 'Named person, verified', detail: 'A named person with a verified address (C1, best)' },
  C2: { label: 'Named person, likely', detail: 'A named person with a likely address (C2)' },
  C3: { label: 'Shared inbox or form', detail: 'A shared inbox such as info@, or a verified form (C3)' },
  C4: { label: 'Contact form only', detail: 'Only a contact or booking form was found (C4)' },
  C5: { label: 'Phone or social only', detail: 'Only a phone number or social profile was found (C5)' },
  C0: { label: 'No contact route', detail: 'No way to contact this business was found (C0)' },
};
export const contactGrade = (grade?: string | null) =>
  (grade && CONTACT_GRADES[grade]) || { label: grade || 'Not checked', detail: 'Contact route not checked yet' };

const DISPOSITION_LABELS: Record<string, string> = {
  hot: 'Hot',
  warm: 'Warm',
  nurture: 'Follow up later',
  reject: 'Not a fit',
};
export const dispositionLabel = (value?: string | null) =>
  value ? DISPOSITION_LABELS[value.toLowerCase()] || humanize(value) : 'Not decided';

/** Quick first look at a business (listing, reviews, contact routes), made before the full score. */
const FIRST_CHECK_LABELS: Record<string, string> = {
  high: 'Strong',
  medium: 'Fair',
  near_miss: 'Weak',
  unviable: 'Too weak',
};
export const firstCheckLabel = (band?: string | null) => (band ? FIRST_CHECK_LABELS[band] || humanize(band) : 'Not checked');

const WEBSITE_LABELS: Record<string, string> = {
  none: 'No website',
  poor: 'Weak website',
  decent: 'Decent website',
  good: 'Good website',
  excellent: 'Excellent website',
};
export const websiteLabel = (quality?: string | null) =>
  quality ? WEBSITE_LABELS[quality] || `Website: ${humanize(quality)}` : 'Website not checked';

const STEP_LABELS: Record<string, string> = {
  finder: 'Find businesses',
  enrichment: 'Check website',
  signal_harvest: 'Collect signals',
  buyer_intelligence: 'Research business',
  contact_strategy: 'Choose contact route',
  email_search: 'Find email',
  offer_strategy: 'Choose offer',
  scoring: 'Score',
  arbiter: 'Double-check score',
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

/**
 * Mirrors the server's rule for approving a draft: it must be an email draft
 * and the lead needs an address that has not been marked invalid. Returns the
 * reason to show, or null when the lead can be approved.
 */
export function approvalBlocker(lead: LeadRecord): string | null {
  if (lead.raw?.isSynthetic || lead.isSynthetic) return 'This is a sample lead, so it cannot be approved.';
  if (!lead.draft) return 'There is no draft to approve yet.';
  if (lead.draft.channel !== 'email') return `Only email drafts can be approved here. This one is for ${channelLabel(lead.draft.channel)}.`;
  const email = lead.enrichment?.detectedEmail || lead.raw?.email || '';
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return 'No email address was found, so the draft cannot be approved.';
  if (lead.raw?.contactVerification?.email === 'invalid') return 'The email address is not valid, so the draft cannot be approved.';
  return null;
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
