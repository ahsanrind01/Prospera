import type { EnrichmentEvidence, EnrichmentOutput, InquiryPathAudit, RawLeadData, ReviewIntelligence } from '../../src/types';
import { marketOf } from '../../lib/leadEngine/permission';
import { fetchPageSpeed } from '../../lib/signals/pageSpeed';
import { lookUpCompany } from '../../server/services/externalSources/companiesHouse';
import { analyzeReviewIntelligence } from '../../server/services/reviews/reviewIntelligence';
import { findWebPresence } from '../contactStrategy/lib/webPresence';
import { parseFeaturesAndSignals } from './featureParser';
import { inspectWebsite } from './inspector';
import { auditInquiryPaths } from './lib/inquiryPathAudit';
import { findSignedOwner } from './lib/siteFacts';
import { siteAgreement } from './lib/siteIdentity';
import { crawlWebsiteWithFirecrawl } from './lib/websiteCrawl';
import { buildWebsiteAuditScore, deriveWebsiteQuality } from './qualityAudit';
import type { ScrapedSignals } from './types';

type Note = (message: string, data?: Record<string, unknown>) => void;

type SocialPlatform = NonNullable<RawLeadData['socialLinks']>[number]['platform'];
const PLATFORM_NAMES: Record<SocialPlatform, string> = { facebook: 'Facebook', instagram: 'Instagram', tiktok: 'TikTok', youtube: 'YouTube', x: 'X', linkedin: 'LinkedIn' };

function socialPlatformOf(url: string): SocialPlatform | null {
  const name = /^https?:\/\/(?:[\w-]+\.)*?(facebook|instagram|tiktok|youtube|linkedin|twitter|x)\.com\//i.exec(url)?.[1].toLowerCase();
  return name === 'twitter' ? 'x' : (name as SocialPlatform | undefined) || null;
}

const wasRead = (site: ScrapedSignals) => site.fetchSucceeded && !['js_rendered_uncertain', 'inaccessible'].includes(site.websiteExistenceStatus);

interface SiteReading {
  site: ScrapedSignals;
  provider: 'native' | 'firecrawl' | 'none';
}

/** Reads a website ourselves. Firecrawl costs up to 4 credits, so it only gets the sites that turn us away. */
async function readSite(website: string | null, note: Note): Promise<SiteReading> {
  const site = await inspectWebsite(website);
  if (!website || wasRead(site) || ['gone', 'robots'].includes(site.unreadReason || '')) return { site, provider: site.fetchSucceeded ? 'native' : 'none' };

  note('We could not read the website ourselves, so Firecrawl tries it.', { provider: 'firecrawl', website });
  const crawl = await crawlWebsiteWithFirecrawl(website);
  if (!crawl) return { site, provider: site.fetchSucceeded ? 'native' : 'none' };
  const parsed = await parseFeaturesAndSignals(crawl.html, crawl.finalUrl, crawl.finalUrl.startsWith('https:'), false, false, 200, false, { isWholeSite: crawl.pages.length > 1 });
  return {
    provider: 'firecrawl',
    site: {
      ...parsed,
      pages: crawl.pages,
      // A browser warning about the certificate is a fact that Firecrawl does not see.
      sslStatus: site.sslStatus === 'https_invalid_certificate' ? site.sslStatus : parsed.sslStatus,
      detectedEmail: parsed.detectedEmail || site.detectedEmail,
      detectedSocials: [...new Set([...site.detectedSocials, ...parsed.detectedSocials])],
      detectedSocialUrls: [...new Set([...(site.detectedSocialUrls || []), ...(parsed.detectedSocialUrls || [])])],
    },
  };
}

function crawlRecord(website: string | null, { site, provider }: SiteReading, observedAt: string): EnrichmentOutput['websiteCrawl'] {
  const pages = site.fetchSucceeded ? site.pages || [] : [];
  return {
    provider,
    status: !website ? 'not_attempted' : wasRead(site) ? 'complete' : pages.length ? 'partial' : 'inconclusive',
    pagesInspected: pages.length,
    pageTypes: pages.map((page) => page.kind),
    sourceUrls: pages.map((page) => page.url),
    pages: pages.map((page) => ({ url: page.url, pageType: page.kind, provider: provider === 'firecrawl' ? 'firecrawl' : 'native', observedAt, wordCount: page.words })),
    observedAt,
    ...(wasRead(site) ? {} : { reason: site.heuristicFlags[0] }),
  };
}

