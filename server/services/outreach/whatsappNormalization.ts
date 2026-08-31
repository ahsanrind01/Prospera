import { normalizeE164Phone } from '../../../lib/leadEngine/dedupe';

/**
 * Extracts and normalizes phone numbers from WhatsApp URLs and callout strings.
 * Supports: wa.me/<num>, api.whatsapp.com/send?phone=<num>, whatsapp://send?phone=<num>
 */
export function extractWhatsAppNumber(urlOrText: string, locationOrCountry?: string): string | null {
  if (!urlOrText || typeof urlOrText !== 'string') return null;
  const trimmed = urlOrText.trim();

  // 1. wa.me/<number>
  const waMeMatch = trimmed.match(/(?:https?:\/\/)?(?:www\.)?wa\.me\/(?:\+)?([0-9]{7,15})/i);
  if (waMeMatch && waMeMatch[1]) {
    return normalizeE164Phone(`+${waMeMatch[1]}`, locationOrCountry);
  }

  // 2. api.whatsapp.com or web.whatsapp.com send?phone=<number>
  const queryPhoneMatch = trimmed.match(/(?:whatsapp\.com\/send\b[^?]*\?[^"'>\s]*\bphone=)(?:\+)?([0-9]{7,15})/i);
  if (queryPhoneMatch && queryPhoneMatch[1]) {
    return normalizeE164Phone(`+${queryPhoneMatch[1]}`, locationOrCountry);
  }

  // 3. whatsapp://send?phone=<number>
  const appSchemeMatch = trimmed.match(/whatsapp:\/\/send\?[^"'>\s]*\bphone=(?:\+)?([0-9]{7,15})/i);
  if (appSchemeMatch && appSchemeMatch[1]) {
    return normalizeE164Phone(`+${appSchemeMatch[1]}`, locationOrCountry);
  }

  // 4. Direct text with WhatsApp keyword (e.g. "WhatsApp: +1 512 555 0199" or "WA: 0300-1234567")
  const textWaMatch = trimmed.match(/(?:whatsapp|wa|wapp)[\s:]*([+0-9()\-.\s]{7,25})/i);
  if (textWaMatch && textWaMatch[1]) {
    const cleanDigits = textWaMatch[1].replace(/[^0-9+]/g, '');
    if (cleanDigits.length >= 7) {
      return normalizeE164Phone(textWaMatch[1], locationOrCountry);
    }
  }

  return null;
}

/**
 * Finds all WhatsApp URLs in an HTML document and resolves their normalized E.164 phone numbers.
 */
export function extractWhatsAppLinksFromHtml(
  html: string,
  locationOrCountry?: string
): Array<{ url: string; number: string | null }> {
  if (!html || typeof html !== 'string') return [];

  const linkRegex = /href=["']([^"']*(?:wa\.me|whatsapp\.com|whatsapp:\/\/)[^"']*)["']/gi;
  const results: Array<{ url: string; number: string | null }> = [];
  const seenUrls = new Set<string>();

  let match: RegExpExecArray | null;
  while ((match = linkRegex.exec(html)) !== null) {
    const href = match[1]?.trim();
    if (!href || seenUrls.has(href)) continue;
    seenUrls.add(href);

    const number = extractWhatsAppNumber(href, locationOrCountry);
    results.push({ url: href, number });
  }

  return results;
}
