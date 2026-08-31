import { logger } from '../core/logger';
import { extractEmailsFromHtml } from '../../agents/enrichment/featureParser';
import type { RawLeadData } from '../../src/types';

/**
 * Social-bio email extractor.
 *
 * Many small businesses include their email in platform bios when the
 * website is missing or hard to scrape:
 *   - Instagram bio: short text under name; usually includes a "mailto:" link
 *     or a plaintext address.
 *   - Facebook "About" / "Page" page: plaintext or "Contact Info" box.
 *   - LinkedIn "Intro" or "Contact info": the email is partially hidden but
 *     the bio text contains it verbatim.
 *   - TikTok: bio text below the display name.
 *   - YouTube "About": plain text.
 *
 * This extractor fetches each profile page and pulls the email regex-match
 * out of the rendered HTML. It is intentionally conservative: one HTTP
 * request per platform, with a strict timeout, and an opt-in env-var
 * guard (`SOCIAL_BIO_SCAN_ENABLED=true`).
 */

const SOCIAL_HOSTS = [
  { host: 'instagram.com', platform: 'instagram', pathProbe: ['/', '/about', '/accounts/login'] as string[] },
  { host: 'facebook.com', platform: 'facebook', pathProbe: ['/about', '/about_contact', '/info', '/'] as string[] },
  { host: 'linkedin.com', platform: 'linkedin', pathProbe: ['/about', '/contact-info'] as string[] },
  { host: 'tiktok.com', platform: 'tiktok', pathProbe: ['/'] as string[] },
  { host: 'youtube.com', platform: 'youtube', pathProbe: ['/about'] as string[] },
];

export interface SocialScanResult {
  platformsScanned: string[];
  emailsFound: string[];
  reason: string;
  fetchStatus: Record<string, 'ok' | 'blocked' | 'not_found' | 'error'>;
}

export async function extractSocialBiosEmails(lead: RawLeadData, opts?: {
  timeoutMs?: number;
  maxProfiles?: number;
}): Promise<SocialScanResult> {
  const enabled = process.env.SOCIAL_BIO_SCAN_ENABLED === 'true';
  if (!enabled) {
    return { platformsScanned: [], emailsFound: [], reason: 'SOCIAL_BIO_SCAN_ENABLED is not true', fetchStatus: {} };
  }

  const urls = collectSocialUrls(lead);
  if (urls.length === 0) {
    return { platformsScanned: [], emailsFound: [], reason: 'No social URLs on the lead', fetchStatus: {} };
  }

  const emails = new Set<string>();
  const platformsScanned: string[] = [];
  const fetchStatus: SocialScanResult['fetchStatus'] = {};
  const timeoutMs = Math.max(2000, Number(opts?.timeoutMs || 5000));
  const maxProfiles = Math.min(MAX_PROFILES, Math.max(1, Number(opts?.maxProfiles || 4)));
  const seen = new Set<string>();

  for (const url of urls.slice(0, maxProfiles)) {
    const platform = matchPlatform(url);
    if (!platform || seen.has(platform)) continue;
    seen.add(platform);

    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      const response = await fetch(url, {
        method: 'GET',
        redirect: 'follow',
        signal: controller.signal,
        headers: {
          'User-Agent': 'Mozilla/5.0 (compatible; ProsperaSocialBot/1.0; +https://prospera.example.com)',
          'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
          'Accept-Language': 'en-US,en;q=0.9',
        },
      });
      clearTimeout(timer);

      if (response.status === 404 || response.status === 410) { fetchStatus[platform] = 'not_found'; continue; }
      if (response.status === 401 || response.status === 403) { fetchStatus[platform] = 'blocked'; continue; }
      if (!response.ok) { fetchStatus[platform] = 'error'; continue; }

      const txt = await response.text();
      // Drop huge JSON blobs some platforms inject.
      const html = txt.length > 400_000 ? txt.slice(0, 400_000) : txt;
      const candidates = extractEmailsFromHtml(html);
      if (candidates.length) {
        platformsScanned.push(platform);
        for (const e of candidates) emails.add(e);
        fetchStatus[platform] = 'ok';
      } else {
        fetchStatus[platform] = 'ok'; // we read it but it had no email
      }
    } catch (err: any) {
      logger.debug({ url, err: err.message }, '[SocialScan] fetch failed');
      fetchStatus[platform] = 'error';
    }
  }

  return {
    platformsScanned,
    emailsFound: [...emails],
    reason: emails.size ? `Found ${emails.size} email candidate(s) across ${platformsScanned.length} social bios`
      : 'No email found in any reachable social bio',
    fetchStatus,
  };
}

const MAX_PROFILES = 6;

function collectSocialUrls(lead: RawLeadData): string[] {
  const urls: string[] = [];
  const social = lead.socialProfile;
  const socials = lead.socialProfiles || [];
  for (const profile of [social, ...socials]) {
    if (!profile) continue;
    const value = profile.canonicalUrl || profile.profileUrl || profile.handle;
    if (typeof value !== 'string') continue;
    if (!/^https?:/i.test(value)) {
      try { urls.push(`https://${value}`); } catch { /* ignore */ }
    } else {
      urls.push(value);
    }
  }
  // Pull from socialDiscovery
  if (lead.socialDiscovery?.extractedContactLinks) {
    for (const link of lead.socialDiscovery.extractedContactLinks) {
      if (typeof link?.url === 'string' && /social|first|tiktok|x\.com|instagram|facebook|linkedin|youtube/i.test(link.url)) {
        urls.push(link.url);
      }
    }
  }
  return [...new Set(urls)].filter(Boolean);
}

function matchPlatform(url: string): string | null {
  for (const host of SOCIAL_HOSTS) {
    if (url.includes(host.host)) return host.platform;
  }
  return null;
}

/**
 * For platforms that gate the email in a separate "contact" sub-route, an
 * additional lightweight fetch can be attempted. Returns the URLs that the
 * platform exposes for direct email retrieval (mailto is the highest signal).
 */
export function findDirectContactLinks(lead: RawLeadData): string[] {
  const urls: string[] = [];
  const social = lead.socialProfile;
  const socials = lead.socialProfiles || [];
  for (const profile of [social, ...socials]) {
    if (!profile) continue;
    const value = profile.canonicalUrl || profile.profileUrl;
    if (typeof value !== 'string') continue;
    if (/\/about/i.test(value)) urls.push(value);
  }
  return [...new Set(urls)];
}
