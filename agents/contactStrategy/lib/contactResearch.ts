import type { ContactDiscoveryEvidence, ContactResearchRecord, EnrichmentOutput, RawLeadData } from '../../../src/types';
import { meteredLookup, readAnswer } from '../../../lib/budget/meteredLookup';
import { isProviderConfigured, MeteredProvider } from '../../../lib/budget/providerBudgetTracker';
import { EMAIL_CHECK_DAYS } from '../../../lib/leadEngine/contactRoutes';
import { isOnBusinessDomain, isSideInbox, rankBusinessEmails } from '../../../lib/leadEngine/emailSanity';
import { marketOf } from '../../../lib/leadEngine/permission';
import { assessContactVerification } from '../../enrichment/lib/contactVerification';
import { isOwnedBusinessWebsite, websiteHost } from '../../enrichment/lib/websiteUrl';
import { contactResearchCacheKey, getCachedContactResearch, setCachedContactResearch } from './contactResearchCache';
import { canCheckMailboxes, checkEmail, domainAcceptsMail, EmailStatus, isDeadAddress } from './emailCheck';
import { findWebPresence } from './webPresence';

export interface ContactResearchResult {
  /** The best address found. It can be a dead one, so the lead shows why it cannot be emailed. */
  email: string | null;
  emailStatus: EmailStatus | null;
  /** Where the address came from. */
  evidence: ContactDiscoveryEvidence | null;
  records: ContactResearchRecord[];
}

/** Every check costs a free credit, so only a few addresses are tried per lead. */
const MAX_PUBLISHED = 3;
const MAX_GUESSES = 5;

const DECISION_MAKER = /owner|founder|ceo|president|principal|director|partner|manager/i;

/** Owner or manager first, then the shared inbox, then anyone else Hunter knows. */
export function pickHunterEmail(emails: any[], domain: string): { email: string; status: EmailStatus } | null {
  const rank = (item: any) => (item.type === 'personal' && DECISION_MAKER.test(item.position || '') && Number(item.confidence) >= 70 ? 200 : item.type === 'generic' ? 100 : 0) + Number(item.confidence || 0) / 10;
  const best = emails
    .filter((item) => typeof item?.value === 'string' && item.value.toLowerCase().endsWith(`@${domain}`))
    .sort((a, b) => rank(b) - rank(a))[0];
  if (!best) return null;
  const { status, date } = best.verification || {};
  const old = Date.now() - Date.parse(date || '') > EMAIL_CHECK_DAYS * 86_400_000;
  return { email: best.value.toLowerCase(), status: status === 'valid' && !old ? 'valid' : status === 'accept_all' ? 'catch_all' : 'unknown' };
}

/** The owner's own name first, then the inbox names most local firms use. */
function likelyInboxes(domain: string, ownerName: string | null | undefined, british: boolean): string[] {
  const names = (ownerName || '').toLowerCase().replace(/[^a-z\s]/g, '').split(/\s+/).filter(Boolean);
  const [first, last] = [names[0], names.length > 1 ? names[names.length - 1] : ''];
  const owner = first ? [first, ...(last ? [`${first}.${last}`, `${first[0]}${last}`] : [])] : [];
  const shared = british ? ['info', 'enquiries', 'office', 'hello'] : ['info', 'office', 'contact', 'hello'];
  return [...owner, ...shared].slice(0, MAX_GUESSES).map((mailbox) => `${mailbox}@${domain}`);
}

/** Addresses the business published itself, each with the place it was seen. */
function publishedAddresses(lead: RawLeadData, enrichment: EnrichmentOutput, observedAt: string): Map<string, ContactDiscoveryEvidence> {
  const seen = new Map<string, ContactDiscoveryEvidence>();
  const add = (value: string | null | undefined, source: ContactDiscoveryEvidence['source'], sourceUrl: string | null | undefined) => {
    const email = value?.toLowerCase().trim();
    if (email && !seen.has(email)) seen.set(email, { value: email, kind: 'email', source, sourceUrl: sourceUrl || '', observedAt, match: isOnBusinessDomain(email, lead.website) ? 'official_domain' : 'business_page' });
  };
  for (const item of enrichment.contactDiscovery?.emails || []) if (item.value) seen.set(item.value.toLowerCase().trim(), item);
  add(enrichment.detectedEmail, 'official_site', lead.website);
  add(lead.email, 'directory', lead.googleMapsUrl);
  for (const profile of [lead.socialProfile, ...(lead.socialProfiles || [])]) {
    if (profile?.identityStatus === 'matched') add(profile.bio?.match(/[\w.+-]+@[\w.-]+\.[a-z]{2,24}/i)?.[0], 'social_bio', profile.canonicalUrl || profile.profileUrl);
  }
  for (const dead of lead.bouncedEmails || []) seen.delete(dead);
  return seen;
}

