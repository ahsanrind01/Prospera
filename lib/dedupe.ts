import { RawLeadData } from '../src/types';

/**
 * Normalizes business names for consistent deduplication across all discovery modules.
 * Strips punctuation, whitespace, and common legal suffixes (LLC, Inc, Corp, Ltd, Co).
 */
export function normalizeName(name: string = ''): string {
  return name
    .toLowerCase()
    .replace(/[,.]/g, ' ')
    .replace(/\b(llc|inc|corp|corporation|ltd|limited|co|company|pllc|pc)\b/gi, ' ')
    .replace(/[^a-z0-9]/g, '')
    .trim();
}

/**
 * Computes great-circle distance between two GPS coordinates in meters using the Haversine formula.
 */
export function calculateHaversineDistance(
  lat1: number,
  lon1: number,
  lat2: number,
  lon2: number
): number {
  const R = 6371e3; // Earth's radius in meters
  const phi1 = (lat1 * Math.PI) / 180;
  const phi2 = (lat2 * Math.PI) / 180;
  const deltaPhi = ((lat2 - lat1) * Math.PI) / 180;
  const deltaLambda = ((lon2 - lon1) * Math.PI) / 180;

  const a =
    Math.sin(deltaPhi / 2) * Math.sin(deltaPhi / 2) +
    Math.cos(phi1) * Math.cos(phi2) * Math.sin(deltaLambda / 2) * Math.sin(deltaLambda / 2);
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));

  return R * c;
}

/**
 * Checks if a placeId is synthetic (generated at runtime with timestamps)
 */
export function isSyntheticPlaceId(placeId?: string | null): boolean {
  if (!placeId) return true;
  return (
    placeId.startsWith('social_disc_') ||
    placeId.startsWith('web_search_') ||
    placeId.startsWith('synth_') ||
    placeId.startsWith('custom_')
  );
}

/**
 * Determines whether two raw lead records refer to the same physical business entity.
 * Checks normalized name alignment combined with coordinate proximity, stable place ID match,
 * or strict city match when GPS is unavailable.
 */
export function isDuplicateLead(a: RawLeadData, b: RawLeadData): boolean {
  if (!a.name || !b.name) return false;

  const normalizePhone = (value: string = '') => value.replace(/\D/g, '');
  const normalizeHost = (value: string | null) => {
    if (!value) return '';
    try {
      return new URL(value).hostname.replace(/^www\./i, '').toLowerCase();
    } catch {
      return '';
    }
  };

  if (a.placeId && b.placeId && !isSyntheticPlaceId(a.placeId) && a.placeId === b.placeId) return true;

  const normA = normalizeName(a.name);
  const normB = normalizeName(b.name);

  if (!normA || !normB || normA !== normB) {
    // Contact identity can bridge branding/name variants, but only when it is
    // not contradicted by a different physical GPS location.
    const hasGpsA = typeof a.lat === 'number' && typeof a.lon === 'number';
    const hasGpsB = typeof b.lat === 'number' && typeof b.lon === 'number';
    if (hasGpsA && hasGpsB && calculateHaversineDistance(a.lat!, a.lon!, b.lat!, b.lon!) >= 150) return false;
    const phoneA = normalizePhone(a.phone);
    const phoneB = normalizePhone(b.phone);
    if (phoneA.length >= 7 && phoneA === phoneB) return true;
    const hostA = normalizeHost(a.website);
    const hostB = normalizeHost(b.website);
    return Boolean(hostA && hostA === hostB);
  }

  // 1. Stable, non-synthetic placeId match
  if (
    a.placeId &&
    b.placeId &&
    !isSyntheticPlaceId(a.placeId) &&
    !isSyntheticPlaceId(b.placeId) &&
    a.placeId === b.placeId
  ) {
    return true;
  }

  // 2. Lat/Lon proximity within 150 meters
  const hasGpsA = typeof a.lat === 'number' && typeof a.lon === 'number';
  const hasGpsB = typeof b.lat === 'number' && typeof b.lon === 'number';

  if (hasGpsA && hasGpsB) {
    const distanceMeters = calculateHaversineDistance(a.lat!, a.lon!, b.lat!, b.lon!);
    return distanceMeters < 150;
  }

  // 3. City fallback (when GPS is missing for either or both)
  const cityA = (a.city || '').trim().toLowerCase();
  const cityB = (b.city || '').trim().toLowerCase();

  if (cityA && cityB && cityA === cityB) {
    return true;
  }

  return false;
}
