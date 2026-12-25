import type { RawLeadData } from '../../src/types';
import * as providerBudget from '../budget/providerBudgetTracker';
import { providerCircuitOpen, recordKeyOrPlanProblem, recordProviderFailure, recordProviderResponse } from '../budget/providerCircuitBreaker';
import { logger } from '../core/logger';
import { getPersistentCache, setPersistentCache } from '../core/persistentCache';

/** What Google itself says about one place (Places API, New). */
export interface PlaceVerification {
  available: boolean;
  placeId: string | null;
  /** OPERATIONAL | CLOSED_TEMPORARILY | CLOSED_PERMANENTLY | null */
  businessStatus: string | null;
  rating: number | null;
  userRatingCount: number | null;
  websiteUri: string | null;
  nationalPhoneNumber: string | null;
  openingHours?: RawLeadData['openingHours'];
  source: 'places_api';
  observedAt: string;
}

/** Shorter than the shortest time between two checks of a lead, so that each check sees new facts. */
const CACHE_TTL_MS = 6 * 24 * 60 * 60 * 1000;
/** These fields all belong to one price class, so asking for fewer of them saves nothing. */
const FIELD_MASK = 'businessStatus,rating,userRatingCount,websiteUri,nationalPhoneNumber,regularOpeningHours';

function unavailable(): PlaceVerification {
  return { available: false, placeId: null, businessStatus: null, rating: null, userRatingCount: null, websiteUri: null, nationalPhoneNumber: null, source: 'places_api', observedAt: new Date().toISOString() };
}

/** "Monday: 9:00 AM – 5:00 PM" */
function readHours(lines?: string[]): RawLeadData['openingHours'] {
  const hours = (lines || []).map((line) => /^([^:]+):\s*(.+)$/.exec(line)).filter((match): match is RegExpExecArray => Boolean(match))
    .map(([, day, text]) => ({ day: day.trim(), hours: text.trim() }));
  return hours.length ? hours : undefined;
}

export async function verifyPlaceStatus(placeId: string | null | undefined): Promise<PlaceVerification> {
  const id = (placeId || '').trim();
  if (!id) return unavailable();

  const cacheKey = `places:verify:${id}`;
  const cached = getPersistentCache<PlaceVerification>(cacheKey);
  if (cached) return cached;

  const apiKey = (process.env.GOOGLE_MAPS_API_KEY || process.env.GOOGLE_PLACES_API_KEY)?.trim();
  if (!apiKey) {
    logger.info({ placeId: id }, '[PlaceStatus] GOOGLE_MAPS_API_KEY not set; skipping verification');
    return unavailable();
  }

  if (providerCircuitOpen('places')) return unavailable();
  const reservation = providerBudget.tryReserve('places', 1);
  if (!reservation) {
    logger.warn('[PlaceStatus] Places monthly budget exhausted; skipping verification');
    return unavailable();
  }

  try {
    const response = await fetch(`https://places.googleapis.com/v1/places/${encodeURIComponent(id)}`, {
      method: 'GET',
      headers: { 'X-Goog-Api-Key': apiKey, 'X-Goog-FieldMask': FIELD_MASK },
      signal: AbortSignal.timeout(15_000),
    });
    if (!recordKeyOrPlanProblem('places', response.status)) recordProviderResponse('places', response.status);
    if (!response.ok) {
      logger.warn({ placeId: id, status: response.status }, '[PlaceStatus] Places API non-OK response');
      return unavailable();
    }
    const body = await response.json() as {
      businessStatus?: string; rating?: number; userRatingCount?: number;
      websiteUri?: string; nationalPhoneNumber?: string; regularOpeningHours?: { weekdayDescriptions?: string[] };
    };
    const result: PlaceVerification = {
      available: true,
      placeId: id,
      businessStatus: body.businessStatus ?? null,
      rating: typeof body.rating === 'number' ? body.rating : null,
      userRatingCount: typeof body.userRatingCount === 'number' ? body.userRatingCount : null,
      websiteUri: body.websiteUri ?? null,
      nationalPhoneNumber: body.nationalPhoneNumber ?? null,
      openingHours: readHours(body.regularOpeningHours?.weekdayDescriptions),
      source: 'places_api',
      observedAt: new Date().toISOString(),
    };
    setPersistentCache(cacheKey, result, CACHE_TTL_MS);
    return result;
  } catch (err) {
    recordProviderFailure('places');
    logger.warn({ placeId: id, err: (err as any)?.message || String(err) }, '[PlaceStatus] Places verification failed');
    return unavailable();
  } finally {
    providerBudget.settleReservation(reservation, 1);
  }
}

const STATUSES: readonly string[] = ['OPERATIONAL', 'CLOSED_TEMPORARILY', 'CLOSED_PERMANENTLY'];

/**
 * Writes Google's own facts onto the lead before anything else is read. Its
 * status and review figures replace the ones that discovery found, because they
 * are newer. A website, phone or opening hours are only filled in when missing.
 */
export async function applyPlaceFacts(raw: RawLeadData): Promise<PlaceVerification> {
  const place = await verifyPlaceStatus(raw.placeId);
  if (!place.available) return place;
  if (STATUSES.includes(place.businessStatus || '')) raw.businessStatus = place.businessStatus as RawLeadData['businessStatus'];
  if (place.rating !== null) raw.rating = place.rating;
  if (place.userRatingCount !== null) raw.userRatingsTotal = place.userRatingCount;
  raw.website ||= place.websiteUri;
  raw.phone ||= place.nationalPhoneNumber || '';
  if (!raw.openingHours?.length && place.openingHours) raw.openingHours = place.openingHours;
  return place;
}
