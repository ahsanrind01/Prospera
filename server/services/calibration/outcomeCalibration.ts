import { LeadRecord } from '../../../src/types';

export type ObservedLeadOutcome = 'uncontacted' | 'contacted' | 'replied' | 'meeting' | 'proposal' | 'won' | 'lost';

export interface OutcomeCalibrationReport {
  generatedAt: string;
  sampleSize: number;
  labeledOutcomes: number;
  outcomeCounts: Record<ObservedLeadOutcome, number>;
  scoreBands: Array<{ band: string; total: number; positive: number; won: number; positiveRate: number | null; winRate: number | null }>;
  dimensions: Array<{ dimension: string; observed: number; average: number | null; positiveRateHigh: number | null; positiveRateLow: number | null; lift: number | null; recommendation: string }>;
  recommendedThreshold: number | null;
  note: string;
}

const outcomeFor = (lead: LeadRecord): ObservedLeadOutcome => {
  const status = lead.salesOutcome?.status || lead.status;
  if (status === 'won') return 'won';
  if (status === 'proposal_sent') return 'proposal';
  if (status === 'meeting_booked') return 'meeting';
  if (['replied', 'interested'].includes(status)) return 'replied';
  if (['contacted', 'sent', 'not_interested', 'lost'].includes(status)) return status === 'lost' ? 'lost' : 'contacted';
  return 'uncontacted';
};

const scoreOf = (lead: LeadRecord) => lead.finalScore ?? lead.arbiter?.adjustedScore ?? lead.scoring?.score;
const positive = (outcome: ObservedLeadOutcome) => ['replied', 'meeting', 'proposal', 'won'].includes(outcome);

export function buildOutcomeCalibrationReport(leads: LeadRecord[]): OutcomeCalibrationReport {
  const outcomes = leads.map((lead) => ({ lead, outcome: outcomeFor(lead), score: scoreOf(lead) })).filter((item) => item.score != null);
  const counts: Record<ObservedLeadOutcome, number> = { uncontacted: 0, contacted: 0, replied: 0, meeting: 0, proposal: 0, won: 0, lost: 0 };
  outcomes.forEach((item) => { counts[item.outcome] += 1; });

  const bands = [0, 45, 60, 75, 90].map((min, index) => {
    const max = index === 4 ? 100 : [45, 60, 75, 90][index];
    const rows = outcomes.filter((item) => (item.score as number) >= min && (item.score as number) < max + (index === 4 ? 1 : 0));
    const positiveCount = rows.filter((item) => positive(item.outcome)).length;
    const wonCount = rows.filter((item) => item.outcome === 'won').length;
    return { band: `${min}-${max}`, total: rows.length, positive: positiveCount, won: wonCount, positiveRate: rows.length ? Math.round(positiveCount / rows.length * 100) : null, winRate: rows.length ? Math.round(wonCount / rows.length * 100) : null };
  });

  const dimensionKeys = ['websiteOpportunity', 'commercialValue', 'abilityToPay', 'buyingIntentTiming', 'reachability', 'decisionMakerAccess', 'serviceFit'] as const;
  const dimensions = dimensionKeys.map((dimension) => {
    const rows = outcomes.map((item) => ({ value: item.lead.scoring?.breakdown?.[dimension]?.score, outcome: item.outcome })).filter((item) => typeof item.value === 'number');
    if (!rows.length) return { dimension, observed: 0, average: null, positiveRateHigh: null, positiveRateLow: null, lift: null, recommendation: 'Collect scored outcomes before changing this dimension.' };
    const average = rows.reduce((sum, item) => sum + (item.value as number), 0) / rows.length;
    const high = rows.filter((item) => (item.value as number) >= average);
    const low = rows.filter((item) => (item.value as number) < average);
    const rate = (group: typeof rows) => group.length ? group.filter((item) => positive(item.outcome)).length / group.length : null;
    const highRate = rate(high); const lowRate = rate(low);
    const lift = highRate != null && lowRate != null ? Math.round((highRate - lowRate) * 100) : null;
    return { dimension, observed: rows.length, average: Math.round(average * 10) / 10, positiveRateHigh: highRate == null ? null : Math.round(highRate * 100), positiveRateLow: lowRate == null ? null : Math.round(lowRate * 100), lift, recommendation: lift == null || rows.length < 5 ? 'Need more labeled outcomes.' : lift > 10 ? 'Candidate to increase weight; validate on a holdout cohort.' : lift < -10 ? 'Candidate to reduce weight; validate on a holdout cohort.' : 'No strong evidence for changing the weight.' };
  });

  const thresholdCandidates = [45, 60, 75, 90].map((threshold) => {
    const rows = outcomes.filter((item) => (item.score as number) >= threshold);
    return { threshold, rows, rate: rows.length ? rows.filter((item) => positive(item.outcome)).length / rows.length : 0 };
  }).filter((item) => item.rows.length >= 5);
  const recommendedThreshold = thresholdCandidates.length ? thresholdCandidates.sort((a, b) => b.rate - a.rate || b.threshold - a.threshold)[0].threshold : null;

  return { generatedAt: new Date().toISOString(), sampleSize: leads.length, labeledOutcomes: outcomes.filter((item) => item.outcome !== 'uncontacted').length, outcomeCounts: counts, scoreBands: bands, dimensions, recommendedThreshold, note: 'Recommendations are observational and require operator approval plus a time-based holdout before changing production weights.' };
}
