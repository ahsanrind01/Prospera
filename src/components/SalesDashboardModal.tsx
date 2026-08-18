import React, { useEffect, useState } from 'react';
import {
  X,
  TrendingUp,
  Award,
  Users,
  Target,
  Send,
  MessageSquare,
  Calendar,
  DollarSign,
  CheckCircle2,
  AlertTriangle,
  Building,
  MapPin,
  Sparkles,
} from 'lucide-react';
import { LeadRecord } from '../types';

interface SalesDashboardModalProps {
  isOpen: boolean;
  onClose: () => void;
  leads: LeadRecord[];
}

interface MetricsData {
  totalLeads: number;
  qualifiedLeads: number;
  p1Leads: number;
  contacted: number;
  replies: number;
  interested: number;
  meetings: number;
  proposals: number;
  won: number;
  lost: number;
  nurture: number;
  replyRate: number | null;
  meetingRate: number | null;
  winRate: number | null;
  funnel: {
    stages: Record<string, number>;
    conversions: Record<string, number | null>;
  };
  revenue: {
    realizedByCurrency: Record<string, number>;
    revenuePer1000DiscoveredByCurrency: Record<string, number | null>;
    wonCustomers: number;
    wonCustomersWithRevenue: number;
    completeness: string;
    note: string;
  };
  avgScore: number;
  avgConfidence: number;
  topIndustries: { name: string; total: number; qualified: number; p1: number }[];
  topCities: { name: string; count: number }[];
  lostReasons: Record<string, number>;
  priorityCohorts: Record<string, CohortStats>;
  scoreBands: Record<string, CohortStats>;
  sourceBreakdown: Record<string, { total: number; verifiedGeography: number; categoryMatched: number; multiSource: number }>;
  discoveryQueries: Record<string, number>;
  duplicateMetrics: {
    discoveredCandidates: number;
    duplicatesSkipped: number;
    uncertainDuplicates: number;
    duplicateRate: number | null;
    resolvedDuplicateCases: number;
    resolvedDistinctCases: number;
    falseMergeRate: number | null;
    adjudicatedDistinctRate: number | null;
    note: string;
  };
  operationalMetrics?: {
    humanReviewTimeMs?: { average?: number | null; median?: number | null; p95?: number | null };
    runsPerHour?: number | null;
  };
}

interface CohortStats {
  total: number;
  contacted: number;
  replies: number;
  meetings: number;
  proposals: number;
  won: number;
  replyRate: number | null;
  meetingRate: number | null;
  proposalRate: number | null;
  winRate: number | null;
}

const formatMinutes = (milliseconds?: number | null) => milliseconds == null ? '—' : `${(milliseconds / 60000).toFixed(1)}m`;

