import { EnrichmentEvidence, RawLeadData } from '../../src/types';
import { ScrapedSignals } from './types';

export function inferClaimType(claim: string): 'observed_fact' | 'inference' | 'hypothesis' {
  if (/\b(may|might|could|likely|potential|appears|suggests)\b/i.test(claim)) return 'hypothesis';
  if (/\b(therefore|means|relies|causes|results|indicates)\b/i.test(claim)) return 'inference';
  return 'observed_fact';
}

export function claimHasUnsupportedPromise(text: string): boolean {
  return /\b(?:guarantee|will definitely|\d+%|\d+x|\d+ times|\$\s?\d+|revenue|customers? gained|customers? lost|competitors? (?:are|will)|pays for itself)\b/i.test(text);
}

export function normalizeEvidenceItems(
  items: unknown,
  scraped: ScrapedSignals,
  lead: RawLeadData
): EnrichmentEvidence[] {
  if (!Array.isArray(items)) return [];
  const observedCorpus = [
    lead.name,
    lead.category,
    lead.address,
    lead.website,
    scraped.websiteExistenceStatus,
    scraped.sslStatus,
    scraped.rawTextSample,
    ...scraped.heuristicFlags,
    ...scraped.detectedSocials,
    scraped.detectedEmail,
    scraped.seoData.title,
    scraped.seoData.metaDescription,
    scraped.seoData.h1,
  ].filter(Boolean).join(' ').toLowerCase();
  return items.map((item: any) => {
    const claim = String(item?.claim || '').trim();
    const evidence = String(item?.evidence || '').trim();
    const source = String(item?.source || 'enrichment_audit').trim();
    if (!claim || !evidence || claimHasUnsupportedPromise(`${claim} ${evidence}`)) return null;
    const claimTokens = (claim.toLowerCase().match(/[a-z0-9]{4,}/g) || []).filter((t: string) => !['website', 'business', 'detected', 'present'].includes(t));
    const overlap = claimTokens.filter((token: string) => observedCorpus.includes(token)).length;
    const evidenceTokens = new Set(evidence.toLowerCase().match(/[a-z0-9]{4,}/g) || []);
    // A generated evidence item must be anchored to at least two observed
    // terms and the evidence text must share a meaningful claim term;
    // otherwise unrelated snippets elsewhere on the page can accidentally
    // validate a claim.
    if (overlap < Math.min(2, claimTokens.length || 2) || !claimTokens.some((token: string) => evidenceTokens.has(token))) return null;
    return {
      claim,
      claimType: inferClaimType(claim),
      category: ['technical', 'mobile', 'conversion', 'trust', 'local_seo', 'commercial'].includes(item?.category) ? item.category : 'technical',
      evidence,
      source,
      sourceUrl: typeof item?.sourceUrl === 'string' && /^https?:\/\//i.test(item.sourceUrl) ? item.sourceUrl : null,
      observedAt: new Date().toISOString(),
      detector: 'enrichment_post_validation',
      confidence: ['low', 'medium', 'high'].includes(item?.confidence) ? item.confidence : 'low',
    } as EnrichmentEvidence;
  }).filter(Boolean) as EnrichmentEvidence[];
}
