import { RawLeadData } from '../src/types';
import { logger } from '../lib/logger';
import { apifyBudgetTracker } from '../lib/apifyBudgetTracker';
import {
  findSocialHandles,
  scrapeInstagramProfile,
  scrapeFacebookPage,
} from '../lib/apifySocialClient';
import { scrapeInstagramProfileLocal } from '../lib/instaloaderClient';
import { normalizeName, normalizeWebsiteHost } from '../lib/dedupe';

function profileIdentityAssessment(
  lead: RawLeadData,
  handle: string,
  profile: { bio?: string; externalUrl?: string },
  directlyLinked: boolean
): { status: 'matched' | 'uncertain' | 'mismatched'; confidence: number; evidence: string[] } {
  const nameTokens = normalizeName(lead.name || '').match(/[a-z0-9]{4,}/g) || [];
  // Do not include the handle itself in name matching. Search handles often
  // resemble the business name and would otherwise manufacture evidence.
  const text = `${profile.bio || ''} ${profile.externalUrl || ''}`.toLowerCase();
  const matchedNameTokens = nameTokens.filter((token) => text.includes(token));
  const cityName = (lead.city || lead.address || '').split(',')[0].trim().toLowerCase();
  const cityMatch = cityName.length >= 3 && text.includes(cityName);
  let websiteMatch = false;
  if (lead.website && profile.externalUrl) {
    try {
      websiteMatch = normalizeWebsiteHost(profile.externalUrl) === normalizeWebsiteHost(lead.website);
    } catch {
      websiteMatch = false;
    }
  }
  const exactNameInBio = normalizeName(profile.bio || '').includes(normalizeName(lead.name || ''));
  const independentSignals = [directlyLinked, websiteMatch, exactNameInBio, matchedNameTokens.length >= 2 && cityMatch].filter(Boolean).length;
  let confidence = 10;
  if (directlyLinked) confidence = 100;
  else if (websiteMatch && (exactNameInBio || cityMatch)) confidence = 95;
  else if (exactNameInBio && cityMatch) confidence = 88;
  else if (matchedNameTokens.length >= 2 && cityMatch) confidence = 82;
  else if (matchedNameTokens.length >= 2 || cityMatch) confidence = 45;
  else if (matchedNameTokens.length === 1) confidence = 30;
  const evidence = [
    directlyLinked ? 'Instagram handle was directly linked by the lead source' : '',
    matchedNameTokens.length ? `Profile text matched business-name token(s): ${matchedNameTokens.join(', ')}` : '',
    cityMatch ? `Profile text references target city: ${cityName}` : '',
    websiteMatch ? 'Profile external URL matches the lead website domain' : '',
  ].filter(Boolean);
  return {
    status: confidence >= 80 && independentSignals >= 1 ? 'matched' : confidence >= 25 ? 'uncertain' : 'mismatched',
    confidence: Math.min(100, confidence),
    evidence,
  };
}

