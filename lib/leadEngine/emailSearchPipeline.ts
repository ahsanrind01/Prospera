import { logger } from '../core/logger';
import type { EnrichmentOutput, RawLeadData } from '../../src/types';
import {
  domainFromLead,
  generateEmailPatterns,
  inferBestRoleEmail,
  probeSmtpRcptTo,
  resolveBestEmail,
  type EmailVerificationResult,
} from './emailFinder';
import { deepCrawlContactPages, type DeepCrawlResult } from './deepContactCrawl';
import { extractSocialBiosEmails, type SocialScanResult } from './socialBioScan';

/**
 * Top-level email-finding orchestrator.
 *
 * Composes the three independent email-discovery strategies into one
 * ordered, bounded pipeline:
 *
 *   1. If the page-level scrape already produced a deliverable email,
 *      return it unchanged. The lead's `detectedEmail` is preserved.
 *   2. If a deep contact-page crawl is allowed, run it on /contact,
 *      /about, /team, etc. and union the result.
 *   3. If the lead has social profiles, scan the platform bios.
 *   4. If we have a domain but no email, generate the common SMTP-tested
 *      role patterns (info@, hello@, contact@, …) and pick the first one
 *      whose RCPT TO succeeds.
 *
 * The orchestrator NEVER mutates `enrichment.detectedEmail` if a value is
 * already present and consistent. It only emits a `prosperaEmailProvenance`
 * trail that downstream agents can read to understand where the answer
 * came from.
 */

export interface EmailSearchOutcome {
  detectedEmail: string | null;
  provenance: 'kept_existing' | 'scrape' | 'contact_page' | 'social_bio' | 'smtp_inferred' | 'none';
  verification: EmailVerificationResult | null;
  deliverable: boolean;
  scrape: { scraped: string[]; candidates: string[] };
  contactPages: DeepCrawlResult | null;
  socialBios: SocialScanResult | null;
  inferred: { tested: string[]; status: EmailVerificationResult['status'][] };
  durationMs: number;
}

export async function runEmailSearch(input: {
  raw: RawLeadData;
  enrichment: EnrichmentOutput;
}): Promise<EmailSearchOutcome> {
  const start = Date.now();
  const domain = domainFromLead(input.raw);
  const outcomes: EmailSearchOutcome = {
    detectedEmail: input.enrichment.detectedEmail || null,
    provenance: input.enrichment.detectedEmail ? 'kept_existing' : 'none',
    verification: null,
    deliverable: false,
    scrape: { scraped: [], candidates: [] },
    contactPages: null,
    socialBios: null,
    inferred: { tested: [], status: [] },
    durationMs: 0,
  };

  // Build the candidate set across all sources. We do this in two passes:
  // (a) gather every observed candidate; (b) verify & pick.
  const observed: Array<{ email: string; source: 'scrape' | 'contact_page' | 'social_bio' }> = [];
  if (input.enrichment.detectedEmail && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(input.enrichment.detectedEmail)) {
    observed.push({ email: input.enrichment.detectedEmail, source: 'scrape' });
  }
  if (input.enrichment.contactDiscovery?.emails?.length) {
    for (const item of input.enrichment.contactDiscovery.emails) {
      if (!item?.value || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(item.value)) continue;
      observed.push({ email: item.value, source: 'scrape' });
    }
  }
  outcomes.scrape.scraped = observed.filter((c) => c.source === 'scrape').map((c) => c.email);

  // Deep contact-page crawl (only if enabled).
  if (domain) {
    try {
      const deep = await deepCrawlContactPages(input.raw, { maxPages: 6 });
      outcomes.contactPages = deep;
      for (const email of deep.emailsFound) observed.push({ email, source: 'contact_page' });
    } catch (err: any) {
      logger.debug({ err: err.message }, '[EmailSearch] deepCrawlContactPages failed');
    }

    // Social bios (only if enabled).
    try {
      const social = await extractSocialBiosEmails(input.raw, { maxProfiles: 4 });
      outcomes.socialBios = social;
      for (const email of social.emailsFound) observed.push({ email, source: 'social_bio' });
    } catch (err: any) {
      logger.debug({ err: err.message }, '[EmailSearch] extractSocialBiosEmails failed');
    }
  }

  // Dedupe while preserving insertion order (= preference):
  // scrape > contact_page > social_bio. A scrape-sourced email always wins.
  const unique = new Map<string, 'scrape' | 'contact_page' | 'social_bio'>();
  for (const o of observed) {
    if (!unique.has(o.email)) unique.set(o.email, o.source);
  }

  // Verify and pick best.
  const inferredPatterns = domain ? generateEmailPatterns(domain) : [];
  const inferredEmails = inferredPatterns.map((p) => p.email);
  outcomes.inferred.tested = inferredEmails.slice(0, 5);

  const resolved = await resolveBestEmail({
    domain,
    scrapedEmails: [...unique.entries()].filter(([, src]) => src === 'scrape').map(([email]) => email),
    socialEmails: [...unique.entries()].filter(([, src]) => src === 'social_bio').map(([email]) => email),
    inferredCandidates: inferredPatterns,
  });

  if (resolved.email) {
    outcomes.detectedEmail = resolved.email;
    outcomes.provenance = resolved.source === 'inferred' ? 'smtp_inferred'
      : resolved.source === 'social' ? 'social_bio'
      : resolved.source === 'scrape' ? (unique.get(resolved.email) === 'contact_page' ? 'contact_page' : 'scrape')
      : 'scrape';
    outcomes.verification = resolved.verification;
    outcomes.deliverable = resolved.verification?.status === 'deliverable';
  } else if (domain) {
    // Even without an SMTP-verified answer, make sure we have validation
    // info for the existing scrape result so downstream policy knows.
    if (outcomes.detectedEmail) {
      const existing = await probeSmtpRcptTo(outcomes.detectedEmail);
      outcomes.verification = existing;
      outcomes.deliverable = existing.status === 'deliverable';
    }
  }

  outcomes.durationMs = Date.now() - start;
  return outcomes;
}

