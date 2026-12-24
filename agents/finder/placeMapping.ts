import { createHash } from 'node:crypto';
import { marketOf } from '../../lib/leadEngine/permission';
import { normalizeE164Phone } from '../../lib/leadEngine/phone';
import { countryOf, type SearchPlace } from '../../lib/leadEngine/place';
import type { LeadSourceObservation, RawLeadData } from '../../src/types';
import { canonicalizeWebsiteUrl, pageOwner, socialPlatformOf } from '../enrichment/lib/websiteUrl';

/** Turns one Google Maps row into a lead. The two providers name the same facts differently; the rules are the same for both. */

type Row = Record<string, unknown>;

export interface FoundBy {
  /** The words that were searched. */
  term: string;
  place: SearchPlace;
  /** What the user asked for. */
  category: string;
  observation: LeadSourceObservation;
}

interface Listing {
  name: string;
  placeId: string;
  address: string;
  city: string;
  country: string;
  phone: string;
  /** Whatever the business entered as its website. */
  website: string;
  bookingLink: string;
  category: string;
  categories: unknown;
  rating: unknown;
  reviews: unknown;
  lat: unknown;
  lon: unknown;
  hours: Array<{ day: string; hours: string }>;
  status: RawLeadData['businessStatus'];
  mapsUrl: string;
  photo: string;
  isAd: boolean;
}

const text = (value: unknown) => (typeof value === 'string' ? value.trim() : '');
const object = (value: unknown): Row => (value && typeof value === 'object' && !Array.isArray(value) ? (value as Row) : {});
const number = (value: unknown) => {
  const read = typeof value === 'string' && value.trim() ? Number(value) : value;
  return typeof read === 'number' && Number.isFinite(read) ? read : undefined;
};
/** Google puts a narrow space between the number and "AM". */
const hoursText = (value: unknown) => text(value).replace(/[\u202f\u2009\u00a0]/g, ' ');

/** Businesses that decide in a head office far away. Only an order: they come last, they are not left out. */
const CHAINS = new RegExp(`\\b(?:${[
  'mr\\.? rooter', 'roto-?rooter', 'benjamin franklin plumbing', 'one hour heating', 'mr\\.? electric', 'mr\\.? handyman', 'servpro', 'servicemaster', 'puroclean', 'paul davis restoration', 'stanley steemer', 'chem-?dry', 'molly maid', 'merry maids',
  'two men and a truck', 'college hunks', '1-?800-?got-?junk', 'terminix', 'orkin', 'rentokil', 'trugreen', 'jiffy lube', 'meineke', 'firestone complete auto', 'pep boys', 'safelite', 'maaco', 'caliber collision',
  'great clips', 'supercuts', 'sport clips', 'massage envy', 'european wax center', 'planet fitness', 'anytime fitness', 'orangetheory', 'aspen dental', 'banfield', 'h&r block', 'jackson hewitt', 'kindercare', 'goddard school', 'kumon', 'sylvan learning',
  'dyno-?rod', 'pimlico plumbers', 'british gas', 'homeserve', 'kwik fit', 'halfords', 'autoglass', 'specsavers', 'vision express', 'boots opticians', 'bupa dental', 'mydentist', 'vets4pets', 'medivet', 'toni ?& ?guy', 'rush hair', 'puregym', 'the gym group', 'david lloyd', 'purplebricks',
].join('|')})\\b`, 'i');

const countryNames = new Intl.DisplayNames(['en'], { type: 'region' });

/** The country that the provider names, else the one that the address ends with, else the one that was searched. */
function countryName(given: string, address: string, place: SearchPlace): string {
  const code = /^[a-z]{2}$/i.test(given) ? given.toUpperCase() : countryOf(given);
  if (code) return countryNames.of(code) || given;
  if (given) return given;
  const market = marketOf({ address });
  return market === 'other' ? address.split(',').pop()!.trim() : countryNames.of(market || place.country)!;
}

/** The city in "12 High St, Manchester M14 4AA" or "1 Oak St, Austin, TX 78701, United States". */
function cityFrom(address: string): string {
  const parts = address.split(',').map((part) => part.trim()).filter(Boolean);
  if (countryOf(parts[parts.length - 1])) parts.pop();
  const last = (parts.pop() || '').replace(/\s*\b[A-Z]{1,2}\d[A-Z\d]?\s*\d[A-Z]{2}$/i, '').replace(/^[A-Z]{2}(?:\s+\d{5}(?:-\d{4})?)?$/, '').trim();
  const city = last || parts.pop() || '';
  return /\d/.test(city) ? '' : city;
}

