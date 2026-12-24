import { LeadRecord, AgentTelemetryRecord } from '../../src/types';
import { buildOutcomeCalibrationReport } from '../../server/services/calibration/outcomeCalibration';

const pct = (n: number, d: number): number | null => d > 0 ? Number(((n / d) * 100).toFixed(2)) : null;

/** How much of the scores and texts rests on stored facts. */
export function buildEvidenceCoverageMetrics(leads: LeadRecord[]) {
  const scored = leads.filter((lead) => Boolean(lead.scoring));
  const parts = scored.flatMap((lead) => Object.values(lead.scoring?.breakdown || {}));
  const partsWithFacts = parts.filter((part) => (part?.evidenceClaimIds || []).length > 0).length;
  const drafts = leads.filter((lead) => Boolean(lead.draft));
  const draftsWithFacts = drafts.filter((lead) => (lead.draft?.evidenceClaimIds || []).length > 0).length;
  return {
    scoredLeads: scored.length,
    outreachDrafts: { total: drafts.length, linked: draftsWithFacts, coverageRate: pct(draftsWithFacts, drafts.length) },
    scoringDimensions: { total: parts.length, linked: partsWithFacts, coverageRate: pct(partsWithFacts, parts.length) },
  };
}

export function buildLeadCoverageMetrics(leads: LeadRecord[]) {
  const scored = leads.filter((lead) => Boolean(lead.scoring));
  const reviewEligible = scored.filter((lead) => Boolean(lead.raw.googleMapsUrl || lead.raw.userRatingsTotal || lead.raw.rating));
  const reviewText = scored.filter((lead) => (lead.raw.publicReviewSnippets || []).length > 0);
  const socialMatched = scored.filter((lead) => lead.raw.socialProfile?.identityStatus === 'matched' || lead.enrichment?.socialAudit?.identityStatus === 'matched');
  const verifiedEmail = scored.filter((lead) => lead.enrichment?.contactResearch?.some((record) => record.emailStatus === 'valid'));
  const reviewSampled = scored.filter((lead) => (lead.raw.publicReviewSnippets || []).length > 0);
  const ownerResponseObserved = reviewSampled.filter((lead) => (lead.enrichment?.reviewIntelligence?.ownerResponseEvidence || []).length > 0);
  return {
    denominator: scored.length,
    reviewText: { populated: reviewText.length, coverageRate: pct(reviewText.length, scored.length), applicableCoverageRate: pct(reviewText.length, reviewEligible.length) },
    matchedSocialProfile: { populated: socialMatched.length, coverageRate: pct(socialMatched.length, scored.length) },
    verifiedEmail: { populated: verifiedEmail.length, coverageRate: pct(verifiedEmail.length, scored.length), applicableCoverageRate: pct(verifiedEmail.length, scored.filter((lead) => Boolean(lead.raw.website || lead.enrichment?.detectedEmail)).length) },
    ownerResponseSignal: { populated: ownerResponseObserved.length, coverageRate: pct(ownerResponseObserved.length, scored.length), amongReviewSamples: pct(ownerResponseObserved.length, reviewSampled.length) },
  };
}

export function buildHumanGateMetrics(leads: LeadRecord[]) {
  const verification = leads.filter((lead) => lead.status === 'verification_required');
  const reasons: Record<string, number> = {};
  const add = (reason: string) => { reasons[reason] = (reasons[reason] || 0) + 1; };
  for (const lead of verification) {
    add((lead.errorMessage || lead.verificationReasons?.at(-1) || 'No reason was saved.').replace(/^Companies House lists .+ as ([\w -]+)\..*$/, 'Companies House lists the company as $1.'));
  }
  return { processed: leads.length, verificationRequired: verification.length, rate: pct(verification.length, leads.length), reasons: Object.fromEntries(Object.entries(reasons).map(([reason, count]) => [reason, { count, rate: pct(count, leads.length) }])) };
}

export function buildProviderReliabilityMetrics(records: AgentTelemetryRecord[]) {
  const rows = records.filter((record) => record.provider);
  const grouped = new Map<string, AgentTelemetryRecord[]>();
  for (const row of rows) grouped.set(row.provider!, [...(grouped.get(row.provider!) || []), row]);
  return Object.fromEntries(Array.from(grouped.entries()).map(([provider, items]) => {
    const success = items.filter((item) => item.outcome === 'success').length;
    const failures = items.length - success;
    return [provider, { attempts: items.length, successes: success, failures, successRate: pct(success, items.length), failureRate: pct(failures, items.length), timeoutRate: pct(items.filter((item) => item.failureType === 'timeout').length, items.length), malformedRate: pct(items.filter((item) => item.failureType === 'malformed_output').length, items.length) }];
  }));
}

export function buildVerticalCalibration(leads: LeadRecord[]) {
  const groups = new Map<string, LeadRecord[]>();
  const categoryGroups = new Map<string, LeadRecord[]>();
  for (const lead of leads) {
    const key = `${lead.raw.category || 'unknown'} · ${lead.raw.city || 'unknown'}`;
    groups.set(key, [...(groups.get(key) || []), lead]);
    const category = lead.raw.category || 'unknown';
    categoryGroups.set(category, [...(categoryGroups.get(category) || []), lead]);
  }
  return Object.fromEntries(Array.from(groups.entries()).map(([key, group]) => {
    const localReport = buildOutcomeCalibrationReport(group);
    if (localReport.labeledOutcomes >= 20) return [key, { ...localReport, calibrationSource: 'city' }];
    const category = key.split(' · ')[0];
    const pooledGroup = categoryGroups.get(category) || group;
    const pooledReport = buildOutcomeCalibrationReport(pooledGroup);
    return [key, { ...pooledReport, calibrationSource: 'category_pooled', localLabeledOutcomes: localReport.labeledOutcomes }];
  }));
}
