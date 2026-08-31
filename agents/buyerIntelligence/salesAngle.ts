import { RawLeadData, EnrichmentOutput } from '../../src/types';
import { hasSufficientReviewEvidence } from '../../server/services/reviews/reviewIntelligence';

/**
 * Synthesizes the highest-leverage sales angle. Grounds in verified review-intelligence
 * complaint themes (with concrete examples) before falling back to trigger-based templates.
 */
export function buildStrongestSalesAngle(
  lead: RawLeadData,
  enrichment: EnrichmentOutput,
  verifiedTriggers: string[],
  excluded: boolean
): string {
  if (excluded) {
    return 'No standard sales angle: entity is excluded from ordinary commercial outreach.';
  }

  // 1. Check for verified review-complaint themes with concrete examples
  const reviewIntel = enrichment.reviewIntelligence;
  if (
    reviewIntel &&
    hasSufficientReviewEvidence(reviewIntel) &&
    (reviewIntel.entityMatchConfidence ?? 0) >= 70 &&
    (reviewIntel.coverageConfidence ?? 0) >= 0.65 &&
    Array.isArray(reviewIntel.themes) &&
    reviewIntel.themes.length > 0
  ) {
    const qualifyingTheme = reviewIntel.themes.find(
      (t) => t.confidence >= 0.65 && t.count >= 2 && Array.isArray(t.examples) && t.examples.length > 0
    );
    if (qualifyingTheme) {
      const exampleSnippet = qualifyingTheme.examples[0]
        ? ` ("${qualifyingTheme.examples[0].slice(0, 80)}${qualifyingTheme.examples[0].length > 80 ? '...' : ''}")`
        : '';

      switch (qualifyingTheme.theme) {
        case 'booking_friction':
        case 'wait_time':
          return `Reference recent customer review feedback on appointment booking friction${exampleSnippet} to propose 24/7 direct online scheduling.`;
        case 'customer_reported_unreachable':
        case 'unanswered_phone':
          return `Reference customer review feedback regarding missed calls and unanswered inquiries${exampleSnippet} to offer instant automated enquiry recovery.`;
        case 'outdated_website':
          return `Reference customer review mentions of outdated business hours/info${exampleSnippet} to propose a modern, accurate web profile.`;
        case 'online_ordering':
          return `Reference customer review demand for online ordering${exampleSnippet} to pitch a direct commission-free digital menu funnel.`;
        case 'pricing_clarity':
          return `Reference customer review confusion around service pricing${exampleSnippet} to suggest a transparent service and pricing intake page.`;
        default:
          return `Reference verified customer review themes regarding ${qualifyingTheme.theme.replace(/_/g, ' ')}${exampleSnippet} to propose a conversion-focused web solution.`;
      }
    }
  }

  // 2. Check if enrichment has a personalized outreach hook
  if (enrichment.personalizedOutreachHook) {
    return `Lead with verified customer feedback: "${enrichment.personalizedOutreachHook}"`;
  }

  // 3. Fall back to existing trigger-based templates
  if (verifiedTriggers.includes('no_booking_or_ordering')) {
    return 'Review an online booking or enquiry flow based on the detected absence of a verified booking path.';
  }
  if (verifiedTriggers.includes('no_website')) {
    return 'Discuss an owned digital presence based on the verified absence of an accessible website.';
  }
  if (verifiedTriggers.includes('outdated_website')) {
    return 'Discuss a focused website modernization based on the observed technical and conversion signals.';
  }
  return 'Review the existing digital journey and validate whether a focused improvement would support current business goals.';
}
