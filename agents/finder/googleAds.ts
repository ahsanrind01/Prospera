import { normalizeName } from '../../lib/leadEngine/dedupe';
import { normalizeE164Phone } from '../../lib/leadEngine/phone';
import type { SearchPlace } from '../../lib/leadEngine/place';
import { askSerpApi, canSearchForNewBusinesses, KEPT_FOR_LEADS_REASON, rowsOf, serpApiKey, textOf, type Row } from '../../lib/search/serpApi';
import type { GoogleAdvertiser, RawLeadData } from '../../src/types';
import { isOwnedBusinessWebsite, websiteHost } from '../enrichment/lib/websiteUrl';

/**
 * Who pays Google to be found, for one trade in one place. A business that pays
 * for calls loses money with each one that it misses, so it is worth more
 * research than others, and this is known before its reviews are bought.
 *
 *   1 search    the ads next to the normal results, some Local Services Ads among them
 *   1 more      everybody in the Local Services Ads of this trade there (US only)
 *
 * An ad that did not show proves nothing: ads rotate, and budgets run out
 * during the day. So nobody is ever marked as "does not advertise".
 */
export interface AdCheck {
  advertisers: GoogleAdvertiser[];
  /** Why the check did not happen or is not complete. */
  problem: string | null;
}

const COUNTRY = { US: { name: 'United States', gl: 'us' }, GB: { name: 'United Kingdom', gl: 'uk' } } as const;
const link = (value: unknown) => (/^https?:\/\//i.test(textOf(value)) ? textOf(value) : null);
const number = (value: unknown) => (value !== null && value !== '' && Number.isFinite(Number(value)) ? Number(value) : null);

/** The website behind an ad. The link can also be Google's own click counter. */
const adHost = (ad: Row) => [ad.link, ad.displayed_link].map((value) => websiteHost(textOf(value).split(/\s/)[0])).find((host) => host && !/(?:^|\.)google(?:adservices)?\./.test(host)) || '';

const searchAds = (answer: any): GoogleAdvertiser[] => rowsOf(answer?.ads)
  .map((ad) => ({
    kind: 'search' as const, name: textOf(ad.source) || textOf(ad.title), host: adHost(ad),
    phone: null, rating: null, reviews: null, sourceUrl: link(answer?.search_metadata?.google_url),
  }))
  .filter((ad) => ad.host);

/**
 * Google also lists businesses there that do not pay, so a row counts when it
 * carries Google's badge, or when the whole box is marked as sponsored.
 */
function localServicesAds(rows: unknown, place: SearchPlace, allPay: boolean, sourceUrl: string | null): GoogleAdvertiser[] {
  return rowsOf(rows).filter((ad) => textOf(ad.title) && (allPay || textOf(ad.badge))).map((ad) => ({
    kind: 'local_services' as const, name: textOf(ad.title), host: '', phone: normalizeE164Phone(textOf(ad.phone), place.country),
    rating: number(ad.rating), reviews: number(ad.reviews ?? ad.rating_count), sourceUrl: sourceUrl || link(ad.link),
  }));
}

/** The provider gives the address of the full list. Only the two values in it are used. */
function fullList(answer: any): { q: string; data_cid: string } | null {
  const address = textOf(answer?.local_ads?.serpapi_link);
  if (!URL.canParse(address)) return null;
  const { searchParams } = new URL(address);
  const [q, data_cid] = [searchParams.get('q') || '', searchParams.get('data_cid') || ''];
  return q && /^\d+$/.test(data_cid) ? { q, data_cid } : null;
}

export async function findAdvertisers(term: string, place: SearchPlace): Promise<AdCheck> {
  if (!serpApiKey()) return { advertisers: [], problem: 'SERPAPI_KEY is not set' };
  if (!canSearchForNewBusinesses()) return { advertisers: [], problem: KEPT_FOR_LEADS_REASON };
  const { name: country, gl } = COUNTRY[place.country];
  const search = { q: `${term} ${place.label}`, gl, hl: 'en' };
  let answer = await askSerpApi('google', { ...search, location: [place.city, place.state, country].filter(Boolean).join(', ') });
  // The provider does not know every small town. The words still say where, and a refused search costs nothing.
  if (answer.status === 'failed' && /location/i.test(answer.reason)) answer = await askSerpApi('google', search);
  if (answer.status !== 'completed') return { advertisers: [], problem: answer.reason };

  const page = answer.value;
  const advertisers = [
    ...localServicesAds(page?.local_ads?.ads, place, /^sponsored/i.test(textOf(page?.local_ads?.title)), link(page?.local_ads?.link)),
    ...searchAds(page),
  ];
  const list = place.country === 'US' ? fullList(page) : null;
  if (!list || !canSearchForNewBusinesses()) return { advertisers, problem: null };
  const all = await askSerpApi('google_local_services', { ...list, hl: 'en' });
  if (all.status !== 'completed') return { advertisers, problem: all.reason };
  const rows = rowsOf(all.value?.local_ads);
  // If the badge is on nobody, the provider does not read it any more. The page itself holds only advertisers.
  const everyone = localServicesAds(rows, place, !rows.some((row) => textOf(row.badge)), link(all.value?.search_information?.google_local_services_url));
  return { advertisers: [...everyone, ...advertisers], problem: null };
}

/** "Radiant Plumbing - Austin" is "Radiant Plumbing". */
const nameKey = (name: string) => normalizeName(name.replace(/\s+[-\u2013\u2014|:]\s.*$/, ''));

/** The same stars and the same number of reviews, which Google rounds in some places ("18K"). */
function sameReviews(raw: RawLeadData, ad: GoogleAdvertiser): boolean {
  const count = raw.userRatingsTotal || 0;
  return Boolean(ad.reviews) && count >= 20 && raw.rating === ad.rating && Math.abs(count - ad.reviews!) <= Math.max(1, count * 0.03);
}

/** Whose ad it is. The number there is often one of Google's own, so the name decides most of the time. */
function businessesOf(ad: GoogleAdvertiser, businesses: RawLeadData[]): RawLeadData[] {
  if (ad.host) return businesses.filter((raw) => isOwnedBusinessWebsite(raw.website) && websiteHost(raw.website) === ad.host);
  const samePhone = businesses.filter((raw) => ad.phone && normalizeE164Phone(raw.phone, raw.country || raw.city) === ad.phone);
  if (samePhone.length) return samePhone;
  const name = nameKey(ad.name);
  if (!name) return [];
  const sameName = businesses.filter((raw) => nameKey(raw.name) === name);
  if (sameName.length) return sameName;
  // "Radiant Plumbing" can be "Radiant Plumbing & Air Conditioning", if both have the same reviews.
  return businesses.filter((raw) => nameKey(raw.name).slice(0, 8) === name.slice(0, 8) && sameReviews(raw, ad));
}

const ownerOf = (raw: RawLeadData) => (isOwnedBusinessWebsite(raw.website) ? websiteHost(raw.website) : raw.placeId);

/**
 * Writes the ad on the businesses that it belongs to, and returns how many. An
 * ad that fits two owners belongs to neither: the email would tell one of them
 * something that is not true.
 */
export function markAdvertisers(businesses: RawLeadData[], advertisers: GoogleAdvertiser[], { term, place, observedAt }: { term: string; place: SearchPlace; observedAt: string }): number {
  const marked = new Set<RawLeadData>();
  // Local Services Ads last, so they win: Google charges for each lead there, for some missed calls too.
  for (const ad of [...advertisers].sort((a, b) => Number(a.kind === 'local_services') - Number(b.kind === 'local_services'))) {
    const fits = businessesOf(ad, businesses);
    if (!fits.length || new Set(fits.map(ownerOf)).size > 1) continue;
    for (const raw of fits) {
      raw.googleAds = {
        kind: ad.kind, sourceUrl: ad.sourceUrl, observedAt,
        detail: ad.kind === 'local_services' ? `Listed in Google's Local Services Ads for "${term}" in ${place.label}.` : `Google showed an ad for ${ad.host} next to the results for "${term} ${place.label}".`,
      };
      marked.add(raw);
    }
  }
  return marked.size;
}
