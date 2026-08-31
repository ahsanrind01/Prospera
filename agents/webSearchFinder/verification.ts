import { normalizeName, normalizeE164Phone } from '../../lib/leadEngine/dedupe';
import { crawlWebsiteWithFirecrawl } from '../enrichment/lib/websiteCrawl';
import { isOwnedBusinessWebsite } from '../enrichment/lib/websiteUrl';
import { extractJsonLdData } from '../enrichment/lib/jsonLdParser';
import { extractWhatsAppNumber } from '../../server/services/outreach/whatsappNormalization';
import { SearchResultItem } from './types';
import { classifySearchPageType, canonicalSearchUrl } from './classifier';

export function htmlToEvidenceText(html: string): string {
  return html
    .replace(/<script\b[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style\b[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;|&#160;/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 12000);
}

export async function verifyTopSearchResults(
  results: SearchResultItem[],
  onProgress?: (message: string, data?: Record<string, unknown>) => void
): Promise<SearchResultItem[]> {
  const maxVerify = Math.max(0, Math.min(Number(process.env.WEB_DISCOVERY_FIRECRAWL_LIMIT || 3), 5));
  if (maxVerify === 0 || process.env.FIRECRAWL_ENRICHMENT_ENABLED === 'false' || !process.env.FIRECRAWL_API_KEY) {
    return results.map((r) => {
      const { pageType, disqualificationReason, isDisqualified } = classifySearchPageType(r.url, r.title, r.snippet);
      return {
        ...r,
        pageType,
        verificationStatus: isDisqualified ? 'directory_listing' : 'unverified',
        verificationFailureReason: disqualificationReason || undefined,
      };
    });
  }

  const candidates = results
    .filter((r) => {
      const { isDisqualified } = classifySearchPageType(r.url, r.title, r.snippet);
      return !isDisqualified && isOwnedBusinessWebsite(r.url);
    })
    .slice(0, maxVerify);

  if (!candidates.length) return results;

  onProgress?.(`Verifying ${candidates.length} promising business domain(s) with Firecrawl.`, {
    provider: 'firecrawl',
    candidates: candidates.length,
  });

  const verified = await Promise.all(
    candidates.map(async (result) => {
      try {
        const crawl = await crawlWebsiteWithFirecrawl(result.url);
        const html = crawl?.html || '';
        const pageContent = html ? htmlToEvidenceText(html) : '';

        const classification = classifySearchPageType(result.url, result.title, result.snippet, pageContent);

        const jsonLd = html ? extractJsonLdData(html) : null;
        const phoneMatch = pageContent.match(/(?:\+?1[\s.-]?)?\(?[0-9]{3}\)?[\s.-]?[0-9]{3}[\s.-]?[0-9]{4}/);
        const emailMatch = pageContent.match(/[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/);
        const waNumber = extractWhatsAppNumber(html || pageContent);

        const extractedContacts = {
          phone: jsonLd?.telephone || (phoneMatch ? normalizeE164Phone(phoneMatch[0]) : null),
          email: jsonLd?.email || (emailMatch ? emailMatch[0].toLowerCase() : null),
          whatsapp: waNumber,
          bookingUrl: /calendly|fresha|vagaro|acuity/i.test(html) ? result.url : null,
          jsonLd,
        };

        return {
          ...result,
          pageContent,
          contentProvider: 'firecrawl' as const,
          pageType: classification.pageType,
          verificationStatus: classification.isDisqualified ? ('directory_listing' as const) : ('verified' as const),
          verificationFailureReason: classification.disqualificationReason || undefined,
          extractedContacts,
        };
      } catch {
        return {
          ...result,
          verificationStatus: 'unverified' as const,
        };
      }
    })
  );

  const byUrl = new Map(verified.map((v) => [v.url, v]));
  return results.map((r) => byUrl.get(r.url) || {
    ...r,
    pageType: classifySearchPageType(r.url, r.title, r.snippet).pageType,
  });
}

export function groundedValue(value: unknown, evidence: string): string | null {
  const candidate = String(value || '').trim();
  if (!candidate || candidate.length < 2) return null;
  const normalize = (text: string) => text.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  return normalize(evidence).includes(normalize(candidate)) ? candidate : null;
}

export function groundedUrl(value: unknown, results: SearchResultItem[]): string | null {
  const candidate = String(value || '').trim();
  if (!/^https?:\/\//i.test(candidate) || !isOwnedBusinessWebsite(candidate)) return null;
  let host = '';
  try {
    host = new URL(candidate).hostname.replace(/^www\./i, '').toLowerCase();
  } catch {
    return null;
  }
  return results.some((result) => {
    try {
      return new URL(result.url).hostname.replace(/^www\./i, '').toLowerCase() === host;
    } catch {
      return false;
    }
  })
    ? canonicalSearchUrl(candidate)
    : null;
}

export function canMergeCrossResultItems(
  itemA: { name: string; phone?: string | null; address?: string | null; website?: string | null },
  itemB: { name: string; phone?: string | null; address?: string | null; website?: string | null }
): boolean {
  let matchingSignals = 0;

  const normA = normalizeName(itemA.name);
  const normB = normalizeName(itemB.name);
  if (normA && normB && (normA === normB || normA.includes(normB) || normB.includes(normA))) {
    matchingSignals += 1;
  }

  const phoneA = itemA.phone?.replace(/\D/g, '');
  const phoneB = itemB.phone?.replace(/\D/g, '');
  if (phoneA && phoneB && phoneA.length >= 7 && phoneB.length >= 7 && phoneA === phoneB) {
    matchingSignals += 1;
  }

  const webA = itemA.website ? canonicalSearchUrl(itemA.website) : '';
  const webB = itemB.website ? canonicalSearchUrl(itemB.website) : '';
  if (webA && webB && webA === webB) {
    matchingSignals += 1;
  }

  const addrA = (itemA.address || '').toLowerCase().replace(/[^a-z0-9]/g, '');
  const addrB = (itemB.address || '').toLowerCase().replace(/[^a-z0-9]/g, '');
  if (addrA && addrB && addrA.length >= 8 && addrB.length >= 8 && (addrA.includes(addrB) || addrB.includes(addrA))) {
    matchingSignals += 1;
  }

  return matchingSignals >= 2;
}
