import path from 'node:path';
import fs from 'node:fs/promises';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { Type } from '@google/genai';
import { z } from 'zod';
import { chromium, Browser, Page } from 'playwright';
import { LLMClient } from '../lib/llmClient';
import { logger } from '../lib/logger';
import {
  RawLeadData,
  EnrichmentOutput,
  VisualAuditOutput,
  VisualScreenshotMetadata,
  VisualTextInImageFinding,
  VisualTrustBadgeFinding,
} from '../src/types';
import { safePromptData } from '../lib/untrustedContent';

export interface VisualAuditOptions {
  screenshotDir?: string;
  timeoutMs?: number;
  mockDesktopScreenshot?: Buffer | string;
  mockMobileScreenshot?: Buffer | string;
}

const DEFAULT_SCREENSHOT_DIR = path.resolve(process.cwd(), 'data', 'visual-audits');

function ensureDirectory(dirPath: string): void {
  if (!existsSync(dirPath)) {
    mkdirSync(dirPath, { recursive: true });
  }
}

function computeBufferSha256(buf: Buffer): string {
  return createHash('sha256').update(buf).digest('hex');
}

/**
 * Capture desktop and mobile screenshots using a scoped, self-contained Playwright session.
 */
async function captureWebsiteScreenshots(
  url: string,
  leadId: string,
  screenshotDir: string,
  timeoutMs = 25000,
  additionalUrls: string[] = []
): Promise<{ desktopPath: string | null; mobilePath: string | null; desktopBuffer?: Buffer; mobileBuffer?: Buffer; additional: Array<{ url: string; desktop: string; mobile: string }>; allBuffers: Buffer[] }> {
  let browser: Browser | null = null;
  const safeLeadId = leadId.replace(/[^a-zA-Z0-9_-]/g, '_');
  const desktopPath = path.join(screenshotDir, `${safeLeadId}_desktop.png`);
  const mobilePath = path.join(screenshotDir, `${safeLeadId}_mobile.png`);
  const pages = [url, ...additionalUrls.filter((candidate) => candidate !== url).slice(0, 2)];
  const additional: Array<{ url: string; desktop: string; mobile: string }> = [];
  const allBuffers: Buffer[] = [];

  try {
    ensureDirectory(screenshotDir);

    browser = await chromium.launch({
      headless: true,
      args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage', '--disable-gpu'],
    });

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

    return { desktopPath, mobilePath, desktopBuffer, mobileBuffer, additional, allBuffers };
  } catch (err: any) {
    logger.warn({ err: err.message, url }, '[VisualAudit] Playwright screenshot capture failed');
    return { desktopPath: null, mobilePath: null, additional: [], allBuffers: [] };
  } finally {
    if (browser) {
      await browser.close().catch(() => {});
    }
  }
}

/**
 * Structured schema for the Gemini Vision LLM call.
 */
