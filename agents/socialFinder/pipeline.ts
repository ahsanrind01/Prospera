import { RawLeadData } from '../../src/types';
import { logger } from '../../lib/core/logger';
import { normalizeName } from '../../lib/leadEngine/dedupe';
import {
  ExtractedProfileCandidate,
  EvaluatedSocialCandidate,
  SocialDiscoveryList,
} from './types';
import { extractContactsFromBioAndLinks } from './linkParser';
import { buildSocialDiscoveryQueryPlan } from './queryPlan';
import { executeSocialSearch } from './searchFetcher';
import { evaluateCandidateIdentity } from './heuristics';

/**
 * Searches for social-first businesses across Instagram and Facebook Pages.
 * Extracts classified contact routes, verifies activity, and preserves near-misses.
 */
export async function discoverSocialFirstLeads(
  category: string,
  city: string,
  limit: number = 4,
  country?: string
): Promise<SocialDiscoveryList> {
  logger.info({ category, city, country, limit }, '[SocialFinder] Executing Social-First Discovery pass (Instagram + Facebook)');

  const [instaQueries, fbQueries] = await Promise.all([
    buildSocialDiscoveryQueryPlan('instagram', category, city, country),
    buildSocialDiscoveryQueryPlan('facebook', category, city, country),
  ]);

  const rawCandidates: ExtractedProfileCandidate[] = [];
  const failures: Array<{ query: string; provider: string; error: string }> = [];

  // Execute query plans concurrently
  const queryExecutions = [
    ...instaQueries.map(async (q) => {
      try {
        const results = await executeSocialSearch(q, 'instagram');
        rawCandidates.push(...results);
      } catch (err: any) {
        failures.push({ query: q, provider: 'web_search', error: err.message });
      }
    }),
    ...fbQueries.map(async (q) => {
      try {
        const results = await executeSocialSearch(q, 'facebook');
        rawCandidates.push(...results);
      } catch (err: any) {
        failures.push({ query: q, provider: 'web_search', error: err.message });
      }
    }),
  ];

  await Promise.all(queryExecutions);

  // Deduplicate by platform + handle
  const seenIdentities = new Set<string>();
  const uniqueCandidates: ExtractedProfileCandidate[] = [];

  for (const c of rawCandidates) {
    const key = `${c.platform}:${c.handle.toLowerCase()}`;
    if (!seenIdentities.has(key)) {
      seenIdentities.add(key);
      uniqueCandidates.push(c);
    }
  }

  // Evaluate candidate contacts, activity, and identity signals
  const evaluatedList: EvaluatedSocialCandidate[] = await Promise.all(
    uniqueCandidates.map(async (c) => {
      const contacts = await extractContactsFromBioAndLinks(c.bioText, c.externalUrls, city);
      return evaluateCandidateIdentity(c, contacts, category, city);
    })
  );

  // Sort by rank score (active > stale, contact-rich > sparse)
  evaluatedList.sort((a, b) => b.rankScore - a.rankScore);

  const acceptedLeads: RawLeadData[] = [];
  const nearMisses: Array<{ candidate: RawLeadData; reason: string }> = [];

  for (const evaluated of evaluatedList) {
    const c = evaluated.candidate;
    const contacts = evaluated.contacts;

    const lead: RawLeadData = {
      placeId: `social_disc_${city.toLowerCase().replace(/\s+/g, '_')}_${c.platform}_${c.handle}`,
      name: c.name,
      address: '', // Strictly empty when unobserved; never city!
      phone: contacts.directPhone || contacts.directWhatsApp || '',
      email: contacts.directEmail || undefined,
      website: contacts.directWebsite || null,
      // Search context is not observed business location.
      city: '',
      searchCityContext: city,
      requestedCategory: category,
      category,
      categoryUnverified: true,
      candidateState: 'identity_pending',
      verificationStatus: 'social_unverified',
      verificationReasons: [
        `Discovered through ${c.platform === 'instagram' ? 'Instagram' : 'Facebook'} social search; operating status requires verification`,
      ],
      isSynthetic: false,
      isEstimatedFromHeuristic: false,
      estimatedPopularity: null,
      socialDiscovery: {
        platform: c.platform,
        instagramHandle: c.platform === 'instagram' ? c.handle : null,
        facebookHandle: c.platform === 'facebook' ? c.handle : null,
        facebookPageUrl: c.platform === 'facebook' ? c.url : null,
        instagramFollowerEstimate: c.followerEstimate,
        hasLinktree: c.hasLinktree,
        discoverySource: 'social_first',
        identityStatus: evaluated.isAccepted ? 'probable' : 'uncertain',
        identityConfidence: evaluated.isAccepted ? 60 : 40,
        identityEvidence: [
          `Discovered via ${c.platform} query`,
          evaluated.signals.geoMatch ? `City token observed in snippet; address verification pending` : `City unconfirmed in snippet`,
          evaluated.signals.contactSignal ? `Direct contact routes discovered (${contacts.contactLinks.length})` : 'No direct contacts found',
        ],
        activityStatus: c.activityStatus,
        lastActivityDate: c.lastPostDate,
        extractedBio: c.bioText,
        extractedContactLinks: contacts.contactLinks,
      },
      socialProfileCandidates: [{
        platform: c.platform,
        handle: c.handle,
        profileUrl: c.profileUrl || c.url,
        canonicalUrl: c.profileUrl || c.url,
        bio: c.bioText,
        followerCount: c.followerCount,
        activityStatus: c.activityStatus === 'stale' ? 'dormant' : c.activityStatus,
        identityStatus: evaluated.isAccepted ? 'probable' : 'uncertain',
        identityConfidence: evaluated.isAccepted ? 75 : 40,
        identityScoreSemantics: 'uncalibrated_evidence_score',
        lookupState: 'candidate_found',
        dataSource: 'web_search_estimate',
        sourceTrust: 'search',
      }],
      // A city token in a social snippet is not address verification.
      geographyStatus: 'unverified',
      categoryMatchStatus: 'unverified',
      discoverySources: ['social_first'],
      discoveryEvidence: [c.snippet, `${c.platform} profile: ${c.url}`, ...contacts.contactLinks.map((l) => `${l.type}: ${l.url}`)].filter(
        Boolean
      ),
      discoveryQuery: `${c.platform} discovery for ${category} in ${city}`,
    };

    if (evaluated.isAccepted) {
      acceptedLeads.push(lead);
    } else if (evaluated.nearMissReason) {
      nearMisses.push({ candidate: lead, reason: evaluated.nearMissReason });
    }
  }

  const selected = acceptedLeads.slice(0, limit) as SocialDiscoveryList;
  selected.nearMisses = nearMisses.slice(0, 10);
  selected.failures = failures;

  logger.info(
    { acceptedCount: selected.length, nearMissCount: selected.nearMisses.length },
    '[SocialFinder] Social discovery pass complete'
  );

  return selected;
}

