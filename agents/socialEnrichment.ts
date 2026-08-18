import { RawLeadData } from '../src/types';
import { logger } from '../lib/logger';
import { apifyBudgetTracker } from '../lib/apifyBudgetTracker';
import {
  findSocialHandles,
  scrapeInstagramProfile,
  scrapeFacebookPage,
} from '../lib/apifySocialClient';
import { scrapeInstagramProfileLocal } from '../lib/instaloaderClient';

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
export async function enrichLeadWithApifySocial(lead: RawLeadData): Promise<RawLeadData> {
  const isInstaloaderEnabled = process.env.INSTALOADER_ENABLED === 'true';
  const isApifyEnabled = process.env.APIFY_SOCIAL_ENRICHMENT_ENABLED === 'true';
  const token = process.env.APIFY_API_TOKEN?.trim();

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
          return {
            ...lead,
            socialProfile: {
              platform: 'instagram',
              followerCount: localData.followerCount,
              bio: localData.bio,
              isVerified: localData.isVerified,
              lastPostDate: localData.lastPostDate,
              linkedWebsiteOrContact: localData.externalUrl,
              dataSource: 'instaloader_local',
            },
          };
        }
      }

      // (b) Fall back to Apify Instagram scrape if Instaloader returned null and Apify social enrichment is enabled
      if (isApifyEnabled && token) {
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
            return {
              ...lead,
              socialProfile: {
                platform: 'instagram',
                followerCount: instaData.followerCount,
                bio: instaData.bio,
                isVerified: instaData.isVerified,
                lastPostDate: instaData.lastPostDate,
                linkedWebsiteOrContact: instaData.externalUrl,
                dataSource: 'apify',
              },
            };
          }
        } else {
          logger.warn({ leadName: lead.name }, '[SocialEnrichment] Monthly budget cap reached, skipping Apify Instagram scrape');
        }
      }
    }

    // 2. Try Facebook scraping if Facebook handle resolved, Instagram gave no result, and Apify social enrichment is enabled
      if (facebook && isApifyEnabled && token) {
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
          return {
            ...lead,
            socialProfile: {
              platform: 'facebook',
              followerCount: fbData.followerCount,
              bio: fbData.about,
              isVerified: fbData.isVerified,
              linkedWebsiteOrContact: fbData.website || fbData.phone,
              dataSource: 'apify',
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
  return lead;
}