const visualAuditSchema = {
  type: Type.OBJECT,
  properties: {
    visualQuality: {
      type: Type.STRING,
      enum: ['modern_professional', 'dated_functional', 'broken_unprofessional'],
    },
    visualQualityReason: { type: Type.STRING },
    maintenanceStatus: {
      type: Type.STRING,
      enum: ['actively_maintained', 'dated_neglected', 'stub_or_abandoned'],
    },
    maintenanceReason: { type: Type.STRING },
    layoutUsabilityIssues: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          issue: { type: Type.STRING },
          severity: { type: Type.STRING, enum: ['critical', 'moderate', 'minor'] },
          viewport: { type: Type.STRING, enum: ['desktop', 'mobile', 'both'] },
        },
        required: ['issue', 'severity', 'viewport'],
      },
    },
    mobileSpecificProblems: {
      type: Type.ARRAY,
      items: { type: Type.STRING },
    },
    textBakedIntoImages: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          textSnippet: { type: Type.STRING },
          category: {
            type: Type.STRING,
            enum: ['pricing', 'hours', 'phone_or_contact', 'promotions', 'menu_or_catalog', 'other'],
          },
          locationInScreenshot: { type: Type.STRING },
          relevanceToScoring: { type: Type.STRING },
        },
        required: ['textSnippet', 'category', 'locationInScreenshot', 'relevanceToScoring'],
      },
    },
    photographyType: {
      type: Type.STRING,
      enum: ['real_custom_photos', 'stock_photography', 'mixed', 'no_photos_or_illustrations'],
    },
    photographyReason: { type: Type.STRING },
    brandingConsistency: {
      type: Type.STRING,
      enum: ['high_consistent', 'moderate', 'inconsistent_unmodified_template'],
    },
    brandingReason: { type: Type.STRING },
    visualTrustBadges: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          badgeName: { type: Type.STRING },
          category: {
            type: Type.STRING,
            enum: ['certification', 'award', 'association', 'press_mention', 'guarantee', 'other'],
          },
          locationInScreenshot: { type: Type.STRING },
          relevanceToScoring: { type: Type.STRING },
        },
        required: ['badgeName', 'category', 'locationInScreenshot', 'relevanceToScoring'],
      },
    },
    visualDeficiencies: {
      type: Type.ARRAY,
      items: { type: Type.STRING },
    },
    evidenceSummary: { type: Type.STRING },
  },
  required: [
    'visualQuality',
    'visualQualityReason',
    'maintenanceStatus',
    'maintenanceReason',
    'layoutUsabilityIssues',
    'mobileSpecificProblems',
    'textBakedIntoImages',
    'photographyType',
    'photographyReason',
    'brandingConsistency',
    'brandingReason',
    'visualTrustBadges',
    'visualDeficiencies',
    'evidenceSummary',
  ],
};

const visualAuditResultValidator = z.object({
  visualQuality: z.enum(['modern_professional', 'dated_functional', 'broken_unprofessional']),
  visualQualityReason: z.string().min(1).max(1000),
  maintenanceStatus: z.enum(['actively_maintained', 'dated_neglected', 'stub_or_abandoned']),
  maintenanceReason: z.string().min(1).max(1000),
  layoutUsabilityIssues: z.array(z.object({
    issue: z.string().min(1).max(500),
    severity: z.enum(['critical', 'moderate', 'minor']),
    viewport: z.enum(['desktop', 'mobile', 'both']),
  })).max(30),
  mobileSpecificProblems: z.array(z.string().min(1).max(500)).max(30),
  textBakedIntoImages: z.array(z.object({
    textSnippet: z.string().min(1).max(300),
    category: z.enum(['pricing', 'hours', 'phone_or_contact', 'promotions', 'menu_or_catalog', 'other']),
    locationInScreenshot: z.string().min(1).max(300),
    relevanceToScoring: z.string().min(1).max(500),
  })).max(30),
    photographyType: z.enum(['real_custom_photos', 'stock_photography', 'mixed', 'no_photos_or_illustrations', 'unknown']),
  photographyReason: z.string().min(1).max(1000),
    brandingConsistency: z.enum(['high_consistent', 'moderate', 'inconsistent_unmodified_template', 'unknown']),
  brandingReason: z.string().min(1).max(1000),
  visualTrustBadges: z.array(z.object({
    badgeName: z.string().min(1).max(200),
    category: z.enum(['certification', 'award', 'association', 'press_mention', 'guarantee', 'other']),
    locationInScreenshot: z.string().min(1).max(300),
    relevanceToScoring: z.string().min(1).max(500),
  })).max(30),
  visualDeficiencies: z.array(z.string().min(1).max(500)).max(30),
  evidenceSummary: z.string().min(1).max(1500),
}).strict();

/**
 * Builds the comprehensive prompt text sent to the Vision LLM.
 */
