/**
 * These tests verify social media enrichment, including local Instaloader scraping,
 * Apify gating defaults ($0 spend), and scoring evidence confidence.
 */

import dotenv from 'dotenv';
import child_process from 'child_process';
import { RawLeadData } from '../src/types';
import { findSocialHandles, extractSocialHandlesFromUrl, scrapeInstagramProfile, scrapeFacebookPage } from '../agents/socialEnrichment/lib/apifySocialClient';
import { scrapeInstagramProfileLocal } from '../agents/socialEnrichment/lib/instaloaderClient';
import { enrichLeadWithApifySocial } from '../agents/socialEnrichment';
import { expandCategoryToQueries, getCitySubAreas } from '../agents/finder';
import { calculateEvidenceConfidence } from '../agents/scoring';
import { apifyBudgetTracker } from '../lib/budget/apifyBudgetTracker';

dotenv.config();

async function runSocialEnrichmentTests() {
  console.log(`\n========================================================================`);
  console.log(` SOCIAL MEDIA ENRICHMENT TEST SUITE`);
  console.log(`========================================================================\n`);

  let passed = 0;
  let failed = 0;

  function assert(condition: boolean, testName: string, detail?: string) {
    if (condition) {
      console.log(`[PASS] ✅ ${testName}`);
      passed++;
    } else {
      console.error(`[FAIL] ❌ ${testName}: ${detail || 'Assertion failed'}`);
      failed++;
    }
  }

  // Save original env vars
  const origApifyEnabled = process.env.APIFY_SOCIAL_ENRICHMENT_ENABLED;
  const origInstaloaderEnabled = process.env.INSTALOADER_ENABLED;

  // ---------------------------------------------------------------------------
  // 1. Test URL Handle Extraction & findSocialHandles
  // ---------------------------------------------------------------------------
  console.log('1. Testing social handle resolution from website URLs...');

  const sampleLeadWithInsta: RawLeadData = {
    placeId: 'lead_test_01',
    name: 'Austin Artisan Bakes',
    address: 'Austin, TX',
    phone: '+1 512-555-0199',
    website: 'https://www.austinartisanbakes.com?social=instagram.com/austin_bakes_official',
    category: 'Bakery',
    city: 'Austin',
  };

  const handles = findSocialHandles(sampleLeadWithInsta);
  assert(handles.instagram === 'austin_bakes_official', `Extracted Instagram handle "${handles.instagram}" from lead website`);

  const fbExtracted = extractSocialHandlesFromUrl('https://facebook.com/austinbakesofficial');
  assert(fbExtracted.facebook === 'austinbakesofficial', `Extracted Facebook handle "${fbExtracted.facebook}" from Facebook URL`);
  const allPlatforms = extractSocialHandlesFromUrl('https://www.linkedin.com/company/austin-bakes https://www.youtube.com/@austinbakes https://www.tiktok.com/@austinbakes https://x.com/austinbakes');
  assert(allPlatforms.linkedin === 'austin-bakes', 'Extracted LinkedIn company handle');
  assert(allPlatforms.youtube === 'austinbakes', 'Extracted YouTube channel handle');
  assert(allPlatforms.tiktok === 'austinbakes', 'Extracted TikTok handle');
  assert(allPlatforms.x === 'austinbakes', 'Extracted X handle');

  // ---------------------------------------------------------------------------
  // 2. Test Default Apify Gating & $0 Social Spend
  // ---------------------------------------------------------------------------
  console.log('\n2. Testing default gating & zero Apify social spend...');
  process.env.APIFY_SOCIAL_ENRICHMENT_ENABLED = 'false';
  process.env.INSTALOADER_ENABLED = 'false';

  const testLead: RawLeadData = {
    placeId: 'lead_test_02',
    name: 'Denver Smile Clinic',
    address: 'Denver, CO',
    phone: '+1 303-555-0188',
    website: 'https://www.denversmileclinic.com?ig=instagram.com/denversmileclinic',
    category: 'Dentist',
    city: 'Denver, CO',
    prequalificationScore: 80,
  };

  const initialSpend = apifyBudgetTracker.getCurrentMonthSpend();
  const defaultEnrichedLead = await enrichLeadWithApifySocial(testLead);

  assert(defaultEnrichedLead.socialProfile === undefined, 'socialProfile remains undefined when both APIFY and INSTALOADER are false');
  assert(apifyBudgetTracker.getCurrentMonthSpend() === initialSpend, 'Gated social enrichment consumed ZERO dollars ($0 spend)');

  // ---------------------------------------------------------------------------
  // 3. Test Instaloader Disabled (INSTALOADER_ENABLED=false)
  // ---------------------------------------------------------------------------
  console.log('\n3. Testing INSTALOADER_ENABLED=false immediate null return...');
  process.env.INSTALOADER_ENABLED = 'false';
  const disabledInstaResult = await scrapeInstagramProfileLocal('denversmileclinic');
  assert(disabledInstaResult === null, 'scrapeInstagramProfileLocal returns null immediately when INSTALOADER_ENABLED=false');

  // ---------------------------------------------------------------------------
  // 4. Test Mocked Instaloader Success & Error Parsing
  // ---------------------------------------------------------------------------
  console.log('\n4. Testing Instaloader JSON response parsing (mocked child_process)...');
  process.env.INSTALOADER_ENABLED = 'true';

  const originalExecFile = child_process.execFile;
  try {
    // Mock child_process.execFile for successful response
    (child_process as any).execFile = (file: string, args: string[], options: any, callback: any) => {
      const successJson = JSON.stringify({
        handle: 'denversmileclinic',
        followerCount: 4500,
        followingCount: 300,
        postCount: 150,
        bio: 'Denver premier dental practice bio',
        externalUrl: 'https://www.denversmileclinic.com',
        isVerified: true,
        isBusinessAccount: true,
        lastPostDate: '2026-08-15T12:00:00Z',
      });
      callback(null, successJson, '');
    };

    const localResult = await scrapeInstagramProfileLocal('denversmileclinic');
    assert(localResult !== null, 'scrapeInstagramProfileLocal returns populated profile object on success');
    assert(localResult?.followerCount === 4500, 'Parsed follower count correctly (4500)');
    assert(localResult?.handle === 'denversmileclinic', 'Parsed handle correctly');
    assert(localResult?.isVerified === true, 'Parsed isVerified correctly');

    (child_process as any).execFile = (file: string, args: string[], options: any, callback: any) => {
      callback(null, JSON.stringify({ handle: 'false-verified', isVerified: 'false', followerCount: -4 }), '');
    };
    const strictResult = await scrapeInstagramProfileLocal('false-verified');
    assert(strictResult?.isVerified === false, 'String "false" is parsed as false, not truthy');
    assert(strictResult?.followerCount === undefined, 'Negative follower counts are rejected');

    // Test error JSON handling
    (child_process as any).execFile = (file: string, args: string[], options: any, callback: any) => {
      const errorJson = JSON.stringify({
        error: "Profile 'private_account' is private",
      });
      callback(null, errorJson, '');
    };

    const errorResult = await scrapeInstagramProfileLocal('private_account');
    assert(errorResult === null, 'scrapeInstagramProfileLocal returns null gracefully when script outputs error JSON');
  } finally {
    // Restore execFile
    (child_process as any).execFile = originalExecFile;
  }

  process.env.INSTALOADER_ENABLED = 'false';

  // ---------------------------------------------------------------------------
  // 5. Test Apify Social Scrape Opt-In (APIFY_SOCIAL_ENRICHMENT_ENABLED=true)
  // ---------------------------------------------------------------------------
  console.log('\n5. Testing Apify social scrape opt-in (APIFY_SOCIAL_ENRICHMENT_ENABLED=true)...');
  process.env.APIFY_SOCIAL_ENRICHMENT_ENABLED = 'true';

  const apifyEnrichedLead = await enrichLeadWithApifySocial(testLead);
  assert(apifyEnrichedLead.socialProfile !== undefined, 'socialProfile is populated from mocked Apify response when APIFY_SOCIAL_ENRICHMENT_ENABLED=true');
  assert(apifyEnrichedLead.socialProfile?.dataSource === 'apify', 'socialProfile dataSource is "apify"');

  const multiPlatformLead: RawLeadData = {
    ...testLead,
    socialLinks: [
      { platform: 'instagram', url: 'https://instagram.com/denversmileclinic', source: 'website' },
      { platform: 'facebook', url: 'https://facebook.com/denversmileclinic', source: 'directory' },
    ],
  };
  const multiPlatformResult = await enrichLeadWithApifySocial(multiPlatformLead);
  assert((multiPlatformResult.socialProfiles || []).some((profile) => profile.platform === 'instagram'), 'Instagram observation is retained');
  assert((multiPlatformResult.socialProfiles || []).some((profile) => profile.platform === 'facebook'), 'Facebook observation is collected instead of being skipped after Instagram');
  assert((multiPlatformResult.socialProfiles || []).every((profile) => profile.identityScoreSemantics === 'uncalibrated_evidence_score'), 'Social identity scores are explicitly labeled uncalibrated');

  process.env.APIFY_SOCIAL_ENRICHMENT_ENABLED = 'false';

  // ---------------------------------------------------------------------------
  // 6. Test Scoring Evidence Confidence for Instaloader Local Profile
  // ---------------------------------------------------------------------------
  console.log('\n6. Testing calculateEvidenceConfidence for instaloader_local...');

  const instaloaderSocialLead: RawLeadData = {
    ...testLead,
    socialProfile: {
      platform: 'instagram',
      followerCount: 3500,
      bio: 'Premier dental practice in Denver',
      isVerified: true,
      dataSource: 'instaloader_local',
      identityStatus: 'matched',
      identityConfidence: 95,
    },
  };

  const dummyEnrichment: any = {
    hasWebsite: true,
    websiteQuality: 'good',
    signals: ['SSL certificate active'],
    summary: 'Active website',
  };

  const confidenceLocal = calculateEvidenceConfidence(instaloaderSocialLead, dummyEnrichment);
  assert(confidenceLocal >= 65, 'instaloader_local social profile awards full directory social proof confidence credit (same as apify)');

  // ---------------------------------------------------------------------------
  // 7. Test Category Expansion & Geo Sub-Areas
  // ---------------------------------------------------------------------------
  console.log('\n7. Testing Category Expansion & Geo Sub-Areas...');

  const expandedQueries = await expandCategoryToQueries('dentist');
  assert(Array.isArray(expandedQueries), 'expandCategoryToQueries returns array');
  assert(expandedQueries[0] === 'dentist', 'First expanded query variant is the original category string');

  const subAreas = await getCitySubAreas('Denver, CO');
  assert(Array.isArray(subAreas), 'getCitySubAreas returns array');

  // Restore env vars
  process.env.APIFY_SOCIAL_ENRICHMENT_ENABLED = origApifyEnabled;
  process.env.INSTALOADER_ENABLED = origInstaloaderEnabled;

  console.log(`\n========================================================================`);
  console.log(` SOCIAL ENRICHMENT TEST RESULTS: ${passed} Passed, ${failed} Failed`);
  console.log(`========================================================================\n`);

  if (failed > 0) {
    process.exit(1);
  }
}

runSocialEnrichmentTests().catch((err) => {
  console.error('Fatal social enrichment test error:', err);
  process.exit(1);
});
