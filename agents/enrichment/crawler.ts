import { chromium, Browser, Route } from 'playwright';
import { logger } from '../../lib/core/logger';
import { assertSafeRemoteUrl } from './lib/remoteUrlSecurity';
import { HeadlessBrowserResult } from './types';

let headlessBrowserPromise: Promise<Browser> | null = null;
let browserStartupPromise: Promise<Browser> | null = null;
const robotsCache = new Map<string, { expiresAt: number; allowed: boolean }>();

const MAX_HTML_BYTES = Math.max(64 * 1024, Number(process.env.PROSPERA_MAX_HTML_BYTES || 2 * 1024 * 1024));
const FETCH_BODY_TIMEOUT_MS = Math.max(1000, Number(process.env.PROSPERA_FETCH_BODY_TIMEOUT_MS || 6000));
const MAX_BROWSER_PAGES = Math.max(1, Number(process.env.PROSPERA_MAX_BROWSER_PAGES || 4));

export class BrowserPageLimiter {
  private active = 0;
  private waiters: Array<() => void> = [];

  async acquire(): Promise<() => void> {
    if (this.active >= MAX_BROWSER_PAGES) {
      await new Promise<void>((resolve) => this.waiters.push(resolve));
    }
    this.active++;
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.active = Math.max(0, this.active - 1);
      this.waiters.shift()?.();
    };
  }
}

export const browserPageLimiter = new BrowserPageLimiter();

async function readTextBounded(response: Response, timeoutMs: number, maxBytes: number): Promise<string> {
  if (!response.body) return '';
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let bytes = 0;
  let text = '';
  const timer = setTimeout(() => void reader.cancel('timeout').catch(() => {}), timeoutMs);
  try {
    while (true) {
      const chunk = await reader.read();
      if (chunk.done) break;
      bytes += chunk.value.byteLength;
      if (bytes > maxBytes) throw new Error(`Page is larger than ${maxBytes} bytes`);
      text += decoder.decode(chunk.value, { stream: true });
    }
    return text + decoder.decode();
  } finally {
    clearTimeout(timer);
    await reader.cancel().catch(() => {});
  }
}

const SITE_USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36 ProsperaBot/2.0';
const MAX_REDIRECTS = 5;

export interface PublicPage {
  status: number;
  /** The address that answered, after redirects. */
  url: string;
  html: string;
  responseMs: number;
}

/** Plain request for a public page. Follows redirects itself, so every hop is checked before it is requested. */
export async function fetchPublicPage(startUrl: string, timeoutMs = 6000): Promise<PublicPage> {
  const startedAt = Date.now();
  let url = startUrl;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    await assertSafeRemoteUrl(url);
    const response = await fetch(url, {
      signal: AbortSignal.timeout(timeoutMs),
      redirect: 'manual',
      headers: { 'User-Agent': SITE_USER_AGENT, Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8' },
    });
    const location = response.status >= 300 && response.status < 400 ? response.headers.get('location') : null;
    if (!location) {
      const responseMs = Date.now() - startedAt;
      return { status: response.status, url, html: await readTextBounded(response, FETCH_BODY_TIMEOUT_MS, MAX_HTML_BYTES), responseMs };
    }
    await response.body?.cancel().catch(() => {});
    url = new URL(location, url).toString();
  }
  throw new Error('Too many redirects');
}

/** A refused connection or a certificate that does not count. A slow answer proves nothing. */
const NO_SECURE_SITE = /ECONNREFUSED|EPROTO|ERR_SSL|ERR_TLS_CERT_ALTNAME_INVALID|CERT_HAS_EXPIRED|CERT_NOT_YET_VALID|DEPTH_ZERO_SELF_SIGNED/i;

/**
 * Does the site have a secure address? Google often lists the old http address
 * of a site that has HTTPS as well, so the secure address itself is asked.
 */
export async function securityOf(pageUrl: string): Promise<'https' | 'http_only' | 'unknown'> {
  if (/^https:/i.test(pageUrl)) return 'https';
  try {
    const page = await fetchPublicPage(pageUrl.replace(/^http:/i, 'https:'));
    return /^http:/i.test(page.url) ? 'http_only' : page.status < 400 ? 'https' : 'unknown';
  } catch (error: any) {
    return NO_SECURE_SITE.test(String(error?.cause?.code || error?.message || error)) ? 'http_only' : 'unknown';
  }
}