/** An earlier check that still counts, as the answer to a new search. Without the ones that were proven wrong since. */
function earlierCheck(lead: RawLeadData): { daysAgo: number; result: ContactResearchResult } | null {
  const { address, at, record, evidence } = lead.contactVerification?.emailConfirmed || {};
  if (!address || !record || !evidence || lead.bouncedEmails?.includes(address)) return null;
  const daysAgo = (Date.now() - Date.parse(at!)) / 86_400_000;
  return daysAgo < EMAIL_CHECK_DAYS ? { daysAgo, result: { email: address, emailStatus: 'valid', evidence, records: [record] } } : null;
}

/**
 * Finds one address that a person at the business reads. The order is by how
 * sure the address is, and the search stops at the first one that is alive:
 * published by the business, one web search, Hunter, then a confirmed guess.
 */
export async function researchContacts(
  lead: RawLeadData,
  enrichment: EnrichmentOutput,
  acceptsMail: (domain: string) => Promise<boolean | null> = domainAcceptsMail,
): Promise<ContactResearchResult> {
  // Good leads are looked at every week. In the first half of its time a check is not bought again, and the second half
  // is long enough to renew it before it ends.
  const earlier = earlierCheck(lead);
  if (earlier && earlier.daysAgo < EMAIL_CHECK_DAYS / 2) return earlier.result;

  const observedAt = new Date().toISOString();
  const website = isOwnedBusinessWebsite(lead.website) ? lead.website! : null;
  const published = publishedAddresses(lead, enrichment, observedAt);
  const ranked = rankBusinessEmails([...published.keys()], { website, name: lead.name });
  const dead = lead.bouncedEmails || [];
  const known = (address: string) => published.has(address) || dead.includes(address);

  // A new key asks again; the same question within two days does not.
  const services: MeteredProvider[] = ['quickemailverification', 'zerobounce', 'hunter', 'tavily', 'firecrawl', 'serpapi'];
  const cacheKey = contactResearchCacheKey([lead.placeId, website || '-', ranked.join(','), services.filter(isProviderConfigured).join(','), ...dead]);
  const cached = getCachedContactResearch(cacheKey);
  if (cached) return cached;

  const records: ContactResearchRecord[] = [];
  let best: { evidence: ContactDiscoveryEvidence; status: EmailStatus } | null = null;
  const settled = () => best !== null && !isDeadAddress(best.status);
  /** Keeps the first address that is alive; until then, remembers the first dead one. */
  const consider = async (evidence: ContactDiscoveryEvidence, known: EmailStatus = 'unknown') => {
    const status = known === 'unknown' ? await checkEmail(evidence.value, records, acceptsMail) : known;
    if (!best || (isDeadAddress(best.status) && !isDeadAddress(status))) best = { evidence, status };
  };
  const evidenceFor = (value: string, source: ContactDiscoveryEvidence['source'], sourceUrl: string, site: string | null): ContactDiscoveryEvidence =>
    ({ value, kind: 'email', source, sourceUrl, observedAt, match: isOnBusinessDomain(value, site) ? 'official_domain' : 'unverified' });

  for (const address of ranked.filter((email) => !isSideInbox(email)).slice(0, MAX_PUBLISHED)) {
    if (settled()) break;
    await consider(published.get(address)!);
  }

  let site = website;
  if (!settled()) {
    const presence = await findWebPresence(lead);
    site ||= presence.website;
    if (presence.provider) {
      records.push({
        provider: presence.provider, status: 'completed', email: presence.emails[0]?.value || null, emailStatus: null, observedAt,
        evidence: [presence.emails.length ? `A page about this business shows this address: ${presence.emails[0].url}` : 'No page about this business shows an address.'],
      });
    }
    for (const found of presence.emails.filter((email) => !known(email.value)).slice(0, 2)) {
      if (settled()) break;
      await consider(evidenceFor(found.value, 'web_search', found.url, site));
    }
  }

  const domain = websiteHost(site) || null;
  if (!settled() && domain && isProviderConfigured('hunter')) {
    const { status, value, reason } = await meteredLookup('hunter', async () => {
      const query = new URLSearchParams({ domain, limit: '10', api_key: process.env.HUNTER_API_KEY!.trim() });
      const answer = await readAnswer('hunter', await fetch(`https://api.hunter.io/v2/domain-search?${query}`, { signal: AbortSignal.timeout(20_000) }));
      const emails = Array.isArray(answer?.data?.emails) ? answer.data.emails : [];
      return { value: { best: pickHunterEmail(emails.filter((item: any) => !dead.includes(String(item?.value).toLowerCase())), domain) }, units: emails.length ? 1 : 0 };
    });
    const hit = value?.best || null;
    records.push({
      provider: 'hunter', status, email: hit?.email || null, emailStatus: hit?.status || null, observedAt,
      evidence: [reason ? `Not asked: ${reason}.` : hit ? `Hunter lists this address for ${domain}.` : `Hunter knows no address for ${domain}.`],
    });
    if (hit && !known(hit.email)) await consider(evidenceFor(hit.email, 'hunter', `https://hunter.io/domain-search/${domain}`, site), hit.status);
  }

  if (!settled() && domain && canCheckMailboxes()) {
    for (const address of likelyInboxes(domain, enrichment.ownerName, marketOf(lead) === 'GB')) {
      if (known(address)) continue;
      const status = await checkEmail(address, records, acceptsMail);
      if (status === 'valid') await consider(evidenceFor(address, 'prospera_inference', site!, site), status);
      // "Accepts everything" and "could not tell" would be the same for the next name.
      if (status !== 'invalid') break;
    }
  }

  // jobs@ or billing@ is better than nothing, but only then.
  for (const address of ranked.filter(isSideInbox).slice(0, 1)) if (!settled()) await consider(published.get(address)!);

  // Nobody could answer today, for example because the free checks are used up. The earlier answer still counts.
  const { email: address = null } = earlier?.result || {};
  const answered = records.some((record) => record.email === address && record.emailStatus && record.emailStatus !== 'unknown');
  if (earlier && !answered) return { ...earlier.result, records: [...records, ...earlier.result.records] };

  const chosen = best as { evidence: ContactDiscoveryEvidence; status: EmailStatus } | null;
  const result: ContactResearchResult = { email: chosen?.evidence.value || null, emailStatus: chosen?.status || null, evidence: chosen?.evidence || null, records };
  // A failed or skipped call should be tried again next time, not remembered.
  if (records.every((record) => record.status === 'completed')) setCachedContactResearch(cacheKey, result);
  return result;
}

