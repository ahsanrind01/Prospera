import type { EnrichmentOutput, OutreachChannel, RawLeadData } from '../../src/types';

type Place = Pick<RawLeadData, 'country' | 'address'>;

/** The country of a business, from its country field or from the end of its address. Null when neither names one. */
export function marketOf(place: Place): 'US' | 'GB' | 'other' | null {
  const named = (place.country || place.address?.split(',').pop() || '').trim();
  if (/^(?:uk|gb|gbr|united kingdom|great britain|england|scotland|wales|northern ireland)$/i.test(named)) return 'GB';
  if (/^(?:us|usa|united states(?: of america)?)$/i.test(named)) return 'US';
  if (/\b[A-Z]{1,2}\d[A-Z\d]?\s*\d[A-Z]{2}$/i.test(named)) return 'GB';
  if (/\b[A-Z]{2}\s+\d{5}(?:-\d{4})?$/.test(named)) return 'US';
  // A Canadian postcode, or one of the neighbours by name.
  if (/\b[A-Z]\d[A-Z]\s*\d[A-Z]\d$|^(?:canada|ireland|mexico)$/i.test(named)) return 'other';
  return place.country ? 'other' : null;
}

/** A British company has to use its legal ending, and to print its number on its website. A sole trader has neither. */
function isRegisteredCompany(raw: Pick<RawLeadData, 'name'>, enrichment?: Partial<EnrichmentOutput> | null): boolean {
  if (enrichment?.company) return /^(?:active|open|registered)$/.test(enrichment.company.status);
  return Boolean(enrichment?.companyNumber) || /\b(?:ltd|limited|llp|plc)\.?$/i.test(raw.name || '');
}

/**
 * Why this first message needs the recipient's permission, or null when it
 * needs none. In the US a business may write first, as long as the email is
 * honest, names an address and lets people say no (CAN-SPAM). In the UK the
 * same goes for a registered company, but a sole trader has to agree before
 * (PECR). Rules as of October 2026, and no legal advice.
 */
export function permissionNeeded(raw: Place & Pick<RawLeadData, 'name'>, enrichment: Partial<EnrichmentOutput> | null | undefined, channel: OutreachChannel): string | null {
  if (channel === 'whatsapp') return 'On WhatsApp a business may only write first to people who agreed to it.';
  if (channel !== 'email') return null;
  const market = marketOf(raw);
  if (market === 'US' || (market === 'GB' && isRegisteredCompany(raw, enrichment))) return null;
  if (market === 'GB') return 'This may be a sole trader, because we found no company registration. In the UK a sole trader has to agree before you email them.';
  return market ? 'Outside the US and the UK a first email usually needs permission.' : 'We do not know the country of this business, so we do not know if a first email needs permission.';
}