const WAYS_IN: Array<[keyof Pick<InquiryPathAudit, 'bookingStatus' | 'formStatus' | 'phoneStatus' | 'whatsappStatus'>, string]> = [
  ['bookingStatus', 'book online'], ['formStatus', 'send a form'], ['phoneStatus', 'phone'], ['whatsappStatus', 'write on WhatsApp'],
];

/** One or two sentences, built from the facts. */
function summarise(site: ScrapedSignals, paths: InquiryPathAudit, reviews?: ReviewIntelligence): string {
  const ways = WAYS_IN.filter(([path]) => paths[path] === 'working').map(([, words]) => words);
  const website = !wasRead(site) ? site.heuristicFlags[0]
    : `The website opens. ${ways.length === 0 ? 'It shows no way to contact the business.'
      : ways.length === 1 ? `A customer can only ${ways[0]}.`
        : `A customer can ${ways.slice(0, -1).join(', ')} or ${ways[ways.length - 1]}.`}`;
  if (!reviews?.analyzedReviewCount) return website;
  const count = reviews.themes.find((theme) => theme.theme === 'customer_reported_unreachable')?.count || 0;
  const read = `${reviews.analyzedReviewCount} review${reviews.analyzedReviewCount === 1 ? '' : 's'}`;
  return `${website} We read ${read}: ${count ? `${count} say${count === 1 ? 's' : ''} that the business was hard to reach.` : 'none says that the business was hard to reach.'}`;
}

/**
 * Research: reads the business's own website, the reviews that we have and,
 * for British firms, the company register, and writes down what was seen. No AI
 * takes part, so nothing here is a guess. It also completes the lead itself:
 * a website that was missing, the owner's name, and whether the site and the
 * listing are the same business.
 */
