import { createHash } from 'node:crypto';
import { ContactDiscoveryEvidence, LeadTruthClaim, RawLeadData, EnrichmentOutput, LeadTruthDomain, LeadTruthSourceKind } from '../../src/types';

function sourceKind(raw: RawLeadData): LeadTruthSourceKind {
  if (raw.discoverySources?.includes('social_first') || raw.socialProfile) return 'social';
  if (raw.discoverySources?.includes('web_search')) return 'search';
  return 'directory';
}

function primaryObservation(raw: RawLeadData) {
  return raw.sourceObservations?.[0];
}

function valueType(value: unknown): LeadTruthClaim['valueType'] {
  if (Array.isArray(value)) return 'array';
  if (typeof value === 'boolean') return 'boolean';
  if (typeof value === 'number') return 'number';
  if (typeof value === 'string' && /^https?:\/\//i.test(value)) return 'url';
  if (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}/.test(value)) return 'date';
  return typeof value === 'string' ? 'string' : 'enum';
}

function claimId(leadId: string, predicate: string, value: unknown, sourceUrl: string | null | undefined): string {
  const digest = createHash('sha256').update(JSON.stringify({ leadId, predicate, value, sourceUrl })).digest('hex').slice(0, 24);
  return `truth_${digest}`;
}

function defaultExpiry(predicate: string, sourceKind: LeadTruthSourceKind, observedAt: string): string | null {
  if (sourceKind === 'operator') return null;
  const days = predicate === 'phone_number' ? 90
    : predicate === 'official_website' || predicate === 'website_existence' ? 60
      : predicate === 'website_audit_score' || predicate === 'booking_capability' || predicate === 'mobile_optimization' ? 30
        : predicate === 'review_intelligence' ? 60
          : predicate === 'social_identity_status' || predicate === 'detected_social_platforms' ? 30
            : 180;
  return new Date(new Date(observedAt).getTime() + days * 86400000).toISOString();
}

export function makeTruthClaim(input: {
  leadId: string;
  domain: LeadTruthDomain;
  predicate: string;
  value: unknown;
  polarity?: LeadTruthClaim['polarity'];
  sourceKind: LeadTruthSourceKind;
  sourceUrl?: string | null;
  observation: string;
  confidence?: LeadTruthClaim['confidence'];
  detector?: string | null;
  locator?: string | null;
  contentTrust?: LeadTruthClaim['contentTrust'];
  observedAt?: string;
  expiresAt?: string | null;
}): LeadTruthClaim {
  const observedAt = input.observedAt || new Date().toISOString();
  return {
    id: claimId(input.leadId, input.predicate, input.value, input.sourceUrl),
    leadId: input.leadId,
    domain: input.domain,
    predicate: input.predicate,
    value: input.value,
    valueType: valueType(input.value),
    polarity: input.polarity || 'observed',
    source: { kind: input.sourceKind, url: input.sourceUrl || null, locator: input.locator || null, observedAt, retrievedAt: observedAt },
    observation: input.observation,
    confidence: input.confidence || { level: 'medium', score: null },
    detector: input.detector || null,
    contentTrust: input.contentTrust || 'trusted_metadata',
    expiresAt: input.expiresAt === undefined ? defaultExpiry(input.predicate, input.sourceKind, observedAt) : input.expiresAt,
    status: 'active',
  };
}

const EMAIL_SOURCES: Record<ContactDiscoveryEvidence['source'], [LeadTruthSourceKind, string]> = {
  official_site: ['website', 'is on the website of the business'],
  json_ld: ['website', 'is on the website of the business'],
  directory: ['directory', 'is on the Google listing'],
  social_bio: ['social', 'is on a social profile of the business'],
  link_hub: ['social', 'is on a link page of the business'],
  web_search: ['search', 'is on another page about the business'],
  search: ['search', 'is on another page about the business'],
  hunter: ['search', 'is listed by Hunter for the domain of the business'],
  prospera_inference: ['search', 'was guessed from the domain and confirmed by the mail server'],
};

