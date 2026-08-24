import {
  ContactabilityGrade,
  ContactRoute,
  EnrichmentOutput,
  LeadDisposition,
  RawLeadData,
  SignalHarvestOutput,
} from '../src/types';

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function now(): string { return new Date().toISOString(); }

function addRoute(routes: ContactRoute[], route: ContactRoute): void {
  if (!routes.some((existing) => existing.type === route.type && existing.value.toLowerCase() === route.value.toLowerCase())) {
    routes.push(route);
  }
}

/**
 * Converts public contact evidence into the spec's C0-C5 contactability ladder.
 * Missing evidence is represented as unknown/researchable, never as a hard reject.
 */
export function buildContactRoutes(raw: RawLeadData, enrichment?: EnrichmentOutput): ContactRoute[] {
  const observedAt = now();
  const routes: ContactRoute[] = [];
  const email = enrichment?.detectedEmail || raw.email;
  if (email && EMAIL_RE.test(email)) {
    const verified = raw.contactVerification?.email === 'provider_verified' || raw.contactVerification?.email === 'operator_verified';
    addRoute(routes, { type: 'email', value: email, confidence: verified ? 'verified' : 'likely', source: enrichment?.contactDiscovery?.emails?.[0]?.source || raw.contactVerification?.emailSource || 'public_business_data', lastCheckedAt: observedAt, targetRole: null, permissionBasis: 'public_business_route', verificationCostUsd: null });
  }
  const forms = enrichment?.contactDiscovery?.contactForms || [];
  for (const form of forms) addRoute(routes, { type: 'contact_form', value: form, confidence: 'likely', source: 'official_site', lastCheckedAt: observedAt, targetRole: 'operations or practice manager', permissionBasis: 'public_business_route', verificationCostUsd: null });
  const phone = raw.phone || raw.contactVerification?.phoneNormalized;
  if (phone) {
    const verified = raw.contactVerification?.phone === 'provider_verified' || raw.contactVerification?.phone === 'operator_verified';
    addRoute(routes, { type: 'phone', value: phone, confidence: verified ? 'verified' : 'likely', source: 'places_or_official_site', lastCheckedAt: observedAt, targetRole: 'operations or practice manager', permissionBasis: 'public_business_route', verificationCostUsd: null });
  }
  for (const profile of [raw.socialProfile, ...(raw.socialProfiles || [])].filter(Boolean)) {
    const value = profile?.canonicalUrl || profile?.profileUrl || profile?.handle;
    if (value) addRoute(routes, { type: 'social', value, confidence: profile?.identityStatus === 'operator_verified' ? 'verified' : 'likely', source: 'public_social_profile', lastCheckedAt: observedAt, targetRole: 'customer-service or operations', permissionBasis: 'public_business_route', verificationCostUsd: null });
  }
  const whatsapp = raw.contactVerification?.whatsapp === 'provider_verified' ? raw.phone : null;
  if (whatsapp) addRoute(routes, { type: 'whatsapp', value: whatsapp, confidence: 'likely', source: 'public_business_data', lastCheckedAt: observedAt, targetRole: 'business contact', permissionBasis: 'unknown', verificationCostUsd: null });
  if (!routes.length && raw.website) addRoute(routes, { type: 'directory', value: raw.website, confidence: 'unverified', source: 'official_site', lastCheckedAt: observedAt, targetRole: null, permissionBasis: 'unknown', verificationCostUsd: null });
  return routes;
}

export function getContactabilityGrade(routes: ContactRoute[]): ContactabilityGrade {
  if (!routes.length) return 'C0';
  if (routes.some((r) => r.type === 'email' && r.confidence === 'verified')) return 'C1';
  if (routes.some((r) => ['email', 'contact_form', 'booking_form', 'quote_form', 'phone'].includes(r.type))) return 'C2';
  if (routes.some((r) => r.type === 'social')) return 'C3';
  if (routes.some((r) => r.type === 'whatsapp')) return 'C4';
  return 'C5';
}

export function classifyLeadDisposition(input: {
  raw: RawLeadData;
  enrichment?: EnrichmentOutput;
  harvest?: SignalHarvestOutput;
  routes?: ContactRoute[];
}): { disposition: LeadDisposition; contactabilityGrade: ContactabilityGrade; routes: ContactRoute[]; nextReviewAt: string | null; reason: string } {
  const routes = input.routes || buildContactRoutes(input.raw, input.enrichment);
  const contactabilityGrade = getContactabilityGrade(routes);
  const raw = input.raw;
  const hardReject = raw.businessStatus === 'CLOSED_PERMANENTLY' || raw.entityType === 'directory' || raw.commercialEligibility === 'excluded';
  if (hardReject) return { disposition: 'reject', contactabilityGrade, routes, nextReviewAt: null, reason: 'Hard identity, closure, category, or duplicate fact' };

  const signals = input.harvest?.signals || [];
  const money = input.harvest?.moneyScore || 0;
  const pain = input.harvest?.painScore || 0;
  const hasDoor = signals.some((s) => s.kind === 'pain');
  const hasCommercialSignal = signals.some((s) => s.kind === 'money');
  const currentEvidence = signals.some((s) => Date.now() - new Date(s.observedAt).getTime() <= 30 * 86400000);
  const usableRoute = contactabilityGrade !== 'C0';
  if (hasCommercialSignal && hasDoor && usableRoute && currentEvidence && money >= 30 && pain >= 25) return { disposition: 'hot', contactabilityGrade, routes, nextReviewAt: null, reason: 'Commercial signal, inquiry-loss door, usable route, and current evidence are present' };
  if (hasCommercialSignal || hasDoor || usableRoute) return { disposition: 'warm', contactabilityGrade, routes, nextReviewAt: new Date(Date.now() + 30 * 86400000).toISOString(), reason: 'A real business has at least one useful signal or route; missing evidence remains researchable' };
  return { disposition: 'nurture', contactabilityGrade, routes, nextReviewAt: new Date(Date.now() + 60 * 86400000).toISOString(), reason: 'Right business with no current trigger; retain for refresh and re-entry' };
}
