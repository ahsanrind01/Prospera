import {
  RawLeadData,
  SearchProviderName,
  LeadSourceObservation,
} from '../../src/types';
import { logger } from '../../lib/core/logger';
import { LLMClient } from '../../lib/core/llmClient';
import { normalizeName, normalizeE164Phone } from '../../lib/leadEngine/dedupe';
import { Type } from '@google/genai';
import { safePromptData } from '../enrichment/lib/untrustedContent';
import {
  classifyAddressGeography,
  assessCommercialEligibility,
} from '../finder';
import { canPursueLead } from '../eligibility';

import { SearchResultItem } from './types';
import { classifySearchPageType, canonicalSearchUrl } from './classifier';
import { buildDiscoveryQueryPlan } from './queryPlan';
import { fetchDuckDuckGoSearch, fetchTavilySearch, fetchSerpApiSearch, fetchFirecrawlSearch } from './providers';
import { verifyTopSearchResults, groundedValue, groundedUrl } from './verification';

interface ExtractedBusinessLead {
  businessName: string;
  isRealLocalBusiness: boolean;
  statedAddress?: string | null;
  statedPhone: string | null;
  directWebsite: string | null;
  estimatedPopularityScore?: number | null;
  evidence: string;
  sourceResultIds?: string[];
  confidence: 'low' | 'medium' | 'high';
}

interface LLMExtractionResponse {
  businesses: ExtractedBusinessLead[];
}