/** Converts current raw/enrichment fields into stable, auditable observations. */
export function buildLeadTruthClaims(leadId: string, raw: RawLeadData, enrichment?: EnrichmentOutput, observedAt = new Date().toISOString()): LeadTruthClaim[] {
  const claims: LeadTruthClaim[] = [];
  const primarySource = sourceKind(raw);
  const observation = primaryObservation(raw);
  const directoryUrl = observation?.sourceUrl || raw.googleMapsUrl || null;
  const sourceLocator = observation ? [observation.provider || 'unknown', observation.runId, observation.datasetId, observation.datasetItemId].filter(Boolean).join(':') : null;
  const add = (input: Omit<Parameters<typeof makeTruthClaim>[0], 'leadId' | 'observedAt'>) => claims.push(makeTruthClaim({ ...input, leadId, observedAt }));

  add({ domain: 'identity', predicate: 'business_name', value: raw.name, sourceKind: primarySource, sourceUrl: directoryUrl, locator: sourceLocator, observation: `Business name observed as "${raw.name}".`, confidence: { level: 'high', score: 0.99 } });
  add({ domain: 'identity', predicate: 'business_address', value: raw.address, sourceKind: primarySource, sourceUrl: directoryUrl, locator: sourceLocator, observation: `Business address observed as "${raw.address}".`, confidence: { level: 'high', score: 0.95 } });
  if (raw.phone) add({ domain: 'contact', predicate: 'phone_number', value: raw.phone, sourceKind: primarySource, sourceUrl: directoryUrl, observation: 'Phone number was present in the source record.', confidence: { level: 'high', score: 0.95 } });
  if (raw.website) add({ domain: 'identity', predicate: 'official_website', value: raw.website, sourceKind: primarySource, sourceUrl: directoryUrl, observation: 'Website URL was present in the source record.', confidence: { level: 'medium', score: 0.85 } });
  if (raw.category) add({ domain: 'business', predicate: 'business_category', value: raw.category, sourceKind: primarySource, sourceUrl: directoryUrl, observation: `Source categorized the business as "${raw.category}".`, confidence: { level: 'medium', score: 0.8 } });
  if (raw.commercialEligibility) add({ domain: 'eligibility', predicate: 'commercial_eligibility', value: raw.commercialEligibility, sourceKind: 'operator', sourceUrl: directoryUrl, observation: (raw.eligibilityEvidence || raw.eligibilityReasons || []).join('; ') || 'Eligibility classification recorded by the pipeline.', confidence: { level: (raw.eligibilityConfidence || 0) >= 80 ? 'high' : 'medium', score: raw.eligibilityConfidence ? raw.eligibilityConfidence / 100 : null }, contentTrust: 'trusted_metadata' });
  if (raw.socialDiscovery) add({ domain: 'social', predicate: 'social_identity_status', value: raw.socialDiscovery.identityStatus || 'not_verified', sourceKind: 'social', sourceUrl: null, observation: (raw.socialDiscovery.identityEvidence || []).join('; ') || 'Social discovery identity status recorded by the pipeline.', confidence: { level: (raw.socialDiscovery.identityConfidence || 0) >= 80 ? 'high' : 'medium', score: raw.socialDiscovery.identityConfidence ? raw.socialDiscovery.identityConfidence / 100 : null }, contentTrust: 'untrusted_page_content' });

  if (!enrichment) return claims;
  const websiteUrl = raw.website || null;
  if (enrichment.detectedEmail) {
    const found = enrichment.contactDiscovery?.emails?.find((item) => item.value.toLowerCase() === enrichment.detectedEmail!.toLowerCase());
    const [kind, where] = EMAIL_SOURCES[found?.source || 'official_site'];
    add({ domain: 'contact', predicate: 'email_address', value: enrichment.detectedEmail, sourceKind: kind, sourceUrl: found?.sourceUrl || websiteUrl, observation: `This email address ${where}.`, confidence: { level: 'medium', score: 0.8 }, detector: 'contact_research', contentTrust: 'untrusted_page_content' });
  }
  const discoveredPhoneMatch = enrichment.contactDiscovery?.phones?.find((item) => item.value.replace(/\D/g, '').endsWith((raw.phone || '').replace(/\D/g, '').slice(-7)));
  if (discoveredPhoneMatch && raw.phone) add({ domain: 'contact', predicate: 'phone_number', value: raw.phone, sourceKind: 'website', sourceUrl: discoveredPhoneMatch.sourceUrl || websiteUrl, observation: 'The listed phone number was also observed on the official business website.', confidence: { level: 'high', score: 0.9 }, detector: 'phone_entity_match', contentTrust: 'untrusted_page_content' });
  if (enrichment.contactDiscovery?.contactForms?.length) add({ domain: 'contact', predicate: 'contact_form', value: enrichment.contactDiscovery.contactForms, sourceKind: 'website', sourceUrl: websiteUrl, observation: 'An official-site contact or enquiry form was observed.', confidence: { level: 'medium', score: 0.8 }, detector: 'contact_path_detector', contentTrust: 'untrusted_page_content' });
  if (enrichment.contactDiscovery?.whatsappLinks?.length) add({ domain: 'contact', predicate: 'whatsapp_link', value: enrichment.contactDiscovery.whatsappLinks, sourceKind: 'website', sourceUrl: websiteUrl, observation: 'An explicit WhatsApp link was observed on the official business website.', confidence: { level: 'medium', score: 0.8 }, detector: 'whatsapp_link_detector', contentTrust: 'untrusted_page_content' });
  add({ domain: 'website', predicate: 'website_existence', value: enrichment.websiteExistenceStatus || (enrichment.hasWebsite ? 'exists' : 'none'), sourceKind: 'website', sourceUrl: websiteUrl, observation: enrichment.summary || 'Website existence was assessed during enrichment.', confidence: { level: enrichment.websiteExistenceStatus === 'js_rendered_uncertain' ? 'low' : 'medium', score: null }, detector: 'website_enrichment', contentTrust: 'untrusted_page_content' });
  add({ domain: 'website', predicate: 'website_quality', value: enrichment.websiteQuality, sourceKind: 'website', sourceUrl: websiteUrl, observation: `Website quality was classified as "${enrichment.websiteQuality}" during the website audit.`, confidence: { level: 'medium', score: null }, detector: 'website_enrichment', contentTrust: 'untrusted_page_content' });
  if (enrichment.websiteAudit) add({ domain: 'website', predicate: 'website_audit_score', value: enrichment.websiteAudit.score, sourceKind: 'website', sourceUrl: websiteUrl, observation: `Deterministic website audit scored ${enrichment.websiteAudit.score}/100 with ${enrichment.websiteAudit.coverage}% evidence coverage. Deficiencies: ${enrichment.websiteAudit.deficiencies.join('; ') || 'none observed'}.`, confidence: { level: enrichment.websiteAudit.coverage >= 70 ? 'high' : 'medium', score: enrichment.websiteAudit.coverage / 100 }, detector: 'website_audit_score', contentTrust: 'untrusted_page_content' });
  if (enrichment.websiteCrawl) add({ domain: 'website', predicate: 'website_crawl_coverage', value: { provider: enrichment.websiteCrawl.provider, status: enrichment.websiteCrawl.status, pagesInspected: enrichment.websiteCrawl.pagesInspected, pageTypes: enrichment.websiteCrawl.pageTypes }, sourceKind: 'website', sourceUrl: enrichment.websiteCrawl.sourceUrls[0] || websiteUrl, observation: `Website crawl used ${enrichment.websiteCrawl.provider} and inspected ${enrichment.websiteCrawl.pagesInspected} page(s): ${enrichment.websiteCrawl.pageTypes.join(', ') || 'none'}.`, confidence: { level: enrichment.websiteCrawl.status === 'complete' ? 'high' : 'low', score: enrichment.websiteCrawl.status === 'complete' ? 0.9 : 0.4 }, detector: 'website_crawl_coverage', contentTrust: 'untrusted_page_content' });
  if (enrichment.reviewIntelligence?.themes.length) add({ domain: 'commercial', predicate: 'review_intelligence', value: enrichment.reviewIntelligence.themes, sourceKind: 'directory', sourceUrl: directoryUrl, observation: enrichment.reviewIntelligence.themes.map((theme) => `${theme.theme}: ${theme.count} matching reviews`).join('; '), confidence: { level: 'medium', score: Math.max(...enrichment.reviewIntelligence.themes.map((theme) => theme.confidence)) }, detector: 'review_theme_detector', contentTrust: 'untrusted_page_content' });
  if (enrichment.company) add({ domain: 'identity', predicate: 'registered_company', value: enrichment.company.number, sourceKind: 'directory', sourceUrl: enrichment.company.url, observation: `Companies House lists ${enrichment.company.name} as ${enrichment.company.status}.`, confidence: { level: 'high', score: 0.95 }, detector: 'companies_house', contentTrust: 'trusted_metadata' });
  if (raw.decisionMakerResearch) add({ domain: 'contact', predicate: 'decision_maker', value: raw.decisionMakerResearch.name, sourceKind: 'website', sourceUrl: raw.decisionMakerResearch.sourceUrl, observation: raw.decisionMakerResearch.evidence, confidence: { level: 'high', score: raw.decisionMakerResearch.confidence / 100 }, detector: 'owner_name', contentTrust: 'untrusted_page_content' });
  const bookingKnown = enrichment.bookingDetectionStatus !== 'uncertain' && enrichment.hasBookingOrPayment !== undefined;
  if (bookingKnown) add({ domain: 'website', predicate: 'booking_capability', value: enrichment.hasBookingOrPayment ? 'detected' : 'not_detected', polarity: enrichment.hasBookingOrPayment ? 'observed' : 'not_observed', sourceKind: 'website', sourceUrl: websiteUrl, observation: enrichment.hasBookingOrPayment ? 'A booking, scheduling, ordering, or payment feature was detected.' : 'No booking CTA, booking form, scheduling provider, or ordering feature was detected in the captured pages.', confidence: { level: enrichment.hasBookingOrPayment ? 'high' : 'medium', score: null }, detector: 'booking_feature_detector', contentTrust: 'untrusted_page_content' });
  if (enrichment.sslStatus) add({ domain: 'technology', predicate: 'ssl_status', value: enrichment.sslStatus, sourceKind: 'website', sourceUrl: websiteUrl, observation: `SSL status was detected as "${enrichment.sslStatus}".`, confidence: { level: 'high', score: null }, detector: 'ssl_detector', contentTrust: 'untrusted_page_content' });
  if (enrichment.mobileDetectionStatus || enrichment.mobileOptimizedHint !== undefined) add({ domain: 'technology', predicate: 'mobile_optimization', value: enrichment.mobileDetectionStatus || (enrichment.mobileOptimizedHint ? 'responsive' : 'not_detected'), sourceKind: 'website', sourceUrl: websiteUrl, observation: 'Mobile optimization was assessed from the captured website.', confidence: { level: enrichment.mobileDetectionStatus === 'uncertain' ? 'low' : 'medium', score: null }, detector: 'mobile_detector', contentTrust: 'untrusted_page_content' });
  if (enrichment.detectedSocials?.length) add({ domain: 'social', predicate: 'detected_social_platforms', value: enrichment.detectedSocials, sourceKind: 'website', sourceUrl: websiteUrl, observation: `Detected social platforms: ${enrichment.detectedSocials.join(', ')}.`, confidence: { level: 'medium', score: null }, contentTrust: 'untrusted_page_content' });
  if (enrichment.detectedAdSpend) add({ domain: 'commercial', predicate: 'marketing_instrumentation', value: true, sourceKind: 'website', sourceUrl: websiteUrl, observation: 'The website measures clicks from paid ads.', confidence: { level: 'medium', score: 0.7 }, detector: 'marketing_instrumentation_detector', contentTrust: 'untrusted_page_content' });
  if (enrichment.hiringSignal) add({ domain: 'commercial', predicate: 'hiring_signal', value: true, sourceKind: 'website', sourceUrl: websiteUrl, observation: 'The website says that the business is hiring.', confidence: { level: 'medium', score: 0.65 }, detector: 'hiring_signal_detector', contentTrust: 'untrusted_page_content' });
  return claims;
}

