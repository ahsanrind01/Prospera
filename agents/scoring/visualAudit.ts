import { VisualAuditOutput } from '../../src/types';
import { clamp } from './types';

/**
 * Applies the independent visual audit as a deterministic constraint on the
 * website-opportunity dimension. Visual evidence can prevent an implausibly
 * low score for a visibly broken site and can cap a high need score when the
 * rendered site is clearly modern; it cannot affect unrelated dimensions.
 */
export function applyVisualWebsiteQuality(
  score: number,
  visualAudit?: VisualAuditOutput
): { score: number; evidence: string[]; adjustment?: string } {
  if (!visualAudit || visualAudit.status !== 'completed') return { score, evidence: [] };
  let adjusted = clamp(score, 0, 25, 0);
  const evidence: string[] = [];
  let adjustment: string | undefined;

  if (visualAudit.visualQuality === 'modern_professional' && visualAudit.layoutUsabilityIssues.length === 0 && visualAudit.mobileSpecificProblems.length === 0) {
    if (adjusted > 5) {
      adjusted = 5;
      adjustment = 'Visual audit capped website opportunity at 5/25 for a modern, usable rendered site.';
    }
    evidence.push(`Visual audit: modern/professional rendered site — ${visualAudit.visualQualityReason}`);
  } else if (visualAudit.visualQuality === 'broken_unprofessional' || visualAudit.layoutUsabilityIssues.some((item) => item.severity === 'critical')) {
    if (adjusted < 13) {
      adjusted = 13;
      adjustment = 'Visual audit raised website opportunity to at least 13/25 for a visibly broken or critically unusable layout.';
    }
    evidence.push(`Visual audit: broken or critically unusable layout — ${visualAudit.visualQualityReason}`);
  } else {
    evidence.push(`Visual audit: ${visualAudit.visualQuality} — ${visualAudit.visualQualityReason}`);
  }

  for (const finding of visualAudit.textBakedIntoImages) {
    evidence.push(`Visual audit: ${finding.category} text is baked into an image (${finding.locationInScreenshot}); ${finding.relevanceToScoring}`);
  }
  for (const issue of visualAudit.mobileSpecificProblems.slice(0, 3)) {
    evidence.push(`Visual audit mobile issue: ${issue}`);
  }
  return { score: adjusted, evidence, adjustment };
}