function toLead(listing: Listing, { term, place, category, observation }: FoundBy): RawLeadData | null {
  const { name, address } = listing;
  if (!name) return null;
  const city = listing.city || cityFrom(address) || place.city;
  const country = countryName(listing.country, address, place);
  const owner = pageOwner(listing.website);
  const platform = socialPlatformOf(listing.website);
  const placeId = listing.placeId || `found_${createHash('sha256').update(`${name}|${address}|${city}`.toLowerCase()).digest('hex').slice(0, 24)}`;
  const rating = number(listing.rating);
  const mapsUrl = listing.mapsUrl || (listing.placeId ? `https://www.google.com/maps/place/?q=place_id:${listing.placeId}` : '');

  return {
    placeId, name, address, city, country,
    phone: normalizeE164Phone(listing.phone, country) || listing.phone,
    website: canonicalizeWebsiteUrl(listing.website),
    linkPage: owner === 'link_page' ? listing.website : null,
    bookingLink: listing.bookingLink || (owner === 'booking' ? listing.website : null),
    socialLinks: platform ? [{ platform, url: listing.website, source: 'directory' }] : undefined,
    category: listing.category || undefined,
    types: Array.isArray(listing.categories) ? listing.categories.map(text).filter(Boolean) : undefined,
    requestedCategory: category,
    rating: rating && rating > 0 ? rating : undefined,
    userRatingsTotal: number(listing.reviews),
    lat: number(listing.lat),
    lon: number(listing.lon),
    openingHours: listing.hours.length ? listing.hours : undefined,
    businessStatus: listing.status,
    procurementModel: CHAINS.test(name) ? 'franchise' : undefined,
    googleAds: listing.isAd ? { detail: `Google Maps showed it as an advertisement for "${term} in ${place.label}"`, sourceUrl: mapsUrl || null, observedAt: observation.observedAt } : null,
    googleMapsUrl: mapsUrl || undefined,
    thumbnailUrl: listing.photo || undefined,
    // Google keeps the listing, with a name, a place and reviews. The research checks the rest.
    verificationStatus: 'directory_verified',
    discoverySource: 'google_maps',
    discoveryQuery: term,
    searchCityContext: place.label,
    sourceObservations: [{ ...observation, sourceUrl: mapsUrl || null, datasetItemId: placeId }],
  };
}

/** One row of the Apify actor. */
export function fromApify(row: Row, foundBy: FoundBy): RawLeadData | null {
  const location = object(row.location);
  const link = (value: unknown) => text(object(Array.isArray(value) ? value[0] : null).url);
  const hours = (Array.isArray(row.openingHours) ? row.openingHours : []).map(object).map((entry) => ({ day: text(entry.day), hours: hoursText(entry.hours) }));
  return toLead({
    name: text(row.title), placeId: text(row.placeId), address: text(row.address), city: text(row.city), country: text(row.countryCode),
    phone: text(row.phoneUnformatted) || text(row.phone), website: text(row.website),
    bookingLink: link(row.bookingLinks) || text(row.servicesLink) || text(row.reserveTableUrl),
    category: text(row.categoryName), categories: row.categories, rating: row.totalScore, reviews: row.reviewsCount, lat: location.lat, lon: location.lng,
    hours: hours.filter((entry) => entry.day && entry.hours),
    status: row.permanentlyClosed === true ? 'CLOSED_PERMANENTLY' : row.temporarilyClosed === true ? 'CLOSED_TEMPORARILY' : row.permanentlyClosed === false ? 'OPERATIONAL' : undefined,
    mapsUrl: text(row.url), photo: text(row.imageUrl), isAd: row.isAdvertisement === true,
  }, foundBy);
}

/** One of the `local_results` of SerpAPI. */
export function fromSerpApi(row: Row, foundBy: FoundBy): RawLeadData | null {
  const position = object(row.gps_coordinates);
  const state = `${text(row.open_state)} ${text(row.hours)}`;
  const hours = Object.entries(object(row.operating_hours)).map(([day, value]) => ({ day: day.charAt(0).toUpperCase() + day.slice(1), hours: hoursText(value) }));
  return toLead({
    name: text(row.title), placeId: text(row.place_id), address: text(row.address), city: '', country: text(row.country),
    phone: text(row.phone), website: text(row.website), bookingLink: text(row.reserve_a_table),
    category: text(row.type), categories: row.types, rating: row.rating, reviews: row.reviews, lat: position.latitude, lon: position.longitude,
    hours: hours.filter((entry) => entry.hours),
    // "Open · Closes 5 PM" says nothing about closed for good, so no status is claimed then.
    status: /permanently closed/i.test(state) ? 'CLOSED_PERMANENTLY' : /temporarily closed/i.test(state) ? 'CLOSED_TEMPORARILY' : undefined,
    mapsUrl: '', photo: text(row.thumbnail), isAd: false,
  }, foundBy);
}
