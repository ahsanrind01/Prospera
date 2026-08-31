import { GeographyValidationResult } from './types';

/**
 * National prospecting keeps strong out-of-area businesses in the evidence
 * pipeline and labels them for the operator. Local campaigns can restore the
 * hard geography gate with LEAD_GEOGRAPHY_SCOPE=local.
 */
export function isNationalGeographyScope(): boolean {
  return String(process.env.LEAD_GEOGRAPHY_SCOPE || 'national').trim().toLowerCase() !== 'local';
}

export const COUNTRY_ALIASES: Record<string, string[]> = {
  'united states': ['united states', 'usa', 'us', 'u.s.', 'u.s.a.'],
  canada: ['canada', 'ca'],
  'united kingdom': ['united kingdom', 'uk', 'great britain', 'gb', 'england', 'scotland', 'wales'],
  pakistan: ['pakistan', 'pk'],
  'united arab emirates': ['united arab emirates', 'uae', 'ae', 'dubai', 'abu dhabi'],
  australia: ['australia', 'au'],
  germany: ['germany', 'de', 'deutschland'],
};

export const US_STATE_ALIASES: Record<string, string[]> = {
  alabama: ['alabama', 'al'], alaska: ['alaska', 'ak'], arizona: ['arizona', 'az'],
  arkansas: ['arkansas', 'ar'], california: ['california', 'ca'], colorado: ['colorado', 'co'],
  connecticut: ['connecticut', 'ct'], florida: ['florida', 'fl'], georgia: ['georgia', 'ga'],
  illinois: ['illinois', 'il'], indiana: ['indiana', 'in'], maryland: ['maryland', 'md'],
  massachusetts: ['massachusetts', 'ma'], michigan: ['michigan', 'mi'], minnesota: ['minnesota', 'mn'],
  missouri: ['missouri', 'mo'], nevada: ['nevada', 'nv'], 'new jersey': ['new jersey', 'nj'],
  'new york': ['new york', 'ny'], 'north carolina': ['north carolina', 'nc'], ohio: ['ohio', 'oh'],
  oregon: ['oregon', 'or'], pennsylvania: ['pennsylvania', 'pa'], tennessee: ['tennessee', 'tn'],
  texas: ['texas', 'tx'], utah: ['utah', 'ut'], virginia: ['virginia', 'va'], washington: ['washington', 'wa'],
  'district of columbia': ['district of columbia', 'dc'], wisconsin: ['wisconsin', 'wi'],
};

export const COUNTRY_COORDINATE_BOUNDS: Record<string, [number, number, number, number]> = {
  'united states': [24, 49.5, -125, -66],
  canada: [41, 84, -141, -52],
  'united kingdom': [49.5, 61, -8.5, 2],
  pakistan: [23, 37, 60, 78],
  'united arab emirates': [22.5, 26.5, 51, 56.5],
  australia: [-44, -10, 112, 154],
  germany: [47, 55.2, 5.5, 15.5],
};

export function locationText(value: string): string {
  return value
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function containsLocationTerm(text: string, term: string): boolean {
  const normalizedTerm = locationText(term);
  return Boolean(normalizedTerm && (` ${text} `).includes(` ${normalizedTerm} `));
}

/**
 * 4-state geography classifier:
 * - verified: address explicitly contains requested city name
 * - probable: address contains requested state/region
 * - uncertain: address is ambiguous, lacks state/country qualifier, or coordinates have low precision
 * - outside_area: explicit country/state mismatch or invalid lat/lng bounds
 */
export function classifyAddressGeography(
  address: string,
  requestedCity: string,
  requestedCountry?: string,
  lat?: number,
  lon?: number
): GeographyValidationResult {
  if (!address && !requestedCity) {
    return { status: 'uncertain', reason: 'No address or requested city provided' };
  }

  // 1. Lat/Lng sanity check
  if (typeof lat === 'number' && typeof lon === 'number') {
    if (!Number.isFinite(lat) || !Number.isFinite(lon) || lat < -90 || lat > 90 || lon < -180 || lon > 180) {
      return { status: 'outside_area', reason: 'Invalid or out-of-bounds geographic coordinates' };
    }
    // Null Island (0,0) check
    if (Math.abs(lat) < 0.0001 && Math.abs(lon) < 0.0001) {
      return { status: 'uncertain', reason: 'Null Island (0,0) coordinates detected' };
    }

    if (requestedCountry) {
      const canonicalCountry = Object.keys(COUNTRY_ALIASES).find((name) =>
        name === locationText(requestedCountry) || COUNTRY_ALIASES[name].some((alias) => locationText(alias) === locationText(requestedCountry))
      );
      const countryBounds = canonicalCountry ? COUNTRY_COORDINATE_BOUNDS[canonicalCountry] : undefined;
      if (countryBounds && (lat < countryBounds[0] || lat > countryBounds[1] || lon < countryBounds[2] || lon > countryBounds[3])) {
        return { status: 'outside_area', reason: `Coordinates are implausible for requested country "${requestedCountry}"` };
      }
    }
  }

  const addressText = locationText(address || '');
  const requestedParts = requestedCity.split(',').map((part) => part.trim()).filter(Boolean);
  const cityName = requestedParts[0] || '';
  const stateOrRegion = requestedParts[1] || '';
  const country = requestedCountry || requestedParts.slice(2).join(' ');

  // 2. Check country match if country is specified
  if (country) {
    const requestedCountryAliases = COUNTRY_ALIASES[locationText(country)] || [locationText(country)];
    const knownCountryConflict = Object.entries(COUNTRY_ALIASES).some(([countryName, aliases]) =>
      locationText(countryName) !== locationText(country) && aliases.some((alias) => containsLocationTerm(addressText, alias))
    );
    if (knownCountryConflict && !requestedCountryAliases.some((alias) => containsLocationTerm(addressText, alias))) {
      return { status: 'outside_area', reason: `Country mismatch with requested "${country}"` };
    }
  }

  // 3. Check state conflict
  if (stateOrRegion) {
    const requestedStateAliases = US_STATE_ALIASES[locationText(stateOrRegion)] || [locationText(stateOrRegion)];
    const hasRequestedState = requestedStateAliases.some((alias) => containsLocationTerm(addressText, alias));
    const conflictingState = Object.entries(US_STATE_ALIASES).some(([stateName, aliases]) =>
      locationText(stateName) !== locationText(stateOrRegion) && aliases.some((alias) => containsLocationTerm(addressText, alias))
    );
    if (conflictingState && !hasRequestedState) {
      return { status: 'outside_area', reason: `State/region mismatch with requested "${stateOrRegion}"` };
    }
  }

  // 4. Detect same-name ambiguous cities without state/country
  const isAmbiguousCityOnly = requestedParts.length === 1 && !country;
  if (isAmbiguousCityOnly) {
    return { status: 'uncertain', reason: `Requested city "${cityName}" has no state or country qualifier` };
  }

  // 5. Check city match
  if (cityName && containsLocationTerm(addressText, cityName)) {
    return { status: 'verified', reason: `Address explicitly matches city "${cityName}"` };
  }

  // 6. If state matches but city name was omitted from address
  if (stateOrRegion) {
    const requestedStateAliases = US_STATE_ALIASES[locationText(stateOrRegion)] || [locationText(stateOrRegion)];
    if (requestedStateAliases.some((alias) => containsLocationTerm(addressText, alias))) {
      return { status: 'probable', reason: `Address matches requested state "${stateOrRegion}"` };
    }
  }

  return { status: 'uncertain', reason: 'Address could not be definitively verified against city' };
}