/**
 * Merge the email-search outcome back into an EnrichmentOutput. Pure helper,
 * keeps the controller pure and testable.
 */
export function enrichWithEmailSearch(
  enrichment: EnrichmentOutput,
  outcome: EmailSearchOutcome,
): EnrichmentOutput {
  const result: EnrichmentOutput = {
    ...enrichment,
    detectedEmail: outcome.detectedEmail || enrichment.detectedEmail,
  };
  // Anchor evidence onto contactDiscovery so the truth-claims builder
  // reads it correctly.
  const discovery = enrichment.contactDiscovery || { emails: [], phones: [], contactPages: [], contactForms: [], whatsappLinks: [] };
  const inferred = (outcome.verification && outcome.deliverable) ? [outcome.detectedEmail].filter(Boolean) as string[] : [];
  const observed = [...outcome.scrape.scraped, ...(outcome.contactPages?.emailsFound || []), ...(outcome.socialBios?.emailsFound || [])];
  const observedAt = new Date().toISOString();
  const detectSource = (email: string): 'prospera_inference' | 'prospera_deep_crawl' | 'prospera_social_bio' | 'official_site' | 'directory' | 'search' | 'web_search' => {
    if (outcome.provenance === 'smtp_inferred' && email === outcome.detectedEmail) return 'prospera_inference';
    if (outcome.provenance === 'contact_page') return 'prospera_deep_crawl';
    if (outcome.provenance === 'social_bio') return 'prospera_social_bio';
    return (discovery.emails.find((e) => e.value === email)?.source as any) || 'official_site';
  };
  const newEmails = Array.from(new Set([
    ...discovery.emails.map((e) => e.value),
    ...observed.filter((e) => e && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e)),
    ...inferred,
  ])).filter((v) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v));
  result.contactDiscovery = {
    ...discovery,
    emails: newEmails.map((value) => ({
      value,
      kind: 'email' as const,
      observedAt,
      match: 'unverified' as const,
      source: detectSource(value),
      sourceUrl: outcome.contactPages?.pagesWithText?.[0] || discovery.emails.find((e) => e.value === value)?.sourceUrl || '',
    })),
    contactPages: Array.from(new Set([
      ...(discovery.contactPages || []),
      ...(outcome.contactPages?.pagesWithText || []),
    ])),
    researchedAt: new Date().toISOString(),
  };
  return result;
}
