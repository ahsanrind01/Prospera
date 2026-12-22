import type { EnrichmentOutput, LeadRecord, RawLeadData } from '../types';

export type Validation = NonNullable<EnrichmentOutput['contactResearch']>[number];
export const VALIDATION_TTL = 30 * 86400000;

export function normalizeEmail(input?: string | null) {
  const value = input?.trim().toLowerCase();
  return value && /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(value) ? value : null;
}

export function providerVerdict(status: string, subStatus = '') {
  const value = status.toLowerCase().replace(/-/g, '_');
  if (['invalid', 'spamtrap', 'abuse', 'do_not_mail', 'disposable'].includes(value)
    || /^(disposable|abuse|spamtrap|toxic)$/i.test(subStatus)) return 'invalid';
  if (value === 'catch_all') return 'catch_all';
  return value === 'valid' ? 'valid' : 'unknown';
}

// The provider history is append-only. A failed or inconclusive refresh must
// supersede older positives. Legacy records kept the original status in evidence.
export function lastValidation(email: string, records: Validation[] = []) {
  return records.filter(r => r.provider === 'zerobounce' && normalizeEmail(r.email) === email)
    .sort((a, b) => Date.parse(a.observedAt) - Date.parse(b.observedAt)).at(-1);
}

export function validationState(record?: Validation, now = Date.now()) {
  if (!record || record.status !== 'completed') return 'unknown';
  const legacy = record.evidence?.join(' ').match(/validation returned status:\s*([\w-]+)/i)?.[1];
  const status = providerVerdict(record.rawStatus || legacy || record.emailStatus || '', record.subStatus);
  if (status !== 'valid') return status;
  if (record.emailStatus !== 'valid') return 'unknown';
  const observed = Date.parse(record.observedAt);
  const expiry = record.expiresAt ? Date.parse(record.expiresAt) : observed + VALIDATION_TTL;
  return observed <= now && expiry > now && now - observed < VALIDATION_TTL ? 'valid' : 'expired';
}

export function emailEvidence(raw: RawLeadData, enrichment?: Partial<EnrichmentOutput> | null) {
  const email = normalizeEmail(enrichment?.detectedEmail || raw.email);
  if (!email) return { email: null, state: 'missing' } as const;
  const sources = enrichment?.contactDiscovery?.emails?.filter(c => normalizeEmail(c.value) === email);
  if (sources?.length && sources.every(c => c.source === 'prospera_inference')) return { email, state: 'inferred' } as const;
  if (raw.website) {
    const domain = email.split('@')[1];
    try {
      const host = new URL(/^https?:\/\//i.test(raw.website) ? raw.website : 'https://' + raw.website).hostname.replace(/^www\./, '');
      if (domain !== host && !domain.endsWith('.' + host)) return { email, state: 'domain_mismatch' } as const;
    } catch { return { email, state: 'domain_mismatch' } as const; }
  }
  const record = lastValidation(email, enrichment?.contactResearch);
  const state = validationState(record);
  return { email, state, record };
}

export function verifiedEmail(raw: RawLeadData, enrichment?: Partial<EnrichmentOutput> | null) {
  const result = emailEvidence(raw, enrichment);
  return raw.website && raw.contactVerification?.email === 'provider_verified' && result.state === 'valid' ? result.email : null;
}

export function reviewableEmail(lead: LeadRecord) {
  const recipient = verifiedEmail(lead.raw, lead.enrichment);
  const first = lead.draft?.sequence?.touch1;
  return recipient && lead.draft?.channel === 'email' && lead.draft.recipient === recipient
    && typeof first?.subject === 'string' && first.subject.trim() && typeof first.message === 'string' && first.message.trim() && lead.deliveryStatus !== 'suppressed'
    && !lead.isSynthetic && !lead.raw.isSynthetic && !lead.raw.categoryUnverified
    && !lead.raw.possibleDuplicateUnresolved && lead.raw.commercialEligibility === 'eligible'
    && !lead.enrichment?.promptInjectionDetected && !lead.raw.eligibilityConflicts?.length
    && lead.raw.categoryMatchStatus !== 'mismatched' && lead.raw.identityReconciliation?.status !== 'needs_review'
    && !['outside_area', 'outside_requested_area'].includes(lead.raw.geographyStatus || '')
    && lead.raw.verificationStatus === 'directory_verified'
    ? recipient : null;
}