/**
 * Supplemental social enrichment for existing leads without a website.
 * Discovers if an active Instagram presence exists for the business name & city.
 */
export async function enrichLeadWithSocialPresence(lead: RawLeadData): Promise<RawLeadData> {
  const freshCompleteAudit = (lead.socialProfiles || []).some((profile) => {
    const observedAt = profile.scrapedAt ? Date.parse(profile.scrapedAt) : NaN;
    return (profile.identityStatus === 'matched' || profile.identityStatus === 'operator_verified') &&
      Number.isFinite(observedAt) && Date.now() - observedAt <= 90 * 86400000 &&
      Boolean(profile.profileUrl || profile.canonicalUrl) && profile.lookupState === 'scraped';
  });
  if (freshCompleteAudit) return lead;

  const cityName = lead.city || lead.searchCityContext || '';
  const query = `site:instagram.com "${lead.name}" "${cityName}" -inurl:p/ -inurl:reel/`;

  try {
    const profiles = await executeSocialSearch(query, 'instagram', 'lookup');

    if (profiles.length > 0) {
      const leadName = normalizeName(lead.name);
      const ranked = profiles
        .map((profile) => {
          const profileName = normalizeName(profile.name);
          const stopwords = new Set(['the', 'and', 'of', 'for', 'official', 'clinic', 'studio', 'house', 'business', 'company']);
          const leadTokens = (leadName.match(/[a-z0-9]{3,}/g) || []).filter((token) => !stopwords.has(token));
          const profileTokens = (profileName.match(/[a-z0-9]{3,}/g) || []).filter((token) => !stopwords.has(token));
          const tokenOverlap = leadTokens.filter((token) => profileTokens.includes(token)).length;
          const bio = `${profile.bioText} ${profile.externalUrls.join(' ')}`;
          const phoneMatch = lead.phone && profile.snippet.replace(/\D/g, '').slice(-7) === lead.phone.replace(/\D/g, '').slice(-7);
          const domainMatch = Boolean(lead.website && profile.externalUrls.some((url) => {
            try { return new URL(url).hostname.replace(/^www\./i, '') === new URL(lead.website!).hostname.replace(/^www\./i, ''); } catch { return false; }
          }));
          const geoMatch = cityName.length >= 3 && bio.toLowerCase().includes(cityName.toLowerCase());
          const nameMatch = tokenOverlap >= 2 || (leadTokens.length === 1 && tokenOverlap === 1);
          const independentSignals = Number(nameMatch) + Number(geoMatch) + Number(phoneMatch) + Number(domainMatch);
          return { profile, nameMatch, tokenOverlap, phoneMatch, domainMatch, geoMatch, independentSignals };
        })
        .sort((a, b) => Number(Boolean(b.domainMatch)) - Number(Boolean(a.domainMatch)) || Number(Boolean(b.phoneMatch)) - Number(Boolean(a.phoneMatch)) || b.independentSignals - a.independentSignals || b.tokenOverlap - a.tokenOverlap);

      const selected = ranked[0];
      if (!selected || selected.independentSignals < 2 || (!selected.domainMatch && !selected.phoneMatch && selected.independentSignals < 2)) return lead;

      const topProfile = selected.profile;
      const contacts = await extractContactsFromBioAndLinks(topProfile.bioText, topProfile.externalUrls, cityName);

      const identityConfidence = selected.domainMatch || selected.phoneMatch ? 80 : 55;
      const identityStatus = (selected.domainMatch || selected.phoneMatch) || (selected.nameMatch && selected.geoMatch) ? 'matched' : 'probable';

      return {
        ...lead,
        phone: lead.phone || contacts.directPhone || contacts.directWhatsApp || '',
        website: lead.website || contacts.directWebsite || null,
        socialDiscovery: {
          platform: 'instagram',
          instagramHandle: topProfile.handle,
          profileUrl: topProfile.profileUrl || topProfile.url,
          sourceUrl: topProfile.sourceUrl || topProfile.url,
          instagramFollowerEstimate: topProfile.followerEstimate,
          hasLinktree: topProfile.hasLinktree,
          discoverySource: 'social_first',
          identityStatus,
          identityConfidence,
          identityEvidence: [
            'Profile was found through a business-name and city search',
            selected.nameMatch ? 'Search result name is consistent with the lead name' : 'Only weak name-token overlap found; ownership is unverified',
          ],
          activityStatus: topProfile.activityStatus === 'stale' ? 'stale' : topProfile.activityStatus,
          lastActivityDate: topProfile.lastPostDate,
          extractedBio: topProfile.bioText,
          extractedContactLinks: contacts.contactLinks,
        },
      };
    }

    return lead;
  } catch {
    return lead;
  }
}
