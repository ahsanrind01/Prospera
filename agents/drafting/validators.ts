import { EnrichmentOutput, OutreachChannel, RawLeadData } from '../../src/types';
import { PRIMARY_PRODUCT } from '../../lib/leadEngine/leadGenModes';

export function buildEvidenceCorpus(lead: RawLeadData, enrichment: EnrichmentOutput): string {
  return [
    lead.name,
    lead.category,
    lead.website,
    ...(enrichment.signals || []),
    ...(enrichment.commercialGaps || []),
    ...(enrichment.conversionGaps || []),
    ...(enrichment.technicalGaps || []),
    ...(enrichment.trustGaps || []),
    ...(enrichment.seoGaps || []),
    enrichment.summary,
    enrichment.websiteOpportunitySummary,
    ...(lead.competitiveContext?.comparisonEvidence || []),
    ...(enrichment.evidence || []).flatMap((item) => [item.claim, item.evidence]),
  ]
    .filter(Boolean)
    .join(' ')
    .toLowerCase();
}

export function normalizeWords(value: string): string[] {
  return value.toLowerCase().replace(/[^a-z0-9\s]/g, ' ').split(/\s+/).filter((word) => word.length > 2);
}

export function wordCount(value: string): number {
  return normalizeWords(value).length;
}

export function compressDraftMessage(message: string, maxWords: number): string {
  let compressed = message.trim().replace(/\s+/g, ' ');
  const fillerPatterns = [
    /I just wanted to reach out to you about/gi,
    /I wanted to reach out to you about/gi,
    /at this point in time/gi,
    /in order to/gi,
    /if you are interested in hearing more/gi,
    /please feel free to/gi,
  ];
  for (const pattern of fillerPatterns) compressed = compressed.replace(pattern, (match) => match.includes('reach out') ? 'About' : '');
  compressed = compressed.replace(/\s+([,.!?])/g, '$1').replace(/\s{2,}/g, ' ').trim();
  if (wordCount(compressed) <= maxWords) return compressed;

  const sentences = compressed.match(/[^.!?]+[.!?]*/g)?.map((sentence) => sentence.trim()).filter(Boolean) || [compressed];
  while (sentences.length > 1 && wordCount(sentences.join(' ')) > maxWords) sentences.pop();
  compressed = sentences.join(' ').trim();
  if (wordCount(compressed) <= maxWords) return compressed;
  const words = compressed.split(/\s+/).slice(0, maxWords);
  return `${words.join(' ').replace(/[,:;]$/, '')}.`;
}

export function meaningfulOverlap(left: string, right: string): number {
  const rightWords = new Set(normalizeWords(right));
  return normalizeWords(left).filter((word) => rightWords.has(word)).length;
}

export function isSpecificFinding(message: string, enrichment: EnrichmentOutput): boolean {
  const findings = [
    ...(enrichment.signals || []),
    ...(enrichment.commercialGaps || []),
    ...(enrichment.conversionGaps || []),
    ...(enrichment.technicalGaps || []),
    ...(enrichment.trustGaps || []),
    ...(enrichment.seoGaps || []),
    ...(enrichment.evidence || []).map((item) => item.claim),
  ].filter(Boolean);
  return findings.some((finding) => meaningfulOverlap(message, finding) >= 2);
}

export function containsUnsupportedClaim(message: string, evidenceCorpus: string): boolean {
  if (!message) return true;
  if (/\[[^\]]+\]|\b(?:your name|company name|insert|placeholder)\b/i.test(message)) return true;
  if (/\b(?:guarantee|will definitely|\d+%|\d+x|\d+ times|\$\s?\d+|revenue|customers? (?:gained|lost)|competitors?|most customers?|many customers?)\b/i.test(message)) return true;
  const namedAddress = message.match(/\b(?:hi|hello|dear|owner|doctor|mr\.?|mrs\.?|ms\.?)\s+([A-Z][a-z]{2,})\b/);
  if (namedAddress && !evidenceCorpus.includes(namedAddress[1].toLowerCase()) && !/\b(?:there|team)\b/i.test(namedAddress[1])) return true;
  const requiredEvidence: Array<[RegExp, RegExp]> = [
    [/\b(?:booking|appointment|schedule|reserve|checkout|order online)\b/i, /\b(?:booking|appointment|schedule|reserve|checkout|order|conversion)\b/i],
    [/\b(?:mobile|responsive|viewport|phone)\b/i, /\b(?:mobile|responsive|viewport|phone)\b/i],
    [/\b(?:ssl|https|secure|insecure|http-only)\b/i, /\b(?:ssl|https|secure|insecure|http-only)\b/i],
    [/\b(?:instagram|facebook|social media)\b/i, /\b(?:instagram|facebook|social)\b/i],
    [/\b(?:competitor|competitors|lost customers?|lost leads?|wasted ad spend|revenue)\b/i, /\b(?:competitor|lost|wasted|revenue)\b/i],
  ];
  if (requiredEvidence.some(([claimPattern, evidencePattern]) => claimPattern.test(message) && !evidencePattern.test(evidenceCorpus))) return true;
  return false;
}

