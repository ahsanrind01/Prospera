import { PublicReviewSnippet, ReviewIntelligence, ReviewTheme, RawLeadData, DigitalPainOpportunity, WebsiteAuditScore, ConversionOpportunity } from '../src/types';
import { sanitizeUntrustedText } from './untrustedContent';

const themeRules: Array<{ theme: ReviewTheme['theme']; pattern: RegExp; linkedOpportunityTypes: ReviewTheme['linkedOpportunityTypes'] }> = [
  { theme: 'booking_friction', pattern: /book|booking|appointment|schedule|reservation|couldn't get in|hard to schedule/i, linkedOpportunityTypes: ['online_booking', 'reservation_system'] },
  { theme: 'unanswered_phone', pattern: /phone|call|voicemail|never answer|no answer|couldn't reach|didn't pick up/i, linkedOpportunityTypes: ['online_booking', 'lead_capture'] },
  { theme: 'outdated_website', pattern: /website|web site|online information|old site|outdated|wrong information|broken link/i, linkedOpportunityTypes: ['social_to_website_funnel', 'local_seo_conversion'] },
  { theme: 'online_ordering', pattern: /order online|online order|delivery|takeout|pickup|menu online|no ordering/i, linkedOpportunityTypes: ['online_ordering', 'ecommerce_enablement'] },
  { theme: 'pricing_clarity', pattern: /price|pricing|cost|料金|how much|quote|estimate/i, linkedOpportunityTypes: ['quote_intake', 'lead_capture'] },
  { theme: 'wait_time', pattern: /wait|waiting|delay|slow|long time/i, linkedOpportunityTypes: [] },
  { theme: 'customer_service', pattern: /customer service|communication|response|rude|ignored|unhelpful/i, linkedOpportunityTypes: ['lead_capture'] },
  { theme: 'availability', pattern: /available|availability|fully booked|couldn't get an appointment|no openings/i, linkedOpportunityTypes: ['online_booking', 'reservation_system'] },
];

export function analyzeReviewIntelligence(lead: RawLeadData, reviews: PublicReviewSnippet[] = lead.publicReviewSnippets || [], observedAt = new Date().toISOString()): ReviewIntelligence | undefined {
  if (!reviews.length) return undefined;
  const themes = new Map<ReviewTheme['theme'], ReviewTheme>();
  let injectionWarnings = 0;
  let analyzedReviewCount = 0;
  let englishLikeCount = 0;
  for (const review of reviews.slice(0, 100)) {
    const safe = sanitizeUntrustedText(review.text, 700);
    if (!safe.text) continue;
    analyzedReviewCount++;
    if (/\b(the|and|was|were|not|very|good|bad|service|website|booking|price)\b/i.test(safe.text)) englishLikeCount++;
    if (safe.injectionDetected) injectionWarnings++;
    const complaintLanguage = /can't|cannot|couldn't|could not|never|nobody|no\s+(?:one|way|online|booking|ordering|answer|information)|not\s+(?:available|working|clear|responding)|difficult|hard to|confusing|outdated|broken|slow|failed|wait(?:ed|ing)?|ignored/i.test(safe.text);
    if (!complaintLanguage) continue;
    for (const rule of themeRules) {
      if (!rule.pattern.test(safe.text)) continue;
      const existing = themes.get(rule.theme) || { theme: rule.theme, count: 0, confidence: 0, examples: [], evidenceUrls: [], linkedOpportunityTypes: rule.linkedOpportunityTypes };
      existing.count++;
      if (existing.examples.length < 3) existing.examples.push(safe.text);
      if (review.sourceUrl && existing.evidenceUrls.length < 3 && !existing.evidenceUrls.includes(review.sourceUrl)) existing.evidenceUrls.push(review.sourceUrl);
      existing.confidence = existing.count >= 10 ? 0.92 : existing.count >= 4 ? 0.84 : existing.count >= 2 ? 0.68 : 0.45;
      themes.set(rule.theme, existing);
    }
  }
  const source = reviews.find((review) => review.source)?.source || 'operator';
  const languageCoverage = analyzedReviewCount === 0
    ? 'non_english_or_unknown'
    : englishLikeCount === analyzedReviewCount
      ? 'english'
      : englishLikeCount > 0
        ? 'mixed'
        : 'non_english_or_unknown';
  const coverageConfidence = languageCoverage === 'english' ? 0.9 : languageCoverage === 'mixed' ? 0.55 : 0.2;
  return {
    rating: typeof lead.rating === 'number' ? lead.rating : null,
    reviewCount: lead.userRatingsTotal || reviews.length,
    analyzedReviewCount,
    themes: Array.from(themes.values()).sort((a, b) => b.count - a.count),
    injectionWarnings,
    observedAt,
    source,
    languageCoverage,
    coverageConfidence,
    interpretationWarning: languageCoverage === 'english'
      ? undefined
      : 'Review pain absence is not conclusive because language coverage is incomplete for the configured keyword detector.',
  };
}

export function buildDigitalPainOpportunity(reviewIntelligence: ReviewIntelligence | undefined, websiteAudit?: WebsiteAuditScore, opportunities: ConversionOpportunity[] = [], observedAt = new Date().toISOString()): DigitalPainOpportunity | undefined {
  if (!reviewIntelligence || reviewIntelligence.themes.length === 0) return undefined;
  const signals = reviewIntelligence.themes.map((theme) => {
    const highSeverity = ['booking_friction', 'unanswered_phone', 'outdated_website', 'online_ordering', 'pricing_clarity', 'availability'].includes(theme.theme);
    return { theme: theme.theme, count: theme.count, confidence: theme.confidence, severity: highSeverity ? 'high' as const : 'medium' as const, evidence: [`${theme.count} sampled review${theme.count === 1 ? '' : 's'} matched the ${theme.theme.replace(/_/g, ' ')} complaint theme`, ...(theme.examples.slice(0, 2))], linkedOpportunityTypes: theme.linkedOpportunityTypes };
  });
  const reviewPoints = Math.min(50, signals.reduce((sum, signal) => sum + Math.min(15, signal.count * 5), 0));
  const confidencePoints = Math.round((signals.reduce((sum, signal) => sum + signal.confidence, 0) / signals.length) * 20);
  const recommendedOpportunityTypes = Array.from(new Set(signals.flatMap((signal) => signal.linkedOpportunityTypes)));
  const corroborated = Boolean(websiteAudit && opportunities.some((opportunity) => recommendedOpportunityTypes.includes(opportunity.type)));
  const corroborationPoints = corroborated ? 30 : 0;
  const score = Math.min(100, reviewPoints + confidencePoints + corroborationPoints + (signals.some((signal) => signal.severity === 'high') ? 10 : 0));
  return { score, max: 100, signals, corroborated, evidence: [
    ...signals.slice(0, 4).flatMap((signal) => signal.evidence),
    ...(corroborated ? ['Review complaints align with an independently detected website or conversion gap'] : ['Review complaint themes have not yet been corroborated by a matching website gap']),
  ], recommendedOpportunityTypes, observedAt };
}
