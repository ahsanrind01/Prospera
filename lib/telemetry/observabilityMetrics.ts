import { LeadRecord, AgentTelemetryRecord } from '../../src/types';
import { buildOutcomeCalibrationReport } from '../../server/services/calibration/outcomeCalibration';

const pct = (n: number, d: number): number | null => d > 0 ? Number(((n / d) * 100).toFixed(2)) : null;

export function buildEvidenceCoverageMetrics(leads: LeadRecord[]) {
  const scored = leads.filter((lead) => Boolean(lead.scoring));
  const highImpactFields = ['commercialProblems', 'websiteOpportunity', 'strongestSalesAngle', 'likelyObjections', 'objectionResponses'];
  const buyerFieldTotals = { fields: 0, linked: 0 };
  for (const lead of scored) {
    const ids = lead.buyerIntelligence?.claimEvidenceIds || {};
    for (const field of highImpactFields) {
      if (lead.buyerIntelligence && field in lead.buyerIntelligence) {
        buyerFieldTotals.fields++;
        if ((ids[field] || []).length > 0) buyerFieldTotals.linked++;
      }
    }
  }
  const outreachReady = leads.filter((lead) => Boolean(lead.draft));
  const outreachLinked = outreachReady.filter((lead) => (lead.draft?.evidenceClaimIds || []).length > 0).length;
  return {
    scoredLeads: scored.length,
    buyerHighImpactClaims: { total: buyerFieldTotals.fields, linked: buyerFieldTotals.linked, coverageRate: pct(buyerFieldTotals.linked, buyerFieldTotals.fields) },
    outreachDrafts: { total: outreachReady.length, linked: outreachLinked, coverageRate: pct(outreachLinked, outreachReady.length) },
    scoringDimensions: {
      total: scored.length * 7,
      linked: scored.reduce((sum, lead) => sum + Object.values(lead.scoring?.breakdown || {}).filter((dimension) => (dimension.evidenceClaimIds || []).length > 0).length, 0),
      coverageRate: pct(scored.reduce((sum, lead) => sum + Object.values(lead.scoring?.breakdown || {}).filter((dimension) => (dimension.evidenceClaimIds || []).length > 0).length, 0), scored.length * 7),
    },
  };
}

export function buildLeadCoverageMetrics(leads: LeadRecord[]) {
  const scored = leads.filter((lead) => Boolean(lead.scoring));
  const reviewEligible = scored.filter((lead) => Boolean(lead.raw.googleMapsUrl || lead.raw.userRatingsTotal || lead.raw.rating));
  const reviewText = scored.filter((lead) => (lead.raw.publicReviewSnippets || []).length > 0);
  const socialMatched = scored.filter((lead) => lead.raw.socialProfile?.identityStatus === 'matched' || lead.enrichment?.socialAudit?.identityStatus === 'matched');
  const verifiedEmail = scored.filter((lead) => lead.enrichment?.contactResearch?.some((record) => record.provider === 'zerobounce' && record.emailStatus === 'valid'));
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
    const text = `${(lead.verificationReasons || []).join(' ')} ${lead.errorMessage || ''}`.toLowerCase();
    let matched = false;
    if (/stale|expired|freshness/.test(text)) { add('stale_evidence'); matched = true; }
    if (/confidence|unsupported|evidence/.test(text)) { add('low_evidence_confidence'); matched = true; }
    if (/duplicate|identity/.test(text) || lead.possibleDuplicateUnresolved) { add('duplicate_unresolved'); matched = true; }
    if (/contact|email|phone|channel|reachable/.test(text)) { add('no_verified_contact'); matched = true; }
    if (/prompt|instruction|untrusted|injection/.test(text)) { add('prompt_injection'); matched = true; }
    if (!matched) add('other_verification');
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
