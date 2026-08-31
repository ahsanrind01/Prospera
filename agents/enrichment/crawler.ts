import { chromium, Browser } from 'playwright';
import net from 'node:net';
import { logger } from '../../lib/core/logger';
import { isSafeRemoteUrlSyntax, pinnedPlaywrightRequest, resolveSafeRemoteUrl, safeRemoteFetch } from './lib/remoteUrlSecurity';
import { ScrapedSignals, HeadlessBrowserResult } from './types';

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

export async function readResponseTextBounded(response: Response, signalController: AbortController, timeoutMs: number, maxBytes: number): Promise<string> {
  if (!response.body) return '';
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let bytes = 0;
  let text = '';
  const timer = setTimeout(() => signalController.abort(), timeoutMs);
  try {
    while (true) {
      const chunk = await reader.read();
      if (chunk.done) break;
      bytes += chunk.value.byteLength;
      if (bytes > maxBytes) throw new Error(`HTML response exceeded ${maxBytes} bytes`);
      text += decoder.decode(chunk.value, { stream: true });
    }
    return text + decoder.decode();
  } finally {
    clearTimeout(timer);
    await reader.cancel().catch(() => {});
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

export function isBotChallengeHtml(html: string): boolean {
  const text = stripHtmlForChallengeDetection(html);
  const cloudflare = /cloudflare|cf-chl|challenge-platform|just a moment|attention required/.test(text);
  const captcha = /captcha|recaptcha|g-recaptcha|turnstile|verify you are human|complete the challenge/.test(text);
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
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 2000);
  let allowed = true;
  try {
    const response = await safeRemoteFetch(`${key}/robots.txt`, {
      signal: controller.signal,
      redirect: 'manual',
      headers: { 'User-Agent': 'ProsperaBot/2.0' },
    });
    if (response.ok) {
      const text = await readResponseTextBounded(response, controller, 2000, 128 * 1024);
      allowed = isPathAllowedByRobots(text, url.pathname || '/', 'ProsperaBot');
    }
  } catch {
    // Unavailable robots.txt is treated as unknown/allowed; the crawler still
    // has URL SSRF and resource limits enforced elsewhere.
  } finally {
    clearTimeout(timer);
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

export async function closeSharedBrowser(): Promise<void> {
  const browserPromise = browserStartupPromise || headlessBrowserPromise;
  browserStartupPromise = null;
  headlessBrowserPromise = null;
  if (browserPromise) await browserPromise.then((browser) => browser.close()).catch(() => {});
}

export async function fetchWithHeadlessBrowser(url: string): Promise<HeadlessBrowserResult | null> {
  const releasePageSlot = await browserPageLimiter.acquire();
  try {
    await resolveSafeRemoteUrl(url);
    const browser = await getSharedBrowser();
    const context = await browser.newContext({
      userAgent:
        'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36',
      viewport: { width: 1280, height: 800 },
    });
    const page = await context.newPage();
    try {
      page.setDefaultNavigationTimeout(8000);
      page.setDefaultTimeout(8000);
      const navigationStartedAt = Date.now();
      let responseMs = 0;
      page.on('response', (response) => {
        if (!responseMs && response.request().resourceType() === 'document') responseMs = Date.now() - navigationStartedAt;
      });
      await page.route('**/*', async (route) => {
        const resourceType = route.request().resourceType();
        if (['image', 'font', 'media', 'websocket', 'eventsource'].includes(resourceType)) {
          await route.abort('blockedbyclient');
          return;
        }
        if (!isSafeRemoteUrlSyntax(route.request().url())) {
          await route.abort('blockedbyclient');
          return;
        }
        try {
          const target = await resolveSafeRemoteUrl(route.request().url());
          const pinned = pinnedPlaywrightRequest(target);
          await route.continue({ url: pinned.url, headers: { ...route.request().headers(), ...pinned.headers } });
        } catch {
          await route.abort('blockedbyclient');
        }
      });
      await page.goto(url, {
        timeout: 8000,
        waitUntil: 'domcontentloaded',
      });

      await Promise.race([
        page.waitForLoadState('networkidle').catch(() => {}),
        new Promise((resolve) => setTimeout(resolve, 5000)),
      ]);

      const content = await page.content();
      if (Buffer.byteLength(content, 'utf8') > MAX_HTML_BYTES) {
        throw new Error(`Rendered HTML exceeded ${MAX_HTML_BYTES} bytes`);
      }
      const observedFinalUrl = page.url() || url;
      let finalUrl = url;
      try {
        finalUrl = net.isIP(new URL(observedFinalUrl).hostname) ? url : observedFinalUrl;
      } catch {
        finalUrl = url;
      }
      const completedAt = Date.now();
      return {
        html: content,
        finalUrl,
        performanceTiming: {
          responseMs: responseMs || completedAt - navigationStartedAt,
          domContentLoadedMs: completedAt - navigationStartedAt,
          totalMs: completedAt - navigationStartedAt,
        },
      };
    } finally {
      await page.close().catch(() => {});
      await context.close().catch(() => {});
    }
  } catch (err: any) {
    logger.warn({ err: err?.message, url }, 'Headless browser rendering failed or timed out');
    return { html: '', finalUrl: url, tlsError: /CERT_|SSL_|TLS|ERR_SSL/i.test(String(err?.message || '')) };
  } finally {
    releasePageSlot();
  }
}

export interface FormRenderProbeResult {
  reachable: boolean;
  httpStatus: number | null;
  /** A <form> or recognized embedded form/booking widget actually rendered. */
  formRendered: boolean;
  /** Desktop render found a submit control. */
  submitPresent: boolean;
  /** Mobile viewport (390x844) findings. */
  mobile: {
    status: 'usable' | 'degraded' | 'uncertain';
    horizontalOverflow: boolean;
    submitReachable: boolean;
  };
  evidence: string[];
}

/**
 * Fix 2 + Fix 5 — Renders an inquiry URL in a headless browser and asserts that
 * a form/booking widget ACTUALLY appears (not just a 200 shell), then re-checks
 * the same page in a mobile viewport for horizontal overflow and whether the
 * submit control is reachable. Never submits anything. Returns a conservative
 * result on any failure so a render/timeout error is not treated as "broken".
 */
export async function probeFormRenderAndMobile(url: string): Promise<FormRenderProbeResult> {
  const fallback: FormRenderProbeResult = {
    reachable: false, httpStatus: null, formRendered: false, submitPresent: false,
    mobile: { status: 'uncertain', horizontalOverflow: false, submitReachable: false },
    evidence: [],
  };
  const releasePageSlot = await browserPageLimiter.acquire();
  try {
    await resolveSafeRemoteUrl(url);
    const browser = await getSharedBrowser();
    const context = await browser.newContext({
      userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1',
      viewport: { width: 390, height: 844 },
      isMobile: true,
      deviceScaleFactor: 3,
    });
    const page = await context.newPage();
    const evidence: string[] = [];
    try {
      page.setDefaultNavigationTimeout(9000);
      page.setDefaultTimeout(9000);
      let httpStatus: number | null = null;
      page.on('response', (response) => {
        if (httpStatus === null && response.request().resourceType() === 'document') httpStatus = response.status();
      });
      await page.route('**/*', async (route) => {
        const resourceType = route.request().resourceType();
        if (['image', 'font', 'media', 'websocket', 'eventsource'].includes(resourceType)) {
          await route.abort('blockedbyclient');
          return;
        }
        if (!isSafeRemoteUrlSyntax(route.request().url())) { await route.abort('blockedbyclient'); return; }
        try {
          const target = await resolveSafeRemoteUrl(route.request().url());
          const pinned = pinnedPlaywrightRequest(target);
          await route.continue({ url: pinned.url, headers: { ...route.request().headers(), ...pinned.headers } });
        } catch { await route.abort('blockedbyclient'); }
      });
      const response = await page.goto(url, { timeout: 9000, waitUntil: 'domcontentloaded' });
      if (response) httpStatus = response.status();
      await Promise.race([
        page.waitForLoadState('networkidle').catch(() => {}),
        new Promise((resolve) => setTimeout(resolve, 4000)),
      ]);
      // Give embedded widgets (Typeform/JotForm/Calendly iframes) a moment.
      await page.waitForSelector('form, iframe[src*="typeform"], iframe[src*="jotform"], iframe[src*="google.com/forms"], iframe[src*="calendly"], iframe[src*="hsforms"], iframe[src*="fresha"], iframe[src*="booksy"]', { timeout: 3500 }).catch(() => {});

      const reachable = httpStatus !== null && httpStatus < 400;

      const analysis = await page.evaluate(() => {
        const forms = Array.from(document.querySelectorAll('form'));
        const knownWidget = Array.from(document.querySelectorAll('iframe')).some((frame) =>
          /typeform|jotform|google\.com\/forms|docs\.google\.com\/forms|calendly|hsforms|fresha|booksy|acuity|vagaro|mindbody|wufoo|tally\.so|paperform|cognitoforms|formstack/i.test((frame as HTMLIFrameElement).src || '')
        );
        const submitEls: Element[] = [];
        for (const form of forms) {
          submitEls.push(...Array.from(form.querySelectorAll('button[type="submit"], input[type="submit"], button:not([type])')));
        }
        // Any prominent send/submit button even outside a <form> (SPA forms).
        const looseSubmit = Array.from(document.querySelectorAll('button, a[role="button"], input[type="submit"]')).filter((el) =>
          /submit|send|book|request|enquir|inquir|get in touch|contact us|schedule/i.test((el.textContent || '') + ((el as HTMLInputElement).value || ''))
        );
        const doc = document.documentElement;
        const horizontalOverflow = doc.scrollWidth > doc.clientWidth + 4;
        // Is the first submit control within the viewport width (reachable, not clipped)?
        let submitReachable = false;
        const candidate = (submitEls[0] || looseSubmit[0]) as HTMLElement | undefined;
        if (candidate) {
          const rect = candidate.getBoundingClientRect();
          submitReachable = rect.width > 0 && rect.height > 0 && rect.left >= -2 && rect.right <= window.innerWidth + 4;
        }
        return {
          formRendered: forms.length > 0 || knownWidget,
          submitPresent: submitEls.length > 0 || looseSubmit.length > 0,
          horizontalOverflow,
          submitReachable,
        };
      });

      if (analysis.formRendered) evidence.push('A form or recognized booking/form widget rendered in the browser.');
      else evidence.push('No form or recognized inquiry widget rendered after JavaScript execution.');
      if (analysis.horizontalOverflow) evidence.push('The page overflows horizontally on a 390px mobile viewport.');
      if (analysis.submitPresent && !analysis.submitReachable) evidence.push('The submit control is present but clipped/unreachable within the mobile viewport.');

      const mobileStatus: 'usable' | 'degraded' | 'uncertain' =
        !analysis.formRendered ? 'uncertain'
          : analysis.horizontalOverflow || (analysis.submitPresent && !analysis.submitReachable) ? 'degraded'
            : 'usable';

      return {
        reachable,
        httpStatus,
        formRendered: analysis.formRendered,
        submitPresent: analysis.submitPresent,
        mobile: { status: mobileStatus, horizontalOverflow: analysis.horizontalOverflow, submitReachable: analysis.submitReachable },
        evidence,
      };
    } finally {
      await page.close().catch(() => {});
      await context.close().catch(() => {});
    }
  } catch (err: any) {
    logger.warn({ err: err?.message, url }, 'Form render probe failed or timed out');
    return fallback;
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
