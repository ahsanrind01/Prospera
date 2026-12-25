import type { ContactabilityRung, ContactRoute, EnrichmentOutput, RawLeadData } from '../../src/types';
import { emailBelongsToBusiness, isMailboxProvider, isSideInbox } from './emailSanity';

/** Mailboxes that several people read. Anything else is one person's address. */
const SHARED_INBOX = /^(?:info|contact|contactus|admin|office|hello|hi|enquir(?:y|ies)|inquir(?:y|ies)|support|help|team|sales|reception|front-?desk|appointments?|bookings?|reservations?|services?|customer-?(?:service|care)|care|mail|email|general|quotes?|estimates?|dispatch|schedul(?:e|ing)|orders?|shop|store|studio|clinic|practice|manager)(?:[._+-]|\d*$)/;

/** At a brokerage a personal address belongs to one agent, not to the owner. */
const AGENT_TRADES = /real estate|estate agent|realtor|insurance|mortgage/i;

function isPersonal(email: string, category: string | undefined): boolean {
  const [mailbox, domain] = email.toLowerCase().split('@');
  if (SHARED_INBOX.test(mailbox) || isSideInbox(email.toLowerCase())) return false;
  return !AGENT_TRADES.test(category || '') || isMailboxProvider(domain);
}

/** A mailbox that existed in spring can be gone in summer, so a check counts for this many days. */
export const EMAIL_CHECK_DAYS = 30;

/** The last time that a service confirmed the address of this lead, or null when nobody did. `fresh`: it still counts. */
export function emailCheck(raw: RawLeadData, enrichment?: EnrichmentOutput, now = Date.now()): { daysAgo: number; fresh: boolean } | null {
  if (raw.contactVerification?.email !== 'provider_verified') return null;
  const address = (enrichment?.detectedEmail || raw.email || '').toLowerCase();
  // Leads from before this rule have the date in the list of checks only.
  const record = enrichment?.contactResearch?.filter((item) => item.emailStatus === 'valid' && item.email?.toLowerCase() === address).at(-1);
  const confirmed = raw.contactVerification.emailConfirmed || (record && { address, at: record.observedAt });
  const daysAgo = confirmed?.address === address ? Math.floor((now - Date.parse(confirmed.at)) / 86_400_000) : NaN;
  return Number.isFinite(daysAgo) ? { daysAgo, fresh: daysAgo < EMAIL_CHECK_DAYS } : null;
}

/** Every known way to reach a business, from the facts already collected. An address that is dead or belongs to another company is not a way. */
export function buildContactRoutes(raw: RawLeadData, enrichment?: EnrichmentOutput, now = Date.now()): ContactRoute[] {
  const lastCheckedAt = enrichment?.websiteCrawl?.observedAt || raw.fieldProvenance?.phone?.observedAt || new Date().toISOString();
  const routes: ContactRoute[] = [];
  const add = (type: ContactRoute['type'], value: string | null | undefined, verified: boolean, source: string, person = false) => {
    if (!value || routes.some((route) => route.type === type && route.value.toLowerCase() === value.toLowerCase())) return;
    routes.push({ type, value, confidence: verified ? 'verified' : 'likely', source, lastCheckedAt, ...(person ? { person } : {}) });
  };
  const isChecked = (status?: string) => status === 'provider_verified' || status === 'operator_verified';
  const checks = raw.contactVerification;
  const contacts = enrichment?.contactDiscovery;

  const email = [enrichment?.detectedEmail, raw.email].find((value) => value && !raw.bouncedEmails?.includes(value.toLowerCase()));
  if (email && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) && checks?.email !== 'invalid' && emailBelongsToBusiness(email, raw)) {
    const source = contacts?.emails?.find((item) => item.value.toLowerCase() === email.toLowerCase())?.source || 'public_business_data';
    add('email', email, checks?.email === 'operator_verified' || Boolean(emailCheck(raw, enrichment, now)?.fresh), source, isPersonal(email, raw.category));
  }
  for (const form of contacts?.contactForms || []) add('contact_form', form, false, 'official_site');
  if (checks?.phoneValid !== false) add('phone', raw.phone || checks?.phoneNormalized, isChecked(checks?.phone), 'places_or_official_site');
  for (const profile of [raw.socialProfile, ...(raw.socialProfiles || [])]) {
    add('social', profile?.canonicalUrl || profile?.profileUrl || profile?.handle, profile?.identityStatus === 'operator_verified', 'public_social_profile');
  }
  for (const link of raw.socialLinks || []) add('social', link.url, false, 'official_site');
  add('whatsapp', contacts?.whatsappLinks?.[0] || raw.socialDiscovery?.extractedContactLinks?.find((link) => link.type === 'whatsapp')?.url, isChecked(checks?.whatsapp), 'official_site_or_social');
  return routes;
}

/** The address for the first email, or null. */
export function emailRoute(raw: RawLeadData, enrichment?: EnrichmentOutput): string | null {
  return buildContactRoutes(raw, enrichment).find((route) => route.type === 'email')?.value || null;
}

/** How well the business can be reached by email, which is how the first message goes out. C1 is best, C0 is nothing. */
export function contactGrade(routes: ContactRoute[] = []): ContactabilityRung {
  const emails = routes.filter((route) => route.type === 'email');
  if (emails.some((route) => route.person && route.confidence === 'verified')) return 'C1';
  if (emails.some((route) => route.person)) return 'C2';
  if (emails.length) return 'C3';
  if (routes.some((route) => ['contact_form', 'booking_form', 'quote_form'].includes(route.type))) return 'C4';
  return routes.some((route) => ['phone', 'social', 'whatsapp'].includes(route.type)) ? 'C5' : 'C0';
}
