import { IdentityReconciliation, RawLeadData } from '../../src/types';
function normalizeName(value = ''): string {
  return value.toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/&/g, ' and ').replace(/[,.]/g, ' ').replace(/\b(llc|inc|corp|corporation|ltd|limited|co|company|pllc|pc)\b/gi, ' ').replace(/^the\s+/i, '').replace(/[^a-z0-9]/g, '').trim();
}
function normalizePhone(value = ''): string {
  const digits = value.replace(/\D/g, '').replace(/^0+/, '');
  return digits.length > 10 ? digits.slice(-10) : digits;
}
function normalizeWebsiteHost(value: string | null = null): string {
  if (!value) return '';
  try { return new URL(/^https?:\/\//i.test(value) ? value : `https://${value}`).hostname.replace(/^www\./i, '').toLowerCase(); } catch { return ''; }
}
function normalizeAddress(value = ''): string {
  return value.toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '')
    .replace(/\b(avenue|ave)\b/g, ' ave ')
    .replace(/\b(street|st)\b/g, ' st ')
    .replace(/\b(road|rd)\b/g, ' rd ')
    .replace(/\b(boulevard|blvd)\b/g, ' blvd ')
    .replace(/\b(unit|suite|ste|apt|apartment|floor|fl)\s*[#a-z0-9-]+/gi, ' ')
    .replace(/[^a-z0-9]/g, '').trim();
}
function calculateHaversineDistance(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const radians = (value: number) => (value * Math.PI) / 180;
  const a = Math.sin((radians(lat2) - radians(lat1)) / 2) ** 2 + Math.cos(radians(lat1)) * Math.cos(radians(lat2)) * Math.sin((radians(lon2) - radians(lon1)) / 2) ** 2;
  return 6371e3 * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

function socialHandles(lead: RawLeadData): string[] {
  return [
    lead.socialDiscovery?.instagramHandle ? `instagram:${lead.socialDiscovery.instagramHandle}` : '',
    lead.socialProfile?.handle ? `${lead.socialProfile.platform}:${lead.socialProfile.handle}` : '',
  ].map((value) => value.toLowerCase().replace(/\s/g, '')).filter(Boolean);
}

function sameCity(a: RawLeadData, b: RawLeadData): boolean {
  return Boolean(a.city && b.city && normalizeName(a.city) === normalizeName(b.city));
}

/** Source-aware identity comparison. A shared weak signal never overrides two strong conflicts. */
export function reconcileLeadIdentity(a: RawLeadData, b: RawLeadData, reconciledAt = new Date().toISOString()): IdentityReconciliation {
  const supportingSignals: string[] = [];
  const conflicts: string[] = [];
  const comparedSources = Array.from(new Set([
    ...(a.sourceObservations || []).map((source) => source.sourceKind),
    ...(b.sourceObservations || []).map((source) => source.sourceKind),
  ]));
  const nameMatch = Boolean(normalizeName(a.name) && normalizeName(a.name) === normalizeName(b.name));
  const phoneA = normalizePhone(a.phone);
  const phoneB = normalizePhone(b.phone);
  const websiteA = normalizeWebsiteHost(a.website);
  const websiteB = normalizeWebsiteHost(b.website);
  const addressA = normalizeAddress(a.address);
  const addressB = normalizeAddress(b.address);
  const handlesA = socialHandles(a);
  const handlesB = socialHandles(b);
  const phoneMatch = phoneA.length >= 7 && phoneA === phoneB;
  const websiteMatch = Boolean(websiteA && websiteA === websiteB);
  const addressMatch = Boolean(addressA && addressA === addressB);
  const socialMatch = handlesA.some((handle) => handlesB.includes(handle));
  const gpsAvailable = [a.lat, a.lon, b.lat, b.lon].every((value) => typeof value === 'number');
  const gpsDistance = gpsAvailable ? calculateHaversineDistance(a.lat!, a.lon!, b.lat!, b.lon!) : null;

  if (a.placeId && b.placeId && a.placeId === b.placeId) supportingSignals.push('same_place_id');
  if (nameMatch) supportingSignals.push('same_normalized_name');
  if (phoneMatch) supportingSignals.push('same_phone');
  if (websiteMatch) supportingSignals.push('same_website_host');
  if (addressMatch) supportingSignals.push('same_normalized_address');
  if (socialMatch) supportingSignals.push('same_social_handle');
  if (sameCity(a, b)) supportingSignals.push('same_city');
  if (gpsDistance !== null && gpsDistance < 150) supportingSignals.push('same_gps_area');

  if (phoneA && phoneB && phoneA !== phoneB) conflicts.push('different_phone');
  if (addressA && addressB && addressA !== addressB && !(gpsDistance !== null && gpsDistance < 150)) {
    const strongNonAddressMatch = (phoneMatch && websiteMatch) || (nameMatch && phoneMatch) || (nameMatch && websiteMatch);
    if (!strongNonAddressMatch) {
      conflicts.push('different_address');
    }
  }
  if (gpsDistance !== null && gpsDistance >= 150) conflicts.push('different_gps_location');
  if (websiteA && websiteB && websiteA !== websiteB && !sameCity(a, b)) conflicts.push('different_website_and_city');

  if (conflicts.includes('different_gps_location')) {
    return { status: 'distinct', confidence: 0.98, supportingSignals, conflicts, comparedSources, reconciledAt };
  }
  if (conflicts.includes('different_phone') && conflicts.includes('different_address')) {
    return { status: 'needs_review', confidence: 0.15, supportingSignals, conflicts, comparedSources, reconciledAt };
  }

  let score = 0;
  if (supportingSignals.includes('same_place_id')) score += 1;
  if (phoneMatch) score += 0.38;
  if (websiteMatch) score += 0.30;
  if (addressMatch) score += 0.25;
  if (socialMatch) score += 0.20;
  if (supportingSignals.includes('same_gps_area')) score += 0.25;
  if (nameMatch) score += 0.10;
  if (nameMatch && addressMatch) score += 0.50;
  if (nameMatch && supportingSignals.includes('same_gps_area')) score += 0.35;
  if (sameCity(a, b)) score += 0.04;
  if (conflicts.length) score -= conflicts.length * 0.25;
  const confidence = Math.max(0, Math.min(0.99, Number(score.toFixed(2))));
  const strongAgreement = phoneMatch || websiteMatch || (nameMatch && addressMatch) || (addressMatch && supportingSignals.includes('same_gps_area')) || supportingSignals.includes('same_place_id');
  const socialCityMatch = socialMatch && sameCity(a, b) && conflicts.length === 0;
  const status = conflicts.length
    ? 'needs_review'
    : strongAgreement && confidence >= 0.8
    ? 'matched'
    : socialCityMatch
    ? 'matched'
    : confidence >= 0.55 && (nameMatch || socialMatch)
    ? 'likely_match'
    : 'needs_review';
  return { status, confidence, supportingSignals, conflicts, comparedSources, reconciledAt };
}
