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
  Layers,
  Clock,
  PieChart,
  BarChart3,
  ShieldCheck,
  Globe,
  ArrowRight,
  Filter,
} from 'lucide-react';
import { LeadRecord } from '../types';

interface SalesDashboardModalProps {
  isOpen: boolean;
  onClose: () => void;
  leads: LeadRecord[];
}

interface MetricsData {
  generatedAt?: string;
  scope?: string;
  qualifiedDefinition?: string;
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
  rejected: number;
  failed: number;
  verificationRequired: number;
  scoredLeads: number;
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
    runsInWindow?: number;
    agentSuccessRate?: number | null;
    llmCostUsd?: number;
  };
  arbiterMetrics?: {
    evaluated: number;
    disagreements: number;
    disagreementRate: number | null;
    arithmeticCorrections: number;
    scoreCorrections: number;
  };
  unitEconomics?: {
    knownCostUsd: number; costCompleteness: string; costPerDiscoveredLead: number | null;
    costPerQualifiedLead: number | null; costPerMeeting: number | null; costPerCustomer: number | null; note: string;
  };
}

interface AgentMetric { agent: string; executions: number; successRate: number | null; averageLatencyMs: number | null; p95LatencyMs: number | null; averageCostUsd: number | null; costCoverage: number; }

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

const formatMinutes = (milliseconds?: number | null) =>
  milliseconds == null ? '—' : `${(milliseconds / 60000).toFixed(1)}m`;