export function activeTruthClaims(claims: LeadTruthClaim[], now = new Date()): LeadTruthClaim[] {
  return claims.filter((claim) => claim.status === 'active' && (!claim.expiresAt || new Date(claim.expiresAt).getTime() >= now.getTime()));
}

const corroborationRules: Record<string, { minSources: number; sourceTypes: LeadTruthSourceKind[] }> = {
  phone_number: { minSources: 2, sourceTypes: ['directory', 'website', 'social'] },
  official_website: { minSources: 2, sourceTypes: ['directory', 'website', 'social', 'search'] },
  business_name: { minSources: 2, sourceTypes: ['directory', 'website', 'social', 'search'] },
  business_address: { minSources: 2, sourceTypes: ['directory', 'website', 'operator'] },
};

function sameClaimValue(left: unknown, right: unknown): boolean {
  return JSON.stringify(left) === JSON.stringify(right);
}

function sourceGroup(claim: LeadTruthClaim): string {
  try {
    const host = claim.source.url ? new URL(claim.source.url).hostname.replace(/^www\./, '').toLowerCase() : '';
    if (host) return `${claim.source.kind}:${host}`;
  } catch { /* use the source kind when the URL is not parseable */ }
  return `${claim.source.kind}:${claim.source.locator || 'unknown'}`;
}