export const SalesDashboardModal: React.FC<SalesDashboardModalProps> = ({ isOpen, onClose, leads }) => {
  const [metrics, setMetrics] = useState<MetricsData | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (isOpen) {
      setLoading(true);
      setError(null);
      fetch('/api/sales/metrics')
        .then((r) => {
          if (!r.ok) throw new Error('Metrics request failed');
          return r.json();
        })
        .then((data) => {
          setMetrics(data);
          setLoading(false);
        })
        .catch((err) => {
          console.error('Error fetching sales metrics:', err);
          setError('Sales metrics could not be loaded. Try reopening this dashboard.');
          setLoading(false);
        });
    }
  }, [isOpen, leads]);

  if (!isOpen) return null;

  return (
    <div role="presentation" className="fixed inset-0 z-50 overflow-y-auto bg-[#2C2924]/50 backdrop-blur-sm flex items-center justify-center p-3 sm:p-5">
      <div role="dialog" aria-modal="true" aria-labelledby="sales-dashboard-title" className="bg-white border border-[#E6E0D4] rounded-3xl w-full max-w-4xl max-h-[90vh] flex flex-col shadow-2xl overflow-hidden relative">
        {/* Header */}
        <div className="px-6 py-4.5 border-b border-[#F0EBE0] flex items-center justify-between bg-[#FAF8F4]/80">
          <div className="flex items-center gap-3">
            <div className="h-10 w-10 rounded-full bg-[#E9F0E9] border border-[#CDDCC9] flex items-center justify-center text-[#5B7F63]">
              <TrendingUp className="h-5 w-5" strokeWidth={1.75} />
            </div>
            <div>
              <h2 id="sales-dashboard-title" className="text-[17px] font-serif font-medium text-[#2C2924]">Sales Analytics & Feedback Cockpit</h2>
              <p className="text-[12px] text-[#8C8478] mt-0.5">
                Real pipeline conversion metrics and learning signals computed from active lead outcomes.
              </p>
            </div>
          </div>

          <button
            onClick={onClose}
            className="h-8 w-8 rounded-full border border-[#E6E0D4] flex items-center justify-center text-[#8C8478] hover:text-[#2C2924] hover:bg-[#FAF8F4] transition-colors"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Content */}
        <div className="p-6 overflow-y-auto flex-1 space-y-6">
          {loading ? (
            <div className="py-12 text-center text-[#8C8478] text-[13px]" aria-live="polite">Loading sales metrics…</div>
          ) : error ? (
            <div role="alert" className="py-12 text-center text-[#9A493D] text-[13px]">{error}</div>
          ) : !metrics ? (
            <div className="py-12 text-center text-[#8C8478] text-[13px]">No sales metrics available yet.</div>
          ) : (
            <>
              {/* Funnel Overview Cards */}
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                <div className="bg-[#FAF8F4] p-3.5 rounded-2xl border border-[#F0EBE0]">
                  <span className="text-[11px] text-[#8C8478] block uppercase font-semibold">Total Prospects</span>
                  <div className="text-[24px] font-bold text-[#2C2924] mt-1">{metrics.totalLeads}</div>
                  <span className="text-[11px] text-[#5B7F63]">{metrics.qualifiedLeads} Qualified (≥60)</span>
                </div>

                <div className="bg-[#FAF8F4] p-3.5 rounded-2xl border border-[#F0EBE0]">
                  <span className="text-[11px] text-[#8C8478] block uppercase font-semibold">P1 Immediate</span>
                  <div className="text-[24px] font-bold text-[#4B6B53] mt-1">{metrics.p1Leads}</div>
                  <span className="text-[11px] text-[#8C8478]">High score & confidence</span>
                </div>

                <div className="bg-[#FAF8F4] p-3.5 rounded-2xl border border-[#F0EBE0]">
                  <span className="text-[11px] text-[#8C8478] block uppercase font-semibold">Dispatched / Sent</span>
                  <div className="text-[24px] font-bold text-[#5C7690] mt-1">{metrics.contacted}</div>
                  <span className="text-[11px] text-[#5C7690]">
                    {metrics.replyRate !== null ? `${metrics.replyRate}% reply rate` : 'Awaiting replies'}
                  </span>
                </div>

                <div className="bg-[#FAF8F4] p-3.5 rounded-2xl border border-[#F0EBE0]">
                  <span className="text-[11px] text-[#8C8478] block uppercase font-semibold">Won Deals</span>
                  <div className="text-[24px] font-bold text-[#7A6683] mt-1">{metrics.won}</div>
                  <span className="text-[11px] text-[#7A6683]">
                    {metrics.winRate !== null ? `${metrics.winRate}% win rate` : `${metrics.lost} lost`}
                  </span>
                </div>
              </div>

              {/* Conversion Pipeline Stages */}
              <div className="bg-white border border-[#E6E0D4] rounded-2xl p-5 space-y-3">
                <span className="text-[12px] font-semibold uppercase tracking-wider text-[#8C8478] block">
                  Lead Conversion Pipeline
                </span>
                <div className="grid grid-cols-2 sm:grid-cols-6 gap-2 text-center text-[12px]">
                  <div className="bg-[#FAF8F4] p-2.5 rounded-xl border border-[#F0EBE0]">
                    <span className="text-[#8C8478] block text-[10.5px]">Contacted</span>
                    <span className="text-[16px] font-bold text-[#2C2924]">{metrics.contacted}</span>
                  </div>
                  <div className="bg-[#FAF8F4] p-2.5 rounded-xl border border-[#F0EBE0]">
                    <span className="text-[#8C8478] block text-[10.5px]">Replies</span>
                    <span className="text-[16px] font-bold text-[#5C7690]">{metrics.replies}</span>
                  </div>
                  <div className="bg-[#FAF8F4] p-2.5 rounded-xl border border-[#F0EBE0]">
                    <span className="text-[#8C8478] block text-[10.5px]">Interested</span>
                    <span className="text-[16px] font-bold text-[#A8763F]">{metrics.interested}</span>
                  </div>
                  <div className="bg-[#FAF8F4] p-2.5 rounded-xl border border-[#F0EBE0]">
                    <span className="text-[#8C8478] block text-[10.5px]">Meetings</span>
                    <span className="text-[16px] font-bold text-[#3B7A8C]">{metrics.meetings}</span>
                  </div>
                  <div className="bg-[#FAF8F4] p-2.5 rounded-xl border border-[#F0EBE0]">
                    <span className="text-[#8C8478] block text-[10.5px]">Proposals</span>
                    <span className="text-[16px] font-bold text-[#7A6683]">{metrics.proposals}</span>
                  </div>
                  <div className="bg-[#E9F0E9] p-2.5 rounded-xl border border-[#CDDCC9]">
                    <span className="text-[#4B6B53] block text-[10.5px] font-semibold">Won</span>
                    <span className="text-[16px] font-bold text-[#4B6B53]">{metrics.won}</span>
                  </div>
                </div>
                <div className="pt-2 grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-7 gap-2 text-center text-[10.5px]">
                  {[
                    ['Discovered', metrics.funnel.stages.discovered],
                    ['Eligible', metrics.funnel.stages.eligible],
                    ['Verified', metrics.funnel.stages.verified],
                    ['Enriched', metrics.funnel.stages.enriched],
                    ['High priority', metrics.funnel.stages.highPriority],
                    ['Approved', metrics.funnel.stages.approved],
                    ['Contacted', metrics.funnel.stages.contacted],
                    ['Replies', metrics.funnel.stages.replied],
                    ['Meetings', metrics.funnel.stages.meetings],
                    ['Proposals', metrics.funnel.stages.proposals],
                    ['Won', metrics.funnel.stages.won],
                  ].map(([label, value]) => (
                    <div key={String(label)} className="bg-[#FDFBF7] border border-[#F0EBE0] rounded-lg p-2">
                      <span className="text-[#8C8478] block">{label}</span>
                      <b className="text-[#2C2924]">{value}</b>
                    </div>
                  ))}
                </div>
                <div className="text-[11px] text-[#8C8478] flex flex-wrap gap-x-4 gap-y-1">
                  {[
                    ['Discovery → Qualified', metrics.funnel.conversions.discoveryToQualified],
                    ['Qualified → Approved', metrics.funnel.conversions.qualifiedToApproved],
                    ['Approved → Contacted', metrics.funnel.conversions.approvedToContacted],
                    ['Contacted → Reply', metrics.funnel.conversions.contactedToReply],
                    ['Reply → Meeting', metrics.funnel.conversions.replyToMeeting],
                    ['Meeting → Proposal', metrics.funnel.conversions.meetingToProposal],
                    ['Proposal → Won', metrics.funnel.conversions.proposalToWon],
                  ].map(([label, value]) => <span key={String(label)}>{label}: {value == null ? '—' : `${value}%`}</span>)}
                </div>
              </div>

              <div className="bg-white border border-[#E6E0D4] rounded-2xl p-5 space-y-2">
                <div className="flex items-center gap-2 text-[#2C2924] font-semibold text-[13px]"><DollarSign className="h-4 w-4 text-[#5B7F63]" /><span>Revenue economics</span></div>
                {Object.keys(metrics.revenue.realizedByCurrency).length === 0 ? (
                  <p className="text-[12px] text-[#8C8478]">Revenue per 1,000 discovered leads: unknown — no won revenue has been recorded.</p>
                ) : Object.entries(metrics.revenue.revenuePer1000DiscoveredByCurrency).map(([currency, value]) => (
                  <p key={currency} className="text-[12px] text-[#58524A]">Revenue per 1,000 discovered leads ({currency}): <b>{value == null ? '—' : value.toLocaleString()}</b></p>
                ))}
                <p className="text-[10.5px] text-[#8C8478]">{metrics.revenue.note}</p>
              </div>

              {/* Breakdown: Top Industries & Cities */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                {/* Top Industries */}
                <div className="bg-white border border-[#E6E0D4] rounded-2xl p-4.5 space-y-3">
                  <div className="flex items-center gap-2 text-[#2C2924] font-semibold text-[13px]">
                    <Building className="h-4 w-4 text-[#5B7F63]" />
                    <span>Top Industries by Lead Volume</span>
                  </div>
                  <div className="space-y-2">
                    {metrics.topIndustries.length === 0 ? (
                      <div className="text-[12px] text-[#8C8478] italic">No industry data yet</div>
                    ) : (
                      metrics.topIndustries.map((ind, i) => (
                        <div key={i} className="flex items-center justify-between text-[12.5px] p-2 bg-[#FAF8F4] rounded-lg">
                          <span className="font-medium text-[#2C2924]">{ind.name}</span>
                          <span className="text-[#8C8478] text-[11.5px]">
                            {ind.total} leads ({ind.qualified} qual, {ind.p1} P1)
                          </span>
                        </div>
                      ))
                    )}
                  </div>
                </div>

                {/* Top Cities & Score Averages */}
                <div className="bg-white border border-[#E6E0D4] rounded-2xl p-4.5 space-y-3">
                  <div className="flex items-center gap-2 text-[#2C2924] font-semibold text-[13px]">
                    <MapPin className="h-4 w-4 text-[#5C7690]" />
                    <span>Active Locations & Score Health</span>
                  </div>
                  <div className="space-y-2">
                    <div className="p-2.5 bg-[#FAF8F4] rounded-lg flex items-center justify-between text-[12.5px]">
                      <span className="text-[#8C8478]">Average Opportunity Score:</span>
                      <span className="font-bold text-[#2C2924]">{metrics.avgScore} / 100</span>
                    </div>
                    <div className="p-2.5 bg-[#FAF8F4] rounded-lg flex items-center justify-between text-[12.5px]">
                      <span className="text-[#8C8478]">Average Evidence Confidence:</span>
                      <span className="font-bold text-[#5B7F63]">{metrics.avgConfidence}%</span>
                    </div>
                    <div className="p-2.5 bg-[#F4EFDF] rounded-lg text-[12px]">
                      <div className="flex items-center justify-between mb-1.5">
                        <span className="font-semibold text-[#2C2924]">Human review time</span>
                        <span className="text-[#8C8478]">P95: {formatMinutes(metrics.operationalMetrics?.humanReviewTimeMs?.p95)}</span>
                      </div>
                      <div className="flex items-center justify-between text-[#58524A]">
                        <span>Average {formatMinutes(metrics.operationalMetrics?.humanReviewTimeMs?.average)}</span>
                        <span>Median {formatMinutes(metrics.operationalMetrics?.humanReviewTimeMs?.median)}</span>
                        <span>{metrics.operationalMetrics?.runsPerHour != null ? `${metrics.operationalMetrics.runsPerHour.toFixed(1)} runs/hr` : 'Runs/hr —'}</span>
                      </div>
                    </div>
                    {metrics.topCities.slice(0, 3).map((c, i) => (
                      <div key={i} className="flex items-center justify-between text-[12px] px-2.5 py-1 text-[#58524A]">
                        <span>{c.name}</span>
                        <span>{c.count} leads</span>
                      </div>
                    ))}
                  </div>
                </div>
              </div>

              {/* Ranking calibration */}
              <div className="bg-white border border-[#E6E0D4] rounded-2xl p-4.5 space-y-3">
                <div className="flex items-center gap-2 text-[#2C2924] font-semibold text-[13px]">
                  <Target className="h-4 w-4 text-[#A8763F]" />
                  <span>Ranking Calibration by Priority</span>
                </div>
                <p className="text-[11.5px] text-[#8C8478]">
                  Compare actual outcomes over time to verify whether the scoring model predicts sales value.
                </p>
                <div className="overflow-x-auto">
                  <div className="min-w-[620px] grid grid-cols-7 gap-2 text-[11px]">
                    {['Priority', 'Prospects', 'Replies', 'Meetings', 'Proposals', 'Won', 'Reply rate'].map((label) => (
                      <span key={label} className="text-[#8C8478] uppercase font-semibold">{label}</span>
                    ))}
                    {(Object.entries(metrics.priorityCohorts) as [string, CohortStats][])
                      .filter(([, cohort]) => cohort.total > 0)
                      .map(([priority, cohort]) => (
                        <React.Fragment key={priority}>
                          <span className="font-semibold text-[#2C2924]">{priority}</span>
                          <span>{cohort.total}</span>
                          <span>{cohort.replies}</span>
                          <span>{cohort.meetings}</span>
                          <span>{cohort.proposals}</span>
                          <span>{cohort.won}</span>
                          <span>{cohort.replyRate === null ? '—' : `${cohort.replyRate}%`}</span>
                        </React.Fragment>
                      ))}
                  </div>
                </div>
              </div>

              <div className="bg-white border border-[#E6E0D4] rounded-2xl p-4.5 space-y-3">
                <div className="flex items-center gap-2 text-[#2C2924] font-semibold text-[13px]">
                  <Sparkles className="h-4 w-4 text-[#5C7690]" />
                  <span>Discovery Source Coverage</span>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2">
                  {(Object.entries(metrics.sourceBreakdown) as [string, { total: number; verifiedGeography: number; categoryMatched: number; multiSource: number }][]).map(([source, data]) => (
                    <div key={source} className="p-2.5 bg-[#FAF8F4] rounded-lg text-[11.5px]">
                      <span className="font-semibold text-[#2C2924] block">{source.replace(/_/g, ' ')}</span>
                      <span className="text-[#8C8478]">{data.total} found · {data.verifiedGeography} geo verified</span>
                      <span className="text-[#5B7F63] block">{data.multiSource} cross-source overlap</span>
                    </div>
                  ))}
                </div>
              </div>

              <div className="bg-white border border-[#E6E0D4] rounded-2xl p-4.5 space-y-3">
                <div className="flex items-center gap-2 text-[#2C2924] font-semibold text-[13px]">
                  <Users className="h-4 w-4 text-[#A85F4F]" />
                  <span>Identity & Duplicate Health</span>
                </div>
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-[11.5px]">
                  <div className="p-2.5 bg-[#FAF8F4] rounded-lg"><span className="text-[#8C8478] block">Raw discovered</span><b>{metrics.duplicateMetrics.discoveredCandidates}</b></div>
                  <div className="p-2.5 bg-[#FAF8F4] rounded-lg"><span className="text-[#8C8478] block">Duplicates skipped</span><b>{metrics.duplicateMetrics.duplicatesSkipped}</b></div>
                  <div className="p-2.5 bg-[#FAF8F4] rounded-lg"><span className="text-[#8C8478] block">Duplicate rate</span><b>{metrics.duplicateMetrics.duplicateRate === null ? '—' : `${metrics.duplicateMetrics.duplicateRate}%`}</b></div>
                  <div className="p-2.5 bg-[#FAF8F4] rounded-lg"><span className="text-[#8C8478] block">Needs review</span><b>{metrics.duplicateMetrics.uncertainDuplicates}</b></div>
                </div>
                <p className="text-[11px] text-[#8C8478]">{metrics.duplicateMetrics.note}</p>
              </div>

              {/* Lost Reasons Breakdown (if any) */}
              {Object.keys(metrics.lostReasons).length > 0 && (
                <div className="bg-[#FAF8F4] border border-[#E6E0D4] rounded-2xl p-4.5 space-y-2">
                  <span className="text-[12px] font-semibold uppercase text-[#A85F4F] block">
                    Disqualification / Lost Deal Reasons
                  </span>
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                    {Object.entries(metrics.lostReasons).map(([reason, count]) => (
                      <div key={reason} className="p-2 bg-white rounded-lg border border-[#EAE4D9] text-[11.5px]">
                        <span className="text-[#8C8478] block capitalize">{reason.replace(/_/g, ' ')}</span>
                        <span className="font-bold text-[#A85F4F]">{count} leads</span>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
};
