import { normalizeE164Phone } from './phone';

export { normalizeE164Phone };

/** A business name without punctuation, spaces and legal endings (LLC, Inc, Ltd, Co). */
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

export function normalizePhone(value: string = ''): string {
  const digits = value.replace(/\D/g, '').replace(/^0+/, '');
  if (/^\s*\+/.test(value)) return digits;
  return digits.length > 10 ? digits.slice(-10) : digits;
}
