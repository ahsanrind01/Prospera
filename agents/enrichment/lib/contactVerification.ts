import { readPhone } from '../../../lib/leadEngine/phone';
import { EnrichmentOutput, RawLeadData, ContactVerification, ContactVerificationStatus } from '../../../src/types';

const lastDigits = (value: string) => value.replace(/\D/g, '').slice(-9);

/** What is known about each contact path without asking anyone. It never claims that a message will arrive. */
export function assessContactVerification(lead: RawLeadData, enrichment?: EnrichmentOutput): ContactVerification {
  const contacts = enrichment?.contactDiscovery;
  const number = readPhone(lead.phone, [lead.address, lead.city, lead.country].filter(Boolean).join(', '));
  const phone: ContactVerificationStatus = number?.valid ? 'syntactically_valid' : lead.phone?.trim() ? 'invalid' : 'missing';
  const address = enrichment?.detectedEmail?.toLowerCase() || '';
  const email: ContactVerificationStatus = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(address) ? 'syntactically_valid' : 'missing';
  const whatsapp: ContactVerificationStatus = contacts?.whatsappLinks?.length || enrichment?.detectedFeatures?.hasWhatsAppCta ? 'present_unverified' : 'missing';
  const published = contacts?.emails?.find((item) => item.value.toLowerCase() === address);
  const phoneOnSite = Boolean(number) && Boolean(contacts?.phones?.some((item) => lastDigits(item.value) === lastDigits(number!.e164)));
  const paths = [
    phone === 'syntactically_valid' && 'phone', email !== 'missing' && 'email',
    whatsapp !== 'missing' && 'WhatsApp link', contacts?.contactForms?.length && 'contact form',
  ].filter(Boolean);
  return {
    phone,
    email,
    whatsapp,
    hasUsablePath: paths.length > 0,
    hasActuallyVerifiedPath: false,
    phoneNormalized: number?.valid ? number.e164 : null,
    phoneLineType: number?.lineType || 'unknown',
    phoneValid: number ? number.valid : null,
    emailDomain: address.split('@')[1] || null,
    emailSource: published?.sourceUrl || null,
    entityMatch: phoneOnSite ? 'matched' : phone === 'syntactically_valid' ? 'partial' : published ? 'matched' : 'unknown',
    reason: paths.length ? `Found: ${paths.join(', ')}. Whether a message arrives was not tested here.` : 'No usable contact path was found.',
  };
}
