import path from 'node:path';
import fs from 'node:fs/promises';
import { existsSync, mkdirSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { chromium, Browser } from 'playwright';
import { logger } from '../../lib/core/logger';

export const DEFAULT_SCREENSHOT_DIR = path.resolve(process.cwd(), 'data', 'visual-audits');

let sharedBrowserPromise: Promise<Browser> | null = null;

async function getSharedBrowser(): Promise<Browser> {
  if (!sharedBrowserPromise) {
    sharedBrowserPromise = chromium.launch({
      headless: true,
      args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage', '--disable-gpu'],
    }).catch((error) => {
      sharedBrowserPromise = null;
      throw error;
    });
  }
  const browser = await sharedBrowserPromise;
  if (!browser.isConnected()) {
    sharedBrowserPromise = null;
    return getSharedBrowser();
  }
  return browser;
}

export async function closeSharedScreenshotBrowser(): Promise<void> {
  const browserPromise = sharedBrowserPromise;
  sharedBrowserPromise = null;
  if (browserPromise) await browserPromise.then((browser) => browser.close()).catch(() => {});
}

export function ensureDirectory(dirPath: string): void {
  if (!existsSync(dirPath)) {
    mkdirSync(dirPath, { recursive: true });
  }
}

export function computeBufferSha256(buf: Buffer): string {
  return createHash('sha256').update(buf).digest('hex');
}

/**
 * Capture desktop and mobile screenshots using a scoped, self-contained Playwright session.
 */
export async function captureWebsiteScreenshots(
  url: string,
  leadId: string,
  screenshotDir: string,
  timeoutMs = 25000,
  additionalUrls: string[] = []
): Promise<{ desktopPath: string | null; mobilePath: string | null; desktopBuffer?: Buffer; mobileBuffer?: Buffer; additional: Array<{ url: string; desktop: string; mobile: string }>; allBuffers: Buffer[]; primaryHtmlBody?: string }> {
  let browser: Browser | null = null;
  const safeLeadId = leadId.replace(/[^a-zA-Z0-9_-]/g, '_');
  const desktopPath = path.join(screenshotDir, `${safeLeadId}_desktop.png`);
  const mobilePath = path.join(screenshotDir, `${safeLeadId}_mobile.png`);
  const pages = [url, ...additionalUrls.filter((candidate) => candidate !== url).slice(0, 2)];
  const additional: Array<{ url: string; desktop: string; mobile: string }> = [];
  const allBuffers: Buffer[] = [];
  let primaryHtmlBody: string | undefined;

  try {
    ensureDirectory(screenshotDir);

    browser = await getSharedBrowser();

    // 1. Desktop Viewport (1280x800)
    const desktopContext = await browser.newContext({
      viewport: { width: 1280, height: 800 },
      userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36',
    });
    const desktopPage = await desktopContext.newPage();
    let desktopBuffer: Buffer | undefined;
    for (let index = 0; index < pages.length; index++) {
      await desktopPage.goto(pages[index], { waitUntil: 'domcontentloaded', timeout: timeoutMs });
      await desktopPage.waitForTimeout(1200);
      const buffer = await desktopPage.screenshot({ fullPage: false, type: 'png' });
      if (index === 0) {
        desktopBuffer = buffer;
        await fs.writeFile(desktopPath, buffer);
        try {
          const htmlBody = await desktopPage.evaluate(() => document.body?.innerText || document.documentElement?.innerText || '');
          if (typeof htmlBody === 'string') primaryHtmlBody = htmlBody;
        } catch (evalErr: any) {
          logger.debug({ err: evalErr.message }, '[VisualAudit] Could not extract body text for WAF detection');
        }
      } else {
        const safePage = `page_${index}`;
        const pageDesktop = path.join(screenshotDir, `${safeLeadId}_${safePage}_desktop.png`);
        await fs.writeFile(pageDesktop, buffer);
        const existing = additional[index - 1] || { url: pages[index], desktop: pageDesktop, mobile: '' };
        existing.desktop = pageDesktop;
        existing.url = pages[index];
        additional[index - 1] = existing;
      }
      allBuffers.push(buffer);
    }
    await desktopContext.close();

    // 2. Mobile Viewport (390x844 - iPhone 14 standard)
    const mobileContext = await browser.newContext({
      viewport: { width: 390, height: 844 },
      userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 16_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/16.5 Mobile/15E148 Safari/604.1',
      isMobile: true,
      hasTouch: true,
    });
    const mobilePage = await mobileContext.newPage();
    let mobileBuffer: Buffer | undefined;
    for (let index = 0; index < pages.length; index++) {
      await mobilePage.goto(pages[index], { waitUntil: 'domcontentloaded', timeout: timeoutMs });
      await mobilePage.waitForTimeout(1200);
      const buffer = await mobilePage.screenshot({ fullPage: false, type: 'png' });
      if (index === 0) {
        mobileBuffer = buffer;
        await fs.writeFile(mobilePath, buffer);
      } else {
        const safePage = `page_${index}`;
        const pageMobile = path.join(screenshotDir, `${safeLeadId}_${safePage}_mobile.png`);
        await fs.writeFile(pageMobile, buffer);
        const existing = additional[index - 1] || { url: pages[index], desktop: '', mobile: pageMobile };
        existing.mobile = pageMobile;
        existing.url = pages[index];
        additional[index - 1] = existing;
      }
      allBuffers.push(buffer);
    }
    await mobileContext.close();

    return { desktopPath, mobilePath, desktopBuffer, mobileBuffer, additional, allBuffers, primaryHtmlBody };
  } catch (err: any) {
    logger.warn({ err: err.message, url }, '[VisualAudit] Playwright screenshot capture failed');
    return { desktopPath: null, mobilePath: null, additional: [], allBuffers: [] };
  } finally {
    // The browser is shared across audits and closed by the server shutdown hook.
  }
}