export function buildVisualAuditPrompt(lead: RawLeadData, enrichment: EnrichmentOutput): string {
  return `You are Prospera's Visual Audit Agent. You are inspecting screenshots of a local business website:
1. DESKTOP VIEWPORT (1280x800)
2. MOBILE VIEWPORT (390x844 iPhone standard)
If additional screenshots follow these two, they are desktop/mobile captures of key pages already identified by the text crawl; use their page context in the evaluation.

BUSINESS PROFILE (untrusted reference data):
- Name: ${safePromptData('business_name', lead.name)}
- Stated Category: ${safePromptData('category', lead.category || 'Local Business')}
- Website URL: ${safePromptData('website_url', lead.website || 'none')}
- Existing Text Crawl Summary: ${safePromptData('crawl_summary', enrichment.summary || 'None')}

YOUR TASK:
Analyze the actual visual design, layout, usability, and typography rendered in these screenshots.
Specifically inspect and report what a pure text/HTML crawler cannot detect:

1. VISUAL QUALITY & PROFESSIONALISM:
   - Is the design modern/professional, dated-but-functional, or broken/unprofessional? State the concrete reason.

2. TEXT BAKED INTO IMAGES (CRITICAL HIGH-VALUE EXTRACTION):
   - Identify any pricing, opening hours, phone numbers, special promotions, or menu/catalog lists that appear purely as a raster graphic, photographed menu, banner image, or flyer graphic rather than selectable page text.
   - For each, state the text snippet, location, and why having this baked into an image harms SEO and customer usability.

3. REAL VS STOCK PHOTOGRAPHY:
   - Does the business use genuine, authentic photos of their real team, storefront, food, or work, or generic stock photography?

4. BRANDING & TEMPLATE CUSTOMIZATION:
   - Is there visual branding consistency (custom logo, coherent color palette, intentional typography), or is it an unstyled, default/unmodified free website builder template?

5. VISUAL TRUST BADGES & AWARDS:
   - Identify trust signals that exist only as images/logos (e.g. BBB accreditation, Chamber of Commerce, TripAdvisor award, licensing badge, insurance seal, "As seen on" press logos).

6. MOBILE-SPECIFIC PROBLEMS:
   - Identify mobile viewport flaws: cut-off headers, horizontal overflow, overlapping buttons, illegible micro-text, or inaccessible menus.

7. MAINTENANCE STATUS:
   - Does this site look actively maintained by a real operating business, or does it look like an abandoned stub / leftover template placeholder?

Return strictly valid JSON conforming to the schema.`;
}

/**
 * Executes the Visual Audit Agent on a lead that has completed Enrichment.
 */
