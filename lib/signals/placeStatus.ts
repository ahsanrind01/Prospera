import { getPersistentCache, setPersistentCache } from '../core/persistentCache';
import * as providerBudget from '../budget/providerBudgetTracker';
import { providerCircuitOpen, recordKeyOrPlanProblem, recordProviderFailure, recordProviderResponse } from '../budget/providerCircuitBreaker';
import { logger } from '../core/logger';
import { PlaceVerification } from './types';

/**
 * Stage 1 — external, quota'd. Google Places API (New).
 *
 * `GET https://places.googleapis.com/v1/places/{placeId}` with header
 * `X-Goog-Api-Key: GOOGLE_MAPS_API_KEY` and a field mask. This REPLACES the
 * deprecated Apify estimates (`RawLeadData.rating` / `userRatingsTotal`):
 * verified `rating` and `userRatingCount` are authoritative over Apify values.
 *
 * A `CLOSED_PERMANENTLY` / `CLOSED_TEMPORARILY` status hard-kills the lead at the
 * `operating_status` gate before any metered spend. Cached 30 days. Metered via
 * the `places` provider so the monthly free allowance is not overrun.
 */

const CACHE_TTL_MS = 30 * 24 * 60 * 60 * 1000; // 30 days
const FIELD_MASK = 'businessStatus,rating,userRatingCount,priceLevel,websiteUri,nationalPhoneNumber,regularOpeningHours';

function unavailable(): PlaceVerification {
  return { available: false, placeId: null, businessStatus: null, rating: null, userRatingCount: null, priceLevel: null, websiteUri: null, nationalPhoneNumber: null, source: 'places_api', observedAt: new Date().toISOString() };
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
      businessStatus?: string; rating?: number; userRatingCount?: number; priceLevel?: string;
      websiteUri?: string; nationalPhoneNumber?: string;
    };
    const result: PlaceVerification = {
      available: true,
      placeId: id,
      businessStatus: body.businessStatus ?? null,
      rating: typeof body.rating === 'number' ? body.rating : null,
      userRatingCount: typeof body.userRatingCount === 'number' ? body.userRatingCount : null,
      priceLevel: body.priceLevel ?? null,
      websiteUri: body.websiteUri ?? null,
      nationalPhoneNumber: body.nationalPhoneNumber ?? null,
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
