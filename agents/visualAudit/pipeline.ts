import path from 'node:path';
import fs from 'node:fs/promises';
import { LLMClient } from '../../lib/core/llmClient';
import { logger } from '../../lib/core/logger';
import {
  RawLeadData,
  EnrichmentOutput,
  VisualAuditOutput,
  VisualScreenshotMetadata,
} from '../../src/types';
import { VisualAuditOptions } from './types';
import { DEFAULT_SCREENSHOT_DIR, ensureDirectory, computeBufferSha256, captureWebsiteScreenshots } from './screenshotCapturer';
import { captureWebsiteScreenshotsBrowserless } from './browserlessCapturer';
import { getBrowserlessAccounts } from '../../lib/budget/browserlessClient';
import { visualAuditSchema, visualAuditResultValidator, buildVisualAuditPrompt } from './schemas';
import { detectWafChallenge } from './wafDetection';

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
  let additionalScreenshotPaths: Array<{ url: string; desktop?: string | null; mobile?: string | null; title?: string }> = [];
  let capturedBuffers: Buffer[] = [];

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
    // The local browser is first: it costs nothing, has no monthly limit, and
    // can read the page text needed to spot a robot check. SCREENSHOT_PROVIDER
    // changes who goes first; the other one is always the fallback.
    const cloudAvailable = getBrowserlessAccounts().length > 0;
    const cloudFirst = (process.env.SCREENSHOT_PROVIDER || 'local').toLowerCase() === 'browserless';

    const keyPages = (enrichment.websiteCrawl?.pages || [])
      .filter((page) => /service|contact|about|booking|appointment|menu|location/i.test(page.pageType || page.url))
      .map((page) => ({ url: page.url, title: page.pageType || page.title || 'Subpage' }))
      .filter((pageObj, index, all) => Boolean(pageObj.url) && all.findIndex((x) => x.url === pageObj.url) === index);

    const captureInCloud = async () => {
      logger.info({ leadId: lead.placeId, websiteUrl }, '[VisualAudit] Capturing 3-4 screenshots using Browserless cloud');
      const capture = await captureWebsiteScreenshotsBrowserless(
        websiteUrl,
        safeLeadId,
        screenshotDir,
        options?.timeoutMs ?? 25000,
        keyPages
      );
      desktopPath = capture.desktopPath;
      mobilePath = capture.mobilePath;
      desktopBuffer = capture.desktopBuffer;
      mobileBuffer = capture.mobileBuffer;
      additionalScreenshotPaths = capture.additional.map((item) => ({
        url: item.url,
        title: item.title,
        desktop: item.desktop,
      }));
      capturedBuffers = capture.allBuffers;
      return null;
    };
    const captureLocally = async (): Promise<string | null> => {
      logger.info({ leadId: lead.placeId, websiteUrl }, '[VisualAudit] Capturing screenshots with the local browser');
      const keyPageUrls = keyPages.map((p) => p.url);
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
      return capture.primaryHtmlBody || null;
    };

    const order = cloudFirst ? [captureInCloud, captureLocally] : [captureLocally, captureInCloud];
    for (const capture of order) {
      if (capture === captureInCloud && !cloudAvailable) continue;
      const pageText = await capture();
      if (!desktopBuffer || !mobileBuffer) continue;
      const waf = detectWafChallenge(pageText || undefined);
      if (waf.blocked) {
        logger.warn(
          { leadId: lead.placeId, websiteUrl, vendor: waf.vendor, signatures: waf.matchedSignatures },
          '[VisualAudit] Captured a WAF challenge page rather than the business website; returning failed audit'
        );
        return {
          status: 'failed',
          analyzedAt: new Date().toISOString(),
          websiteUrl,
          screenshotPaths: { desktop: desktopPath, mobile: mobilePath, additional: additionalScreenshotPaths },
          visualQuality: 'unknown',
          visualQualityReason: `WAF/bot challenge detected (${waf.vendor}). ${waf.reason}`,
          maintenanceStatus: 'stub_or_abandoned',
          maintenanceReason: `Captured page is a ${waf.vendor} verification interstitial; the actual website content is not visible.`,
          layoutUsabilityIssues: [{
            issue: `Bot mitigation (${waf.vendor}) blocks automated browsing; real visitors may also be challenged`,
            severity: 'critical',
            viewport: 'both',
          }],
          mobileSpecificProblems: [`${waf.vendor} challenge is shown instead of the actual mobile site`],
          textBakedIntoImages: [],
          photographyType: 'no_photos_or_illustrations',
          photographyReason: `Captured ${waf.vendor} challenge interstitial contains no business imagery.`,
          brandingConsistency: 'unknown',
          brandingReason: 'Business branding is hidden behind the WAF challenge.',
          visualTrustBadges: [],
          visualDeficiencies: [
            `WAF challenge from ${waf.vendor} prevents automated visual audit`,
            ...waf.matchedSignatures.map((sig) => `Matched signature: ${sig}`),
          ],
          evidenceSummary: `Visual audit FAILED: ${waf.reason}`,
        };
      }
      break;
    }
  }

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
