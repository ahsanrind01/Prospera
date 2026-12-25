import { normalizeE164Phone } from '../../lib/leadEngine/phone';
import type { RawLeadData } from '../../src/types';
import { isOwnedBusinessWebsite, websiteHost } from '../enrichment/lib/websiteUrl';

/**
 * Two listings with one of these in common belong to one owner, so they are one
 * lead. An equal name proves nothing: there are many "A1 Plumbing". A shared
 * platform such as Facebook or Booksy proves nothing either.
 */
export function businessKeys(raw: Pick<RawLeadData, 'placeId' | 'phone' | 'website' | 'city' | 'country'>): string[] {
  const phone = normalizeE164Phone(raw.phone, raw.country || raw.city);
  return [
    ...(raw.placeId ? [`place:${raw.placeId}`] : []),
    ...(phone ? [`phone:${phone}`] : []),
    ...(isOwnedBusinessWebsite(raw.website) ? [`site:${websiteHost(raw.website)}`] : []),
  ];
}