function attachInstagramProfile(lead: RawLeadData, profile: any, source: 'apify' | 'instaloader_local', handle: string): RawLeadData {
  const assessment = profileIdentityAssessment(
    lead,
    handle,
    profile,
    Boolean(lead.website && /instagram\.com\//i.test(lead.website))
  );
  return {
    ...lead,
    sourceObservations: [
      ...(lead.sourceObservations || []),
      {
        sourceKind: 'instagram',
        provider: source,
        sourceUrl: `https://www.instagram.com/${handle.replace(/^@/, '')}/`,
        observedAt: new Date().toISOString(),
      },
    ],
    socialProfile: {
      platform: 'instagram',
      handle,
      followerCount: profile.followerCount,
      bio: profile.bio,
      isVerified: profile.isVerified,
      lastPostDate: profile.lastPostDate,
      linkedWebsiteOrContact: profile.externalUrl,
      dataSource: source,
      identityStatus: assessment.status,
      identityConfidence: assessment.confidence,
      identityEvidence: assessment.evidence,
      scrapedAt: new Date().toISOString(),
    },
  };
}

/**
 * Enriches a lead moving from Finder into Enrichment with real social profile data (Instagram/Facebook).
 * Priority order for Instagram:
 * 1. Local Instaloader if INSTALOADER_ENABLED === 'true'
 * 2. Apify scrapeInstagramProfile if APIFY_SOCIAL_ENRICHMENT_ENABLED === 'true' and budget allows
 * 3. Fall through gracefully to existing lead / socialFinder backfill logic
 *
 * Apify social enrichment is disabled by default (APIFY_SOCIAL_ENRICHMENT_ENABLED="false")
 * to reserve Apify credits exclusively for Google Maps discovery via agents/finder.ts.
 */
export async function enrichLeadWithApifySocial(lead: RawLeadData, options?: { allowApifyForHighPriority?: boolean }): Promise<RawLeadData> {
  const isInstaloaderEnabled = process.env.INSTALOADER_ENABLED === 'true';
  const isApifyEnabled = process.env.APIFY_SOCIAL_ENRICHMENT_ENABLED === 'true';
  const token = process.env.APIFY_API_TOKEN?.trim();
  const minimumApifyScore = Number(process.env.APIFY_SOCIAL_MIN_PREQUALIFICATION_SCORE || '75');
  const apifyAllowedForLead = Boolean(options?.allowApifyForHighPriority) || (lead.prequalificationScore || 0) >= minimumApifyScore;

  const { instagram, facebook } = findSocialHandles(lead);

  if (!instagram && !facebook) {
    return lead;
  }

  let activeReservation: string | null = null;
  try {
    // 1. Try Instagram scraping first if handle resolved
    if (instagram) {
      // (a) Try local Instaloader first if enabled
      if (isInstaloaderEnabled) {
        const localData = await scrapeInstagramProfileLocal(instagram);
        if (localData) {
          logger.info(
            { leadName: lead.name, handle: instagram, followers: localData.followerCount },
            '[SocialEnrichment] Successfully enriched Instagram profile via local Instaloader'
          );
          return attachInstagramProfile(lead, localData, 'instaloader_local', instagram);
        }
      }

      // (b) Fall back to Apify Instagram scrape if Instaloader returned null and Apify social enrichment is enabled
      if (isApifyEnabled && token && apifyAllowedForLead) {
        const estimatedCost = apifyBudgetTracker.estimateCost(1);
        activeReservation = apifyBudgetTracker.tryReserve(estimatedCost);
        if (activeReservation) {
          const instaData = await scrapeInstagramProfile(instagram);
          apifyBudgetTracker.settleReservation(activeReservation, 0);
          activeReservation = null;
          if (instaData) {
            logger.info(
              { leadName: lead.name, handle: instagram, followers: instaData.followerCount },
              '[SocialEnrichment] Successfully scraped Instagram profile via Apify'
            );
            return attachInstagramProfile(lead, instaData, 'apify', instagram);
          }
        } else {
          logger.warn({ leadName: lead.name }, '[SocialEnrichment] Monthly budget cap reached, skipping Apify Instagram scrape');
        }
      }
    }

    // 2. Try Facebook scraping if Facebook handle resolved, Instagram gave no result, and Apify social enrichment is enabled
      if (facebook && isApifyEnabled && token && apifyAllowedForLead) {
        const estimatedCost = apifyBudgetTracker.estimateCost(1);
      activeReservation = apifyBudgetTracker.tryReserve(estimatedCost);
      if (activeReservation) {
        const fbData = await scrapeFacebookPage(facebook);
        apifyBudgetTracker.settleReservation(activeReservation, 0);
        activeReservation = null;
        if (fbData) {
          logger.info(
            { leadName: lead.name, handle: facebook, followers: fbData.followerCount },
            '[SocialEnrichment] Successfully scraped Facebook page via Apify'
          );
          const assessment = profileIdentityAssessment(lead, facebook, {
            bio: fbData.about,
            externalUrl: fbData.website,
          }, false);
          return {
            ...lead,
            sourceObservations: [
              ...(lead.sourceObservations || []),
              {
                sourceKind: 'facebook',
                provider: 'apify',
                sourceUrl: `https://www.facebook.com/${facebook.replace(/^@/, '')}`,
                observedAt: new Date().toISOString(),
              },
            ],
            socialProfile: {
              platform: 'facebook',
              followerCount: fbData.followerCount,
              bio: fbData.about,
              isVerified: fbData.isVerified,
              linkedWebsiteOrContact: fbData.website || fbData.phone,
              dataSource: 'apify',
              identityStatus: assessment.status,
              identityConfidence: assessment.confidence,
              identityEvidence: assessment.evidence,
              handle: facebook,
            },
          };
        }
      }
    }
  } catch (err: any) {
    apifyBudgetTracker.settleReservation(activeReservation, 0);
    logger.warn({ err: err.message, leadName: lead.name }, '[SocialEnrichment] Social profile enrichment failed gracefully');
  }

  // (c) Fall through to existing lead cleanly if both options are unavailable or return null
  if (isApifyEnabled && token && !apifyAllowedForLead) {
    logger.info({ leadName: lead.name, score: lead.prequalificationScore || 0, minimumApifyScore }, '[SocialEnrichment] Skipping Apify social fallback for non-priority lead');
  }
  return lead;
}