export async function runEnrichmentAgent(lead: RawLeadData, onProgress: Note = () => {}): Promise<EnrichmentOutput> {
  const observedAt = new Date().toISOString();
  const evidence: EnrichmentEvidence[] = [];
  const signals: string[] = [];
  const prove = (claim: string, proof: string, source: string, sourceUrl: string | null, category: EnrichmentEvidence['category'] = 'technical') =>
    evidence.push({ claim, evidence: proof, source, sourceUrl, category, observedAt, claimType: 'observed_fact', confidence: 'high' });

  // The website. A listing without one is checked with one search first: nobody
  // wants an email that says "you have no website" when they have one.
  onProgress(lead.website ? `Reading the website of "${lead.name}".` : `"${lead.name}" lists no website. Searching for one.`, { website: lead.website });
  let reading = await readSite(lead.website, onProgress);
  let possibleWebsite: string | null = null;
  if (!lead.website) {
    const found = (await findWebPresence(lead)).website;
    const candidate = found ? await readSite(found, onProgress) : null;
    const same = found && candidate ? siteAgreement({ ...lead, website: found }, candidate.site) : null;
    if (found && candidate && (same?.phone || same?.street)) {
      lead.website = found;
      lead.fieldProvenance = { ...lead.fieldProvenance, website: { value: found, sourceUrl: found, sourceField: 'page_content', observedAt, confidence: 'high' } };
      reading = candidate;
    } else if (found) {
      possibleWebsite = found;
      signals.push(`A website with this name exists (${found}), but we could not confirm that it belongs to this business`);
    }
  }
  const { site } = reading;
  const read = wasRead(site);
  onProgress(`Website of "${lead.name}": ${read ? 'read' : site.heuristicFlags[0]}`, { provider: reading.provider, status: site.websiteExistenceStatus, pages: site.pages?.length || 0 });

  // Do the site and the listing describe the same business?
  const same = site.fetchSucceeded ? siteAgreement(lead, site) : null;
  if (same?.phone || same?.street) {
    const fact = same.phone ? `the phone number ${lead.phone}` : `the street address ${lead.address}`;
    prove('The website belongs to this business', `The website shows ${fact}, the same as the listing.`, 'website_cross_check', lead.website);
    if (same.name && ['unverified', 'web_unverified', 'social_unverified'].includes(lead.verificationStatus || '')) lead.verificationStatus = 'observed';
  }

  const socials = new Map((lead.socialLinks || []).map((link) => [link.url, link]));
  for (const url of site.detectedSocialUrls || []) {
    const platform = socialPlatformOf(url);
    if (platform && !socials.has(url)) socials.set(url, { platform, url, source: 'website' });
  }
  lead.socialLinks = [...socials.values()];
  const [paths, pageSpeed, company] = await Promise.all([
    auditInquiryPaths(lead.website || '', site, {
      phone: lead.phone,
      phoneValid: lead.contactVerification?.phoneValid,
      whatsappVerified: ['provider_verified', 'operator_verified'].includes(lead.contactVerification?.whatsapp || ''),
    }),
    read ? fetchPageSpeed(lead.website) : undefined,
    marketOf(lead) === 'GB' ? lookUpCompany({ name: lead.name, address: lead.address, companyNumber: site.companyNumber }) : null,
  ]);
  site.inquiryPathAudit = paths;
  site.pageSpeed = pageSpeed;

  if (company) {
    prove(`Companies House lists ${company.name} as ${company.status}`, company.matchedBy === 'number_on_website' ? 'The website prints this company number.' : 'The name and the postcode are the same.', 'companies_house', company.url, 'commercial');
    if (!['active', 'open', 'registered', 'unknown'].includes(company.status)) {
      const reason = `Companies House lists ${company.name} as ${company.status}. Check that the business still trades.`;
      signals.unshift(reason);
      // The trade may go on under a new company, so a person has to look, once.
      if (!lead.answeredQuestions?.includes(reason)) {
        lead.verificationStatus = 'needs_review';
        lead.verificationReasons = [reason];
      }
    }
  }

  // Who decides: the site knows best, then the owner's own replies to reviews, then the register.
  const signed = findSignedOwner((lead.publicReviewSnippets || []).map((review) => review.ownerResponse || ''), lead.name);
  const owner = site.ownerName ? { name: site.ownerName, role: 'owner', evidence: 'The website names this person as the owner.', sourceUrl: lead.website }
    : signed ? { name: signed, role: 'owner', evidence: 'This person signs the replies to reviews as the owner.', sourceUrl: lead.googleMapsUrl || null }
      : company?.director ? { name: company.director, role: 'director', evidence: `Companies House lists this person as a director of ${company.name}.`, sourceUrl: company.url }
        : null;
  // Without a name now, an older one goes too: earlier checks sometimes took other words on the page for a name.
  if (owner || read) lead.decisionMakerResearch = owner ? { ...owner, confidence: 80, observedAt } : undefined;

  const reviews = analyzeReviewIntelligence(lead);
  const websiteAudit = buildWebsiteAuditScore(site);
  const quality = deriveWebsiteQuality(site, websiteAudit);
  return {
    hasWebsite: site.hasWebsite,
    possibleWebsite,
    websiteExistenceStatus: site.websiteExistenceStatus,
    unreadReason: site.unreadReason,
    websiteQuality: quality.quality,
    websiteQualityEvidence: quality.evidence,
    websiteQualityStatus: read ? 'measured' : 'provisional',
    websiteAudit,
    websiteCrawl: crawlRecord(lead.website, reading, observedAt),
    pageSpeed,
    signals: [...signals, ...site.heuristicFlags],
    summary: summarise(site, paths, reviews),
    evidence,
    sslStatus: site.sslStatus,
    mobileOptimizedHint: site.mobileOptimizedHint,
    mobileDetectionStatus: site.mobileDetectionStatus,
    staleYearDetected: site.staleYearDetected,
    contentLanguage: site.contentLanguage,
    hasBookingOrPayment: site.hasBookingOrPayment,
    bookingDetectionStatus: site.bookingDetectionStatus,
    bookingProvider: site.bookingProvider || null,
    inquiryPathAudit: paths,
    detectedFeatures: site.features,
    promisesEmergencyService: Boolean(site.promisesEmergencyService),
    detectedEmail: site.detectedEmail,
    detectedSocials: [...new Set([...site.detectedSocials, ...lead.socialLinks.map(({ platform }) => PLATFORM_NAMES[platform])])],
    detectedSocialUrls: [...new Set([...(site.detectedSocialUrls || []), ...lead.socialLinks.map((link) => link.url)])],
    contactDiscovery: site.contactDiscovery,
    ownerName: owner?.name || null,
    company,
    companyNumber: company?.number || site.companyNumber || null,
    siteTools: site.siteTools || [],
    adTags: site.adTags,
    detectedAdSpend: read && site.detectedAdSpend,
    detectedEcommercePlatform: site.detectedEcommercePlatform,
    hiringSignal: site.hiringSignal,
    serviceOfferings: site.serviceOfferings || [],
    jsonLdData: site.jsonLdData || undefined,
    reviewIntelligence: reviews,
    promptInjectionDetected: Boolean(site.promptInjectionDetected),
  };
}