export const SalesDashboardModal: React.FC<SalesDashboardModalProps> = ({ isOpen, onClose, leads }) => {
  const [metrics, setMetrics] = useState<MetricsData | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [activeTab, setActiveTab] = useState<'funnel' | 'calibration' | 'market'>('funnel');
  const [windowHours, setWindowHours] = useState(24);
  const [agentMetrics, setAgentMetrics] = useState<AgentMetric[]>([]);
  const [rejectionFeedback, setRejectionFeedback] = useState<{ total: number; withReason: number; reasons: { reason: string; count: number }[] } | null>(null);

  useEffect(() => {
    if (isOpen) {
      setLoading(true);
      setError(null);
      Promise.all([
        fetch(`/api/sales/metrics?windowHours=${windowHours}`).then((r) => { if (!r.ok) throw new Error('Metrics request failed'); return r.json(); }),
        fetch('/api/agent-metrics').then((r) => r.ok ? r.json() : null),
        fetch('/api/evaluation/rejection-feedback').then((r) => r.ok ? r.json() : null),
      ]).then(([data, telemetry, feedback]) => {
          setMetrics(data);
          setAgentMetrics(telemetry?.agents || []);
          setRejectionFeedback(feedback?.feedback || null);
          setLoading(false);
        })
        .catch((err) => {
          console.error('Error fetching sales metrics:', err);
          setError('Sales metrics could not be loaded. Try reopening this dashboard.');
          setLoading(false);
        });
    }
  }, [isOpen, leads, windowHours]);

  if (!isOpen) return null;

  return (
    <div
      role="presentation"
      className="fixed inset-0 z-50 overflow-y-auto bg-black/60 backdrop-blur-xs flex items-center justify-center p-3 sm:p-5"
      id="sales-dashboard-modal"
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="sales-dashboard-title"
        className="bg-[#FAFAF8] dark:bg-[#12171f] border border-[#E6E0D4] dark:border-[#30363d] rounded-3xl w-full max-w-5xl h-[88vh] flex flex-col shadow-2xl overflow-hidden relative text-[#2C2924] dark:text-[#f0f6fc]"
      >
        {/* ============================================================
            1. HEADER BAR
            ============================================================ */}
        <div className="px-6 py-4 border-b border-[#EAE4D9] dark:border-[#30363d] bg-white dark:bg-[#161b22] flex flex-col gap-3 shrink-0">
          <div className="flex items-center justify-between gap-4 flex-wrap">
            <div className="flex items-center gap-3">
              <div className="h-10 w-10 shrink-0 rounded-2xl bg-[#E9F0E9] dark:bg-[rgba(46,160,67,0.18)] border border-[#CDDCC9] dark:border-[rgba(46,160,67,0.35)] flex items-center justify-center text-[#5B7F63] dark:text-[#7ee787]">
                <TrendingUp className="h-5 w-5" strokeWidth={1.75} />
              </div>
              <div>
                <h2 id="sales-dashboard-title" className="text-[18px] font-serif font-semibold text-[#2C2924] dark:text-[#f0f6fc]">
                  Analytics &amp; Performance Cockpit
                </h2>
                <p className="text-[12px] text-[#8C8478] dark:text-[#8b949e] mt-0.5">
                  Saved pipeline performance and evidence quality.
                </p>
              </div>
            </div>

            <button
              onClick={onClose}
              className="h-8 w-8 rounded-full border border-[#E6E0D4] dark:border-[#30363d] flex items-center justify-center text-[#8C8478] dark:text-[#8b949e] hover:text-[#2C2924] dark:hover:text-[#f0f6fc] hover:bg-[#FAF8F4] dark:hover:bg-[#21262d] transition-colors cursor-pointer"
              title="Close (Esc)"
            >
              <X className="h-4 w-4" />
            </button>
            <select value={windowHours} onChange={(e) => setWindowHours(Number(e.target.value))} className="rounded-full border border-[#E6E0D4] dark:border-[#30363d] bg-[#FAF8F4] dark:bg-[#21262d] px-3 py-1.5 text-[11.5px] text-[#58524A] dark:text-[#c9d1d9]" aria-label="Analytics time window">
              <option value={24}>Last 24 hours</option><option value={168}>Last 7 days</option><option value={720}>Last 30 days</option>
            </select>
          </div>

          {/* Segmented Tab Navigation */}
          <div className="flex items-center border-t border-[#F0EBE0] dark:border-[#30363d] pt-2.5">
            <div className="flex bg-[#FAF8F4] dark:bg-[#21262d] border border-[#E6E0D4] dark:border-[#30363d] rounded-xl p-0.5 text-[12px]">
              <button
                onClick={() => setActiveTab('funnel')}
                className={`px-4 py-1.5 rounded-lg transition-all font-medium flex items-center gap-1.5 cursor-pointer ${
                  activeTab === 'funnel'
                    ? 'bg-white dark:bg-[#30363d] shadow-xs text-[#2C2924] dark:text-[#f0f6fc]'
                    : 'text-[#8C8478] dark:text-[#8b949e] hover:text-[#2C2924] dark:hover:text-[#f0f6fc]'
                }`}
              >
                <BarChart3 className="h-3.5 w-3.5" />
                <span>Overview &amp; Funnel</span>
              </button>
              <button
                onClick={() => setActiveTab('calibration')}
                className={`px-4 py-1.5 rounded-lg transition-all font-medium flex items-center gap-1.5 cursor-pointer ${
                  activeTab === 'calibration'
                    ? 'bg-white dark:bg-[#30363d] shadow-xs text-[#2C2924] dark:text-[#f0f6fc]'
                    : 'text-[#8C8478] dark:text-[#8b949e] hover:text-[#2C2924] dark:hover:text-[#f0f6fc]'
                }`}
              >
                <Target className="h-3.5 w-3.5" />
                <span>Scoring &amp; Calibration</span>
              </button>
              <button
                onClick={() => setActiveTab('market')}
                className={`px-4 py-1.5 rounded-lg transition-all font-medium flex items-center gap-1.5 cursor-pointer ${
                  activeTab === 'market'
                    ? 'bg-white dark:bg-[#30363d] shadow-xs text-[#2C2924] dark:text-[#f0f6fc]'
                    : 'text-[#8C8478] dark:text-[#8b949e] hover:text-[#2C2924] dark:hover:text-[#f0f6fc]'
                }`}
              >
                <Globe className="h-3.5 w-3.5" />
                <span>Market &amp; Sources</span>
              </button>
            </div>
          </div>
        </div>

        {/* ============================================================
            2. SCROLLABLE BODY CONTENT
            ============================================================ */}
        <div className="p-6 overflow-y-auto flex-1 space-y-6 custom-scrollbar bg-[#FAF8F4]/30 dark:bg-[#0d1117]/40">
          {loading ? (
            <div className="py-20 text-center text-[#8C8478] dark:text-[#8b949e] text-[13px] flex flex-col items-center gap-2">
              <Sparkles className="h-6 w-6 text-[#5B7F63] animate-pulse" />
              <span>Loading saved pipeline metrics…</span>
            </div>
          ) : error ? (
            <div role="alert" className="py-20 text-center text-[#A85F4F] dark:text-[#ff7b72] text-[13px] space-y-1">
              <AlertTriangle className="h-6 w-6 mx-auto text-[#A85F4F]" />
              <p>{error}</p>
            </div>
          ) : !metrics ? (
            <div className="py-20 text-center text-[#8C8478] dark:text-[#8b949e] text-[13px]">
              No sales metrics available yet.
            </div>
          ) : (
            <>
              {/* TAB 1: OVERVIEW & FUNNEL */}
              {activeTab === 'funnel' && (
                <div className="space-y-5">
                  {/* Hero Metric KPI Tiles */}
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-3.5">
                    {/* 1. Leads Found */}
                    <div className="bg-white dark:bg-[#161b22] p-4 rounded-2xl border border-[#E6E0D4] dark:border-[#30363d] shadow-xs space-y-1">
                      <span className="text-[11px] text-[#8C8478] dark:text-[#8b949e] block font-semibold uppercase tracking-wider">
                        Leads Found
                      </span>
                      <div className="text-[26px] font-bold text-[#2C2924] dark:text-[#f0f6fc]">
                        {metrics.totalLeads}
                      </div>
                      <div className="text-[11.5px] text-[#5B7F63] dark:text-[#7ee787] font-medium flex items-center gap-1">
                        <CheckCircle2 className="h-3.5 w-3.5" />
                        <span>{metrics.qualifiedLeads} qualified ({metrics.totalLeads > 0 ? Math.round((metrics.qualifiedLeads / metrics.totalLeads) * 100) : 0}%)</span>
                      </div>
                      <p className="text-[10.5px] text-[#8C8478] dark:text-[#8b949e] leading-snug">
                        {metrics.qualifiedDefinition || 'Score ≥ 60 and not rejected, failed, or awaiting verification.'}
                      </p>
                    </div>

                    {/* 2. P1 Leads */}
                    <div className="bg-white dark:bg-[#161b22] p-4 rounded-2xl border border-[#E6E0D4] dark:border-[#30363d] shadow-xs space-y-1">
                      <span className="text-[11px] text-[#8C8478] dark:text-[#8b949e] block font-semibold uppercase tracking-wider">
                        Top Priority (P1)
                      </span>
                      <div className="text-[26px] font-bold text-[#4B6B53] dark:text-[#7ee787]">
                        {metrics.p1Leads}
                      </div>
                      <div className="text-[11.5px] text-[#8C8478] dark:text-[#8b949e]">
                        Highest opportunity score
                      </div>
                    </div>

                    {/* 3. Outreach & Reply */}
                    <div className="bg-white dark:bg-[#161b22] p-4 rounded-2xl border border-[#E6E0D4] dark:border-[#30363d] shadow-xs space-y-1">
                      <span className="text-[11px] text-[#8C8478] dark:text-[#8b949e] block font-semibold uppercase tracking-wider">
                        Contacted
                      </span>
                      <div className="text-[26px] font-bold text-[#5C7690] dark:text-[#79c0ff]">
                        {metrics.contacted}
                      </div>
                      <div className="text-[11.5px] text-[#5C7690] dark:text-[#79c0ff] font-medium">
                        {metrics.replyRate !== null ? `${metrics.replyRate}% Reply Rate (${metrics.replies})` : 'Awaiting replies'}
                      </div>
                    </div>

                    {/* 4. Won & Pipeline */}
                    <div className="bg-white dark:bg-[#161b22] p-4 rounded-2xl border border-[#E6E0D4] dark:border-[#30363d] shadow-xs space-y-1">
                      <span className="text-[11px] text-[#8C8478] dark:text-[#8b949e] block font-semibold uppercase tracking-wider">
                        Deals Won
                      </span>
                      <div className="text-[26px] font-bold text-[#7A6683] dark:text-[#d2a8ff]">
                        {metrics.won}
                      </div>
                      <div className="text-[11.5px] text-[#7A6683] dark:text-[#d2a8ff] font-medium">
                        {metrics.winRate !== null ? `${metrics.winRate}% Win Rate · ${metrics.lost} Lost` : `${metrics.lost} Lost`}
                      </div>
                    </div>
                  </div>

                  {/* Visual Stage Funnel */}
                  <div className="bg-white dark:bg-[#161b22] border border-[#E6E0D4] dark:border-[#30363d] rounded-2xl p-5 shadow-xs space-y-4">
                    <div className="flex items-center justify-between">
                      <span className="text-[12px] font-semibold uppercase tracking-wider text-[#8C8478] dark:text-[#8b949e] block">
                        Pipeline Conversion Funnel
                      </span>
                      <span className="text-[11px] text-[#5B7F63] dark:text-[#7ee787] font-medium">
                        {metrics.totalLeads} Total Prospects Analyzed
                      </span>
                    </div>

                    {/* Stage Steps Grid */}
                    <div className="grid grid-cols-2 sm:grid-cols-5 lg:grid-cols-9 gap-2 text-center text-[12px]">
                      {[
                        ['1. Found', metrics.funnel.stages.discovered, 'text-[#2C2924] dark:text-[#f0f6fc]'],
                        ['2. Qualified', metrics.qualifiedLeads, 'text-[#4B6B53] dark:text-[#7ee787]'],
                        ['3. Approved', metrics.funnel.stages.approved, 'text-[#5C7690] dark:text-[#79c0ff]'],
                        ['4. Contacted', metrics.contacted, 'text-[#5C7690] dark:text-[#79c0ff]'],
                        ['5. Replied', metrics.replies, 'text-[#3B7A8C] dark:text-[#79c0ff]'],
                        ['6. Interested', metrics.interested, 'text-[#A8763F] dark:text-[#f0883e]'],
                        ['7. Meetings', metrics.meetings, 'text-[#A8763F] dark:text-[#f0883e]'],
                        ['8. Proposals', metrics.proposals, 'text-[#7A6683] dark:text-[#d2a8ff]'],
                        ['9. Won', metrics.won, 'text-[#4B6B53] dark:text-[#7ee787]'],
                      ].map(([label, value, color]) => (
                        <div key={String(label)} className="bg-[#FAF8F4] dark:bg-[#21262d] p-3 rounded-xl border border-[#F0EBE0] dark:border-[#30363d] space-y-0.5">
                          <span className="text-[#8C8478] dark:text-[#8b949e] block text-[11px]">{label}</span>
                          <span className={`text-[18px] font-bold ${color}`}>{value}</span>
                        </div>
                      ))}
                    </div>

                    {/* Step-by-Step Conversion Rates */}
                    <div className="p-3 bg-[#FAF8F4] dark:bg-[#21262d] rounded-xl border border-[#EAE4D9] dark:border-[#30363d] space-y-1 text-[11.5px]">
                      <span className="font-semibold text-[#2C2924] dark:text-[#f0f6fc] block text-[11px] uppercase tracking-wider mb-1.5">
                        Step-by-Step Transition Velocity
                      </span>
                      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[#58524A] dark:text-[#c9d1d9]">
                        {[
                          ['Discovery → Qualified', metrics.funnel.conversions.discoveryToQualified],
                          ['Qualified → Approved', metrics.funnel.conversions.qualifiedToApproved],
                          ['Approved → Contacted', metrics.funnel.conversions.approvedToContacted],
                          ['Contacted → Reply', metrics.funnel.conversions.contactedToReply],
                          ['Reply → Meeting', metrics.funnel.conversions.replyToMeeting],
                          ['Meeting → Proposal', metrics.funnel.conversions.meetingToProposal],
                          ['Proposal → Won', metrics.funnel.conversions.proposalToWon],
                        ].map(([label, value]) => (
                          <span key={String(label)} className="flex items-center gap-1">
                            <span className="text-[#8C8478] dark:text-[#8b949e]">{label}:</span>
                            <strong className="text-[#2C2924] dark:text-[#f0f6fc]">{value == null ? '—' : `${value}%`}</strong>
                          </span>
                        ))}
                      </div>
                    </div>
                  </div>

                  {/* Revenue Economics & Closed Outcomes */}
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                    {/* Revenue Card */}
                    <div className="bg-white dark:bg-[#161b22] border border-[#E6E0D4] dark:border-[#30363d] rounded-2xl p-5 shadow-xs space-y-3">
                      <div className="flex items-center gap-2 text-[#2C2924] dark:text-[#f0f6fc] font-semibold text-[13px]">
                        <DollarSign className="h-4 w-4 text-[#5B7F63] dark:text-[#7ee787]" />
                        <span>Revenue &amp; Economic Value</span>
                      </div>
                      <div className="p-3 bg-[#FAF8F4] dark:bg-[#21262d] rounded-xl border border-[#EAE4D9] dark:border-[#30363d] space-y-1.5">
                        {Object.keys(metrics.revenue.realizedByCurrency).length === 0 ? (
                          <p className="text-[12px] text-[#8C8478] dark:text-[#8b949e]">
                            No operator-recorded realized revenue yet.
                          </p>
                        ) : (
                          Object.entries(metrics.revenue.revenuePer1000DiscoveredByCurrency).map(([currency, value]) => (
                            <p key={currency} className="text-[12.5px] text-[#2C2924] dark:text-[#f0f6fc]">
                              Realized revenue ({currency}): {metrics.revenue.realizedByCurrency[currency].toLocaleString()} · per 1,000 discovered:{' '}
                              <strong className="text-[#5B7F63] dark:text-[#7ee787]">{value == null ? '—' : value.toLocaleString()}</strong>
                            </p>
                          ))
                        )}
                        <p className="text-[11px] text-[#8C8478] dark:text-[#8b949e]">Won customers: {metrics.revenue.wonCustomers} · Revenue recorded for: {metrics.revenue.wonCustomersWithRevenue}</p>
                        <p className="text-[11px] text-[#8C8478] dark:text-[#8b949e]">{metrics.revenue.note}</p>
                      </div>
                    </div>

                    {/* Lost Reasons Card */}
                    <div className="bg-white dark:bg-[#161b22] border border-[#E6E0D4] dark:border-[#30363d] rounded-2xl p-5 shadow-xs space-y-3">
                      <div className="flex items-center justify-between">
                        <span className="text-[12.5px] font-semibold text-[#A85F4F] dark:text-[#ff7b72] uppercase tracking-wider block">
                          Lost deal reasons
                        </span>
                        <span className="text-[11px] text-[#8C8478] dark:text-[#8b949e]">{metrics.lost} lost</span>
                      </div>

                      {Object.keys(metrics.lostReasons).length === 0 ? (
                        <p className="text-[12px] text-[#8C8478] dark:text-[#8b949e] italic">No lost reasons recorded yet.</p>
                      ) : (
                        <div className="grid grid-cols-2 gap-2 text-[11.5px]">
                          {Object.entries(metrics.lostReasons).map(([reason, count]) => (
                            <div key={reason} className="p-2.5 bg-[#FAF8F4] dark:bg-[#21262d] rounded-xl border border-[#EAE4D9] dark:border-[#30363d]">
                              <span className="text-[#8C8478] dark:text-[#8b949e] block capitalize">{reason.replace(/_/g, ' ')}</span>
                              <span className="font-bold text-[#A85F4F] dark:text-[#ff7b72]">{count} leads</span>
                            </div>
                          ))}
                        </div>
                      )}
                      <div className="pt-2 border-t border-[#F0EBE0] dark:border-[#30363d] text-[11px] text-[#8C8478] dark:text-[#8b949e]">
                        Rejected: {metrics.rejected} · Failed: {metrics.failed} · Needs verification: {metrics.verificationRequired}
                      </div>
                    </div>
                  </div>
                </div>
              )}

              {/* TAB 2: SCORING & CALIBRATION */}
              {activeTab === 'calibration' && (
                <div className="space-y-5">
                  {/* Benchmarks & Velocity */}
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-3.5">
                    <div className="bg-white dark:bg-[#161b22] p-4 rounded-2xl border border-[#E6E0D4] dark:border-[#30363d] shadow-xs space-y-1">
                      <span className="text-[11px] text-[#8C8478] dark:text-[#8b949e] uppercase font-semibold block">
                        Average Opportunity Score
                      </span>
                      <div className="text-[26px] font-bold text-[#2C2924] dark:text-[#f0f6fc]">
                        {metrics.scoredLeads > 0 ? metrics.avgScore : '—'} <span className="text-[14px] text-[#8C8478]">/ 100</span>
                      </div>
                      <span className="text-[11px] text-[#5B7F63] dark:text-[#7ee787]">{metrics.scoredLeads} scored prospects</span>
                    </div>

                    <div className="bg-white dark:bg-[#161b22] p-4 rounded-2xl border border-[#E6E0D4] dark:border-[#30363d] shadow-xs space-y-1">
                      <span className="text-[11px] text-[#8C8478] dark:text-[#8b949e] uppercase font-semibold block">
                        Average Evidence Confidence
                      </span>
                      <div className="text-[26px] font-bold text-[#5B7F63] dark:text-[#7ee787]">
                        {metrics.avgConfidence}%
                      </div>
                      <span className="text-[11px] text-[#8C8478] dark:text-[#8b949e]">Model/evidence strength, not ground truth</span>
                    </div>

                    <div className="bg-white dark:bg-[#161b22] p-4 rounded-2xl border border-[#E6E0D4] dark:border-[#30363d] shadow-xs space-y-1">
                      <span className="text-[11px] text-[#8C8478] dark:text-[#8b949e] uppercase font-semibold block">
                        Operator Review Velocity
                      </span>
                      <div className="text-[26px] font-bold text-[#5C7690] dark:text-[#79c0ff]">
                        {formatMinutes(metrics.operationalMetrics?.humanReviewTimeMs?.median)}
                      </div>
                      <span className="text-[11px] text-[#8C8478] dark:text-[#8b949e]">
                        Median review time · P95: {formatMinutes(metrics.operationalMetrics?.humanReviewTimeMs?.p95)}
                      </span>
                    </div>
                  </div>
                  <div className="bg-white dark:bg-[#161b22] border border-[#E6E0D4] dark:border-[#30363d] rounded-2xl p-5 shadow-xs">
                    <div className="flex items-center justify-between gap-3 mb-3">
                      <span className="font-semibold text-[13px] text-[#2C2924] dark:text-[#f0f6fc]">System checks</span>
                      <span className="text-[11px] text-[#8C8478] dark:text-[#8b949e]">Recorded telemetry only</span>
                    </div>
                    <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-[11.5px]">
                      <div><span className="text-[#8C8478] dark:text-[#8b949e] block">Arbiter reviews</span><strong>{metrics.arbiterMetrics?.evaluated ?? 0}</strong></div>
                      <div><span className="text-[#8C8478] dark:text-[#8b949e] block">Score changes</span><strong>{metrics.arbiterMetrics?.scoreCorrections ?? 0}</strong></div>
                      <div><span className="text-[#8C8478] dark:text-[#8b949e] block">Agent success</span><strong>{metrics.operationalMetrics?.agentSuccessRate == null ? '—' : `${Math.round(metrics.operationalMetrics.agentSuccessRate * 100)}%`}</strong></div>
                      <div><span className="text-[#8C8478] dark:text-[#8b949e] block">Recorded LLM cost</span><strong>{metrics.operationalMetrics?.llmCostUsd == null ? '—' : `$${metrics.operationalMetrics.llmCostUsd.toFixed(4)}`}</strong></div>
                    </div>
                  </div>
                  <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
                    <div className="bg-white dark:bg-[#161b22] border border-[#E6E0D4] dark:border-[#30363d] rounded-2xl p-5 shadow-xs">
                      <div className="flex items-center justify-between mb-3"><span className="font-semibold text-[13px]">Agent performance</span><span className="text-[11px] text-[#8C8478]">Latency and recorded cost</span></div>
                      {agentMetrics.length === 0 ? <p className="text-[12px] text-[#8C8478]">No agent telemetry recorded yet.</p> : <div className="space-y-2">{agentMetrics.map((agent) => <div key={agent.agent} className="grid grid-cols-[1fr_auto_auto_auto] gap-2 text-[11px] border-b border-[#F0EBE0] dark:border-[#30363d] pb-2"><span className="capitalize">{agent.agent.replace(/_/g, ' ')}</span><span>{agent.averageLatencyMs == null ? '—' : `${Math.round(agent.averageLatencyMs)}ms avg`}</span><span>{agent.successRate == null ? '—' : `${Math.round(agent.successRate * 100)}% ok`}</span><span>{agent.averageCostUsd == null ? '—' : `$${agent.averageCostUsd.toFixed(4)}`}</span></div>)}</div>}
                    </div>
                    <div className="bg-white dark:bg-[#161b22] border border-[#E6E0D4] dark:border-[#30363d] rounded-2xl p-5 shadow-xs space-y-3"><span className="font-semibold text-[13px]">Acquisition cost</span><div className="grid grid-cols-2 gap-2 text-[11.5px]"><div><span className="text-[#8C8478] block">Per qualified lead</span><strong>{metrics.unitEconomics?.costPerQualifiedLead == null ? '—' : `$${metrics.unitEconomics.costPerQualifiedLead}`}</strong></div><div><span className="text-[#8C8478] block">Per meeting</span><strong>{metrics.unitEconomics?.costPerMeeting == null ? '—' : `$${metrics.unitEconomics.costPerMeeting}`}</strong></div><div><span className="text-[#8C8478] block">Per customer</span><strong>{metrics.unitEconomics?.costPerCustomer == null ? '—' : `$${metrics.unitEconomics.costPerCustomer}`}</strong></div><div><span className="text-[#8C8478] block">Recorded total</span><strong>{metrics.unitEconomics ? `$${metrics.unitEconomics.knownCostUsd}` : '—'}</strong></div></div><p className="text-[11px] text-[#8C8478]">{metrics.unitEconomics?.note || 'Cost coverage unavailable.'}</p></div>
                  </div>
                  <div className="bg-white dark:bg-[#161b22] border border-[#E6E0D4] dark:border-[#30363d] rounded-2xl p-5 shadow-xs"><div className="flex justify-between"><span className="font-semibold text-[13px]">Reviewer feedback</span><span className="text-[11px] text-[#8C8478]">{rejectionFeedback?.total ?? 0} rejected</span></div><p className="text-[11.5px] text-[#8C8478] mt-1">Reasons are shown for evaluation; they are not automatically injected into scoring.</p>{rejectionFeedback?.reasons?.length ? <div className="flex flex-wrap gap-2 mt-3">{rejectionFeedback.reasons.slice(0, 8).map((item) => <span key={item.reason} className="rounded-full bg-[#F5E9E5] dark:bg-[rgba(248,81,73,0.15)] px-2.5 py-1 text-[11px] text-[#A85F4F] dark:text-[#ff7b72]">{item.reason} · {item.count}</span>)}</div> : <p className="text-[11px] text-[#8C8478] mt-3">No written rejection reasons yet.</p>}</div>

                  {/* Priority Cohorts Calibration Table */}
                  <div className="bg-white dark:bg-[#161b22] border border-[#E6E0D4] dark:border-[#30363d] rounded-2xl p-5 shadow-xs space-y-3.5">
                    <div>
                      <span className="font-semibold text-[13px] text-[#2C2924] dark:text-[#f0f6fc] block">
                        Priority outcome history
                      </span>
                      <p className="text-[11.5px] text-[#8C8478] dark:text-[#8b949e] mt-0.5">
                        Descriptive outcome history by priority. It is not predictive calibration until enough real outcomes are recorded.
                      </p>
                    </div>

                    <div className="overflow-x-auto">
                      <table className="w-full text-left text-[12px]">
                        <thead>
                          <tr className="border-b border-[#F0EBE0] dark:border-[#30363d] text-[#8C8478] dark:text-[#8b949e] text-[11px] uppercase">
                            <th className="pb-2 px-2">Priority Tier</th>
                            <th className="pb-2 px-2">Prospects</th>
                            <th className="pb-2 px-2">Contacted</th>
                            <th className="pb-2 px-2">Replies</th>
                            <th className="pb-2 px-2">Meetings</th>
                            <th className="pb-2 px-2">Won Deals</th>
                            <th className="pb-2 px-2 text-right">Reply Rate %</th>
                            <th className="pb-2 px-2 text-right">Win Rate %</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-[#F0EBE0] dark:divide-[#30363d]">
                          {(Object.entries(metrics.priorityCohorts) as [string, CohortStats][])
                            .filter(([, cohort]) => cohort.total > 0)
                            .map(([priority, cohort]) => (
                              <tr key={priority} className="hover:bg-[#FAF8F4] dark:hover:bg-[#21262d] transition-colors">
                                <td className="py-2.5 px-2 font-bold text-[#2C2924] dark:text-[#f0f6fc]">{priority}</td>
                                <td className="py-2.5 px-2">{cohort.total}</td>
                                <td className="py-2.5 px-2">{cohort.contacted}</td>
                                <td className="py-2.5 px-2 text-[#5C7690] dark:text-[#79c0ff]">{cohort.replies}</td>
                                <td className="py-2.5 px-2">{cohort.meetings}</td>
                                <td className="py-2.5 px-2 font-bold text-[#4B6B53] dark:text-[#7ee787]">{cohort.won}</td>
                                <td className="py-2.5 px-2 text-right font-medium">{cohort.replyRate === null ? '—' : `${cohort.replyRate}%`}</td>
                                <td className="py-2.5 px-2 text-right font-bold text-[#5B7F63] dark:text-[#7ee787]">{cohort.winRate === null ? '—' : `${cohort.winRate}%`}</td>
                              </tr>
                            ))}
                        </tbody>
                      </table>
                    </div>
                  </div>
                </div>
              )}

              {/* TAB 3: MARKET & SOURCES */}
              {activeTab === 'market' && (
                <div className="space-y-5">
                  {/* Top Industries & Geographic Footprint */}
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                    {/* Top Industries */}
                    <div className="bg-white dark:bg-[#161b22] border border-[#E6E0D4] dark:border-[#30363d] rounded-2xl p-5 shadow-xs space-y-3">
                      <div className="flex items-center gap-2 text-[#2C2924] dark:text-[#f0f6fc] font-semibold text-[13px]">
                        <Building className="h-4 w-4 text-[#5B7F63] dark:text-[#7ee787]" />
                        <span>Top Industries by Volume</span>
                      </div>
                      <div className="space-y-2">
                        {metrics.topIndustries.length === 0 ? (
                          <div className="text-[12px] text-[#8C8478] dark:text-[#8b949e] italic">No industry data recorded yet</div>
                        ) : (
                          metrics.topIndustries.map((ind, i) => (
                            <div key={i} className="flex items-center justify-between text-[12px] p-2.5 bg-[#FAF8F4] dark:bg-[#21262d] rounded-xl border border-[#F0EBE0] dark:border-[#30363d]">
                              <span className="font-semibold text-[#2C2924] dark:text-[#f0f6fc]">{ind.name}</span>
                              <span className="text-[#8C8478] dark:text-[#8b949e]">
                                {ind.total} leads ({ind.qualified} qual, {ind.p1} P1)
                              </span>
                            </div>
                          ))
                        )}
                      </div>
                    </div>

                    {/* Top Cities */}
                    <div className="bg-white dark:bg-[#161b22] border border-[#E6E0D4] dark:border-[#30363d] rounded-2xl p-5 shadow-xs space-y-3">
                      <div className="flex items-center gap-2 text-[#2C2924] dark:text-[#f0f6fc] font-semibold text-[13px]">
                        <MapPin className="h-4 w-4 text-[#5C7690] dark:text-[#79c0ff]" />
                        <span>Geographic Footprint</span>
                      </div>
                      <div className="space-y-2">
                        {metrics.topCities.length === 0 ? (
                          <div className="text-[12px] text-[#8C8478] dark:text-[#8b949e] italic">No city location data recorded yet</div>
                        ) : (
                          metrics.topCities.slice(0, 5).map((c, i) => (
                            <div key={i} className="flex items-center justify-between text-[12px] p-2.5 bg-[#FAF8F4] dark:bg-[#21262d] rounded-xl border border-[#F0EBE0] dark:border-[#30363d]">
                              <span className="font-semibold text-[#2C2924] dark:text-[#f0f6fc]">{c.name}</span>
                              <span className="text-[#8C8478] dark:text-[#8b949e] font-medium">{c.count} leads</span>
                            </div>
                          ))
                        )}
                      </div>
                    </div>
                  </div>

                  {/* Discovery Source Breakdown */}
                  <div className="bg-white dark:bg-[#161b22] border border-[#E6E0D4] dark:border-[#30363d] rounded-2xl p-5 shadow-xs space-y-3">
                    <div className="flex items-center gap-2 text-[#2C2924] dark:text-[#f0f6fc] font-semibold text-[13px]">
                      <Sparkles className="h-4 w-4 text-[#5C7690] dark:text-[#79c0ff]" />
                        <span>Discovery source coverage</span>
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5">
                      {(Object.entries(metrics.sourceBreakdown) as [string, { total: number; verifiedGeography: number; categoryMatched: number; multiSource: number }][]).map(([source, data]) => (
                        <div key={source} className="p-3 bg-[#FAF8F4] dark:bg-[#21262d] rounded-xl border border-[#F0EBE0] dark:border-[#30363d] text-[11.5px] space-y-1">
                          <span className="font-semibold text-[#2C2924] dark:text-[#f0f6fc] block capitalize">{source.replace(/_/g, ' ')}</span>
                          <span className="text-[#8C8478] dark:text-[#8b949e] block">{data.total} discovered · {data.verifiedGeography} geo verified</span>
                          <span className="text-[#5B7F63] dark:text-[#7ee787] font-medium block">{data.multiSource} records with source overlap</span>
                        </div>
                      ))}
                    </div>
                  </div>

                  {/* Deduplication & Entity Resolution Health */}
                  <div className="bg-white dark:bg-[#161b22] border border-[#E6E0D4] dark:border-[#30363d] rounded-2xl p-5 shadow-xs space-y-3">
                    <div className="flex items-center gap-2 text-[#2C2924] dark:text-[#f0f6fc] font-semibold text-[13px]">
                      <ShieldCheck className="h-4 w-4 text-[#5B7F63] dark:text-[#7ee787]" />
                      <span>Identity &amp; Deduplication Health</span>
                    </div>
                    <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-[11.5px]">
                      <div className="p-3 bg-[#FAF8F4] dark:bg-[#21262d] rounded-xl border border-[#F0EBE0] dark:border-[#30363d]">
                        <span className="text-[#8C8478] dark:text-[#8b949e] block">Raw Discovered</span>
                        <strong className="text-[16px] text-[#2C2924] dark:text-[#f0f6fc] block mt-0.5">{metrics.duplicateMetrics.discoveredCandidates}</strong>
                      </div>
                      <div className="p-3 bg-[#FAF8F4] dark:bg-[#21262d] rounded-xl border border-[#F0EBE0] dark:border-[#30363d]">
                        <span className="text-[#8C8478] dark:text-[#8b949e] block">Duplicates Filtered</span>
                        <strong className="text-[16px] text-[#5B7F63] dark:text-[#7ee787] block mt-0.5">{metrics.duplicateMetrics.duplicatesSkipped}</strong>
                      </div>
                      <div className="p-3 bg-[#FAF8F4] dark:bg-[#21262d] rounded-xl border border-[#F0EBE0] dark:border-[#30363d]">
                        <span className="text-[#8C8478] dark:text-[#8b949e] block">Deduplication Rate</span>
                        <strong className="text-[16px] text-[#2C2924] dark:text-[#f0f6fc] block mt-0.5">{metrics.duplicateMetrics.duplicateRate === null ? '—' : `${metrics.duplicateMetrics.duplicateRate}%`}</strong>
                      </div>
                      <div className="p-3 bg-[#FAF8F4] dark:bg-[#21262d] rounded-xl border border-[#F0EBE0] dark:border-[#30363d]">
                        <span className="text-[#8C8478] dark:text-[#8b949e] block">Ambiguous Cases</span>
                        <strong className="text-[16px] text-[#A8763F] dark:text-[#f0883e] block mt-0.5">{metrics.duplicateMetrics.uncertainDuplicates}</strong>
                      </div>
                    </div>
                    <p className="text-[11px] text-[#8C8478] dark:text-[#8b949e]">{metrics.duplicateMetrics.note}</p>
                  </div>
                </div>
              )}
            </>
          )}
        </div>

        {/* ============================================================
            3. FOOTER
            ============================================================ */}
        <div className="px-6 py-3.5 border-t border-[#EAE4D9] dark:border-[#30363d] bg-white dark:bg-[#161b22] flex items-center justify-between shrink-0 text-[12px] text-[#8C8478] dark:text-[#8b949e]">
          <span>{metrics?.scope || 'Saved pipeline data'}{metrics?.generatedAt ? ` · Updated ${new Date(metrics.generatedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}` : ''}</span>
          <button
            onClick={onClose}
            className="px-4 py-1.5 rounded-full bg-[#5B7F63] hover:bg-[#4B6B53] text-white font-medium transition-colors cursor-pointer"
          >
            Close Dashboard
          </button>
        </div>
      </div>
    </div>
  );
};
