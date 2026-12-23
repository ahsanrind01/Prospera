import { isOwnedBusinessWebsite } from '../../enrichment/lib/websiteUrl';
import { searchWeb } from '../../webSearchFinder';
import { DIRECTORY_DOMAINS } from '../../webSearchFinder/classifier';
import type { SearchResultItem } from '../../webSearchFinder/types';
import { domainCarriesName, isMailboxProvider, isOnBusinessDomain, isPlausibleBusinessEmail, nameWords } from '../../../lib/leadEngine/emailSanity';
import type { RawLeadData, SearchProviderName } from '../../../src/types';

export interface WebPresence {
  /** A site that carries the business's own name. Still a candidate: its phone or address must match the listing. */
  website: string | null;
  emails: Array<{ value: string; url: string }>;
  provider: SearchProviderName | null;
  /** False when no search service answered, so "nothing found" proves nothing. */
  answered: boolean;
}

const lastDigits = (value: string | null | undefined) => (value || '').replace(/\D/g, '').slice(-9);

/** One web search about one business. Results that do not clearly name it are ignored. */
export async function findWebPresence(lead: RawLeadData): Promise<WebPresence> {
  const website = isOwnedBusinessWebsite(lead.website) ? lead.website! : null;
  const town = (lead.city || '').toLowerCase().trim();
  const phone = lastDigits(lead.phone);
  const words = nameWords(lead.name);

  const found = await searchWeb(`"${lead.name}" ${lead.city || lead.address || ''} contact email`.trim(), { purpose: 'lookup' });
  const presence: WebPresence = { website: null, emails: [], provider: found.provider, answered: found.answered };

  const mentionsPhone = (result: SearchResultItem) => phone.length === 9 && `${result.title} ${result.snippet}`.replace(/\D/g, '').includes(phone);
  const isAbout = (result: SearchResultItem) => {
    const text = `${result.title} ${result.snippet}`.toLowerCase().replace(/['\u2019]/g, '');
    const named = words.length > 0 && words.every((word) => new RegExp(`\\b${word}\\b`).test(text));
    return named && (mentionsPhone(result) || (Boolean(town) && text.includes(town)));
  };

  for (const result of found.results) {
    const about = isAbout(result);
    let host = '';
    try { host = new URL(result.url).hostname.toLowerCase().replace(/^www\./, ''); } catch { continue; }
    const listed = DIRECTORY_DOMAINS.some((directory) => host === directory || host.endsWith(`.${directory}`));
    if (!website && !presence.website && about && !listed && isOwnedBusinessWebsite(result.url) && domainCarriesName(host, lead.name)) {
      presence.website = new URL(result.url).origin;
    }

    const addresses = `${result.title} ${result.snippet}`.toLowerCase().match(/[a-z0-9._%+'-]+@[a-z0-9.-]+\.[a-z]{2,24}/g) || [];
    for (const value of addresses.filter(isPlausibleBusinessEmail)) {
      const [mailbox, domain] = value.split('@');
      const own = isOnBusinessDomain(value, website || presence.website)
        || (about && domainCarriesName(domain, lead.name))
        // A directory page lists many firms, so a free mailbox needs a second link to this one.
        || (about && isMailboxProvider(domain) && (mentionsPhone(result) || words.some((word) => word.length >= 4 && mailbox.includes(word))));
      if (own && !presence.emails.some((email) => email.value === value)) presence.emails.push({ value, url: result.url });
    }
  }
  return presence;
}
