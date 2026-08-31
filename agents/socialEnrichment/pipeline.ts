import { RawLeadData, SalesPriority, SocialPlatform, SocialProfile, SocialSourceTrust } from '../../src/types';
import { logger } from '../../lib/core/logger';
import { apifyBudgetTracker } from '../../lib/budget/apifyBudgetTracker';
import { settleReservation as settleProviderReservation, tryReserve as tryReserveProvider } from '../../lib/budget/providerBudgetTracker';
import {
  findSocialHandles,
  scrapeInstagramProfile,
  scrapeFacebookPage,
} from './lib/apifySocialClient';
import { scrapeInstagramProfileLocal } from './lib/instaloaderClient';
import { hasLobstrSocialConfiguration, scrapeLobstrSocialProfile, LobstrSocialPlatform } from './lib/lobstrClient';
import { expandLinkHub } from './lib/linkHubExpander';
import { checkAndRegisterSharedSocialHandle } from './sharedHandlesCache';
import { profileIdentityAssessment, selectSocialLinksForScrape, activityStatus, extractContactsFromBio } from './classifiers';

export function attachInstagramProfile(lead: RawLeadData, profile: any, source: 'apify' | 'instaloader_local', handle: string, sourceTrust: SocialSourceTrust = 'search'): RawLeadData {
  const assessment = profileIdentityAssessment(
    lead,
    handle,
    profile,
    sourceTrust
  );
  const now = new Date().toISOString();
  const profileUrl = `https://www.instagram.com/${handle.replace(/^@/, '')}/`;
  const combinedBioAndUrl = `${profile.bio || ''} ${profile.externalUrl || ''}`;
  const extractedContacts = extractContactsFromBio(combinedBioAndUrl, profileUrl, lead.city || lead.address || lead.country);

  const leadId = lead.placeId || lead.name;
  const sharedCheck = checkAndRegisterSharedSocialHandle(handle || profileUrl, leadId, 'instagram');
  if (sharedCheck.isShared) {
    assessment.evidence.push(`Shared social handle detected across multiple listings (${sharedCheck.sharedWith.join(', ')})`);
  }

  const socialProfile: SocialProfile = {
    platform: 'instagram', handle, profileUrl, canonicalUrl: profileUrl, followerCount: profile.followerCount,
    followingCount: profile.followingCount, postCount: profile.postCount, bio: profile.bio, isVerified: profile.isVerified,
    lastPostDate: profile.lastPostDate, lastPostAgeDays: profile.lastPostDate ? Math.max(0, Math.floor((Date.now() - new Date(profile.lastPostDate).getTime()) / 86_400_000)) : undefined,
    activityStatus: activityStatus(profile.lastPostDate), linkedWebsiteOrContact: profile.externalUrl, dataSource: source,
    lookupState: 'scraped', sourceTrust, provider: source, providerRunId: profile.providerRunId,
    identityStatus: assessment.status, identityConfidence: assessment.confidence, identityScoreSemantics: 'uncalibrated_evidence_score',
    identityEvidence: [...assessment.evidence, ...assessment.conflicts], scrapedAt: now,
    contacts: extractedContacts,
    sharedHandleAcrossLeads: sharedCheck.isShared,
    sharedWithLeadIds: sharedCheck.sharedWith,
    businessStatusSignal: assessment.statusSignal,
  };

  const existingEmails = lead.contactDiscovery?.emails || [];
  const existingPhones = lead.contactDiscovery?.phones || [];
  const existingWa = lead.contactDiscovery?.whatsappLinks || [];

  const newEmails = extractedContacts
    .filter((c) => c.kind === 'email' && !existingEmails.some((e) => e.value === c.value))
    .map((c) => ({ value: c.value, kind: 'email' as const, sourceUrl: profileUrl, source: 'social_bio' as const, observedAt: now, match: 'unverified' as const }));

  const newPhones = extractedContacts
    .filter((c) => (c.kind === 'phone' || c.kind === 'whatsapp') && !existingPhones.some((p) => p.value === c.normalizedValue || p.value === c.value))
    .map((c) => ({ value: c.normalizedValue || c.value, kind: 'phone' as const, sourceUrl: profileUrl, source: 'social_bio' as const, observedAt: now, match: 'unverified' as const, viaWhatsApp: c.kind === 'whatsapp' }));

  const newWaLinks = extractedContacts
    .filter((c) => c.kind === 'whatsapp')
    .map((c) => c.value);

  const updatedContactDiscovery = {
    emails: [...existingEmails, ...newEmails],
    phones: [...existingPhones, ...newPhones],
    contactPages: lead.contactDiscovery?.contactPages || [],
    contactForms: lead.contactDiscovery?.contactForms || [],
    whatsappLinks: Array.from(new Set([...existingWa, ...newWaLinks])),
    researchedAt: now,
  };

  return {
    ...lead,
    sourceObservations: [
      ...(lead.sourceObservations || []),
      {
        sourceKind: 'instagram',
        provider: source,
        sourceUrl: `https://www.instagram.com/${handle.replace(/^@/, '')}/`,
        observedAt: now,
      },
    ],
    socialProfile: socialProfile.identityStatus === 'matched' || socialProfile.identityStatus === 'probable' || socialProfile.identityStatus === 'operator_verified'
      ? socialProfile
      : lead.socialProfile,
    socialProfiles: [...(lead.socialProfiles || []).filter((item) => item.platform !== 'instagram'), socialProfile],
    socialProfileCandidates: [
      ...(lead.socialProfileCandidates || []).filter((item) => item.platform !== 'instagram'),
      ...(socialProfile.identityStatus === 'matched' || socialProfile.identityStatus === 'operator_verified' ? [] : [socialProfile]),
    ],
    contactDiscovery: updatedContactDiscovery,
    businessStatusSignal: assessment.statusSignal || lead.businessStatusSignal || null,
    sharedSocialHandle: sharedCheck.isShared || lead.sharedSocialHandle || false,
  };
}

