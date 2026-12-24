import React, { useEffect, useMemo, useState } from 'react';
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
  Radio,
} from 'lucide-react';
import { emailRoute } from '../../lib/leadEngine/contactRoutes';
import { LeadRecord } from '../types';
import { contactGrade, dispositionLabel, humanize, priorityLabel, statusLabel } from '../lib/labels';
import { useEscapeKey } from '../lib/useEscapeKey';
import {
  apiClient,
  salesMetricsSchema,
  agentMetricsSchema,
  rejectionFeedbackSchema,
} from '../lib/apiClient';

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
    qualifiedLeadsPerRun?: number | null;
    agentSuccessRate?: number | null;
    llmCostUsd?: number;
    channelOutcomes?: Array<{ channel: string; attempts: number; simulatedAttempts: number; measuredAttempts: number; replies: number; meetings: number; won: number; replyRate: number | null; meetingRate: number | null; winRate: number | null; note?: string }>;
    channelSelections?: Array<{ channel: string; selected: number; positiveOutcomes: number }>;
  };
  verification?: {
    totalPhoneVerified: number;
    totalEmailVerified: number;
    totalWhatsAppVerified: number;
  };
  evidenceCoverage?: { outreachDrafts?: { total: number; linked: number; coverageRate: number | null }; scoringDimensions?: { total: number; linked: number; coverageRate: number | null } };
  dataCoverage?: { reviewText?: { coverageRate: number | null }; verifiedEmail?: { coverageRate: number | null }; ownerResponseSignal?: { amongReviewSamples: number | null } };
  humanGateMetrics?: { verificationRequired: number; rate: number | null; reasons: Record<string, { count: number; rate: number | null }> };
  providerReliability?: Record<string, { attempts: number; successRate: number | null; failureRate: number | null; timeoutRate: number | null }>;
  securityPosture?: { controls: Array<{ control: string; status: string }> };
  verticalCalibration?: Array<Record<string, any>> | Record<string, any>;
}

interface AgentMetric { agent: string; executions: number; successRate: number | null; averageLatencyMs: number | null; p95LatencyMs: number | null; averageCostUsd: number | null; costCoverage: number; }

interface CohortStats {
  count: number;
  total?: number;
  contacted: number;
  replies: number;
  meetings: number;
  proposals?: number;
  won: number;
  replyRate: number | null;
  meetingRate: number | null;
  proposalRate?: number | null;
  winRate: number | null;
}

const formatMinutes = (milliseconds?: number | null) =>
  milliseconds == null ? '—' : milliseconds < 60000 ? 'Under 1 min' : `${Math.round(milliseconds / 60000)} min`;

const leadCount = (count: number) => `${count} ${count === 1 ? 'lead' : 'leads'}`;

/** One cell of the table. A spreadsheet runs text that starts with these signs as a formula, and names come from the web. */
const csvCell = (value: unknown) => {
  const text = String(value ?? '').replace(/\s+/g, ' ');
  const safe = /^[=+\-@]/.test(text) && !/^[+-]?[\d\s().-]+$/.test(text) ? `'${text}` : text;
  return `"${safe.replace(/"/g, '""')}"`;
};

const CONTACTED = ['sent', 'contacted', 'replied', 'interested', 'not_interested', 'meeting_booked', 'proposal_sent', 'won', 'lost'];
const ANSWERED = ['replied', 'interested', 'not_interested', 'meeting_booked', 'proposal_sent', 'won'];

/** How the leads did for each reason to write. This is the question that the first emails have to answer. */
function resultsByReason(leads: LeadRecord[]) {
  const rows = new Map<string, { reason: string; leads: number; contacted: number; answered: number }>();
  for (const lead of leads) {
    const reason = lead.decisionSummary?.door;
    if (!reason || lead.disposition === 'reject') continue;
    const row = rows.get(reason) || { reason, leads: 0, contacted: 0, answered: 0 };
    row.leads++;
    if (CONTACTED.includes(lead.status)) row.contacted++;
    if (ANSWERED.includes(lead.status)) row.answered++;
    rows.set(reason, row);
  }
  return [...rows.values()].sort((a, b) => b.contacted - a.contacted || b.leads - a.leads);
}