/** Reports corroboration without treating copied sources as independent. */
export function assessClaimCorroboration(claim: LeadTruthClaim, allClaims: LeadTruthClaim[]) {
  const rule = corroborationRules[claim.predicate];
  if (!rule) return { required: false, corroborated: true, supportingClaims: [], confidence: claim.confidence.score ?? 0.5 };
  const sources = new Set<string>([sourceGroup(claim)]);
  const now = Date.now();
  const supportingClaims = allClaims.filter((candidate) =>
    candidate.id !== claim.id &&
    candidate.status === 'active' &&
    (!candidate.expiresAt || Date.parse(candidate.expiresAt) >= now) &&
    candidate.predicate === claim.predicate &&
    sameClaimValue(candidate.value, claim.value) &&
    rule.sourceTypes.includes(candidate.source.kind) &&
    !sources.has(sourceGroup(candidate))
  );
  supportingClaims.forEach((candidate) => sources.add(sourceGroup(candidate)));
  const corroborated = sources.size >= rule.minSources;
  return {
    required: true,
    corroborated,
    supportingClaims,
    confidence: Math.min(0.99, (claim.confidence.score ?? 0.5) + Math.max(0, sources.size - 1) * 0.15),
  };
}

export function hasStaleCriticalEvidence(raw: RawLeadData, now = new Date(), maxAgeDays = 90): boolean {
  const observations = raw.sourceObservations || [];
  if (!observations.length) return false;
  const cutoff = now.getTime() - maxAgeDays * 86400000;
  return observations.some((observation) => Date.parse(observation.observedAt) < cutoff);
}

/** The claims that a text rests on: at least two of their words appear in it. */
export function evidenceIdsForText(text: string, claims: LeadTruthClaim[]): string[] {
  const words = new Set(String(text || '').toLowerCase().match(/[a-z0-9]{4,}/g) || []);
  if (!words.size) return [];
  return claims.filter((claim) => {
    const claimWords = new Set(`${claim.predicate} ${claim.observation} ${JSON.stringify(claim.value)}`.toLowerCase().match(/[a-z0-9]{4,}/g) || []);
    return [...words].filter((word) => claimWords.has(word)).length >= 2;
  }).map((claim) => claim.id);
}