export async function discoverWebSearchLeads(
  category: string,
  city: string,
  limit: number = 4,
  onProgress?: (message: string, data?: Record<string, unknown>) => void,
  country?: string
): Promise<RawLeadData[]> {
  logger.info({ category, city, country, limit }, 'Executing Web Search Discovery pass for local businesses');
  onProgress?.('Preparing bounded web-search query plan.', { provider: 'web_search' });

  const queryPlan = await buildDiscoveryQueryPlan(category, city, country);
  const rawResults: SearchResultItem[] = [];
  const providersAttempted: SearchProviderName[] = [];
  const targetYield = Math.max(3, Math.min(limit, 5));

  // Step 1: Tavily Search (Primary Structured Web Discovery)
  const tavilyConfigured = process.env.TAVILY_ENABLED !== 'false' && Boolean(process.env.TAVILY_API_KEY);
  if (tavilyConfigured && queryPlan[0]) {
    providersAttempted.push('tavily');
    onProgress?.('Running primary web discovery via Tavily.', { provider: 'tavily', query: queryPlan[0] });
    const tavilyRes = await fetchTavilySearch(queryPlan[0], 10);
    if (tavilyRes.status === 'success' && tavilyRes.results.length > 0) {
      rawResults.push(...tavilyRes.results);
      onProgress?.(`Tavily yielded ${tavilyRes.results.length} web search result(s).`, {
        provider: 'tavily',
        results: tavilyRes.results.length,
      });
    }
  }

  // Step 2: DuckDuckGo Organic Queries (Free Search Tier)
  const candidateYield = rawResults.filter((r) => !classifySearchPageType(r.url, r.title, r.snippet).isDisqualified).length;
  if (candidateYield < targetYield) {
    providersAttempted.push('duckduckgo');
    onProgress?.('Running free/organic web-search queries to expand recall.', {
      provider: 'duckduckgo',
      queries: queryPlan.slice(0, 3),
    });
    const ddgResponses = await Promise.all(queryPlan.slice(0, 3).map((q) => fetchDuckDuckGoSearch(q)));
    for (const ddgRes of ddgResponses) {
      if (ddgRes.status === 'success' && ddgRes.results.length > 0) {
        rawResults.push(...ddgRes.results);
      }
    }
  }

  // Step 3: SerpAPI Fallback (Single pass if yield remains insufficient)
  const currentVerifiedYield = rawResults.filter((r) => !classifySearchPageType(r.url, r.title, r.snippet).isDisqualified).length;
  if (currentVerifiedYield < targetYield && process.env.SERPAPI_KEY) {
    providersAttempted.push('serpapi');
    onProgress?.('Attempting SerpAPI fallback to supplement candidate yield.', { provider: 'serpapi' });
    const serpRes = await fetchSerpApiSearch(queryPlan[0]);
    if (serpRes.status === 'success' && serpRes.results.length > 0) {
      rawResults.push(...serpRes.results);
    }
  }

  // Step 4: Firecrawl fallback is based on useful candidate yield
  const postSecondaryYield = rawResults.filter((r) => !classifySearchPageType(r.url, r.title, r.snippet).isDisqualified).length;
  if (postSecondaryYield < targetYield && process.env.FIRECRAWL_API_KEY) {
    providersAttempted.push('firecrawl');
    onProgress?.('Attempting Firecrawl search fallback for zero-result recovery.', { provider: 'firecrawl' });
    const firecrawlRes = await fetchFirecrawlSearch(queryPlan[0], 10);
    if (firecrawlRes.status === 'success' && firecrawlRes.results.length > 0) {
      rawResults.push(...firecrawlRes.results);
    }
  }

  if (rawResults.length === 0) {
    logger.info({ category, city, providersAttempted }, '[WebSearchFinder] 0 raw search results returned across all providers');
    return [];
  }

  onProgress?.(`Web search collected ${rawResults.length} raw result(s); deduplicating and classifying page types.`, {
    provider: 'web_search',
    rawCount: rawResults.length,
  });

  const seenUrls = new Set<string>();
  const uniqueResults: SearchResultItem[] = [];

  for (const r of rawResults) {
    const canonical = r.url ? canonicalSearchUrl(r.url) : normalizeName(r.title);
    if (!seenUrls.has(canonical)) {
      seenUrls.add(canonical);
      const classification = classifySearchPageType(r.url, r.title, r.snippet);
      if (!classification.isDisqualified) {
        uniqueResults.push({
          ...r,
          url: r.url ? canonicalSearchUrl(r.url) : r.url,
          pageType: classification.pageType,
        });
      }
    }
  }

  if (uniqueResults.length === 0) {
    logger.info({ category, city }, '[WebSearchFinder] All search results were classified as directories, articles, or listicles; 0 commercial candidates');
    return [];
  }

  const verifiedResults = await verifyTopSearchResults(uniqueResults, onProgress);

  const prompt = `
You are the WEB SEARCH DISCOVERY agent for Prospera.
Your task is to analyze organic web search results for the requested category and city context and extract individual, real local businesses.

==================================================
ORGANIC SEARCH RESULTS SNIPPETS:
==================================================
Requested category: ${safePromptData('requested_category', category)}
Search city context: ${safePromptData('search_city_context', city)}

${verifiedResults.slice(0, 15).map((r, i) => `[Result ${i + 1} | ID ${r.resultId || `web-result-${i + 1}`}]
Title: ${safePromptData('search_title', r.title)}
URL: ${safePromptData('search_url', r.url)}
Snippet: ${safePromptData('search_snippet', r.snippet)}
${r.pageContent ? `Verified page content (${r.contentProvider}): ${safePromptData('verified_page_content', r.pageContent)}` : 'Verified page content: not available; use the snippet only as discovery evidence.'}`).join('\n\n')}

==================================================
DISCIPLINE & EXTRACTION RULES
==================================================
1. ONLY extract specific, real, single local commercial businesses (e.g. "Joe's Plumbing & Drain", "Austin Smile Dental").
2. STRICTLY REJECT directory pages, aggregators, blog roundups, top-10 lists, government agencies, Yelp, YellowPages, Angi, Houzz, Thumbtack, Tripadvisor, Forbes, etc.
   Also reject public/government schools, universities, ministries, education departments, school boards, nonprofit institutions, and public-sector entities.
3. For each real business:
   - Extract the clean business name.
   - Extract their direct website URL if mentioned or if the link is their primary homepage (NOT a directory listing link).
   - Extract their street address or local neighborhood ONLY when present in the supplied evidence; otherwise return null. NEVER use the city name as the street address.
   - Extract their phone number ONLY when visible in the supplied page content or snippet. Never infer one.
   - Do NOT invent a popularity score. Return null unless an observed count or explicit popularity fact is present in a cited result.
   - Return sourceResultIds for every result that supports the business.
4. Set "isRealLocalBusiness" = true ONLY for bona fide single operating business entities.
5. If two results have the same business name but different phone numbers or different addresses, they are SEPARATE BRANCHES or SEPARATE BUSINESSES — do not merge them.

Return valid JSON matching schema.`;

  const schema = {
    type: Type.OBJECT,
    properties: {
      businesses: {
        type: Type.ARRAY,
        items: {
          type: Type.OBJECT,
          properties: {
            businessName: { type: Type.STRING, description: 'Clean business name' },
            isRealLocalBusiness: {
              type: Type.BOOLEAN,
              description: 'True if a single commercial business, false if directory/list/article',
            },
            statedAddress: { type: Type.STRING, description: 'Physical street address or neighborhood, or null when not observed' },
            statedPhone: { type: Type.STRING, description: 'Direct phone number if visible' },
            directWebsite: { type: Type.STRING, description: 'Direct official domain URL if visible' },
            estimatedPopularityScore: {
              type: Type.INTEGER,
              description: 'Observed popularity only; null when no explicit count or source fact exists',
            },
            evidence: { type: Type.STRING, description: 'Snippet proof supporting extraction' },
            sourceResultIds: { type: Type.ARRAY, items: { type: Type.STRING }, description: 'Stable result IDs supporting this candidate' },
            confidence: {
              type: Type.STRING,
              enum: ['low', 'medium', 'high'],
              description: 'Confidence in genuine local business identity',
            },
          },
          required: ['businessName', 'isRealLocalBusiness', 'confidence', 'evidence', 'sourceResultIds'],
        },
      },
    },
    required: ['businesses'],
  };

  try {
    const rawExtract = await LLMClient.generate<LLMExtractionResponse>('finder', prompt, schema, {
      temperature: 0.1,
      systemInstruction:
        'You extract genuine local business leads from organic search results with strict evidence grounding. Never invent fake phone numbers or addresses.',
    });

    const leads: RawLeadData[] = [];
    const seenIdentities = new Set<string>();

    if (rawExtract && Array.isArray(rawExtract.businesses)) {
      for (const b of rawExtract.businesses) {
        if (!b.isRealLocalBusiness || !b.businessName || b.confidence === 'low') {
          continue;
        }

        const norm = normalizeName(b.businessName);
        if (norm.length < 2) continue;

        const citedResults = Array.isArray(b.sourceResultIds)
          ? verifiedResults.filter((result) => b.sourceResultIds!.includes(result.resultId || ''))
          : [];
        if (citedResults.length === 0) continue;
        const groundingResults = citedResults;
        const evidenceText = [b.evidence, ...groundingResults.map((result) => `${result.title} ${result.snippet} ${result.pageContent || ''}`)].join(' ');
        const matchedEvidence = b.directWebsite
          ? verifiedResults.find((result) => {
              try {
                return new URL(result.url).hostname.replace(/^www\./, '') === new URL(b.directWebsite!).hostname.replace(/^www\./, '');
              } catch {
                return result.url === b.directWebsite;
              }
            })
          : verifiedResults.find((result) => normalizeName(result.title).includes(norm) || norm.includes(normalizeName(result.title)));

        const groundedName = groundedValue(b.businessName, evidenceText);
        const groundedAddress = groundedValue(b.statedAddress, evidenceText);
        const rawGroundedPhone = groundedValue(b.statedPhone, evidenceText);
        const groundedPhone = rawGroundedPhone ? normalizeE164Phone(rawGroundedPhone, city) : '';
        const groundedWebsite = groundedUrl(b.directWebsite, groundingResults);

        if (!groundedName || !b.evidence) continue;

        const identityKey = `${norm}:${groundedPhone || 'no_phone'}:${groundedWebsite || groundedAddress || 'no_domain'}`;
        if (seenIdentities.has(identityKey)) continue;
        seenIdentities.add(identityKey);

        const now = new Date().toISOString();
        const geography = groundedAddress
          ? classifyAddressGeography(groundedAddress, city)
          : { status: 'uncertain' as const, reason: 'No observed street address in web evidence' };
        const eligibility = assessCommercialEligibility(
          groundedName,
          groundedAddress || '',
          '',
          [],
          groundedWebsite,
          { phone: groundedPhone }
        );
        const policy = canPursueLead({
          placeId: `web_candidate_${norm}`,
          name: groundedName,
          address: groundedAddress || '',
          phone: groundedPhone,
          website: groundedWebsite,
          commercialEligibility: eligibility.commercialEligibility,
          entityType: eligibility.entityType,
          eligibilityConfidence: eligibility.confidence,
          eligibilityEvidence: eligibility.evidence,
        });
        const primaryResult = citedResults[0] || matchedEvidence || verifiedResults[0];
        const supports = (value: string, fallback = primaryResult): SearchResultItem | undefined => {
          const needle = value.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
          return groundingResults.find((result) =>
            `${result.title} ${result.snippet} ${result.pageContent || ''}`
              .toLowerCase()
              .replace(/[^a-z0-9]+/g, ' ')
              .includes(needle)
          ) || fallback;
        };
        const nameResult = supports(groundedName);
        const phoneResult = groundedPhone ? supports(groundedPhone) : undefined;
        const addressResult = groundedAddress ? supports(groundedAddress) : undefined;
        const websiteResult = groundedWebsite ? groundingResults.find((result) => {
          try {
            return new URL(result.url).hostname.replace(/^www\./i, '') === new URL(groundedWebsite).hostname.replace(/^www\./i, '');
          } catch {
            return false;
          }
        }) || primaryResult : undefined;

        const fieldProvenance: RawLeadData['fieldProvenance'] = {
          name: {
            value: groundedName,
            resultId: nameResult?.resultId,
            sourceUrl: nameResult?.url,
            sourceField: 'title',
            observedAt: now,
            provider: nameResult?.provider,
            confidence: 'high',
          },
          ...(groundedPhone
            ? {
                phone: {
                  value: groundedPhone,
                  resultId: phoneResult?.resultId,
                  sourceUrl: phoneResult?.url,
                  sourceField: 'snippet',
                  observedAt: now,
                  provider: phoneResult?.provider,
                  confidence: 'high',
                },
              }
            : {}),
          ...(groundedAddress
            ? {
                address: {
                  value: groundedAddress,
                  resultId: addressResult?.resultId,
                  sourceUrl: addressResult?.url,
                  sourceField: 'snippet',
                  observedAt: now,
                  provider: addressResult?.provider,
                  confidence: 'medium',
                },
              }
            : {}),
          ...(groundedWebsite
            ? {
                website: {
                  value: groundedWebsite,
                  resultId: websiteResult?.resultId,
                  sourceUrl: websiteResult?.url,
                  sourceField: 'link',
                  observedAt: now,
                  provider: websiteResult?.provider,
                  confidence: 'high',
                },
              }
            : {}),
        };

        const sourceObservations: LeadSourceObservation[] = groundingResults.map((r) => ({
          sourceKind: 'search',
          provider: r.provider === 'tavily' ? 'search_provider' : r.provider === 'firecrawl' ? 'browser' : 'search_provider',
          sourceUrl: r.url,
          observedAt: r.retrievedAt || now,
        }));

        const lead: RawLeadData = {
          placeId: `web_search_${city.toLowerCase().replace(/\s+/g, '_')}_${norm}_${Math.random().toString(36).slice(2, 6)}`,
          name: groundedName,
          address: groundedAddress || '',
          phone: groundedPhone || '',
          website: groundedWebsite,
          city,
          requestedCategory: category,
          searchCityContext: city,
          category: undefined,
          categoryUnverified: true,
          candidateState: 'identity_pending',
          verificationStatus: 'web_unverified',
          verificationReasons: ['Extracted from cited web-search evidence; identity and category require verification.'],
          isSynthetic: false,
          isEstimatedFromHeuristic: false,
          estimatedPopularity: null,
          types: [],
          geographyStatus: geography.status,
          categoryMatchStatus: 'unverified',
          entityType: eligibility.entityType,
          commercialEligibility: eligibility.commercialEligibility,
          eligibilityConfidence: eligibility.confidence,
          eligibilityReasons: eligibility.reasons,
          eligibilityEvidence: eligibility.evidence,
          eligibilityDecision: policy.decision,
          discoverySources: ['web_search'],
          discoveryEvidence: [b.evidence, groundedAddress, groundedPhone, groundedWebsite, ...groundingResults.map((result) => result.url)].filter((x): x is string => Boolean(x)),
          discoveryQuery: queryPlan.join(' | '),
          fieldProvenance,
          sourceObservations,
          ...(matchedEvidence?.pageContent && matchedEvidence.contentProvider === 'firecrawl'
            ? {
                discoveryWebsiteEvidence: {
                  provider: 'firecrawl' as const,
                  sourceUrl: matchedEvidence.url,
                  content: matchedEvidence.pageContent.slice(0, 12000),
                  observedAt: now,
                },
              }
            : {}),
        };

        leads.push(lead);
        if (leads.length >= limit) break;
      }
    }

    logger.info({ extractedLeadsCount: leads.length }, '[WebSearchFinder] Extracted verified organic search leads');
    return leads;
  } catch (err: any) {
    logger.warn({ err: err.message }, '[WebSearchFinder] LLM extraction pass failed gracefully');
    return [];
  }
}
