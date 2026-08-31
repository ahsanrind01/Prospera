import { RawLeadData } from '../../src/types';
import { logger } from '../../lib/core/logger';
import { normalizeName, normalizeE164Phone, normalizeAddress, normalizePhone, normalizeWebsiteHost } from '../../lib/leadEngine/dedupe';
import { discoverWebSearchLeads } from '../webSearchFinder';
import { enrichLeadWithApifySocial, selectSocialLinksForScrape } from '../socialEnrichment';
import { findSocialHandles } from '../socialEnrichment/lib/apifySocialClient';
import { canonicalizeWebsiteUrl } from '../enrichment/lib/websiteUrl';
import { getFinderThresholds } from './lib/finderConfig';
import { FinderInput } from './types';

/**
 * Targeted Web Corroboration:
 * Runs 1 targeted search only for promising candidates missing website or phone.
 * Requires at least TWO independent matching signals before merging.
 */
export async function corroborateMissingSignals(
  candidates: RawLeadData[],
  city: string,
  country: string,
  onProgress?: FinderInput['onProgress']
): Promise<RawLeadData[]> {
  const needsCorroboration = candidates.filter((c) =>
    c.commercialEligibility !== 'excluded' &&
    (!c.website || !c.phone) &&
    (c.geographyStatus === 'verified' || c.geographyStatus === 'probable') &&
    (c.categoryConfidence || 0) >= 0.6
  ).slice(0, 5);

  if (needsCorroboration.length === 0) return candidates;

  onProgress?.(`Running targeted web corroboration for ${needsCorroboration.length} candidate(s) missing website/phone...`, {
    provider: 'web_corroboration',
    count: needsCorroboration.length,
  });

  const updatedMap = new Map<string, RawLeadData>();
  for (const cand of needsCorroboration) {
    try {
      const searchResults = await discoverWebSearchLeads(cand.name, cand.address || city, 3, onProgress, country);
      for (const webRes of searchResults) {
        const nameMatches = normalizeName(webRes.name) === normalizeName(cand.name) ||
          normalizeName(webRes.name).includes(normalizeName(cand.name)) ||
          normalizeName(cand.name).includes(normalizeName(webRes.name));

        const addressMatches = Boolean(cand.address && webRes.address && normalizeAddress(cand.address) === normalizeAddress(webRes.address));
        const phoneMatches = Boolean(cand.phone && webRes.phone && normalizePhone(cand.phone) === normalizePhone(webRes.phone));
        const domainMatches = Boolean(cand.website && webRes.website && normalizeWebsiteHost(cand.website) === normalizeWebsiteHost(webRes.website));

        // Name + city is not independent corroboration: both can originate
        // from the same directory query and common names collide. Promotion
        // requires the business name plus a strong second identity axis.
        const hasStrongIndependentIdentityAxis = addressMatches || phoneMatches || domainMatches;
        if (nameMatches && hasStrongIndependentIdentityAxis) {
          const canonicalWeb = canonicalizeWebsiteUrl(webRes.website);
          if (!cand.website && canonicalWeb) {
            cand.website = canonicalWeb;
            cand.discoveryEvidence = Array.from(new Set([...(cand.discoveryEvidence || []), canonicalWeb]));
            logger.info({ name: cand.name, website: canonicalWeb }, '[Finder] Corroborated website with 2-signal match');
          }
          if (!cand.phone && webRes.phone) {
            cand.phone = normalizeE164Phone(webRes.phone, country || cand.city);
            cand.discoveryEvidence = Array.from(new Set([...(cand.discoveryEvidence || []), cand.phone]));
            logger.info({ name: cand.name, phone: cand.phone }, '[Finder] Corroborated phone with 2-signal match');
          }
          break;
        }
      }
      updatedMap.set(cand.placeId, cand);
    } catch (err: any) {
      logger.warn({ err: err.message, name: cand.name }, '[Finder] Targeted corroboration failed for candidate');
    }
  }

  return candidates.map((c) => updatedMap.get(c.placeId) || c);
}

export async function enrichTopSocialCandidates(leads: RawLeadData[], limit: number, onProgress?: FinderInput['onProgress']): Promise<RawLeadData[]> {
  const thresholds = getFinderThresholds();
  const maxProfiles = Math.max(1, Math.min(Number(process.env.INSTALOADER_MAX_PROFILES_PER_RUN || 5), 10));
  const eligibleIndexes = leads
    .map((lead, index) => ({ lead, index }))
    .filter(({ lead }) => {
      if (lead.geographyStatus !== 'verified' || lead.commercialEligibility === 'excluded') return false;
      if ((lead.prequalificationScore || 0) < thresholds.socialEnrichmentScore) return false;
      const handles = findSocialHandles(lead);
      return Boolean(handles.instagram || handles.facebook || selectSocialLinksForScrape(lead).length);
    })
    .slice(0, Math.min(maxProfiles, Math.max(1, limit * 2)));

  const enriched = [...leads];
  if (eligibleIndexes.length > 0) {
    onProgress?.(`Checking social profiles for ${eligibleIndexes.length} candidate(s).`, { provider: 'apify_social', candidates: eligibleIndexes.length });
  }
  for (const { lead, index } of eligibleIndexes) {
    onProgress?.(`Checking social presence for "${lead.name}"…`, { provider: 'apify_social', leadName: lead.name });
    enriched[index] = await enrichLeadWithApifySocial(lead, {
      priority: (lead.prequalificationScore || 0) >= thresholds.socialPriorityScore ? 'P1' : 'P2',
    });
  }
  if (eligibleIndexes.length > 0) onProgress?.('Social profile checks completed.', { provider: 'apify_social', candidates: eligibleIndexes.length });
  return enriched;
}
