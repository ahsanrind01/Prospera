import { EnrichmentOutput, RawLeadData, ContactVerification, ContactVerificationStatus } from '../src/types';

/** Deliberately does not call external verification services or claim deliverability. */
export function assessContactVerification(lead: RawLeadData, enrichment?: EnrichmentOutput): ContactVerification {
  const phoneDigits = (lead.phone || '').replace(/\D/g, '');
  const phone: ContactVerificationStatus = phoneDigits.length >= 7 ? 'syntactically_valid' : 'missing';
  const emailValue = enrichment?.detectedEmail || '';
  const email: ContactVerificationStatus = emailValue && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(emailValue) ? 'syntactically_valid' : 'missing';
  const whatsapp: ContactVerificationStatus = enrichment?.detectedFeatures?.hasWhatsAppCta ? 'present_unverified' : 'missing';
  // No operator verification source is currently wired into discovery, so this
  // must remain false until an explicit human/provider verification is recorded.
  const hasActuallyVerifiedPath = false;
  return {
    phone,
    email,
    whatsapp,
    hasUsablePath: phone !== 'missing' || email !== 'missing' || whatsapp !== 'missing',
    hasActuallyVerifiedPath,
    reason: phone !== 'missing' || email !== 'missing' || whatsapp !== 'missing'
      ? 'Contact data is present or syntactically valid, but deliverability has not been independently verified.'
      : 'No usable contact path was detected.',
  };
}