/** Writes the result to the lead. The only place that changes its address after the website was read. */
export function applyContactResearch(raw: RawLeadData, enrichment: EnrichmentOutput, found: ContactResearchResult): void {
  enrichment.contactResearch = [...(enrichment.contactResearch || []), ...found.records];
  if (found.email) {
    enrichment.detectedEmail = found.email;
    if (found.evidence) {
      const contacts = enrichment.contactDiscovery ||= { emails: [], phones: [], contactPages: [], contactForms: [], whatsappLinks: [], researchedAt: found.evidence.observedAt };
      contacts.emails = [found.evidence, ...contacts.emails.filter((item) => item.value.toLowerCase() !== found.email)];
    }
  }
  raw.contactVerification = assessContactVerification(raw, enrichment);
  if (found.emailStatus === 'valid') {
    raw.contactVerification.email = 'provider_verified';
    const address = found.email!.toLowerCase();
    const record = found.records.filter((item) => item.emailStatus === 'valid' && item.email?.toLowerCase() === address).at(-1);
    raw.contactVerification.emailConfirmed = { address, at: record?.observedAt || new Date().toISOString(), record, evidence: found.evidence };
    raw.contactVerification.hasActuallyVerifiedPath = true;
  } else if (isDeadAddress(found.emailStatus)) {
    raw.contactVerification.email = 'invalid';
  }
}
