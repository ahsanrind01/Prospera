import { logger } from '../core/logger';
import { extractEmailsFromHtml, extractPhoneCandidates } from '../../agents/enrichment/featureParser';
import type { RawLeadData } from '../../src/types';

/**
 * Deep contact-page crawler.
 *
 * Static-HTML scraping misses real-estate / clinic / agency sites whose
 * contact information only appears on dedicated pages (/contact,
 * /contact-us, /about, /about-us, /team, /staff, /meet-the-team). A
 * plain `curl https://example.com` often returns a marketing landing page
 * that has no email at all.
 *
 * The crawler enumerates the most-likely contact page slugs, fetches each
 * with a hardened timeout, and unions the extracted email candidates.
 *
 * This is independent of any third-party API. It costs only a few small
 * HTTP requests per lead. Always opt-in via `DEEP_CONTACT_CRAWL_ENABLED=true`.
 */

const CONTACT_SLUGS = [
  'contact',
  'contact-us',
  'contact.php',
  'contact.html',
  'get-in-touch',
  'reach-us',
  'about',
  'about-us',
  'about.php',
  'about.html',
  'team',
  'staff',
  'meet-the-team',
  'our-team',
  'agents',
  'realtors',
  'people',
  'leadership',
  'company',
];

/**
 * Pages that almost never contain useful contacts in SMB websites, but for
 * which we still scan in case of catch-all landing pages.
 */
const RELAXED_SLUGS = ['home', 'index', 'index.html', 'index.php'];

export interface DeepCrawlResult {
  pagesFetched: number;
  emailsFound: string[];
  phonesFound: string[];
  pagesWithText: string[];
  reason: string;
}

export async function deepCrawlContactPages(lead: RawLeadData, opts?: {
  timeoutMs?: number;
  maxPages?: number;
  additionalSlugs?: string[];
}): Promise<DeepCrawlResult> {
  const enabled = process.env.DEEP_CONTACT_CRAWL_ENABLED === 'true';
  if (!enabled) {
    return { pagesFetched: 0, emailsFound: [], phonesFound: [], pagesWithText: [], reason: 'DEEP_CONTACT_CRAWL_ENABLED is not true' };
  }
  const domain = extractCrawlDomain(lead);
  if (!domain) {
    return { pagesFetched: 0, emailsFound: [], phonesFound: [], pagesWithText: [], reason: 'No website or social URL on the lead' };
  }
  const slugs = [...CONTACT_SLUGS, ...RELAXED_SLUGS, ...(Array.isArray(opts?.additionalSlugs) ? opts.additionalSlugs.filter(Boolean) : [])];
  const seenHrefs = new Set<string>();
  const emails = new Set<string>();
  const phones = new Set<string>();
  const pagesWithText: string[] = [];
  let pagesFetched = 0;
  const timeoutMs = Math.max(2000, Number(opts?.timeoutMs || 5000));
  const maxPages = Math.min(15, Math.max(1, Number(opts?.maxPages || 8)));

  for (const slug of slugs) {
    if (pagesFetched >= maxPages) break;
    const url = `${domain.protocol}//${domain.host}/${slug}`.replace(/\/+$/, '');
    if (seenHrefs.has(url)) continue;
    seenHrefs.add(url);
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      const response = await fetch(url, {
        method: 'GET',
        redirect: 'follow',
        signal: controller.signal,
        headers: {
          'User-Agent': 'Mozilla/5.0 (compatible; ProsperaContactBot/1.0; +https://prospera.example.com)',
          'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
        },
      });
      clearTimeout(timer);
      if (!response.ok) continue;
      pagesFetched++;
      const text = await response.text();
      pagesWithText.push(url);
      const htmlBody = stripNonBodyTags(text);
      for (const email of extractEmailsFromHtml(htmlBody)) emails.add(email);
      for (const phone of extractPhoneCandidates(htmlBody)) phones.add(phone);
    } catch (err: any) {
      logger.debug({ url, err: err.message }, '[DeepCrawl] page fetch failed');
    }
  }

  return {
    pagesFetched,
    emailsFound: [...emails],
    phonesFound: [...phones],
    pagesWithText,
    reason: pagesFetched
      ? `Fetched ${pagesFetched}/${maxPages} candidate pages on ${domain.host}`
      : `No candidate pages responded on ${domain.host}`,
  };
}

function extractCrawlDomain(lead: RawLeadData): { host: string; protocol: string } | null {
  const candidate = lead.website
    || lead.socialDiscovery?.extractedContactLinks?.find((l) => l.type === 'official_website')?.url
    || null;
  if (!candidate) return null;
  try {
    const u = new URL(candidate.startsWith('http') ? candidate : `https://${candidate}`);
    const host = u.hostname.replace(/^www\./, '').toLowerCase();
    if (/^(localhost|127\.0\.0\.1|0\.0\.0\.0)$/i.test(host)) return null;
    return { host, protocol: u.protocol.replace(':', '') };
  } catch {
    return null;
  }
}

function stripNonBodyTags(html: string): string {
  // Cheap pre-strip: remove <script> and <style> to reduce false positives
  // from tracker/sample data, but keep the body content which is what we
  // actually want to scan.
  return html
    .replace(/<script\b[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style\b[\s\S]*?<\/style>/gi, ' ')
    .replace(/<svg\b[\s\S]*?<\/svg>/gi, ' ')
    .replace(/<!--[\s\S]*?-->/g, ' ');
}
