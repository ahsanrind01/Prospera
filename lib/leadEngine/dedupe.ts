import { RawLeadData } from '../../src/types';
import { reconcileLeadIdentity } from './identityReconciliation';

/**
 * Normalizes business names for consistent deduplication across all discovery modules.
 * Strips punctuation, whitespace, and common legal suffixes (LLC, Inc, Corp, Ltd, Co).
 */
export function normalizeName(name: string = ''): string {
  return name
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/&/g, ' and ')
    .replace(/[,.]/g, ' ')
    .replace(/\b(llc|inc|corp|corporation|ltd|limited|co|company|pllc|pc)\b/gi, ' ')
    .replace(/^the\s+/i, '')
    .replace(/[^a-z0-9]/g, '')
    .trim();
}

/**
 * Normalizes phone numbers to standard E.164 format (+[country][number]).
 * Uses international prefix detection and country heuristics.
 */
export function normalizeE164Phone(value: string = '', locationOrCountry?: string): string {
  if (!value || typeof value !== 'string') return '';
  const trimmed = value.trim();
  if (!trimmed) return '';

  const cleanDigits = trimmed.replace(/\D/g, '');
  if (!cleanDigits || cleanDigits.length < 5) return '';

  // If already starts with '+', keep country code if valid digits
  if (trimmed.startsWith('+')) {
    return `+${cleanDigits}`;
  }

  const loc = (locationOrCountry || '').toLowerCase();

  // United Kingdom (+44)
  if (/\b(uk|united kingdom|gb|great britain|london|england|scotland|wales)\b/i.test(loc)) {
    const withoutZero = cleanDigits.replace(/^0+/, '');
    return `+44${withoutZero}`;
  }

  // Pakistan (+92)
  if (/\b(pk|pakistan|lahore|karachi|islamabad|rawalpindi)\b/i.test(loc)) {
    const withoutZero = cleanDigits.replace(/^0+/, '');
    return `+92${withoutZero}`;
  }

  // Australia (+61)
  if (/\b(au|australia|sydney|melbourne|brisbane|perth)\b/i.test(loc)) {
    const withoutZero = cleanDigits.replace(/^0+/, '');
    return `+61${withoutZero}`;
  }

  // Germany (+49)
  if (/\b(de|germany|deutschland|berlin|munich|hamburg|frankfurt)\b/i.test(loc)) {
    const withoutZero = cleanDigits.replace(/^0+/, '');
    return `+49${withoutZero}`;
  }

  // UAE (+971)
  if (/\b(uae|united arab emirates|ae|dubai|abu dhabi|sharjah)\b/i.test(loc)) {
    const withoutZero = cleanDigits.replace(/^0+/, '');
    return `+971${withoutZero}`;
  }

  // North America (+1) (US, Canada)
  if (cleanDigits.length === 10) {
    return `+1${cleanDigits}`;
  }
  if (cleanDigits.length === 11 && cleanDigits.startsWith('1')) {
    return `+${cleanDigits}`;
  }

  return `+${cleanDigits}`;
}

export function normalizePhone(value: string = ''): string {
  const digits = value.replace(/\D/g, '').replace(/^0+/, '');
  if (/^\s*\+/.test(value)) return digits;
  return digits.length > 10 ? digits.slice(-10) : digits;
}

/**
 * Generates fast blocking keys for a lead (domain, phone, normalized name+city, placeId).
 * Used to avoid expensive pairwise scans across candidates.
 */
export function getLeadBlockingKeys(lead: RawLeadData): string[] {
  const keys: string[] = [];

  if (lead.placeId && !isSyntheticPlaceId(lead.placeId)) {
    keys.push(`place:${lead.placeId.toLowerCase().trim()}`);
  }

  if (lead.website) {
    const host = normalizeWebsiteHost(lead.website);
    if (host && host.length > 3) {
      keys.push(`domain:${host}`);
    }
  }

  const phone = normalizeE164Phone(lead.phone || '', lead.city);
  if (phone && phone.length >= 8) {
    keys.push(`phone:${phone}`);
  }

  const normName = normalizeName(lead.name || '');
  const normCity = (lead.city || '').toLowerCase().replace(/[^a-z0-9]/g, '');
  if (normName.length >= 3) {
    keys.push(`name_city:${normName}|${normCity}`);
  }

  for (const s of socialIdentities(lead)) {
    if (s.length > 4) {
      keys.push(`social:${s}`);
    }
  }

  return Array.from(new Set(keys));
}

export function normalizeWebsiteHost(value: string | null = null): string {
  if (!value) return '';
  try {
    return new URL(/^https?:\/\//i.test(value) ? value : `https://${value}`).hostname
      .replace(/^www\./i, '')
      .toLowerCase();
  } catch {
    return '';
  }
}

export function normalizeAddress(value: string = ''): string {
  return value
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/\b(unit|suite|ste|apt|apartment|floor|fl)\s*[#a-z0-9-]+/gi, ' ')
    .replace(/[^a-z0-9]/g, '')
    .trim();
}

function socialIdentities(lead: RawLeadData): string[] {
  const identities = [
    lead.socialDiscovery?.instagramHandle ? `instagram:${lead.socialDiscovery.instagramHandle}` : '',
    lead.socialProfile?.handle ? `${lead.socialProfile.platform}:${lead.socialProfile.handle}` : '',
  ];
  return identities.map((value) => value.toLowerCase().replace(/\s/g, '')).filter(Boolean);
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

  if (a.placeId && b.placeId && !isSyntheticPlaceId(a.placeId) && a.placeId === b.placeId) {
    const reconciliation = reconcileLeadIdentity(a, b);
    return reconciliation.status === 'matched';
  }

  const reconciliation = reconcileLeadIdentity(a, b);
  return reconciliation.status === 'matched';
}
