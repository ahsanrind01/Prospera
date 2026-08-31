import path from 'node:path';
import fs from 'node:fs/promises';
import { existsSync, mkdirSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { logger } from '../../lib/core/logger';
import { captureBrowserlessScreenshot } from '../../lib/budget/browserlessClient';
import { DEFAULT_SCREENSHOT_DIR } from './screenshotCapturer';

export function ensureDirectory(dirPath: string): void {
  if (!existsSync(dirPath)) {
    mkdirSync(dirPath, { recursive: true });
  }
}

export function computeBufferSha256(buf: Buffer): string {
  return createHash('sha256').update(buf).digest('hex');
}

export interface BrowserlessCaptureResult {
  desktopPath: string | null;
  mobilePath: string | null;
  desktopBuffer?: Buffer;
  mobileBuffer?: Buffer;
  additional: Array<{
    url: string;
    title?: string;
    desktop: string;
    mobile?: string;
    desktopBuffer?: Buffer;
    fileSizeBytes?: number;
    sha256Hash?: string;
  }>;
  allBuffers: Buffer[];
}

/**
 * Captures 3 to 4 screenshots per website entirely via the Browserless cloud API:
 * 1. Homepage Desktop (1280x800)
 * 2. Homepage Mobile (390x844)
 * 3. Contact / Booking Subpage (1280x800)
 * 4. Services / About / Menu Subpage (1280x800)
 */
export async function captureWebsiteScreenshotsBrowserless(
  url: string,
  leadId: string,
  screenshotDir: string = DEFAULT_SCREENSHOT_DIR,
  timeoutMs = 25000,
  additionalUrls: Array<{ url: string; title?: string }> = []
): Promise<BrowserlessCaptureResult> {
  ensureDirectory(screenshotDir);
  const safeLeadId = leadId.replace(/[^a-zA-Z0-9_-]/g, '_');
  const desktopPath = path.join(screenshotDir, `${safeLeadId}_desktop.png`);
  const mobilePath = path.join(screenshotDir, `${safeLeadId}_mobile.png`);

  const result: BrowserlessCaptureResult = {
    desktopPath: null,
    mobilePath: null,
    additional: [],
    allBuffers: [],
  };

  const tasks: Array<{
    type: 'desktop' | 'mobile' | 'subpage';
    index?: number;
    subpage?: { url: string; title?: string };
    filePath: string;
    promise: Promise<any>;
  }> = [];

  // 1. Primary Homepage Desktop (1280x800)
  tasks.push({
    type: 'desktop',
    filePath: desktopPath,
    promise: captureBrowserlessScreenshot(url, {
      viewport: { width: 1280, height: 800 },
      userAgent:
        'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36',
      timeoutMs,
      waitForTimeoutMs: 1500,
    }),
  });

  // 2. Primary Homepage Mobile (390x844 - iPhone 14)
  tasks.push({
    type: 'mobile',
    filePath: mobilePath,
    promise: captureBrowserlessScreenshot(url, {
      viewport: { width: 390, height: 844 },
      isMobile: true,
      userAgent:
        'Mozilla/5.0 (iPhone; CPU iPhone OS 16_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/16.5 Mobile/15E148 Safari/604.1',
      timeoutMs,
      waitForTimeoutMs: 1500,
    }),
  });

  // 3 & 4. Subpages (Contact, Booking, Services, About) up to 2 additional pages (Total 3-4 screenshots)
  const uniqueSubpages = additionalUrls
    .filter((p) => Boolean(p.url) && p.url !== url)
    .slice(0, 2);

  uniqueSubpages.forEach((subpage, idx) => {
    const subpagePath = path.join(screenshotDir, `${safeLeadId}_additional_${idx + 1}.png`);
    tasks.push({
      type: 'subpage',
      index: idx,
      subpage,
      filePath: subpagePath,
      promise: captureBrowserlessScreenshot(subpage.url, {
        viewport: { width: 1280, height: 800 },
        userAgent:
          'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36',
        timeoutMs,
        waitForTimeoutMs: 1200,
      }),
    });
  });

  // Execute all screenshot requests concurrently
  const outcomes = await Promise.allSettled(tasks.map((t) => t.promise));

  for (let i = 0; i < tasks.length; i++) {
    const task = tasks[i];
    const outcome = outcomes[i];

    if (outcome.status === 'fulfilled') {
      const res = outcome.value;
      await fs.writeFile(task.filePath, res.buffer).catch(() => {});
      result.allBuffers.push(res.buffer);

      if (task.type === 'desktop') {
        result.desktopPath = task.filePath;
        result.desktopBuffer = res.buffer;
      } else if (task.type === 'mobile') {
        result.mobilePath = task.filePath;
        result.mobileBuffer = res.buffer;
      } else if (task.type === 'subpage' && task.subpage) {
        result.additional.push({
          url: task.subpage.url,
          title: task.subpage.title || `Subpage ${(task.index ?? 0) + 1}`,
          desktop: task.filePath,
          desktopBuffer: res.buffer,
          fileSizeBytes: res.buffer.byteLength,
          sha256Hash: computeBufferSha256(res.buffer),
        });
      }
    } else {
      logger.warn(
        { leadId, type: task.type, url: task.subpage?.url || url, err: outcome.reason?.message },
        `[Browserless] Parallel screenshot capture failed for ${task.type}`
      );
    }
  }

  return result;
}
