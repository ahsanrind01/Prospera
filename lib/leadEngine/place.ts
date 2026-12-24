/**
 * One reading of "where to search". The search form, the list of searched
 * places and the search itself all use this, so "Austin, TX" and
 * "austin, texas, United States" are the same place everywhere.
 */
export interface SearchPlace {
  city: string;
  /** Full name of the US state or of the UK region, when one was given. */
  state: string | null;
  country: 'US' | 'GB';
  /** Short text for people and for a search box: "Austin, TX" or "Manchester, UK". */
  label: string;
}

const STATES: Record<string, string> = {
  AL: 'Alabama', AK: 'Alaska', AZ: 'Arizona', AR: 'Arkansas', CA: 'California', CO: 'Colorado', CT: 'Connecticut', DE: 'Delaware', DC: 'District of Columbia',
  FL: 'Florida', GA: 'Georgia', HI: 'Hawaii', ID: 'Idaho', IL: 'Illinois', IN: 'Indiana', IA: 'Iowa', KS: 'Kansas', KY: 'Kentucky', LA: 'Louisiana', ME: 'Maine',
  MD: 'Maryland', MA: 'Massachusetts', MI: 'Michigan', MN: 'Minnesota', MS: 'Mississippi', MO: 'Missouri', MT: 'Montana', NE: 'Nebraska', NV: 'Nevada',
  NH: 'New Hampshire', NJ: 'New Jersey', NM: 'New Mexico', NY: 'New York', NC: 'North Carolina', ND: 'North Dakota', OH: 'Ohio', OK: 'Oklahoma', OR: 'Oregon',
  PA: 'Pennsylvania', RI: 'Rhode Island', SC: 'South Carolina', SD: 'South Dakota', TN: 'Tennessee', TX: 'Texas', UT: 'Utah', VT: 'Vermont', VA: 'Virginia',
  WA: 'Washington', WV: 'West Virginia', WI: 'Wisconsin', WY: 'Wyoming',
};
const CODE_OF = new Map(Object.entries(STATES).flatMap(([code, name]) => [[code.toLowerCase(), code], [name.toLowerCase(), code]] as const));
const US = /^(?:us|usa|u\.s\.a?\.?|united states(?: of america)?|america)$/i;
const GB = /^(?:uk|u\.k\.|gb|gbr|united kingdom|great britain|britain)$/i;
const UK_NATIONS = /^(?:england|scotland|wales|northern ireland)$/i;

/** "san antonio" becomes "San Antonio". A name that already has capitals stays as it is. */
const asName = (text: string) => (/[A-Z]/.test(text) && /[a-z]/.test(text) ? text : text.toLowerCase().replace(/(^|[\s-])([a-z])/g, (_, gap, letter) => gap + letter.toUpperCase()));

/** The market behind a country name or code. Null for any other country. */
export function countryOf(name?: string | null): 'US' | 'GB' | null {
  const text = (name || '').trim();
  if (US.test(text)) return 'US';
  return GB.test(text) || UK_NATIONS.test(text) ? 'GB' : null;
}

export function readPlace(text: string, country?: string | null): SearchPlace {
  const parts = text.split(',').map((part) => part.replace(/\s+/g, ' ').trim()).filter(Boolean);
  let market = countryOf(country);
  // "Leeds, UK": the country leaves the text. "Newport, Wales": the nation says which Newport is meant, so it stays.
  while (parts.length > 1 && (US.test(parts[parts.length - 1]) || GB.test(parts[parts.length - 1]))) market = countryOf(parts.pop()) || market;
  const last = parts.length > 1 ? parts[parts.length - 1].replace(/\s+\d{5}(?:-\d{4})?$/, '') : '';
  const code = market === 'GB' ? undefined : CODE_OF.get(last.toLowerCase());
  if (!market) market = code ? 'US' : countryOf(last) || 'US';

  const city = asName(parts[0] || '');
  if (market === 'US') return { city, state: code ? STATES[code] : null, country: 'US', label: `${city}, ${code || 'USA'}` };
  const region = last && !/^england$/i.test(last) ? asName(last) : null;
  return { city, state: region, country: 'GB', label: [city, region, 'UK'].filter(Boolean).join(', ') };
}