export async function enrichLeadWithApifySocial(lead: RawLeadData, options?: { allowApifyForHighPriority?: boolean; priority?: SalesPriority }): Promise<RawLeadData> {
  const isInstaloaderEnabled = process.env.INSTALOADER_ENABLED === 'true';
  const isApifyEnabled = process.env.APIFY_SOCIAL_ENRICHMENT_ENABLED === 'true';
  const token = process.env.APIFY_API_TOKEN?.trim();
  const apifyMockMode = process.env.RUN_LIVE_APIFY_TESTS !== 'true' && !(process.env.NODE_ENV === 'production' && process.env.APIFY_USE_MOCKS !== 'true');
  const minimumApifyScore = Number(process.env.APIFY_SOCIAL_MIN_PREQUALIFICATION_SCORE || '75');
  const apifyAllowedForLead = Boolean(options?.allowApifyForHighPriority) || (lead.prequalificationScore || 0) >= minimumApifyScore;

  const handles = findSocialHandles(lead);
  const { instagram, facebook } = handles;
  const lobstrEnabled = process.env.LOBSTR_SOCIAL_ENRICHMENT_ENABLED === 'true';
  const lobstrEligible = options?.priority !== 'P4';
  const selectedSocialLinks = selectSocialLinksForScrape(lead, options?.priority);

  if (!instagram && !facebook && selectedSocialLinks.length === 0) {
    return lead;
  }

  const profiles: SocialProfile[] = [...(lead.socialProfiles || [])];
  const observations: NonNullable<RawLeadData['sourceObservations']> = [];
  const lookupFailures: SocialProfile[] = [];
  const addProfile = (profile: SocialProfile) => {
    const index = profiles.findIndex((existing) => existing.platform === profile.platform && (existing.canonicalUrl || existing.handle) === (profile.canonicalUrl || profile.handle));
    if (index >= 0) profiles[index] = { ...profiles[index], ...profile };
    else profiles.push(profile);
  };
  const trustFor = (platform: SocialPlatform): SocialSourceTrust => {
    const link = lead.socialLinks?.find((item) => item.platform === platform);
    return link?.source === 'website' ? 'official_website' : link?.source === 'directory' ? 'directory' : link?.source === 'search' ? 'search' : 'imported';
  };
  const candidate = (platform: SocialPlatform, handle: string, url: string, trust: SocialSourceTrust): SocialProfile => ({
    platform, handle, profileUrl: url, canonicalUrl: url, lookupState: 'candidate_found', sourceTrust: trust,
    dataSource: platform === 'instagram' ? 'instaloader_local' : 'apify', identityStatus: 'uncertain', identityConfidence: 0,
    identityScoreSemantics: 'uncalibrated_evidence_score', identityEvidence: ['Candidate URL was observed but the profile has not been enriched or identity-checked'],
  });
  for (const link of selectedSocialLinks) {
    const handle = link.url.split('/').filter(Boolean).pop() || link.url;
    addProfile(candidate(link.platform, handle, link.url, link.source === 'website' ? 'official_website' : link.source === 'directory' ? 'directory' : 'search'));
  }
  if (instagram && !profiles.some((profile) => profile.platform === 'instagram')) addProfile(candidate('instagram', instagram, `https://www.instagram.com/${instagram}`, trustFor('instagram')));
  if (facebook && !profiles.some((profile) => profile.platform === 'facebook')) addProfile(candidate('facebook', facebook, `https://www.facebook.com/${facebook}`, trustFor('facebook')));
  const failure = (platform: SocialPlatform, handle: string, state: SocialProfile['lookupState'], error?: string): SocialProfile => ({
    platform, handle, profileUrl: `https://${platform === 'x' ? 'x.com' : `${platform}.com`}/${handle}`, canonicalUrl: `https://${platform === 'x' ? 'x.com' : `${platform}.com`}/${handle}`,
    lookupState: state, scrapeErrorCode: error, dataSource: platform === 'instagram' ? 'instaloader_local' : 'apify', identityStatus: 'uncertain', identityConfidence: 0,
    identityScoreSemantics: 'uncalibrated_evidence_score', sourceTrust: trustFor(platform), scrapedAt: new Date().toISOString(), identityEvidence: ['Profile candidate could not be enriched; it is not evidence of ownership'],
  });
  const scrapeApify = async <T extends { usageCostUsd?: number }>(account: string, fn: () => Promise<T | null>): Promise<T | null> => {
    const isMock = process.env.RUN_LIVE_APIFY_TESTS !== 'true' && !(process.env.NODE_ENV === 'production' && process.env.APIFY_USE_MOCKS !== 'true');
    if (isMock) return fn();
    const estimatedCost = apifyBudgetTracker.estimateCost(1);
    const reservation = apifyBudgetTracker.tryReserve(account, estimatedCost);
    if (!reservation) return null;
    let actual = 0;
    try {
      const result = await fn();
      actual = result?.usageCostUsd || 0;
      return result;
    } finally {
      apifyBudgetTracker.settleReservation(reservation, actual);
    }
  };
  const scrapeLobstr = async (platform: SocialPlatform, url: string) => {
    if (!hasLobstrSocialConfiguration(platform as LobstrSocialPlatform)) return null;
    const reservation = tryReserveProvider('lobstr', 1);
    if (!reservation) return null;
    try { return await scrapeLobstrSocialProfile(platform as LobstrSocialPlatform, url); }
    finally { settleProviderReservation(reservation, 1); }
  };

  try {
    if (lobstrEnabled && lobstrEligible) for (const link of selectedSocialLinks) {
      if (link.platform === 'instagram') continue;
      let result: Awaited<ReturnType<typeof scrapeLobstr>> = null;
      try {
        result = await scrapeLobstr(link.platform, link.url);
      } catch (err: any) {
        logger.warn({ platform: link.platform, err: err.message }, '[SocialEnrichment] Lobstr lookup failed; continuing with other providers');
      }
      if (!result) { lookupFailures.push(failure(link.platform, link.url.split('/').filter(Boolean).pop() || 'unknown', 'not_found')); continue; }
      const assessment = profileIdentityAssessment(lead, result.handle || link.url, { bio: result.bio, externalUrl: result.linkedWebsiteOrContact }, link.source === 'website' ? 'official_website' : link.source === 'directory' ? 'directory' : 'search');
      const leadId = lead.placeId || lead.name;
      const sharedCheck = checkAndRegisterSharedSocialHandle(result.handle || link.url, leadId, link.platform);
      if (sharedCheck.isShared) {
        assessment.evidence.push(`Shared social handle detected across multiple listings (${sharedCheck.sharedWith.join(', ')})`);
      }
      addProfile({ ...result, platform: link.platform, profileUrl: link.url, canonicalUrl: link.url, dataSource: 'lobstr', lookupState: 'scraped', sourceTrust: link.source === 'website' ? 'official_website' : link.source === 'directory' ? 'directory' : 'search', identityStatus: assessment.status, identityConfidence: assessment.confidence, identityScoreSemantics: 'uncalibrated_evidence_score', identityEvidence: [...assessment.evidence, ...assessment.conflicts], sharedHandleAcrossLeads: sharedCheck.isShared, sharedWithLeadIds: sharedCheck.sharedWith, businessStatusSignal: assessment.statusSignal, scrapedAt: new Date().toISOString() });
      observations.push({ sourceKind: link.platform, provider: 'lobstr', sourceUrl: link.url, observedAt: new Date().toISOString() });
    }
    if (instagram && isInstaloaderEnabled) {
      const localData = await scrapeInstagramProfileLocal(instagram);
      if (localData) {
        const attached = attachInstagramProfile({ ...lead, socialProfiles: profiles }, localData, 'instaloader_local', instagram, trustFor('instagram'));
        const profile = attached.socialProfiles?.find((item) => item.platform === 'instagram' && item.handle === instagram);
        if (profile) addProfile(profile);
      }
      else lookupFailures.push(failure('instagram', instagram, 'failed', 'local_lookup_failed'));
    }
    if (instagram && isApifyEnabled && (token || apifyMockMode) && apifyAllowedForLead && !profiles.some((p) => p.platform === 'instagram' && p.lookupState === 'scraped')) {
  const account = (process.env.APIFY_SOCIAL_ACCOUNT_NAME || 'name1').toLowerCase();
      const data = await scrapeApify(account, () => scrapeInstagramProfile(instagram));
      if (data) {
        const attached = attachInstagramProfile({ ...lead, socialProfiles: profiles }, data, 'apify', instagram, trustFor('instagram'));
        const profile = attached.socialProfiles?.find((item) => item.platform === 'instagram' && item.handle === instagram);
        if (profile) addProfile(profile);
      }
      else lookupFailures.push(failure('instagram', instagram, 'failed', 'apify_lookup_failed'));
    }
    if (facebook && isApifyEnabled && (token || apifyMockMode) && apifyAllowedForLead) {
  const account = (process.env.APIFY_SOCIAL_ACCOUNT_NAME || 'name1').toLowerCase();
      const data = await scrapeApify(account, () => scrapeFacebookPage(facebook));
      if (data && 'about' in data) {
        const link = lead.socialLinks?.find((item) => item.platform === 'facebook');
        const trust = link?.source === 'website' ? 'official_website' : link?.source === 'directory' ? 'directory' : 'search';
        const assessment = profileIdentityAssessment(lead, facebook, { bio: data.about, externalUrl: data.website, phone: data.phone }, trust);
        const profileUrl = link?.url || `https://www.facebook.com/${facebook}`;
        const leadId = lead.placeId || lead.name;
        const sharedCheck = checkAndRegisterSharedSocialHandle(facebook || profileUrl, leadId, 'facebook');
        if (sharedCheck.isShared) {
          assessment.evidence.push(`Shared social handle detected across multiple listings (${sharedCheck.sharedWith.join(', ')})`);
        }
        const profile: SocialProfile = { platform: 'facebook', handle: facebook, profileUrl, canonicalUrl: profileUrl, followerCount: data.followerCount, likeCount: data.likeCount, bio: data.about, profileCategory: data.category, isVerified: data.isVerified, linkedWebsiteOrContact: data.website || data.phone, dataSource: 'apify', lookupState: 'scraped', sourceTrust: trust, provider: 'apify', providerRunId: data.providerRunId, identityStatus: assessment.status, identityConfidence: assessment.confidence, identityScoreSemantics: 'uncalibrated_evidence_score', identityEvidence: [...assessment.evidence, ...assessment.conflicts], sharedHandleAcrossLeads: sharedCheck.isShared, sharedWithLeadIds: sharedCheck.sharedWith, businessStatusSignal: assessment.statusSignal, scrapedAt: new Date().toISOString(), contacts: extractContactsFromBio(`${data.about || ''} ${data.website || ''} ${data.phone || ''}`, profileUrl, lead.city || lead.address || lead.country) };
        addProfile(profile);
        observations.push({ sourceKind: 'facebook', provider: 'apify', sourceUrl: profile.profileUrl, observedAt: new Date().toISOString() });
      } else lookupFailures.push(failure('facebook', facebook, 'failed', 'apify_lookup_failed'));
    }
  } catch (err: any) {
    logger.warn({ err: err.message, leadName: lead.name }, '[SocialEnrichment] Social profile enrichment failed gracefully');
  }

  if (isApifyEnabled && token && !apifyAllowedForLead) {
    logger.info({ leadName: lead.name, score: lead.prequalificationScore || 0, minimumApifyScore }, '[SocialEnrichment] Skipping Apify social fallback for non-priority lead');
  }
  const mergedContactDiscovery = {
    emails: [...(lead.contactDiscovery?.emails || [])],
    phones: [...(lead.contactDiscovery?.phones || [])],
    contactPages: [...(lead.contactDiscovery?.contactPages || [])],
    contactForms: [...(lead.contactDiscovery?.contactForms || [])],
    whatsappLinks: [...(lead.contactDiscovery?.whatsappLinks || [])],
    researchedAt: new Date().toISOString(),
  };
  for (const profile of profiles) {
    for (const contact of profile.contacts || []) {
      if (contact.kind === 'email' && !mergedContactDiscovery.emails.some((item) => item.value === contact.normalizedValue || item.value === contact.value)) mergedContactDiscovery.emails.push({ value: contact.normalizedValue || contact.value, kind: 'email', sourceUrl: contact.sourceUrl || profile.profileUrl || '', source: 'social_bio', observedAt: new Date().toISOString(), match: 'unverified' });
      if ((contact.kind === 'phone' || contact.kind === 'whatsapp') && !mergedContactDiscovery.phones.some((item) => item.value === contact.normalizedValue || item.value === contact.value)) mergedContactDiscovery.phones.push({ value: contact.normalizedValue || contact.value, kind: 'phone', sourceUrl: contact.sourceUrl || profile.profileUrl || '', source: 'social_bio', observedAt: new Date().toISOString(), match: 'unverified', viaWhatsApp: contact.kind === 'whatsapp' });
    }
  }
  const linkHubUrls = profiles.flatMap((profile) => (profile.contacts || []).filter((contact) => contact.kind === 'link_hub').map((contact) => contact.value)).slice(0, 1);
  for (const linkHubUrl of linkHubUrls) {
    const expanded = await expandLinkHub(linkHubUrl, lead.city || lead.address || lead.country);
    const now = new Date().toISOString();
    if (expanded.email && !mergedContactDiscovery.emails.some((item) => item.value === expanded.email)) mergedContactDiscovery.emails.push({ value: expanded.email, kind: 'email', sourceUrl: linkHubUrl, source: 'link_hub', observedAt: now, match: 'unverified' });
    if (expanded.phone && !mergedContactDiscovery.phones.some((item) => item.value === expanded.phone)) mergedContactDiscovery.phones.push({ value: expanded.phone, kind: 'phone', sourceUrl: linkHubUrl, source: 'link_hub', observedAt: now, match: 'unverified' });
    if (expanded.whatsappUrl && !mergedContactDiscovery.whatsappLinks.includes(expanded.whatsappUrl)) mergedContactDiscovery.whatsappLinks.push(expanded.whatsappUrl);
  }
  const allProfiles = [...profiles, ...lookupFailures.filter((failed) => !profiles.some((profile) => profile.platform === failed.platform && profile.handle === failed.handle))];
  const actionable = allProfiles.filter((profile) => profile.lookupState === 'scraped' && (profile.identityStatus === 'matched' || profile.identityStatus === 'operator_verified'));
  const primary = actionable.sort((a, b) => (b.identityConfidence || 0) - (a.identityConfidence || 0) || Number(Boolean(b.contacts?.length)) - Number(Boolean(a.contacts?.length)))[0]
    || allProfiles
      .filter((profile) => profile.lookupState === 'scraped' && profile.identityStatus === 'probable')
      .sort((a, b) => (b.identityConfidence || 0) - (a.identityConfidence || 0))[0];
  const detectedStatusSignal = allProfiles.find((p) => p.businessStatusSignal)?.businessStatusSignal || lead.businessStatusSignal || null;
  const isSharedHandle = allProfiles.some((p) => p.sharedHandleAcrossLeads) || lead.sharedSocialHandle || false;

  return {
    ...lead,
    sourceObservations: [...(lead.sourceObservations || []), ...observations],
    contactDiscovery: mergedContactDiscovery,
    socialProfiles: allProfiles,
    socialProfileCandidates: allProfiles.filter((profile) => profile.identityStatus !== 'matched' && profile.identityStatus !== 'operator_verified'),
    socialProfile: primary || lead.socialProfile,
    businessStatusSignal: detectedStatusSignal,
    sharedSocialHandle: isSharedHandle,
  };
}