export function hasVerifiedInquiryDefect(enrichment: EnrichmentOutput): boolean {
  const audit = enrichment.inquiryPathAudit;
  return Boolean(
    enrichment.websiteExistenceStatus === 'none' ||
    (audit?.safeToClaimFailure && ['broken'].includes(audit.bookingStatus)) ||
    (audit?.safeToClaimFailure && ['broken'].includes(audit.formStatus)) ||
    (audit?.safeToClaimFailure && ['broken'].includes(audit.quoteStatus)) ||
    enrichment.digitalPainOpportunity?.corroborated === true
  );
}

export function evidenceFinding(enrichment: EnrichmentOutput, touch: number): string {
  const findings = [
    ...(enrichment.signals || []),
    ...(enrichment.commercialGaps || []),
    ...(enrichment.conversionGaps || []),
    ...(enrichment.technicalGaps || []),
    ...(enrichment.trustGaps || []),
    ...(enrichment.seoGaps || []),
  ].filter(Boolean);
  return findings[Math.min(Math.max(touch - 1, 0), Math.max(findings.length - 1, 0))] ||
    enrichment.websiteOpportunitySummary || 'your current online customer journey';
}

export function evidenceBoundFallback(lead: RawLeadData, enrichment: EnrichmentOutput, channel: OutreachChannel, touch: number): string {
  const finding = evidenceFinding(enrichment, touch);
  const isSouthAsianMarket = /\b(PK|Pakistan|India|Bangladesh|UAE|Saudi|Qatar)\b/i.test(`${lead.country || ''} ${lead.city || ''}`);
  const prefix = channel === 'whatsapp' && isSouthAsianMarket ? 'Salam' : 'Hi';
  const verifiedDefect = hasVerifiedInquiryDefect(enrichment);
  if (touch === 1) {
    return verifiedDefect
      ? `${prefix} ${lead.name} team,\n\nI noticed ${finding.toLowerCase().replace(/[.!?]+$/, '')}. We can share a concise recovery option for that observed enquiry path. Worth a look?\n\nTeam Prospera`
      : `${prefix} ${lead.name} team,\n\nI reviewed your public customer journey and found a few items that need validation before making recommendations. Would a short, no-obligation evidence summary be useful?\n\nTeam Prospera`;
  }
  if (touch === 2) {
    return verifiedDefect
      ? `${prefix} ${lead.name} team,\n\nOne practical angle from the audit: ${finding.toLowerCase().replace(/[.!?]+$/, '')}. We can map a simple recovery path without changing your current operations. Worth sending over?\n\nTeam Prospera`
      : `${prefix} ${lead.name} team,\n\nWe only recommend changes after confirming the route customers actually use. If helpful, I can send the short validation checklist we use.\n\nTeam Prospera`;
  }
  return `${prefix} ${lead.name} team,\n\nI’ll close the loop for now. If ${PRIMARY_PRODUCT.toLowerCase()} becomes useful later, you’re welcome to reply here.\n\nTeam Prospera`;
}

export function hasGenericSpamLanguage(message: string): boolean {
  return /\b(?:hope this email finds you well|i came across your business|i wanted to reach out|just following up|just checking in|revolutionize your business|take your business to the next level|unlock your potential|game[- ]changing|quick question)\b/i.test(message);
}

export function validSubject(subject: string | null, channel: OutreachChannel): boolean {
  if (channel === 'whatsapp') return subject === null;
  return Boolean(subject && wordCount(subject) > 0 && wordCount(subject) < 7 && !hasGenericSpamLanguage(subject));
}

export function validTouch(
  touch: any,
  channel: OutreachChannel,
  enrichment: EnrichmentOutput,
  evidenceCorpus: string,
  maxWords: number,
  requireFinding: boolean
): boolean {
  if (!touch || typeof touch.message !== 'string' || wordCount(touch.message) > maxWords) return false;
  if (!validSubject(channel === 'whatsapp' ? null : (touch.subject || null), channel)) return false;
  if (hasGenericSpamLanguage(touch.message) || containsUnsupportedClaim(touch.message, evidenceCorpus)) return false;
  if (requireFinding && !isSpecificFinding(touch.message, enrichment)) return false;
  return true;
}

export function validateDraftModelResult(result: any): void {
  if (!result || typeof result !== 'object') {
    throw new Error('Drafting model returned a non-object result');
  }
  const sequence = result.sequence;
  const hasSequence = sequence && typeof sequence === 'object';
  if (!hasSequence) {
    throw new Error('Drafting model returned no complete 4-touch sequence');
  }
}
