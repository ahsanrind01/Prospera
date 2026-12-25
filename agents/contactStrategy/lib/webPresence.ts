import { isOwnedBusinessWebsite, websiteHost } from '../../enrichment/lib/websiteUrl';
import { domainCarriesName, isMailboxProvider, isOnBusinessDomain, isPlausibleBusinessEmail, nameWords } from '../../../lib/leadEngine/emailSanity';
import { searchWeb, type WebResult } from '../../../lib/search/webSearch';
import type { RawLeadData, SearchProviderName } from '../../../src/types';

export interface WebPresence {
  /** A site that carries the business's own name. Still a candidate: its phone or address must match the listing. */
  website: string | null;
  emails: Array<{ value: string; url: string }>;
  /** Null when no search service answered, and then "nothing found" proves nothing. */
  provider: SearchProviderName | null;
}

const lastDigits = (value: string | null | undefined) => (value || '').replace(/\D/g, '').slice(-9);

/** One web search about one business. Results that do not clearly name it are ignored. */
export async function findWebPresence(lead: RawLeadData): Promise<WebPresence> {
  const website = isOwnedBusinessWebsite(lead.website) ? lead.website! : null;
  const town = (lead.city || '').toLowerCase().trim();
  const phone = lastDigits(lead.phone);
  const words = nameWords(lead.name);

  const found = await searchWeb(`"${lead.name}" ${lead.city || lead.address || ''} contact email`.trim());
  const presence: WebPresence = { website: null, emails: [], provider: found.provider };

  const mentionsPhone = (result: WebResult) => phone.length === 9 && `${result.title} ${result.snippet}`.replace(/\D/g, '').includes(phone);
  const isAbout = (result: WebResult) => {
    const text = `${result.title} ${result.snippet}`.toLowerCase().replace(/['\u2019]/g, '');
    const named = words.length > 0 && words.every((word) => new RegExp(`\\b${word}\\b`).test(text));
    return named && (mentionsPhone(result) || (Boolean(town) && text.includes(town)));
  };

  for (const result of found.results) {
    const about = isAbout(result);
    if (!website && !presence.website && about && isOwnedBusinessWebsite(result.url) && domainCarriesName(websiteHost(result.url), lead.name)) {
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
