import type { RawLeadData } from '../../../src/types';
import { domainCarriesName, nameWords } from '../../../lib/leadEngine/emailSanity';
import { normalizeE164Phone } from '../../../lib/leadEngine/phone';
import type { ScrapedSignals } from '../types';

/** House numbers with the first word of the street: "Unit 2, 14 N. Mill Lane" gives "14 mill". */
export function readStreets(text: string): string[] {
  const plain = text.toLowerCase().replace(/\b(?:unit|suite|ste|apt|apartment|floor|fl|room|office)\.?\s*#?[a-z0-9-]+,?/g, ' ');
  const pairs = plain.matchAll(/\b(\d{1,6})[a-z]?(?:\s*[-–]\s*\d+[a-z]?)?,?\s+(?:(?:north|south|east|west|[nsew]{1,2})\.?\s+)?([a-z][a-z'’]{2,}|\d{1,3}(?:st|nd|rd|th))/g);
  return [...new Set([...pairs].map((pair) => `${pair[1]} ${pair[2].replace(/['’]/g, '')}`))].slice(0, 300);
}

export interface SiteAgreement {
  /** The phone number of the listing is on the site. */
  phone: boolean;
  /** The house number and the street of the listing are on the site. */
  street: boolean;
  /** The site carries the name of the business. */
  name: boolean;
}

/** Which facts of the listing the website repeats. The same phone or the same street proves that both are one business; the same town does not. */
export function siteAgreement(lead: Pick<RawLeadData, 'name' | 'phone' | 'address' | 'city' | 'country' | 'website'>, site: ScrapedSignals): SiteAgreement {
  const place = `${lead.city || ''}, ${lead.country || ''}`;
  const listed = normalizeE164Phone(lead.phone, place);
  const heading = [site.seoData.title, site.seoData.h1, site.jsonLdData?.name].join(' ').toLowerCase().replace(/['’]/g, '');
  const words = nameWords(lead.name);
  let host = '';
  try { host = new URL(lead.website || '').hostname; } catch { /* no address to compare */ }
  return {
    phone: Boolean(listed) && (site.contactDiscovery?.phones || []).some((phone) => normalizeE164Phone(phone.value, place) === listed),
    street: readStreets(lead.address || '').some((street) => site.streets?.includes(street)),
    name: words.length > 0 && (words.every((word) => new RegExp(`\\b${word}\\b`).test(heading)) || domainCarriesName(host, lead.name)),
  };
}