export const SalesDashboardModal: React.FC<SalesDashboardModalProps> = ({ isOpen, onClose, leads }) => {
  const [metrics, setMetrics] = useState<MetricsData | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [activeTab, setActiveTab] = useState<'funnel' | 'calibration' | 'market' | 'emissions'>('funnel');
  const [windowHours, setWindowHours] = useState(24);
  const [agentMetrics, setAgentMetrics] = useState<AgentMetric[]>([]);
  const [rejectionFeedback, setRejectionFeedback] = useState<{ total: number; withReason: number; reasons: { reason: string; count: number }[] } | null>(null);
  const [signalEmissionsData, setSignalEmissionsData] = useState<{
    generatedAt?: string;
    windowDays?: number;
    totalLeadsHarvested?: number;
    leadsWithSignals?: number;
    totalSignalsEmitted?: number;
    emissions?: Array<{
      type: string;
      kind: string;
      count: number;
      percentageOfLeads: number;
      avgWeight: number;
      sources: Record<string, number>;
    }>;
  } | null>(null);
  const [discoveryCells, setDiscoveryCells] = useState<Array<any>>([]);
  const [emissionKindFilter, setEmissionKindFilter] = useState<string>('all');

  const fetchMetricsData = async () => {
    setLoading(true);
    setError(null);
    try {
      const [data, telemetry, feedback, emissions, cells] = await Promise.all([
        apiClient.get<any>(
          `/api/sales/metrics?windowHours=${windowHours}`,
          undefined,
          salesMetricsSchema
        ),
        apiClient
          .get<any>('/api/agent-metrics', undefined, agentMetricsSchema)
          .catch(() => null),
        apiClient
          .get<any>('/api/evaluation/rejection-feedback', undefined, rejectionFeedbackSchema)
          .catch(() => null),
        apiClient
          .get<any>('/api/signal-emissions?days=30')
          .catch(() => null),
        apiClient.get<any[]>('/api/discovery/cells').catch(() => []),
      ]);
      setMetrics(data);
      setAgentMetrics(telemetry?.agents || []);
      setRejectionFeedback(feedback?.feedback || null);
      setSignalEmissionsData(emissions || null);
      setDiscoveryCells(Array.isArray(cells) ? cells : []);
    } catch (err: any) {
      console.error('Error fetching sales metrics:', err);
      setError(err?.message || 'Sales metrics could not be loaded.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (isOpen) {
      void fetchMetricsData();
    }
  }, [isOpen, windowHours]);

  const exportAsJson = () => {
    const dataStr = JSON.stringify({ metrics, agentMetrics, rejectionFeedback, leads }, null, 2);
    const blob = new Blob([dataStr], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `prospera_analytics_${new Date().toISOString().slice(0, 10)}.json`;
    link.click();
    URL.revokeObjectURL(url);
  };

  const exportAsCsv = () => {
    const headers = ['Name', 'Category', 'City', 'Phone', 'Email', 'Contact', 'Website', 'Owner', 'Score', 'Priority', 'Decision', 'Reason to write', 'What a customer wrote or we saw', 'Status', 'Revenue', 'Lead ID'];
    const rows = leads.map((l) => [
      l.raw.name, l.raw.category, l.raw.city || l.raw.address, l.raw.phone, emailRoute(l.raw, l.enrichment),
      contactGrade(l.contactability || l.contactabilityGrade).label, l.raw.website, l.enrichment?.ownerName || l.raw.decisionMakerResearch?.name,
      l.finalScore ?? l.scoring?.score, priorityLabel(l.priority), dispositionLabel(l.disposition),
      l.decisionSummary?.door, l.decisionSummary?.doorQuote, statusLabel(l.status), l.salesOutcome?.revenueAmount, l.id,
    ]);
    const csvContent = [headers, ...rows].map((row) => row.map(csvCell).join(',')).join('\n');
    const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `prospera_leads_${new Date().toISOString().slice(0, 10)}.csv`;
    link.click();
    URL.revokeObjectURL(url);
  };

  useEscapeKey(isOpen, onClose);
  const reasons = useMemo(() => (isOpen ? resultsByReason(leads) : []), [isOpen, leads]);

  if (!isOpen) return null;

  return (
    <div
      role="presentation"
      className="fixed inset-0 z-50 overflow-y-auto bg-black/60 backdrop-blur-xs flex items-center justify-center p-3 sm:p-5"
      id="sales-dashboard-modal"
      onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}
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
                  Results and reports
                </h2>
                <p className="text-[12px] text-[#736B60] dark:text-[#8b949e] mt-0.5">
                  What happened with your leads, and how well the scoring works.
                </p>
              </div>
            </div>

            <div className="flex items-center gap-2 flex-wrap">
              <button
                type="button"
                onClick={exportAsCsv}
                className="px-2.5 py-1 text-[12px] rounded-lg border border-[#E6E0D4] dark:border-[#30363d] hover:bg-[#FAF8F4] dark:hover:bg-[#21262d] text-[#58524A] dark:text-[#c9d1d9] transition-colors"
              >
                Download leads (CSV)
              </button>
              <button
                type="button"
                onClick={exportAsJson}
                className="px-2.5 py-1 text-[12px] rounded-lg border border-[#E6E0D4] dark:border-[#30363d] hover:bg-[#FAF8F4] dark:hover:bg-[#21262d] text-[#58524A] dark:text-[#c9d1d9] transition-colors"
              >
                Download all data (JSON)
              </button>
              <select
                value={windowHours}
                onChange={(e) => setWindowHours(Number(e.target.value))}
                className="rounded-full border border-[#E6E0D4] dark:border-[#30363d] bg-[#FAF8F4] dark:bg-[#21262d] px-3 py-1.5 text-[12px] text-[#58524A] dark:text-[#c9d1d9]"
                aria-label="Time period"
              >
                <option value={24}>Last 24 hours</option>
                <option value={168}>Last 7 days</option>
                <option value={720}>Last 30 days</option>
              </select>
              <button
                onClick={onClose}
                className="h-8 w-8 rounded-full border border-[#E6E0D4] dark:border-[#30363d] flex items-center justify-center text-[#736B60] dark:text-[#8b949e] hover:text-[#2C2924] dark:hover:text-[#f0f6fc] hover:bg-[#FAF8F4] dark:hover:bg-[#21262d] transition-colors cursor-pointer"
                title="Close"
                aria-label="Close reports"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
          </div>

          {/* Segmented Tab Navigation */}
          <div className="flex items-center border-t border-[#F0EBE0] dark:border-[#30363d] pt-2.5">
            <div className="flex bg-[#FAF8F4] dark:bg-[#21262d] border border-[#E6E0D4] dark:border-[#30363d] rounded-xl p-0.5 text-[12px]">
              <button
                onClick={() => setActiveTab('funnel')}
                className={`px-4 py-1.5 rounded-lg transition-all font-medium flex items-center gap-1.5 cursor-pointer ${
                  activeTab === 'funnel'
                    ? 'bg-white dark:bg-[#30363d] shadow-xs text-[#2C2924] dark:text-[#f0f6fc]'
                    : 'text-[#736B60] dark:text-[#8b949e] hover:text-[#2C2924] dark:hover:text-[#f0f6fc]'
                }`}
              >
                <BarChart3 className="h-3.5 w-3.5" />
                <span>Results</span>
              </button>
              <button
                onClick={() => setActiveTab('calibration')}
                className={`px-4 py-1.5 rounded-lg transition-all font-medium flex items-center gap-1.5 cursor-pointer ${
                  activeTab === 'calibration'
                    ? 'bg-white dark:bg-[#30363d] shadow-xs text-[#2C2924] dark:text-[#f0f6fc]'
                    : 'text-[#736B60] dark:text-[#8b949e] hover:text-[#2C2924] dark:hover:text-[#f0f6fc]'
                }`}
              >
                <Target className="h-3.5 w-3.5" />
                <span>Scoring</span>
              </button>
              <button
                onClick={() => setActiveTab('market')}
                className={`px-4 py-1.5 rounded-lg transition-all font-medium flex items-center gap-1.5 cursor-pointer ${
                  activeTab === 'market'
                    ? 'bg-white dark:bg-[#30363d] shadow-xs text-[#2C2924] dark:text-[#f0f6fc]'
                    : 'text-[#736B60] dark:text-[#8b949e] hover:text-[#2C2924] dark:hover:text-[#f0f6fc]'
                }`}
              >
                <Globe className="h-3.5 w-3.5" />
                <span>Places and sources</span>
              </button>
              <button
                onClick={() => setActiveTab('emissions')}
                className={`px-4 py-1.5 rounded-lg transition-all font-medium flex items-center gap-1.5 cursor-pointer ${
                  activeTab === 'emissions'
                    ? 'bg-white dark:bg-[#30363d] shadow-xs text-[#2C2924] dark:text-[#f0f6fc]'
                    : 'text-[#736B60] dark:text-[#8b949e] hover:text-[#2C2924] dark:hover:text-[#f0f6fc]'
                }`}
              >
                <Radio className="h-3.5 w-3.5" />
                <span>Signals</span>
              </button>
            </div>
          </div>
        </div>

        {/* ============================================================
            2. SCROLLABLE BODY CONTENT
            ============================================================ */}
        <div className="p-6 overflow-y-auto flex-1 space-y-6 custom-scrollbar bg-[#FAF8F4]/30 dark:bg-[#0d1117]/40">
          {loading && !metrics ? (
            <div className="py-20 text-center text-[#736B60] dark:text-[#8b949e] text-[13px] flex flex-col items-center gap-2">
              <Sparkles className="h-6 w-6 text-[#5B7F63] animate-pulse" />
              <span>Loading…</span>
            </div>
          ) : error ? (
            <div role="alert" className="py-20 text-center text-[#A85F4F] dark:text-[#ff7b72] text-[13px] space-y-3">
              <AlertTriangle className="h-6 w-6 mx-auto text-[#A85F4F]" />
              <p>{error}</p>
              <button
                type="button"
                onClick={() => void fetchMetricsData()}
                className="px-4 py-1.5 rounded-full bg-[#FAF8F4] dark:bg-[#21262d] border border-[#E7B8B0] text-[12px] font-medium text-[#A85F4F] hover:bg-[#FFF4F1] transition-colors"
              >
                Try again
              </button>
            </div>
          ) : !metrics ? (
            <div className="py-20 text-center text-[#736B60] dark:text-[#8b949e] text-[13px]">
              Nothing to report yet.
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
                      <span className="text-[12px] text-[#736B60] dark:text-[#8b949e] block font-semibold ">
                        Leads found
                      </span>
                      <div className="text-[26px] font-bold text-[#2C2924] dark:text-[#f0f6fc]">
                        {metrics.totalLeads}
                      </div>
                      <div className="text-[12px] text-[#5B7F63] dark:text-[#7ee787] font-medium flex items-center gap-1">
                        <CheckCircle2 className="h-3.5 w-3.5" />
                        <span>{metrics.qualifiedLeads} worth contacting ({metrics.totalLeads > 0 ? Math.round((metrics.qualifiedLeads / metrics.totalLeads) * 100) : 0}%)</span>
                      </div>
                      <p className="text-[11px] text-[#736B60] dark:text-[#8b949e] leading-snug">
                        A clear problem, and nothing that rules them out.
                      </p>
                    </div>

                    {/* 2. P1 Leads */}
                    <div className="bg-white dark:bg-[#161b22] p-4 rounded-2xl border border-[#E6E0D4] dark:border-[#30363d] shadow-xs space-y-1">
                      <span className="text-[12px] text-[#736B60] dark:text-[#8b949e] block font-semibold ">
                        Contact first
                      </span>
                      <div className="text-[26px] font-bold text-[#4B6B53] dark:text-[#7ee787]">
                        {metrics.p1Leads}
                      </div>
                      <div className="text-[12px] text-[#736B60] dark:text-[#8b949e]">
                        The best scores
                      </div>
                    </div>

                    {/* 3. Outreach & Reply */}
                    <div className="bg-white dark:bg-[#161b22] p-4 rounded-2xl border border-[#E6E0D4] dark:border-[#30363d] shadow-xs space-y-1">
                      <span className="text-[12px] text-[#736B60] dark:text-[#8b949e] block font-semibold ">
                        Contacted
                      </span>
                      <div className="text-[26px] font-bold text-[#5C7690] dark:text-[#79c0ff]">
                        {metrics.contacted}
                      </div>
                      <div className="text-[12px] text-[#5C7690] dark:text-[#79c0ff] font-medium">
                        {metrics.replyRate !== null ? `${metrics.replyRate}% replied (${metrics.replies})` : 'No replies yet'}
                      </div>
                    </div>

                    {/* 4. Won & Pipeline */}
                    <div className="bg-white dark:bg-[#161b22] p-4 rounded-2xl border border-[#E6E0D4] dark:border-[#30363d] shadow-xs space-y-1">
                      <span className="text-[12px] text-[#736B60] dark:text-[#8b949e] block font-semibold ">
                        Deals won
                      </span>
                      <div className="text-[26px] font-bold text-[#7A6683] dark:text-[#d2a8ff]">
                        {metrics.won}
                      </div>
                      <div className="text-[12px] text-[#7A6683] dark:text-[#d2a8ff] font-medium">
                        {metrics.winRate !== null ? `${metrics.winRate}% won · ${metrics.lost} lost` : `${metrics.lost} lost`}
                      </div>
                    </div>
                  </div>

                  {/* Visual Stage Funnel */}
                  <div className="bg-white dark:bg-[#161b22] border border-[#E6E0D4] dark:border-[#30363d] rounded-2xl p-5 shadow-xs space-y-4">
                    <div className="flex items-center justify-between">
                      <span className="text-[12px] font-semibold text-[#736B60] dark:text-[#8b949e] block">
                        From found to won
                      </span>
                      <span className="text-[12px] text-[#5B7F63] dark:text-[#7ee787] font-medium">
                        {leadCount(metrics.totalLeads)} in total
                      </span>
                    </div>

                    {/* Stage Steps Grid */}
                    <div className="grid grid-cols-2 sm:grid-cols-5 lg:grid-cols-9 gap-2 text-center text-[12px]">
                      {[
                        ['1. Found', metrics.funnel.stages.discovered, 'text-[#2C2924] dark:text-[#f0f6fc]'],
                        ['2. Worth contacting', metrics.qualifiedLeads, 'text-[#4B6B53] dark:text-[#7ee787]'],
                        ['3. Approved', metrics.funnel.stages.approved, 'text-[#5C7690] dark:text-[#79c0ff]'],
                        ['4. Contacted', metrics.contacted, 'text-[#5C7690] dark:text-[#79c0ff]'],
                        ['5. Replied', metrics.replies, 'text-[#3B7A8C] dark:text-[#79c0ff]'],
                        ['6. Interested', metrics.interested, 'text-[#A8763F] dark:text-[#f0883e]'],
                        ['7. Meetings', metrics.meetings, 'text-[#A8763F] dark:text-[#f0883e]'],
                        ['8. Proposals', metrics.proposals, 'text-[#7A6683] dark:text-[#d2a8ff]'],
                        ['9. Won', metrics.won, 'text-[#4B6B53] dark:text-[#7ee787]'],
                      ].map(([label, value, color]) => (
                        <div key={String(label)} className="bg-[#FAF8F4] dark:bg-[#21262d] p-3 rounded-xl border border-[#F0EBE0] dark:border-[#30363d] space-y-0.5">
                          <span className="text-[#736B60] dark:text-[#8b949e] block text-[12px]">{label}</span>
                          <span className={`text-[18px] font-bold ${color}`}>{value}</span>
                        </div>
                      ))}
                    </div>

                    {/* Step-by-Step Conversion Rates */}
                    <div className="p-3 bg-[#FAF8F4] dark:bg-[#21262d] rounded-xl border border-[#EAE4D9] dark:border-[#30363d] space-y-1 text-[12px]">
                      <span className="font-semibold text-[#2C2924] dark:text-[#f0f6fc] block text-[12px] mb-1.5">
                        How many move to the next step
                      </span>
                      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[#58524A] dark:text-[#c9d1d9]">
                        {[
                          ['Found → Worth contacting', metrics.funnel.conversions.discoveryToQualified],
                          ['Worth contacting → Approved', metrics.funnel.conversions.qualifiedToApproved],
                          ['Approved → Contacted', metrics.funnel.conversions.approvedToContacted],
                          ['Contacted → Replied', metrics.funnel.conversions.contactedToReply],
                          ['Replied → Meeting', metrics.funnel.conversions.replyToMeeting],
                          ['Meeting → Proposal', metrics.funnel.conversions.meetingToProposal],
                          ['Proposal → Won', metrics.funnel.conversions.proposalToWon],
                        ].map(([label, value]) => (
                          <span key={String(label)} className="flex items-center gap-1">
                            <span className="text-[#736B60] dark:text-[#8b949e]">{label}:</span>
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
                        <span>Money earned</span>
                      </div>
                      <div className="p-3 bg-[#FAF8F4] dark:bg-[#21262d] rounded-xl border border-[#EAE4D9] dark:border-[#30363d] space-y-1.5">
                        {Object.keys(metrics.revenue.realizedByCurrency).length === 0 ? (
                          <p className="text-[12px] text-[#736B60] dark:text-[#8b949e]">
                            No sales recorded yet. Record a won lead to see it here.
                          </p>
                        ) : (
                          Object.entries(metrics.revenue.revenuePer1000DiscoveredByCurrency).map(([currency, value]) => (
                            <p key={currency} className="text-[12.5px] text-[#2C2924] dark:text-[#f0f6fc]">
                              Earned ({currency}): {metrics.revenue.realizedByCurrency[currency].toLocaleString()} · per 1,000 leads found:{' '}
                              <strong className="text-[#5B7F63] dark:text-[#7ee787]">{value == null ? '—' : value.toLocaleString()}</strong>
                            </p>
                          ))
                        )}
                        <p className="text-[12px] text-[#736B60] dark:text-[#8b949e]">Won customers: {metrics.revenue.wonCustomers} · With an amount recorded: {metrics.revenue.wonCustomersWithRevenue}</p>
                        <p className="text-[12px] text-[#736B60] dark:text-[#8b949e]">{metrics.revenue.note}</p>
                      </div>
                    </div>

                    {/* Lost Reasons Card */}
                    <div className="bg-white dark:bg-[#161b22] border border-[#E6E0D4] dark:border-[#30363d] rounded-2xl p-5 shadow-xs space-y-3">
                      <div className="flex items-center justify-between">
                        <span className="text-[12.5px] font-semibold text-[#A85F4F] dark:text-[#ff7b72] block">
                          Why leads were lost
                        </span>
                        <span className="text-[12px] text-[#736B60] dark:text-[#8b949e]">{metrics.lost} lost</span>
                      </div>

                      {Object.keys(metrics.lostReasons).length === 0 ? (
                        <p className="text-[12px] text-[#736B60] dark:text-[#8b949e] italic">No lost reasons recorded yet.</p>
                      ) : (
                        <div className="grid grid-cols-2 gap-2 text-[12px]">
                          {Object.entries(metrics.lostReasons).map(([reason, count]) => (
                            <div key={reason} className="p-2.5 bg-[#FAF8F4] dark:bg-[#21262d] rounded-xl border border-[#EAE4D9] dark:border-[#30363d]">
                              <span className="text-[#736B60] dark:text-[#8b949e] block capitalize">{humanize(reason)}</span>
                              <span className="font-bold text-[#A85F4F] dark:text-[#ff7b72]">{leadCount(Number(count))}</span>
                            </div>
                          ))}
                        </div>
                      )}
                      <div className="pt-2 border-t border-[#F0EBE0] dark:border-[#30363d] text-[12px] text-[#736B60] dark:text-[#8b949e]">
                        Rejected: {metrics.rejected} · Failed: {metrics.failed} · Waiting for a check: {metrics.verificationRequired}
                      </div>
                    </div>
                  </div>
                </div>
              )}

              {/* TAB 2: SCORING & CALIBRATION */}
              {activeTab === 'calibration' && (
                <div className="space-y-5">
                  <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
                    <div className="bg-white dark:bg-[#161b22] border border-[#E6E0D4] dark:border-[#30363d] rounded-2xl p-5 space-y-3">
                      <div className="flex items-center justify-between"><span className="font-semibold text-[12px] ">Results by type of business</span></div>
                      {metrics.verticalCalibration ? <div className="space-y-1.5 text-[12px]">{Object.entries(metrics.verticalCalibration).slice(0, 8).map(([name, value]: [string, any]) => <div key={name} className="flex items-center justify-between gap-3 rounded-lg bg-[#FAF8F4] dark:bg-[#21262d] px-2.5 py-2"><span className="capitalize truncate">{name.replace(/_/g, ' ')}</span><span className="text-[#5C7690] dark:text-[#79c0ff]">{typeof value === 'object' ? leadCount(value?.sampleSize ?? 0) : String(value)}</span></div>)}</div> : <p className="text-[12px] text-[#736B60]">No results yet.</p>}
                    </div>
                    <div className="bg-white dark:bg-[#161b22] border border-[#E6E0D4] dark:border-[#30363d] rounded-2xl p-5 space-y-3">
                      <div className="flex items-center justify-between"><span className="font-semibold text-[12px] ">Which reason to write gets answers?</span></div>
                      {reasons.length > 0 ? <div className="space-y-1.5 text-[12px]">{reasons.slice(0, 8).map((row) => <div key={row.reason} className="flex items-center justify-between gap-3 rounded-lg bg-[#FAF8F4] dark:bg-[#21262d] px-2.5 py-2"><span className="truncate" title={row.reason}>{row.reason}</span><span className="shrink-0 text-[#5C7690] dark:text-[#79c0ff]">{leadCount(row.leads)} · {row.contacted} contacted · {row.answered} answered</span></div>)}</div> : <p className="text-[12px] text-[#736B60]">No results yet.</p>}
                    </div>
                  </div>
                  {/* Benchmarks & Velocity */}
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-3.5">
                    <div className="bg-white dark:bg-[#161b22] p-4 rounded-2xl border border-[#E6E0D4] dark:border-[#30363d] shadow-xs space-y-1">
                      <span className="text-[12px] text-[#736B60] dark:text-[#8b949e] font-semibold block">
                        Average score
                      </span>
                      <div className="text-[26px] font-bold text-[#2C2924] dark:text-[#f0f6fc]">
                        {metrics.scoredLeads > 0 ? metrics.avgScore : '—'} <span className="text-[14px] text-[#736B60]">/ 100</span>
                      </div>
                      <span className="text-[12px] text-[#5B7F63] dark:text-[#7ee787]">{metrics.scoredLeads} scored leads</span>
                    </div>

                    <div className="bg-white dark:bg-[#161b22] p-4 rounded-2xl border border-[#E6E0D4] dark:border-[#30363d] shadow-xs space-y-1">
                      <span className="text-[12px] text-[#736B60] dark:text-[#8b949e] font-semibold block">
                        Average evidence strength
                      </span>
                      <div className="text-[26px] font-bold text-[#5B7F63] dark:text-[#7ee787]">
                        {metrics.avgConfidence}%
                      </div>
                      <span className="text-[12px] text-[#736B60] dark:text-[#8b949e]">How well facts are backed up</span>
                    </div>

                    <div className="bg-white dark:bg-[#161b22] p-4 rounded-2xl border border-[#E6E0D4] dark:border-[#30363d] shadow-xs space-y-1">
                      <span className="text-[12px] text-[#736B60] dark:text-[#8b949e] font-semibold block">
                        Time to review a lead
                      </span>
                      <div className="text-[26px] font-bold text-[#5C7690] dark:text-[#79c0ff]">
                        {formatMinutes(metrics.operationalMetrics?.humanReviewTimeMs?.median)}
                      </div>
                      <span className="text-[12px] text-[#736B60] dark:text-[#8b949e]">
                        Typical time · slowest 5%: {formatMinutes(metrics.operationalMetrics?.humanReviewTimeMs?.p95)}
                      </span>
                    </div>
                  </div>
                  <div className="bg-white dark:bg-[#161b22] border border-[#E6E0D4] dark:border-[#30363d] rounded-2xl p-5 shadow-xs">
                    <div className="flex items-center justify-between gap-3 mb-3">
                      <span className="font-semibold text-[13px] text-[#2C2924] dark:text-[#f0f6fc]">System checks</span>
                      <span className="text-[12px] text-[#736B60] dark:text-[#8b949e]">From saved records</span>
                    </div>
                    <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-[12px]">
                      <div><span className="text-[#736B60] dark:text-[#8b949e] block">Searches in this period</span><strong>{metrics.operationalMetrics?.runsInWindow ?? 0}</strong></div>
                      <div><span className="text-[#736B60] dark:text-[#8b949e] block">Good leads per search</span><strong>{metrics.operationalMetrics?.qualifiedLeadsPerRun == null ? '—' : metrics.operationalMetrics.qualifiedLeadsPerRun.toFixed(1)}</strong></div>
                      <div><span className="text-[#736B60] dark:text-[#8b949e] block">Steps that worked</span><strong>{metrics.operationalMetrics?.agentSuccessRate == null ? '—' : `${Math.round(metrics.operationalMetrics.agentSuccessRate * 100)}%`}</strong></div>
                      <div><span className="text-[#736B60] dark:text-[#8b949e] block">AI cost</span><strong>{metrics.operationalMetrics?.llmCostUsd == null ? '—' : `$${metrics.operationalMetrics.llmCostUsd.toFixed(4)}`}</strong></div>
                    </div>
                  </div>
                  <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
                    <div className="bg-white dark:bg-[#161b22] border border-[#E6E0D4] dark:border-[#30363d] rounded-2xl p-5 shadow-xs space-y-3"><span className="font-semibold text-[13px]">Backed up by evidence</span><div className="grid grid-cols-2 gap-2 text-[12px]"><div><span className="text-[#736B60] block">Score points</span><strong>{metrics.evidenceCoverage?.scoringDimensions?.coverageRate == null ? '—' : `${metrics.evidenceCoverage.scoringDimensions.coverageRate}%`}</strong></div><div><span className="text-[#736B60] block">Emails</span><strong>{metrics.evidenceCoverage?.outreachDrafts?.coverageRate == null ? '—' : `${metrics.evidenceCoverage.outreachDrafts.coverageRate}%`}</strong></div><div><span className="text-[#736B60] block">Review text</span><strong>{metrics.dataCoverage?.reviewText?.coverageRate == null ? '—' : `${metrics.dataCoverage.reviewText.coverageRate}%`}</strong></div><div><span className="text-[#736B60] block">Checked email address</span><strong>{metrics.dataCoverage?.verifiedEmail?.coverageRate == null ? '—' : `${metrics.dataCoverage.verifiedEmail.coverageRate}%`}</strong></div></div></div>
                  <div className="bg-white dark:bg-[#161b22] border border-[#E6E0D4] dark:border-[#30363d] rounded-2xl p-5 shadow-xs space-y-3"><span className="font-semibold text-[13px]">Safety checks</span><div className="grid grid-cols-2 gap-2 text-[12px]"><div><span className="text-[#736B60] block">Held for a check</span><strong>{metrics.humanGateMetrics?.rate == null ? '—' : `${metrics.humanGateMetrics.rate}%`}</strong></div><div><span className="text-[#736B60] block">Owner replies to reviews</span><strong>{metrics.dataCoverage?.ownerResponseSignal?.amongReviewSamples == null ? '—' : `${metrics.dataCoverage.ownerResponseSignal.amongReviewSamples}%`}</strong></div><div><span className="text-[#736B60] block">Security controls</span><strong>{metrics.securityPosture?.controls?.filter((control) => control.status === 'implemented').length ?? 0} implemented</strong></div></div>{metrics.humanGateMetrics?.reasons && <div className="flex flex-wrap gap-1.5">{Object.entries(metrics.humanGateMetrics.reasons).slice(0, 6).map(([reason, value]) => <span key={reason} className="rounded-full bg-[#FAF8F4] dark:bg-[#21262d] px-2 py-1 text-[11px]">{reason.replace(/_/g, ' ')} · {(value as { count: number }).count}</span>)}</div>}</div>
                  </div>
                  <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
                    <div className="bg-white dark:bg-[#161b22] border border-[#E6E0D4] dark:border-[#30363d] rounded-2xl p-5 shadow-xs">
                      <div className="flex items-center justify-between mb-3"><span className="font-semibold text-[13px]">How each step performs</span><span className="text-[12px] text-[#736B60]">Speed and cost</span></div>
                      {agentMetrics.length === 0 ? <p className="text-[12px] text-[#736B60]">Nothing recorded yet.</p> : <div className="space-y-2">{agentMetrics.map((agent) => <div key={agent.agent} className="grid grid-cols-[1fr_auto_auto_auto] gap-2 text-[12px] border-b border-[#F0EBE0] dark:border-[#30363d] pb-2"><span className="capitalize">{agent.agent.replace(/_/g, ' ')}</span><span>{agent.averageLatencyMs == null ? '—' : `${Math.round(agent.averageLatencyMs)}ms`}</span><span>{agent.successRate == null ? '—' : `${Math.round(agent.successRate * 100)}% ok`}</span><span>{agent.averageCostUsd == null ? '—' : `$${agent.averageCostUsd.toFixed(4)}`}</span></div>)}</div>}
                    </div>
                    <div className="bg-white dark:bg-[#161b22] border border-[#E6E0D4] dark:border-[#30363d] rounded-2xl p-5 shadow-xs space-y-3"><span className="font-semibold text-[13px]">Cost</span><div className="grid grid-cols-2 gap-2 text-[12px]"><div><span className="text-[#736B60] block">Per good lead</span><strong>{metrics.unitEconomics?.costPerQualifiedLead == null ? '—' : `$${metrics.unitEconomics.costPerQualifiedLead}`}</strong></div><div><span className="text-[#736B60] block">Per meeting</span><strong>{metrics.unitEconomics?.costPerMeeting == null ? '—' : `$${metrics.unitEconomics.costPerMeeting}`}</strong></div><div><span className="text-[#736B60] block">Per customer</span><strong>{metrics.unitEconomics?.costPerCustomer == null ? '—' : `$${metrics.unitEconomics.costPerCustomer}`}</strong></div><div><span className="text-[#736B60] block">Recorded total</span><strong>{metrics.unitEconomics ? `$${metrics.unitEconomics.knownCostUsd}` : '—'}</strong></div></div><p className="text-[12px] text-[#736B60]">{metrics.unitEconomics?.note || 'Cost coverage unavailable.'}</p></div>
                  </div>
                  <div className="bg-white dark:bg-[#161b22] border border-[#E6E0D4] dark:border-[#30363d] rounded-2xl p-5 shadow-xs"><div className="flex justify-between"><span className="font-semibold text-[13px]">Why you rejected leads</span><span className="text-[12px] text-[#736B60]">{rejectionFeedback?.total ?? 0} rejected</span></div><p className="text-[12px] text-[#736B60] mt-1">For your information only. They do not change the scoring.</p>{rejectionFeedback?.reasons?.length ? <div className="flex flex-wrap gap-2 mt-3">{rejectionFeedback.reasons.slice(0, 8).map((item) => <span key={item.reason} className="rounded-full bg-[#F5E9E5] dark:bg-[rgba(248,81,73,0.15)] px-2.5 py-1 text-[12px] text-[#A85F4F] dark:text-[#ff7b72]">{item.reason} · {item.count}</span>)}</div> : <p className="text-[12px] text-[#736B60] mt-3">No written rejection reasons yet.</p>}</div>

                  {/* Priority Cohorts Calibration Table */}
                  <div className="bg-white dark:bg-[#161b22] border border-[#E6E0D4] dark:border-[#30363d] rounded-2xl p-5 shadow-xs space-y-3.5">
                    <div>
                      <span className="font-semibold text-[13px] text-[#2C2924] dark:text-[#f0f6fc] block">
                        Do high-priority leads do better?
                      </span>
                      <p className="text-[12px] text-[#736B60] dark:text-[#8b949e] mt-0.5">
                        Compare results by priority. With only a few results the numbers can mislead.
                      </p>
                    </div>

                    <div className="overflow-x-auto">
                      <table className="w-full text-left text-[12px]">
                        <thead>
                          <tr className="border-b border-[#F0EBE0] dark:border-[#30363d] text-[#736B60] dark:text-[#8b949e] text-[12px] ">
                            <th className="pb-2 px-2">Priority</th>
                            <th className="pb-2 px-2">Leads</th>
                            <th className="pb-2 px-2">Contacted</th>
                            <th className="pb-2 px-2">Replies</th>
                            <th className="pb-2 px-2">Meetings</th>
                            <th className="pb-2 px-2">Won</th>
                            <th className="pb-2 px-2 text-right">Replied</th>
                            <th className="pb-2 px-2 text-right">Won, %</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-[#F0EBE0] dark:divide-[#30363d]">
                          {(Object.entries(metrics.priorityCohorts) as [string, CohortStats][])
                            .filter(([, cohort]) => cohort.total > 0)
                            .map(([priority, cohort]) => (
                              <tr key={priority} className="hover:bg-[#FAF8F4] dark:hover:bg-[#21262d] transition-colors">
                                <td className="py-2.5 px-2 font-bold text-[#2C2924] dark:text-[#f0f6fc]">{priorityLabel(priority as any)}</td>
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
                    <div className="flex flex-wrap gap-2 pt-1">
                      {(metrics.operationalMetrics?.channelSelections || []).filter((row) => row.selected > 0).map((row) => (
                        <span key={row.channel} className="rounded-full bg-[#FAF8F4] dark:bg-[#21262d] border border-[#EAE4D9] dark:border-[#30363d] px-2.5 py-1 text-[11px] capitalize">
                          {row.channel.replace(/_/g, ' ')} chosen {row.selected} times, {row.positiveOutcomes} good results
                        </span>
                      ))}
                    </div>
                  </div>
                  <div className="bg-white dark:bg-[#161b22] border border-[#E6E0D4] dark:border-[#30363d] rounded-2xl p-5 shadow-xs space-y-3.5">
                    <div>
                      <span className="font-semibold text-[13px] text-[#2C2924] dark:text-[#f0f6fc] block">Which way of contacting works best?</span>
                      <p className="text-[12px] text-[#736B60] dark:text-[#8b949e] mt-0.5">Only messages you really sent count towards the percentages.</p>
                    </div>
                    <div className="overflow-x-auto">
                      <table className="w-full text-left text-[12px]">
                        <thead><tr className="border-b border-[#F0EBE0] dark:border-[#30363d] text-[#736B60] text-[12px] "><th className="pb-2 px-2">Channel</th><th className="pb-2 px-2">Sent</th><th className="pb-2 px-2">Counted</th><th className="pb-2 px-2">Replies</th><th className="pb-2 px-2">Meetings</th><th className="pb-2 px-2 text-right">Reply rate</th></tr></thead>
                        <tbody className="divide-y divide-[#F0EBE0] dark:divide-[#30363d]">
                          {(metrics.operationalMetrics?.channelOutcomes || []).filter((row) => row.attempts > 0).map((row) => <tr key={row.channel}><td className="py-2.5 px-2 capitalize">{row.channel.replace(/_/g, ' ')}</td><td className="py-2.5 px-2">{row.attempts}{row.simulatedAttempts ? ` (${row.simulatedAttempts} only marked as sent)` : ''}</td><td className="py-2.5 px-2">{row.measuredAttempts}</td><td className="py-2.5 px-2">{row.replies}</td><td className="py-2.5 px-2">{row.meetings}</td><td className="py-2.5 px-2 text-right">{row.replyRate == null ? '—' : `${row.replyRate}%`}</td></tr>)}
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
                        <span>Most common types of business</span>
                      </div>
                      <div className="space-y-2">
                        {metrics.topIndustries.length === 0 ? (
                          <div className="text-[12px] text-[#736B60] dark:text-[#8b949e] italic">Nothing recorded yet</div>
                        ) : (
                          metrics.topIndustries.map((ind, i) => (
                            <div key={i} className="flex items-center justify-between text-[12px] p-2.5 bg-[#FAF8F4] dark:bg-[#21262d] rounded-xl border border-[#F0EBE0] dark:border-[#30363d]">
                              <span className="font-semibold text-[#2C2924] dark:text-[#f0f6fc]">{ind.name}</span>
                              <span className="text-[#736B60] dark:text-[#8b949e]">
                                {leadCount(ind.total)} ({ind.qualified} good, {ind.p1} contact first)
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
                        <span>Where they are</span>
                      </div>
                      <div className="space-y-2">
                        {metrics.topCities.length === 0 ? (
                          <div className="text-[12px] text-[#736B60] dark:text-[#8b949e] italic">Nothing recorded yet</div>
                        ) : (
                          metrics.topCities.slice(0, 5).map((c, i) => (
                            <div key={i} className="flex items-center justify-between text-[12px] p-2.5 bg-[#FAF8F4] dark:bg-[#21262d] rounded-xl border border-[#F0EBE0] dark:border-[#30363d]">
                              <span className="font-semibold text-[#2C2924] dark:text-[#f0f6fc]">{c.name}</span>
                              <span className="text-[#736B60] dark:text-[#8b949e] font-medium">{leadCount(c.count)}</span>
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
                        <span>Where leads were found</span>
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5">
                      {(Object.entries(metrics.sourceBreakdown) as [string, { total: number; verifiedGeography: number; categoryMatched: number; multiSource: number }][]).map(([source, data]) => (
                        <div key={source} className="p-3 bg-[#FAF8F4] dark:bg-[#21262d] rounded-xl border border-[#F0EBE0] dark:border-[#30363d] text-[12px] space-y-1">
                          <span className="font-semibold text-[#2C2924] dark:text-[#f0f6fc] block capitalize">{source.replace(/_/g, ' ')}</span>
                          <span className="text-[#736B60] dark:text-[#8b949e] block">{data.total} found · {data.verifiedGeography} with a confirmed location</span>
                          <span className="text-[#5B7F63] dark:text-[#7ee787] font-medium block">{data.multiSource} also found somewhere else</span>
                        </div>
                      ))}
                    </div>
                  </div>

                  {/* Deduplication & Entity Resolution Health */}
                  <div className="bg-white dark:bg-[#161b22] border border-[#E6E0D4] dark:border-[#30363d] rounded-2xl p-5 shadow-xs space-y-3">
                    <div className="flex items-center gap-2 text-[#2C2924] dark:text-[#f0f6fc] font-semibold text-[13px]"><Layers className="h-4 w-4 text-[#A8763F]" /><span>When you can search again</span></div>
                    <p className="text-[12px] text-[#736B60] dark:text-[#8b949e]">After a search, the same business type in the same city pauses for a while so you do not pay for the same results.</p>
                    {discoveryCells.length === 0 ? <p className="text-[12px] text-[#736B60] italic">No searches yet.</p> : <div className="space-y-2">{discoveryCells.slice(0, 8).map((cell) => <div key={cell.id} className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-[#FAF8F4] dark:bg-[#21262d] border border-[#F0EBE0] dark:border-[#30363d] p-2.5 text-[12px]"><span className="font-semibold">{cell.category} · {cell.city} {cell.country && `(${cell.country})`}</span><span className={cell.exhausted ? 'text-rose-600' : cell.nextEligibleAt && Date.parse(cell.nextEligibleAt) > Date.now() ? 'text-amber-600' : 'text-emerald-600'}>{cell.exhausted ? 'Exhausted' : cell.nextEligibleAt && Date.parse(cell.nextEligibleAt) > Date.now() ? `Cooldown until ${new Date(cell.nextEligibleAt).toLocaleDateString()}` : 'Eligible'} · {cell.outreach90d ?? cell.totalContacted ?? 0}/{cell.marketCap90d ?? 75} outreach</span></div>)}</div>}
                  </div>

                  {/* Deduplication & Entity Resolution Health */}
                  <div className="bg-white dark:bg-[#161b22] border border-[#E6E0D4] dark:border-[#30363d] rounded-2xl p-5 shadow-xs space-y-3">
                    <div className="flex items-center gap-2 text-[#2C2924] dark:text-[#f0f6fc] font-semibold text-[13px]">
                      <ShieldCheck className="h-4 w-4 text-[#5B7F63] dark:text-[#7ee787]" />
                      <span>Duplicates</span>
                    </div>
                    <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-[12px]">
                      <div className="p-3 bg-[#FAF8F4] dark:bg-[#21262d] rounded-xl border border-[#F0EBE0] dark:border-[#30363d]">
                        <span className="text-[#736B60] dark:text-[#8b949e] block">Found before cleaning</span>
                        <strong className="text-[16px] text-[#2C2924] dark:text-[#f0f6fc] block mt-0.5">{metrics.duplicateMetrics.discoveredCandidates}</strong>
                      </div>
                      <div className="p-3 bg-[#FAF8F4] dark:bg-[#21262d] rounded-xl border border-[#F0EBE0] dark:border-[#30363d]">
                        <span className="text-[#736B60] dark:text-[#8b949e] block">Duplicates removed</span>
                        <strong className="text-[16px] text-[#5B7F63] dark:text-[#7ee787] block mt-0.5">{metrics.duplicateMetrics.duplicatesSkipped}</strong>
                      </div>
                      <div className="p-3 bg-[#FAF8F4] dark:bg-[#21262d] rounded-xl border border-[#F0EBE0] dark:border-[#30363d]">
                        <span className="text-[#736B60] dark:text-[#8b949e] block">Share removed</span>
                        <strong className="text-[16px] text-[#2C2924] dark:text-[#f0f6fc] block mt-0.5">{metrics.duplicateMetrics.duplicateRate === null ? '—' : `${metrics.duplicateMetrics.duplicateRate}%`}</strong>
                      </div>
                      <div className="p-3 bg-[#FAF8F4] dark:bg-[#21262d] rounded-xl border border-[#F0EBE0] dark:border-[#30363d]">
                        <span className="text-[#736B60] dark:text-[#8b949e] block">Not sure</span>
                        <strong className="text-[16px] text-[#A8763F] dark:text-[#f0883e] block mt-0.5">{metrics.duplicateMetrics.uncertainDuplicates}</strong>
                      </div>
                    </div>
                    <p className="text-[12px] text-[#736B60] dark:text-[#8b949e]">{metrics.duplicateMetrics.note}</p>
                  </div>
                </div>
              )}

              {/* TAB 4: SIGNAL EMISSIONS & ZERO-COUNT VISIBILITY */}
              {activeTab === 'emissions' && (
                <div className="space-y-5 animate-in fade-in duration-200">
                  {/* Summary Metric Cards */}
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                    <div className="bg-white dark:bg-[#161b22] border border-[#E6E0D4] dark:border-[#30363d] rounded-2xl p-4 shadow-xs">
                      <div className="flex items-center justify-between text-[#736B60] dark:text-[#8b949e] text-[12px] mb-1">
                        <span>Leads checked (30 days)</span>
                        <Users className="h-4 w-4 text-[#5B7F63]" />
                      </div>
                      <div className="text-[22px] font-serif font-bold text-[#2C2924] dark:text-[#f0f6fc]">
                        {signalEmissionsData?.totalLeadsHarvested ?? leads.length}
                      </div>
                      <span className="text-[12px] text-[#736B60] dark:text-[#8b949e]">
                        {signalEmissionsData?.leadsWithSignals ?? 0} with at least one signal
                      </span>
                    </div>

                    <div className="bg-white dark:bg-[#161b22] border border-[#E6E0D4] dark:border-[#30363d] rounded-2xl p-4 shadow-xs">
                      <div className="flex items-center justify-between text-[#736B60] dark:text-[#8b949e] text-[12px] mb-1">
                        <span>Signals found</span>
                        <Radio className="h-4 w-4 text-[#5C7690]" />
                      </div>
                      <div className="text-[22px] font-serif font-bold text-[#2C2924] dark:text-[#f0f6fc]">
                        {signalEmissionsData?.totalSignalsEmitted ?? 0}
                      </div>
                      <span className="text-[12px] text-[#5B7F63] font-medium">
                        Across all leads
                      </span>
                    </div>

                    <div className="bg-white dark:bg-[#161b22] border border-[#E6E0D4] dark:border-[#30363d] rounded-2xl p-4 shadow-xs">
                      <div className="flex items-center justify-between text-[#736B60] dark:text-[#8b949e] text-[12px] mb-1">
                        <span>Kinds of signal seen</span>
                        <Sparkles className="h-4 w-4 text-[#A8763F]" />
                      </div>
                      <div className="text-[22px] font-serif font-bold text-[#2C2924] dark:text-[#f0f6fc]">
                        {(signalEmissionsData?.emissions || []).filter((e) => e.count > 0).length} / {(signalEmissionsData?.emissions || []).length || 0}
                      </div>
                      <span className="text-[12px] text-[#736B60] dark:text-[#8b949e]">
                        Seen at least once
                      </span>
                    </div>

                    <div className="bg-white dark:bg-[#161b22] border border-[#E6E0D4] dark:border-[#30363d] rounded-2xl p-4 shadow-xs">
                      <div className="flex items-center justify-between text-[#736B60] dark:text-[#8b949e] text-[12px] mb-1">
                        <span>Never seen</span>
                        <ShieldCheck className="h-4 w-4 text-[#5B7F63]" />
                      </div>
                      <div className="text-[22px] font-serif font-bold text-[#2C2924] dark:text-[#f0f6fc]">
                        {(signalEmissionsData?.emissions || []).filter((e) => e.count === 0).length}
                      </div>
                      <span className="text-[12px] text-[#736B60] dark:text-[#8b949e]">
                        In the last 30 days
                      </span>
                    </div>
                  </div>

                  {/* Filter & Subheader */}
                  <div className="bg-white dark:bg-[#161b22] border border-[#E6E0D4] dark:border-[#30363d] rounded-2xl p-5 shadow-xs space-y-4">
                    <div className="flex flex-wrap items-center justify-between gap-3 pb-3 border-b border-[#F0EBE0] dark:border-[#30363d]">
                      <div>
                        <h3 className="font-semibold text-[13.5px] text-[#2C2924] dark:text-[#f0f6fc] flex items-center gap-2">
                          <Radio className="h-4 w-4 text-indigo-600" />
                          <span>Every kind of signal</span>
                        </h3>
                        <p className="text-[12px] text-[#736B60] dark:text-[#8b949e] mt-0.5">
                          A signal is a fact that suggests a business has a problem, spends money, or has changed.
                        </p>
                      </div>

                      <div className="flex items-center gap-2 text-[12px]">
                        <Filter className="h-3.5 w-3.5 text-[#736B60]" />
                        <select
                          value={emissionKindFilter}
                          onChange={(e) => setEmissionKindFilter(e.target.value)}
                          className="bg-[#FAF8F4] dark:bg-[#21262d] border border-[#E6E0D4] dark:border-[#30363d] rounded-lg px-2.5 py-1 text-[#58524A] dark:text-[#c9d1d9] focus:outline-none focus:border-[#5B7F63]"
                        >
                          <option value="all">All signals</option>
                          <option value="money">Spending</option>
                          <option value="pain">Problems</option>
                          <option value="change">Recent changes</option>
                          <option value="zero_only">Never seen</option>
                        </select>
                      </div>
                    </div>

                    {/* Table */}
                    <div className="overflow-x-auto">
                      <table className="w-full text-left text-[12px]">
                        <thead>
                          <tr className="border-b border-[#F0EBE0] dark:border-[#30363d] text-[#736B60] dark:text-[#8b949e] text-[11px] ">
                            <th className="py-2.5 px-3">Signal</th>
                            <th className="py-2.5 px-3">Category</th>
                            <th className="py-2.5 px-3 text-right">Times seen</th>
                            <th className="py-2.5 px-3">% of leads</th>
                            <th className="py-2.5 px-3 text-right">Points</th>
                            <th className="py-2.5 px-3">Found in</th>
                            <th className="py-2.5 px-3 text-center">Status</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-[#F0EBE0] dark:divide-[#30363d]">
                          {(signalEmissionsData?.emissions || [])
                            .filter((em) => {
                              if (emissionKindFilter === 'zero_only') return em.count === 0;
                              if (emissionKindFilter !== 'all' && em.kind !== emissionKindFilter) return false;
                              return true;
                            })
                            .map((em) => {
                              const sourcesList = Object.entries(em.sources || {}).map(([s, c]) => `${humanize(s)}: ${c}`).join(', ');
                              return (
                                <tr
                                  key={em.type}
                                  className="hover:bg-[#FAF8F4] dark:hover:bg-[#21262d] transition-colors"
                                >
                                  <td className="py-2.5 px-3 font-mono font-medium text-[#2C2924] dark:text-[#f0f6fc]">
                                    {humanize(em.type)}
                                  </td>
                                  <td className="py-2.5 px-3">
                                    <span className={`px-2 py-0.5 rounded-full text-[11px] font-medium ${
                                      em.kind === 'money' ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300' :
                                      em.kind === 'pain' ? 'bg-rose-100 text-rose-800 dark:bg-rose-950 dark:text-rose-300' :
                                      'bg-purple-100 text-purple-800 dark:bg-purple-950 dark:text-purple-300'
                                    }`}>
                                      {em.kind === 'money' ? 'Spending' : em.kind === 'pain' ? 'Problem' : em.kind === 'change' ? 'Change' : humanize(em.kind)}
                                    </span>
                                  </td>
                                  <td className="py-2.5 px-3 text-right font-semibold text-[#2C2924] dark:text-[#f0f6fc]">
                                    {em.count}
                                  </td>
                                  <td className="py-2.5 px-3">
                                    <div className="flex items-center gap-2">
                                      <div className="flex-1 bg-[#EAE4D9] dark:bg-[#30363d] h-1.5 rounded-full overflow-hidden max-w-[100px]">
                                        <div
                                          className={`h-full rounded-full ${em.kind === 'money' ? 'bg-[#5B7F63]' : em.kind === 'pain' ? 'bg-[#A85F4F]' : 'bg-[#7A6683]'}`}
                                          style={{ width: `${Math.min(100, em.percentageOfLeads)}%` }}
                                        />
                                      </div>
                                      <span className="text-[12px] text-[#736B60] dark:text-[#8b949e]">
                                        {em.percentageOfLeads}%
                                      </span>
                                    </div>
                                  </td>
                                  <td className="py-2.5 px-3 text-right font-medium text-[#2C2924] dark:text-[#f0f6fc]">
                                    +{em.avgWeight}
                                  </td>
                                  <td className="py-2.5 px-3 text-[12px] text-[#736B60] dark:text-[#8b949e] truncate max-w-[200px]" title={sourcesList || 'None'}>
                                    {sourcesList || '—'}
                                  </td>
                                  <td className="py-2.5 px-3 text-center">
                                    {em.count > 0 ? (
                                      <span className="px-2 py-0.5 rounded text-[11px] font-bold bg-[#E9F0E9] dark:bg-[rgba(46,160,67,0.18)] text-[#4B6B53] dark:text-[#7ee787]">
                                        Seen
                                      </span>
                                    ) : (
                                      <span className="px-2 py-0.5 rounded text-[11px] font-bold bg-[#FAF8F4] dark:bg-[#21262d] text-[#736B60] dark:text-[#8b949e] border border-[#E6E0D4] dark:border-[#30363d]">
                                        Not seen
                                      </span>
                                    )}
                                  </td>
                                </tr>
                              );
                            })}
                        </tbody>
                      </table>
                    </div>
                  </div>
                </div>
              )}
            </>
          )}
        </div>

        {/* ============================================================
            3. FOOTER
            ============================================================ */}
        <div className="px-6 py-3.5 border-t border-[#EAE4D9] dark:border-[#30363d] bg-white dark:bg-[#161b22] flex items-center justify-between shrink-0 text-[12px] text-[#736B60] dark:text-[#8b949e]">
          <span>All saved leads{metrics?.generatedAt ? ` · Updated ${new Date(metrics.generatedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}` : ''}</span>
          <button
            onClick={onClose}
            className="px-4 py-1.5 rounded-full bg-[#5B7F63] hover:bg-[#4B6B53] text-white font-medium transition-colors cursor-pointer"
          >
            Close
          </button>
        </div>
      </div>
    </div>
  );
};
