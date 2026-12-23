import { findPhoneNumbersInText, parsePhoneNumberFromString, type CountryCode, type PhoneNumber } from 'libphonenumber-js/max';

/** Phone rules that work offline, with the number plans that Google publishes. */

const COUNTRIES: Array<[RegExp, CountryCode]> = [
  [/\b(?:uk|gb|gbr|united kingdom|great britain|england|scotland|wales|northern ireland)\b/i, 'GB'],
  [/\b(?:us|usa|united states)\b/i, 'US'],
  [/\b(?:canada)\b/i, 'CA'],
  [/\b(?:pk|pakistan|lahore|karachi|islamabad|rawalpindi)\b/i, 'PK'],
  [/\b(?:australia)\b/i, 'AU'],
  [/\b(?:germany|deutschland)\b/i, 'DE'],
  [/\b(?:uae|united arab emirates|dubai|abu dhabi|sharjah)\b/i, 'AE'],
];

/** Without a country, a leading 0 means a British number. American numbers never start with 0. */
function countryFor(value: string, location?: string): CountryCode {
  const named = COUNTRIES.find(([pattern]) => pattern.test(location || ''));
  return named ? named[1] : /^\D*0/.test(value) ? 'GB' : 'US';
}

function parse(value: string, location?: string): PhoneNumber | undefined {
  const text = value.trim();
  return parsePhoneNumberFromString(text, countryFor(text, location));
}

/** "+15125550199", or an empty string when the text is not a phone number. */
export function normalizeE164Phone(value?: string | null, location?: string | null): string {
  if (!value || typeof value !== 'string') return '';
  const digits = value.replace(/\D/g, '');
  const parsed = parse(value, location || undefined);
  if (parsed?.isPossible()) return parsed.number;
  // Keep an international number that the plan does not know, so it can still be compared.
  return value.trim().startsWith('+') && digits.length >= 7 && digits.length <= 15 ? `+${digits}` : '';
}

export interface PhoneFacts {
  e164: string;
  valid: boolean;
  lineType: 'mobile' | 'landline' | 'voip' | 'unknown';
}

/** Is the number real, and what kind of line is it? In the US mobile and landline numbers look the same. */
export function readPhone(value?: string | null, location?: string | null): PhoneFacts | null {
  const parsed = value ? parse(value, location || undefined) : undefined;
  if (!parsed) return null;
  const type = parsed.getType();
  return {
    e164: parsed.number,
    valid: parsed.isValid(),
    lineType: type === 'MOBILE' ? 'mobile' : type === 'FIXED_LINE' ? 'landline' : type === 'VOIP' ? 'voip' : 'unknown',
  };
}

/** Every valid US or UK phone number in a text, in order. */
export function findPhones(text: string): string[] {
  const sample = text.slice(0, 200_000);
  const found = [
    ...findPhoneNumbersInText(sample, { defaultCountry: 'US' }),
    ...findPhoneNumbersInText(sample, { defaultCountry: 'GB' }).filter((hit) => /^\D*(?:0|\+)/.test(sample.slice(hit.startsAt, hit.endsAt))),
  ];
  return [...new Set(found.sort((a, b) => a.startsAt - b.startsAt).filter((hit) => hit.number.isValid()).map((hit) => hit.number.number as string))];
}