function stripHtmlForChallengeDetection(html: string): string {
  return html
    .replace(/<script\b[^<]*(?:(?!<\/script>)[\s\S])*<\/script>/gi, ' ')
    .replace(/<style\b[^<]*(?:(?!<\/style>)[\s\S])*<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

/** Block pages are short. A long page that only mentions reCAPTCHA is a normal page with Google's legal notice. */
export function isBotChallengeHtml(html: string): boolean {
  const text = stripHtmlForChallengeDetection(html);
  if (text.length > 1200) return false;
  const cloudflare = /cloudflare|cf-chl|challenge-platform|just a moment|attention required/.test(text);
  const captcha = /verify (?:that )?you are (?:a )?human|complete the (?:captcha|challenge|security check)|enter the captcha|are you a robot|unusual traffic/.test(text);
  return (cloudflare && /verify|challenge|moment|attention|required|checking/.test(text)) || captcha;
}

function robotsRuleMatches(rule: string, path: string): boolean {
  const pattern = rule.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*');
  return new RegExp(`^${pattern}`).test(path);
}

export function isPathAllowedByRobots(robotsText: string, path: string, userAgent = 'ProsperaBot'): boolean {
  const groups: Array<{ agents: string[]; rules: Array<{ allow: boolean; path: string }> }> = [];
  let agents: string[] = [];
  let rules: Array<{ allow: boolean; path: string }> = [];
  const flush = () => {
    if (agents.length) groups.push({ agents, rules });
    agents = [];
    rules = [];
  };
  for (const rawLine of robotsText.split(/\r?\n/)) {
    const line = rawLine.replace(/#.*/, '').trim();
    if (!line) {
      if (agents.length || rules.length) flush();
      continue;
    }
    const match = line.match(/^([^:]+):\s*(.*)$/);
    if (!match) continue;
    const key = match[1].trim().toLowerCase();
    const value = match[2].trim();
    if (key === 'user-agent') {
      if (rules.length) flush();
      agents.push(value.toLowerCase());
    } else if (key === 'disallow' || key === 'allow') {
      if (agents.length && value) rules.push({ allow: key === 'allow', path: value });
    }
  }
  flush();
  const ua = userAgent.toLowerCase();
  const matching = groups.filter((group) => group.agents.some((agent) => agent === ua || agent === '*'));
  const exact = matching.filter((group) => group.agents.includes(ua));
  const selected = exact.length ? exact : matching;
  const matchedRules = selected.flatMap((group) => group.rules).filter((rule) => robotsRuleMatches(rule.path, path));
  if (!matchedRules.length) return true;
  matchedRules.sort((a, b) => b.path.length - a.path.length);
  return matchedRules[0].allow;
}

export async function robotsAllowed(url: URL): Promise<boolean> {
  const key = url.origin;
  const cached = robotsCache.get(key);
  if (cached && cached.expiresAt > Date.now()) return cached.allowed;
  let allowed = true;
  try {
    const robots = await fetchPublicPage(`${key}/robots.txt`, 2000);
    if (robots.status === 200) allowed = isPathAllowedByRobots(robots.html, url.pathname || '/', 'ProsperaBot');
  } catch {
    // A missing robots.txt means "allowed".
  }
  robotsCache.set(key, { allowed, expiresAt: Date.now() + 60 * 60 * 1000 });
  return allowed;
}

/** Shared Chromium instance for all enrichment and visual-audit contexts. */
export async function getSharedBrowser(): Promise<Browser> {
  if (!browserStartupPromise) {
    browserStartupPromise = chromium.launch({
      headless: true,
      args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage', '--disable-gpu'],
    });
    headlessBrowserPromise = browserStartupPromise;
  }
  try {
    const browser = await browserStartupPromise;
    if (!browser.isConnected()) {
      browserStartupPromise = chromium.launch({
        headless: true,
        args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage', '--disable-gpu'],
      });
      headlessBrowserPromise = browserStartupPromise;
      return await browserStartupPromise;
    }
    return browser;
  } catch (err) {
    headlessBrowserPromise = null;
    browserStartupPromise = null;
    throw err;
  }
}

const SKIPPED_BROWSER_RESOURCES = new Set(['image', 'font', 'media', 'websocket', 'eventsource']);
const MAX_RECORDED_REQUESTS = 400;
const publicHostCache = new Map<string, { expiresAt: number; isPublic: Promise<boolean> }>();

function isPublicUrl(value: string): Promise<boolean> {
  let origin: string;
  try { origin = new URL(value).origin; } catch { return Promise.resolve(false); }
  const cached = publicHostCache.get(origin);
  if (cached && cached.expiresAt > Date.now()) return cached.isPublic;
  const isPublic = assertSafeRemoteUrl(value).then(() => true, () => false);
  publicHostCache.set(origin, { expiresAt: Date.now() + 5 * 60 * 1000, isPublic });
  return isPublic;
}

/**
 * Decides one browser request: only public web addresses, and no images or fonts.
 * The address is never rewritten. A certificate belongs to a host name, so a
 * request sent to the bare IP address fails on every HTTPS site.
 */
export async function guardBrowserRequest(route: Route, requestedUrls: Set<string>): Promise<void> {
  const url = route.request().url();
  const isPublic = await isPublicUrl(url);
  // Also remember skipped images: advertising tags report through them.
  if (isPublic && requestedUrls.size < MAX_RECORDED_REQUESTS) requestedUrls.add(url);
  if (isPublic && !SKIPPED_BROWSER_RESOURCES.has(route.request().resourceType())) await route.continue();
  else await route.abort('blockedbyclient');
}

/** Loads a page in Chromium, so content and tools added by scripts can be read. */
export async function fetchWithHeadlessBrowser(url: string): Promise<HeadlessBrowserResult> {
  const releasePageSlot = await browserPageLimiter.acquire();
  try {
    await assertSafeRemoteUrl(url);
    const browser = await getSharedBrowser();
    const context = await browser.newContext({
      userAgent:
        'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36',
      viewport: { width: 1280, height: 800 },
      serviceWorkers: 'block',
    });
    try {
      const page = await context.newPage();
      const requestedUrls = new Set<string>();
      const startedAt = Date.now();
      let responseMs = 0;
      page.on('response', (response) => {
        if (!responseMs && response.request().resourceType() === 'document') responseMs = Date.now() - startedAt;
      });
      await page.route('**/*', (route) => guardBrowserRequest(route, requestedUrls).catch(() => {}));
      const response = await page.goto(url, { timeout: 10000, waitUntil: 'domcontentloaded' });
      const domContentLoadedMs = Date.now() - startedAt;
      await page.waitForLoadState('networkidle', { timeout: 5000 }).catch(() => {});

      const html = await page.content();
      if (Buffer.byteLength(html, 'utf8') > MAX_HTML_BYTES) throw new Error(`Rendered page is larger than ${MAX_HTML_BYTES} bytes`);
      const finalUrl = page.url() || url;
      if (!(await isPublicUrl(finalUrl))) throw new Error('The page redirected to a private address');
      return {
        html,
        finalUrl,
        status: response?.status(),
        requestedUrls: [...requestedUrls],
        performanceTiming: { responseMs: responseMs || domContentLoadedMs, domContentLoadedMs, totalMs: Date.now() - startedAt },
      };
    } finally {
      await context.close().catch(() => {});
    }
  } catch (err: any) {
    logger.warn({ err: err?.message, url }, 'Headless browser rendering failed or timed out');
    return { html: '', finalUrl: url, tlsError: /ERR_CERT_|ERR_SSL_/i.test(String(err?.message || '')) };
  } finally {
    releasePageSlot();
  }
}

export function shouldRenderWithHeadlessBrowser(html: string, statusCode: number = 200): boolean {
  if (statusCode === 403 || statusCode === 503 || statusCode === 429) {
    return true;
  }
  if (isBotChallengeHtml(html)) return true;

  const strippedText = html
    .replace(/<script\b[^<]*(?:(?!<\/script>)<[^<]*)*<\/script>/gi, ' ')
    .replace(/<style\b[^<]*(?:(?!<\/style>)<[^<]*)*<\/style>/gi, ' ')
    .replace(/<noscript\b[^<]*(?:(?!<\/noscript>)<[^<]*)*<\/noscript>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  if (strippedText.length < 200) {
    return true;
  }

  const emptySpaRoot =
    /<div[^>]*id=["'](?:root|app|__next|__nuxt|main-content)["'][^>]*>\s*<\/div>/i.test(html);
  if (emptySpaRoot) {
    return true;
  }

  const hasSpaContainer =
    /<div[^>]*id=["'](?:root|app|__next)["']/i.test(html) && strippedText.length < 500;
  if (hasSpaContainer) {
    return true;
  }

  return false;
}