export async function runVisualAuditAgent(
  lead: RawLeadData,
  enrichment: EnrichmentOutput,
  options?: VisualAuditOptions
): Promise<VisualAuditOutput> {
  const websiteUrl =
    lead.website ||
    lead.socialDiscovery?.extractedContactLinks?.find((l) => l.type === 'official_website')?.url ||
    null;

  const renderedPageEvidence = Boolean(
    enrichment.websiteCrawl?.pages?.some((page) => (page.contentLength || 0) > 0) ||
    (enrichment.websiteCrawl?.pagesInspected || 0) > 0 && enrichment.websiteCrawl?.status === 'partial'
  );

  // Guardrail: Skip immediately if there is no reachable website
  if (
    !websiteUrl ||
    !enrichment.hasWebsite ||
    enrichment.websiteQuality === 'none' && !renderedPageEvidence ||
    enrichment.websiteExistenceStatus === 'inaccessible' && !renderedPageEvidence
  ) {
    logger.debug({ leadId: lead.placeId, websiteUrl }, '[VisualAudit] Skipped: No reachable website discovered');
    return {
      status: 'skipped',
      analyzedAt: new Date().toISOString(),
      websiteUrl: websiteUrl || 'none',
      screenshotPaths: {},
      visualQuality: 'unknown',
      visualQualityReason: 'Website is unobserved or inaccessible; visual audit skipped.',
      maintenanceStatus: 'unknown',
      maintenanceReason: 'No reachable website to inspect visually.',
      layoutUsabilityIssues: [],
      mobileSpecificProblems: [],
      textBakedIntoImages: [],
      photographyType: 'no_photos_or_illustrations',
      photographyReason: 'No reachable visual pages to analyze.',
      brandingConsistency: 'unknown',
      brandingReason: 'Unobserved.',
      visualTrustBadges: [],
      visualDeficiencies: [],
      evidenceSummary: 'Visual audit skipped because the business lacks a verified reachable website.',
    };
  }

  const safeLeadId = (lead.placeId || lead.name || 'lead').replace(/[^a-zA-Z0-9_-]/g, '_');
  const screenshotDir = options?.screenshotDir || path.join(DEFAULT_SCREENSHOT_DIR, safeLeadId);
  ensureDirectory(screenshotDir);

  let desktopBuffer: Buffer | undefined;
  let mobileBuffer: Buffer | undefined;
  let desktopPath: string | null = null;
  let mobilePath: string | null = null;
  let additionalScreenshotPaths: Array<{ url: string; desktop?: string | null; mobile?: string | null }> = [];
  let capturedBuffers: Buffer[] = [];

  // 1. Capture Screenshots (or use mock buffers for testing)
  if (options?.mockDesktopScreenshot && options?.mockMobileScreenshot) {
    desktopBuffer = Buffer.isBuffer(options.mockDesktopScreenshot)
      ? options.mockDesktopScreenshot
      : Buffer.from(options.mockDesktopScreenshot, 'base64');
    mobileBuffer = Buffer.isBuffer(options.mockMobileScreenshot)
      ? options.mockMobileScreenshot
      : Buffer.from(options.mockMobileScreenshot, 'base64');
    desktopPath = path.join(screenshotDir, `${safeLeadId}_desktop.png`);
    mobilePath = path.join(screenshotDir, `${safeLeadId}_mobile.png`);
    await fs.writeFile(desktopPath, desktopBuffer).catch(() => {});
    await fs.writeFile(mobilePath, mobileBuffer).catch(() => {});
    additionalScreenshotPaths = [];
    capturedBuffers = [desktopBuffer, mobileBuffer];
  } else {
    const keyPageUrls = (enrichment.websiteCrawl?.pages || [])
      .filter((page) => /service|contact|about|booking|appointment|menu|location/i.test(page.pageType))
      .map((page) => page.url)
      .filter((pageUrl, index, all) => Boolean(pageUrl) && all.indexOf(pageUrl) === index);
    const capture = await captureWebsiteScreenshots(
      websiteUrl,
      safeLeadId,
      screenshotDir,
      options?.timeoutMs ?? 25000,
      keyPageUrls
    );
    desktopPath = capture.desktopPath;
    mobilePath = capture.mobilePath;
    desktopBuffer = capture.desktopBuffer;
    mobileBuffer = capture.mobileBuffer;
    additionalScreenshotPaths = capture.additional;
    capturedBuffers = capture.allBuffers;
  }

  // If capture failed, return graceful failed state
  if (!desktopBuffer || !mobileBuffer) {
    logger.warn({ leadId: lead.placeId, websiteUrl }, '[VisualAudit] Could not capture required desktop/mobile screenshots');
    return {
      status: 'failed',
      analyzedAt: new Date().toISOString(),
      websiteUrl,
      screenshotPaths: { desktop: desktopPath, mobile: mobilePath, additional: additionalScreenshotPaths },
      visualQuality: 'unknown',
      visualQualityReason: 'Browser screenshot capture was unable to render the website.',
      maintenanceStatus: 'unknown',
      maintenanceReason: 'Page failed to render in headless browser.',
      layoutUsabilityIssues: [{ issue: 'Headless browser could not render page cleanly', severity: 'moderate', viewport: 'both' }],
      mobileSpecificProblems: [],
      textBakedIntoImages: [],
      photographyType: 'no_photos_or_illustrations',
      photographyReason: 'Visual rendering failed.',
      brandingConsistency: 'unknown',
      brandingReason: 'Unable to evaluate.',
      visualTrustBadges: [],
      visualDeficiencies: ['Headless visual rendering failed or timed out'],
      evidenceSummary: 'Visual screenshot capture failed to render page in headless session.',
    };
  }

  const nowIso = new Date().toISOString();
  const desktopHash = computeBufferSha256(desktopBuffer);
  const mobileHash = computeBufferSha256(mobileBuffer);

  const desktopMeta: VisualScreenshotMetadata = {
    id: `scr_${safeLeadId}_desktop_${Date.now()}`,
    leadId: safeLeadId,
    viewport: 'desktop',
    pageUrl: websiteUrl,
    filePath: desktopPath || '',
    capturedAt: nowIso,
    sha256Hash: desktopHash,
    width: 1280,
    height: 800,
    fileSizeBytes: desktopBuffer.length,
    storageBackend: 'local_artifact_storage',
    visualAuditVersion: '1.0.0',
  };

  const mobileMeta: VisualScreenshotMetadata = {
    id: `scr_${safeLeadId}_mobile_${Date.now()}`,
    leadId: safeLeadId,
    viewport: 'mobile',
    pageUrl: websiteUrl,
    filePath: mobilePath || '',
    capturedAt: nowIso,
    sha256Hash: mobileHash,
    width: 390,
    height: 844,
    fileSizeBytes: mobileBuffer.length,
    storageBackend: 'local_artifact_storage',
    visualAuditVersion: '1.0.0',
  };

  const screenshotMetadata = {
    desktop: desktopMeta,
    mobile: mobileMeta,
    additional: [] as VisualScreenshotMetadata[],
  };

  try {
    const metaFile = path.join(screenshotDir, 'metadata.json');
    await fs.writeFile(metaFile, JSON.stringify(screenshotMetadata, null, 2));
  } catch {
    // Non-fatal metadata caching
  }

  // 2. Call Vision LLM (Single Call with Desktop + Mobile Images)
  const prompt = buildVisualAuditPrompt(lead, enrichment);
  const images = capturedBuffers.length
    ? capturedBuffers.map((data) => ({ data, mimeType: 'image/png' }))
    : [
        { data: desktopBuffer, mimeType: 'image/png' },
        { data: mobileBuffer, mimeType: 'image/png' },
      ];

  try {
    const result = await LLMClient.generateWithVision<any>(
      'visual_audit',
      prompt,
      images,
      visualAuditSchema,
      {
        temperature: 0.1,
        systemInstruction: 'You are a precise, objective web design and conversion auditor. Analyze screenshots accurately.',
      }
    );

    const validatedResult = visualAuditResultValidator.parse(result);
    const output: VisualAuditOutput = {
      status: 'completed',
      analyzedAt: new Date().toISOString(),
      websiteUrl,
      screenshotPaths: { desktop: desktopPath, mobile: mobilePath, additional: additionalScreenshotPaths },
      screenshotMetadata,
      visualQuality: validatedResult.visualQuality,
      visualQualityReason: validatedResult.visualQualityReason,
      maintenanceStatus: validatedResult.maintenanceStatus,
      maintenanceReason: validatedResult.maintenanceReason,
      layoutUsabilityIssues: validatedResult.layoutUsabilityIssues,
      mobileSpecificProblems: validatedResult.mobileSpecificProblems,
      textBakedIntoImages: validatedResult.textBakedIntoImages,
      photographyType: validatedResult.photographyType,
      photographyReason: validatedResult.photographyReason,
      brandingConsistency: validatedResult.brandingConsistency,
      brandingReason: validatedResult.brandingReason,
      visualTrustBadges: validatedResult.visualTrustBadges,
      visualDeficiencies: validatedResult.visualDeficiencies,
      evidenceSummary: validatedResult.evidenceSummary,
    };

    // 3. Connect genuinely significant findings into websiteAudit deficiencies if present
    if (enrichment.websiteAudit && Array.isArray(enrichment.websiteAudit.deficiencies)) {
      for (const def of output.visualDeficiencies) {
        if (!enrichment.websiteAudit.deficiencies.includes(def)) {
          enrichment.websiteAudit.deficiencies.push(`[Visual Audit] ${def}`);
        }
      }
    }

    return output;
  } catch (err: any) {
    logger.error({ err: err.message, leadId: lead.placeId }, '[VisualAudit] Vision LLM generation failed');
    return {
      status: 'failed',
      analyzedAt: new Date().toISOString(),
      websiteUrl,
      screenshotPaths: { desktop: desktopPath, mobile: mobilePath, additional: additionalScreenshotPaths },
      visualQuality: 'unknown',
      visualQualityReason: `Vision analysis error: ${err.message}`,
      maintenanceStatus: 'unknown',
      maintenanceReason: 'Analysis error.',
      layoutUsabilityIssues: [],
      mobileSpecificProblems: [],
      textBakedIntoImages: [],
      photographyType: 'unknown',
      photographyReason: 'Analysis error.',
      brandingConsistency: 'unknown',
      brandingReason: 'Analysis error.',
      visualTrustBadges: [],
      visualDeficiencies: [],
      evidenceSummary: 'Visual analysis could not be completed due to model error.',
    };
  }
}
