import { EnrichmentOutput, RawLeadData, ContactVerification, ContactVerificationStatus } from '../../../src/types';

/** Deliberately does not call external verification services or claim deliverability. */
export function assessContactVerification(lead: RawLeadData, enrichment?: EnrichmentOutput): ContactVerification {
  const phoneRaw = lead.phone || '';
  const phoneDigits = phoneRaw.replace(/\D/g, '');
  const location = `${lead.city || ''} ${lead.address || ''}`.toLowerCase();
  const countryCode: string | null = /pakistan|islamabad|lahore|karachi|rawalpindi/.test(location) ? '92'
    : /united arab emirates|dubai|abu dhabi/.test(location) ? '971'
      : /united kingdom|london|england|scotland|wales/.test(location) ? '44'
        : /india|delhi|mumbai|bangalore/.test(location) ? '91'
          : /united states|usa|canada|new york|california|texas|florida/.test(location) ? '1'
            : null;
  const normalizedPhone = phoneDigits
    ? phoneRaw.trim().startsWith('+')
      ? `+${phoneDigits}`
      : countryCode && (phoneDigits.startsWith(countryCode) || countryCode !== null)
        ? `+${countryCode}${phoneDigits.startsWith(countryCode) ? '' : phoneDigits.replace(/^0+/, '')}`
        : null
    : null;
  const phone: ContactVerificationStatus = phoneDigits.length >= 7 ? 'syntactically_valid' : 'missing';
  const emailValue = enrichment?.detectedEmail || '';
  const email: ContactVerificationStatus = emailValue && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(emailValue) ? 'syntactically_valid' : 'missing';
  const whatsapp: ContactVerificationStatus = enrichment?.contactDiscovery?.whatsappLinks?.length || enrichment?.detectedFeatures?.hasWhatsAppCta ? 'present_unverified' : 'missing';
  const discoveredPhoneDigits = (enrichment?.contactDiscovery?.phones || []).map((item) => item.value.replace(/\D/g, ''));
  const entityMatch = phone !== 'missing'
    ? discoveredPhoneDigits.some((value) => value === phoneDigits || value.endsWith(phoneDigits.slice(-7)) || phoneDigits.endsWith(value.slice(-7))) ? 'matched' : 'partial'
    : email !== 'missing' && enrichment?.contactDiscovery?.emails?.some((item) => item.value.toLowerCase() === emailValue.toLowerCase()) ? 'matched' : 'unknown';
  const hasContactForm = Boolean(enrichment?.contactDiscovery?.contactForms?.length);
  // No operator verification source is currently wired into discovery, so this
  // must remain false until an explicit human/provider verification is recorded.
  const hasActuallyVerifiedPath = false;
  return {
    phone,
    email,
    whatsapp,
    hasUsablePath: phone !== 'missing' || email !== 'missing' || whatsapp !== 'missing' || hasContactForm,
    hasActuallyVerifiedPath,
    phoneNormalized: normalizedPhone,
    phoneCountry: countryCode,
    phoneLineType: 'unknown',
    phoneValid: null,
    phoneReachability: 'unknown',
    emailDomain: emailValue ? emailValue.split('@')[1].toLowerCase() : null,
    emailSource: enrichment?.contactDiscovery?.emails?.find((item) => item.value.toLowerCase() === emailValue.toLowerCase())?.sourceUrl || null,
    entityMatch,
    reason: phone !== 'missing' || email !== 'missing' || whatsapp !== 'missing' || hasContactForm
      ? `Contact path found (${[phone !== 'missing' ? 'phone' : '', email !== 'missing' ? 'email' : '', whatsapp !== 'missing' ? 'WhatsApp link' : '', hasContactForm ? 'contact form' : ''].filter(Boolean).join(', ')}), but deliverability has not been independently verified.`
      : 'No usable contact path was detected.',
  };
}
