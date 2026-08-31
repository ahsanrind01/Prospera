import React, { useState, useMemo, useEffect } from 'react';
import {
  X,
  Terminal,
  ScrollText,
  Filter,
  Search,
  Download,
  Copy,
  Check,
  ChevronDown,
  ChevronRight,
  Sparkles,
  Database,
  Layers,
  Code,
  Radio,
  Clock,
  ShieldCheck,
  CheckCircle2,
  AlertTriangle,
  Send,
  UserCheck,
  ArrowRight,
  Maximize2,
  Minimize2,
  RefreshCw,
} from 'lucide-react';
import { LeadRecord, RunRecord, TraceEvent } from '../types';

interface PipelineDataFlowModalProps {
  isOpen: boolean;
  onClose: () => void;
  runs: RunRecord[];
  leads: LeadRecord[];
  events: TraceEvent[];
  activeRunId?: string | null;
  sseConnected?: boolean;
}

type PipelineStageId =
  | 'all'
  | 'stage1_sourcing'
  | 'stage2_selection'
  | 'stage3_enrichment'
  | 'stage4_signals'
  | 'stage5_scoring'
  | 'stage6_pitch'
  | 'stage7_delivery';

interface StageDefinition {
  id: PipelineStageId;
  number: number;
  title: string;
  shortLabel: string;
  description: string;
  agentRoles: string[];
  icon: React.ElementType;
  badgeBg: string;
  textColor: string;
}

const PIPELINE_STAGES: StageDefinition[] = [
  {
    id: 'stage1_sourcing',
    number: 1,
    title: 'Stage 1: Raw Discovery & Apify Sourcing Data',
    shortLabel: '1. Raw Sourcing (Apify)',
    description: 'Raw place discovery payloads from Google Maps & Apify Meta Ads Library with unprocessed coordinates, phones, and reviews.',
    agentRoles: ['finder', 'orchestrator'],
    icon: Database,
    badgeBg: 'bg-blue-100 dark:bg-blue-950 text-blue-800 dark:text-blue-300 border-blue-300',
    textColor: 'text-blue-600 dark:text-blue-400',
  },
  {
    id: 'stage2_selection',
    number: 2,
    title: 'Stage 2: Candidate Gating & Shortlist Selection',
    shortLabel: '2. Selection & Gating',
    description: 'Deduplication checks, 14-day discovery cell cooldown, 90-day market cap, and pre-Meta cheap whitelist gating.',
    agentRoles: ['finder', 'human_gate', 'orchestrator'],
    icon: ShieldCheck,
    badgeBg: 'bg-indigo-100 dark:bg-indigo-950 text-indigo-800 dark:text-indigo-300 border-indigo-300',
    textColor: 'text-indigo-600 dark:text-indigo-400',
  },
  {
    id: 'stage3_enrichment',
    number: 3,
    title: 'Stage 3: Deep Web & Technical Presence Audit',
    shortLabel: '3. Web & Tech Audit',
    description: 'Raw HTML crawl, SSL certificates, mobile responsiveness, booking platform detection, and PageSpeed Insights audits.',
    agentRoles: ['enrichment'],
    icon: Code,
    badgeBg: 'bg-purple-100 dark:bg-purple-950 text-purple-800 dark:text-purple-300 border-purple-300',
    textColor: 'text-purple-600 dark:text-purple-400',
  },
  {
    id: 'stage4_signals',
    number: 4,
    title: 'Stage 4: Signal Harvesting & Review Intelligence',
    shortLabel: '4. Signals & Reviews',
    description: 'Canonical money, pain, and change signals with 45-day freshness decay curves and quote-backed unreachable review evidence.',
    agentRoles: ['signal_harvest', 'buyer_intelligence'],
    icon: Radio,
    badgeBg: 'bg-amber-100 dark:bg-amber-950 text-amber-800 dark:text-amber-300 border-amber-300',
    textColor: 'text-amber-600 dark:text-amber-400',
  },
  {
    id: 'stage5_scoring',
    number: 5,
    title: 'Stage 5: 100-Point Rubric & 4-Dimension Routing',
    shortLabel: '5. 4D Routing & Scoring',
    description: '7-dimension weighted rubric, Blind Arbiter second-opinion comparison, Contactability rungs (C0-C5), and Lead Disposition.',
    agentRoles: ['scoring', 'arbiter', 'offer_strategy'],
    icon: Sparkles,
    badgeBg: 'bg-emerald-100 dark:bg-emerald-950 text-emerald-800 dark:text-emerald-300 border-emerald-300',
    textColor: 'text-emerald-600 dark:text-emerald-400',
  },
  {
    id: 'stage6_pitch',
    number: 6,
    title: 'Stage 6: Pitch Synthesis & 4-Touch Sequences',
    shortLabel: '6. Pitch & Sequence',
    description: 'Synthesized 4-touch outreach cadence (Days 0, 3, 8, 15), anti-hallucination fact grounding, and operator approval review gates.',
    agentRoles: ['drafting', 'contact_strategy'],
    icon: Send,
    badgeBg: 'bg-teal-100 dark:bg-teal-950 text-teal-800 dark:text-teal-300 border-teal-300',
    textColor: 'text-teal-600 dark:text-teal-400',
  },
  {
    id: 'stage7_delivery',
    number: 7,
    title: 'Stage 7: Inbound Replies, SLA Queue & Delivery Webhooks',
    shortLabel: '7. Reply & Delivery',
    description: '10-category reply intent classification, SLA response timers, resolution actions, and missed-call / webchat recovery webhooks.',
    agentRoles: ['human_gate', 'orchestrator'],
    icon: Clock,
    badgeBg: 'bg-rose-100 dark:bg-rose-950 text-rose-800 dark:text-rose-300 border-rose-300',
    textColor: 'text-rose-600 dark:text-rose-400',
  },
];

export const PipelineDataFlowModal: React.FC<PipelineDataFlowModalProps> = ({
  isOpen,
  onClose,
  runs,
  leads,
  events,
  activeRunId,
  sseConnected = false,
}) => {
  const [selectedRunId, setSelectedRunId] = useState<string>(activeRunId || 'all');
  const [selectedLeadId, setSelectedLeadId] = useState<string>('all');
  const [selectedStage, setSelectedStage] = useState<PipelineStageId>('all');
  const [filterAgent, setFilterAgent] = useState<string>('all');
  const [filterLevel, setFilterLevel] = useState<string>('all');
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [expandedEventIds, setExpandedEventIds] = useState<Record<string, boolean>>({});
  const [expandedStageSections, setExpandedStageSections] = useState<Record<string, boolean>>({
    raw_sourcing: true,
    selection: true,
    enrichment: true,
    signals: true,
    routing: true,
    pitch: true,
    delivery: true,
  });
  const [copiedId, setCopiedId] = useState<string | null>(null);

  // Sync selected run when modal opens or active run changes
  useEffect(() => {
    if (isOpen) {
      setSelectedRunId(activeRunId || 'all');
      setSelectedLeadId('all');
    }
  }, [isOpen, activeRunId]);

  // Current active run record
  const currentRunRecord = useMemo(() => {
    if (selectedRunId === 'all') return null;
    return runs.find((r) => r.id === selectedRunId) || null;
  }, [runs, selectedRunId]);

  // Filter leads based on selected run
  const availableLeads = useMemo(() => {
    if (selectedRunId === 'all') return leads;
    return leads.filter((l) => l.runId === selectedRunId);
  }, [leads, selectedRunId]);

  // Selected lead object for direct state inspection
  const activeLead = useMemo(() => {
    if (selectedLeadId === 'all') return availableLeads[0] || leads[0] || null;
    return leads.find((l) => l.id === selectedLeadId) || null;
  }, [leads, availableLeads, selectedLeadId]);

  const activeLeadProviderPayload = useMemo(() => {
    if (!activeLead) return null;
    const matchingEvent = [...events].reverse().find((event) => {
      const payload = (event.data as any)?.rawProviderPayload;
      const name = payload?.title || payload?.name;
      return name && String(name).trim().toLowerCase() === activeLead.raw.name.trim().toLowerCase();
    });
    return (matchingEvent?.data as any)?.rawProviderPayload || null;
  }, [activeLead, events]);

  // Filter trace events
  const filteredEvents = useMemo(() => {
    return events.filter((e) => {
      // 1. Run filter
      if (selectedRunId !== 'all' && e.runId !== selectedRunId) return false;

      // 2. Lead filter
      if (selectedLeadId !== 'all' && e.leadId && e.leadId !== selectedLeadId) return false;

      // 3. Stage filter
      if (selectedStage !== 'all') {
        const stageDef = PIPELINE_STAGES.find((s) => s.id === selectedStage);
        if (stageDef && !stageDef.agentRoles.includes(e.agent)) return false;
      }

      // 4. Agent filter
      if (filterAgent !== 'all' && e.agent !== filterAgent) return false;

      // 5. Level filter
      if (filterLevel !== 'all' && e.status !== filterLevel) return false;

      // 6. Search query
      if (searchQuery.trim()) {
        const q = searchQuery.toLowerCase();
        const msgMatch = e.message.toLowerCase().includes(q);
        const agentMatch = e.agent.toLowerCase().includes(q);
        const leadMatch = e.leadName?.toLowerCase().includes(q);
        const dataMatch = e.data ? JSON.stringify(e.data).toLowerCase().includes(q) : false;
        if (!msgMatch && !agentMatch && !leadMatch && !dataMatch) return false;
      }

      return true;
    });
  }, [events, selectedRunId, selectedLeadId, selectedStage, filterAgent, filterLevel, searchQuery]);

  const copyJsonToClipboard = (data: any, id: string) => {
    navigator.clipboard.writeText(JSON.stringify(data, null, 2));
    setCopiedId(id);
    setTimeout(() => setCopiedId(null), 2000);
  };

  const exportAllLogsJson = () => {
    const exportData = {
      generatedAt: new Date().toISOString(),
      selectedRunId,
      selectedLeadId,
      selectedStage,
      totalEvents: filteredEvents.length,
      leadSnapshot: activeLead,
      events: filteredEvents,
    };
    const blob = new Blob([JSON.stringify(exportData, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `prospera_pipeline_flow_${new Date().toISOString().slice(0, 10)}.json`;
    link.click();
    URL.revokeObjectURL(url);
  };

  const toggleEventExpand = (id: string) => {
    setExpandedEventIds((prev) => ({ ...prev, [id]: !prev[id] }));
  };

  const toggleStageSection = (section: string) => {
    setExpandedStageSections((prev) => ({ ...prev, [section]: !prev[section] }));
  };

  if (!isOpen) return null;

  return (
    <div
      role="presentation"
      className="fixed inset-0 z-50 overflow-y-auto bg-slate-950/70 backdrop-blur-sm flex items-center justify-center p-2 sm:p-4 animate-in fade-in duration-150"
      id="pipeline-dataflow-modal"
    >
      <div
        role="dialog"
        aria-modal="true"
        className="bg-white dark:bg-[#0d1117] border border-slate-200 dark:border-slate-800 rounded-3xl w-full max-w-7xl h-[92vh] flex flex-col shadow-2xl overflow-hidden text-slate-900 dark:text-slate-100"
      >
        {/* ============================================================
            1. TOP HEADER & TITLE BAR
            ============================================================ */}
        <div className="px-6 py-4 border-b border-slate-200 dark:border-slate-800 bg-slate-50/80 dark:bg-[#161b22] flex flex-col gap-3 shrink-0">
          <div className="flex flex-wrap items-center justify-between gap-4">
            <div className="flex items-center gap-3">
              <div className="h-10 w-10 shrink-0 rounded-2xl bg-indigo-100 dark:bg-indigo-950 border border-indigo-200 dark:border-indigo-800 flex items-center justify-center text-indigo-600 dark:text-indigo-400">
                <Terminal className="h-5 w-5" />
              </div>
              <div>
                <div className="flex items-center gap-2">
                  <h2 className="text-lg font-bold text-slate-900 dark:text-white">
                    Raw Pipeline Data Flow &amp; Telemetry Logs
                  </h2>
                  <span className={`px-2 py-0.5 rounded-full text-[10.5px] font-bold border ${
                    sseConnected
                      ? 'bg-emerald-100 dark:bg-emerald-950 text-emerald-700 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800'
                      : 'bg-amber-100 dark:bg-amber-950 text-amber-700 dark:text-amber-300 border-amber-200 dark:border-amber-800'
                  }`}>
                    {sseConnected ? 'Live Stream Active' : 'Historical Data Only'}
                  </span>
                </div>
                <p className="text-xs text-slate-500 mt-0.5">
                  Inspect raw data streams, Apify payloads, state transformations, signal extractions, and execution traces stage-by-stage.
                </p>
              </div>
            </div>

            {/* Quick Actions */}
            <div className="flex items-center gap-2 flex-wrap">
              <button
                type="button"
                onClick={exportAllLogsJson}
                className="px-3 py-1.5 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 hover:bg-slate-100 dark:hover:bg-slate-800 text-xs font-semibold text-slate-700 dark:text-slate-300 flex items-center gap-1.5 transition shadow-xs"
              >
                <Download className="w-3.5 h-3.5" />
                Export Raw JSON
              </button>

              <button
                type="button"
                onClick={onClose}
                className="h-8 w-8 rounded-full border border-slate-200 dark:border-slate-800 flex items-center justify-center text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          </div>

          {/* ============================================================
              2. PIPELINE STAGES BREADCRUMB / STEPPER
              ============================================================ */}
          <div className="flex items-center gap-1.5 overflow-x-auto py-1 custom-scrollbar">
            <button
              onClick={() => setSelectedStage('all')}
              className={`px-3 py-1.5 rounded-xl text-xs font-bold transition shrink-0 flex items-center gap-1.5 ${
                selectedStage === 'all'
                  ? 'bg-indigo-600 text-white shadow-xs'
                  : 'bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 text-slate-600 dark:text-slate-400 hover:bg-slate-100'
              }`}
            >
              <Layers className="w-3.5 h-3.5" />
              <span>All Stages ({filteredEvents.length})</span>
            </button>

            {PIPELINE_STAGES.map((stage) => {
              const Icon = stage.icon;
              const isSelected = selectedStage === stage.id;
              const stageEventsCount = events.filter((e) => stage.agentRoles.includes(e.agent)).length;

              return (
                <button
                  key={stage.id}
                  onClick={() => setSelectedStage(stage.id)}
                  className={`px-3 py-1.5 rounded-xl text-xs font-semibold transition shrink-0 flex items-center gap-1.5 border ${
                    isSelected
                      ? `${stage.badgeBg} ring-2 ring-indigo-500/20`
                      : 'bg-white dark:bg-slate-900 border-slate-200 dark:border-slate-800 text-slate-600 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800'
                  }`}
                >
                  <Icon className={`w-3.5 h-3.5 ${isSelected ? stage.textColor : 'text-slate-400'}`} />
                  <span>{stage.shortLabel}</span>
                  <span className="text-[10px] opacity-70 px-1 py-0.2 rounded-full bg-slate-100 dark:bg-slate-800">
                    {stageEventsCount}
                  </span>
                </button>
              );
            })}
          </div>

          {/* ============================================================
              3. SCOPE FILTERS & SEARCH CONTROLS
              ============================================================ */}
          <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-5 gap-2 pt-1">
            {/* Search Run Scope */}
            <div>
              <label className="block text-[10.5px] font-bold text-slate-500 uppercase tracking-wider mb-1">
                Search Run Scope:
              </label>
              <select
                value={selectedRunId}
                onChange={(e) => {
                  setSelectedRunId(e.target.value);
                  setSelectedLeadId('all');
                }}
                className="w-full text-xs font-medium px-2.5 py-1.5 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl focus:outline-none focus:ring-1 focus:ring-indigo-500 text-slate-800 dark:text-slate-200"
              >
                <option value="all">All Runs ({runs.length} runs)</option>
                {runs.map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.category} · {r.city} ({r.id.slice(0, 8)})
                  </option>
                ))}
              </select>
            </div>

            {/* Target Lead Scope */}
            <div>
              <label className="block text-[10.5px] font-bold text-slate-500 uppercase tracking-wider mb-1">
                Drill-down Lead:
              </label>
              <select
                value={selectedLeadId}
                onChange={(e) => setSelectedLeadId(e.target.value)}
                className="w-full text-xs font-medium px-2.5 py-1.5 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl focus:outline-none focus:ring-1 focus:ring-indigo-500 text-slate-800 dark:text-slate-200"
              >
                <option value="all">All Leads ({availableLeads.length})</option>
                {availableLeads.map((l) => (
                  <option key={l.id} value={l.id}>
                    {l.raw.name} ({l.priority || 'P3'} · {l.finalScore || 0})
                  </option>
                ))}
              </select>
            </div>

            {/* Agent Role */}
            <div>
              <label className="block text-[10.5px] font-bold text-slate-500 uppercase tracking-wider mb-1">
                Agent / Service:
              </label>
              <select
                value={filterAgent}
                onChange={(e) => setFilterAgent(e.target.value)}
                className="w-full text-xs font-medium px-2.5 py-1.5 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl focus:outline-none focus:ring-1 focus:ring-indigo-500 text-slate-800 dark:text-slate-200"
              >
                <option value="all">All Agents &amp; Services</option>
                <option value="finder">Finder (Apify Maps &amp; Ads)</option>
                <option value="enrichment">Enrichment &amp; Tech Crawl</option>
                <option value="signal_harvest">Signal Harvester (Money, Pain &amp; Change)</option>
                <option value="buyer_intelligence">Buyer Intelligence &amp; Reviews</option>
                <option value="scoring">7-Dim Scorer &amp; 4D Router</option>
                <option value="arbiter">Blind Arbiter (Second Opinion)</option>
                <option value="drafting">Pitch Synthesizer (4 Touches)</option>
                <option value="human_gate">Human Review Gate &amp; SLA</option>
                <option value="orchestrator">Orchestrator Pipeline</option>
              </select>
            </div>

            {/* Log Status / Level */}
            <div>
              <label className="block text-[10.5px] font-bold text-slate-500 uppercase tracking-wider mb-1">
                Event Status / Level:
              </label>
              <select
                value={filterLevel}
                onChange={(e) => setFilterLevel(e.target.value)}
                className="w-full text-xs font-medium px-2.5 py-1.5 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl focus:outline-none focus:ring-1 focus:ring-indigo-500 text-slate-800 dark:text-slate-200"
              >
                <option value="all">All Levels</option>
                <option value="completed">Completed / Success</option>
                <option value="started">Started / Dispatched</option>
                <option value="info">Info / Telemetry</option>
                <option value="warn">Warnings &amp; Caps</option>
                <option value="failed">Failed / Rate Limited</option>
              </select>
            </div>

            {/* Payload Search */}
            <div>
              <label className="block text-[10.5px] font-bold text-slate-500 uppercase tracking-wider mb-1">
                Search Raw Payloads:
              </label>
              <div className="relative">
                <Search className="w-3.5 h-3.5 absolute left-2.5 top-1/2 -translate-y-1/2 text-slate-400" />
                <input
                  type="text"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Query, placeId, adId, etc…"
                  className="w-full text-xs pl-8 pr-3 py-1.5 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl focus:outline-none focus:ring-1 focus:ring-indigo-500 text-slate-800 dark:text-slate-200"
                />
              </div>
            </div>
          </div>
        </div>

        {/* ============================================================
            4. MAIN BODY: STAGE-BY-STAGE DATA TRANSFORMATION & RAW LOGS
            ============================================================ */}
        <div className="flex-1 overflow-y-auto p-6 space-y-6 custom-scrollbar bg-slate-100/40 dark:bg-slate-950/40">
          {/* Run Scope Banner */}
          {selectedRunId !== 'all' && currentRunRecord ? (
            <div className="bg-indigo-50/90 dark:bg-indigo-950/40 border border-indigo-200 dark:border-indigo-800 rounded-2xl p-4 flex flex-wrap items-center justify-between gap-3 text-xs shadow-xs">
              <div className="flex items-center gap-2.5 text-indigo-950 dark:text-indigo-200">
                <Filter className="w-4 h-4 text-indigo-600 dark:text-indigo-400 shrink-0" />
                <span>
                  Showing data for <strong>Run {selectedRunId.slice(0, 8)}</strong>: <strong>{currentRunRecord.category}</strong> in <strong>{currentRunRecord.city}</strong>{currentRunRecord.country ? `, ${currentRunRecord.country}` : ''} · <strong>{availableLeads.length} leads in this run</strong> · <strong>{filteredEvents.length} trace events</strong>
                </span>
              </div>

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => {
                    setSelectedRunId('all');
                    setSelectedLeadId('all');
                  }}
                  className="px-3 py-1.5 rounded-xl bg-white dark:bg-slate-900 border border-indigo-200 dark:border-indigo-800 text-indigo-700 dark:text-indigo-300 font-semibold hover:bg-indigo-100 dark:hover:bg-indigo-900 transition text-xs shadow-xs"
                >
                  Show All Runs ({runs.length})
                </button>
              </div>
            </div>
          ) : (
            <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-4 flex flex-wrap items-center justify-between gap-3 text-xs text-slate-600 dark:text-slate-400 shadow-xs">
              <div className="flex items-center gap-2.5">
                <Layers className="w-4 h-4 text-slate-500 shrink-0" />
                <span>
                  Showing global workspace data across <strong>all {runs.length} runs</strong> ({leads.length} leads · {events.length} events).
                </span>
              </div>

              {runs.length > 0 && (
                <button
                  type="button"
                  onClick={() => {
                    setSelectedRunId(runs[0].id);
                    setSelectedLeadId('all');
                  }}
                  className="px-3 py-1.5 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300 font-semibold hover:bg-slate-100 dark:hover:bg-slate-700 transition text-xs shadow-xs"
                >
                  Filter to Latest Run ({runs[0].category} · {runs[0].city})
                </button>
              )}
            </div>
          )}

          {/* Active Lead State Transformation Walkthrough */}
          {activeLead && (
            <div className="bg-white dark:bg-[#161b22] border border-slate-200 dark:border-slate-800 rounded-2xl p-5 shadow-xs space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-3 pb-3 border-b border-slate-100 dark:border-slate-800">
                <div className="flex items-center gap-2.5">
                  <Database className="w-5 h-5 text-indigo-600 dark:text-indigo-400" />
                  <div>
                    <h3 className="font-bold text-sm text-slate-900 dark:text-white">
                      Lead Pipeline Flow: {activeLead.raw.name}
                    </h3>
                    <p className="text-xs text-slate-500">
                      {activeLead.raw.category} · {activeLead.raw.city || activeLead.raw.address} · ID: <code>{activeLead.id}</code>
                    </p>
                  </div>
                </div>

                <div className="flex items-center gap-2">
                  <span className="text-xs font-bold px-2.5 py-0.5 rounded-full bg-indigo-100 dark:bg-indigo-950 text-indigo-700 dark:text-indigo-300">
                    {activeLead.priority || 'P3'} ({activeLead.finalScore || 0} pts)
                  </span>
                  <span className="text-xs font-bold px-2.5 py-0.5 rounded-full bg-emerald-100 dark:bg-emerald-950 text-emerald-700 dark:text-emerald-300 uppercase">
                    {activeLead.status}
                  </span>
                </div>

              </div>

              {/* Stage Blocks */}
              <div className="space-y-3">
                {/* 1. Raw Sourcing (Apify / Google Maps) */}
                <div className="border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden">
                  <div
                    onClick={() => toggleStageSection('raw_sourcing')}
                    className="p-3.5 bg-slate-50 dark:bg-slate-900/80 flex items-center justify-between cursor-pointer hover:bg-slate-100 dark:hover:bg-slate-800/80 transition"
                  >
                    <div className="flex items-center gap-2.5">
                      <span className="px-2 py-0.5 rounded-md text-[10px] font-bold bg-blue-100 text-blue-800 dark:bg-blue-950 dark:text-blue-300">
                        STAGE 1
                      </span>
                      <h4 className="text-xs font-bold text-slate-900 dark:text-white">
                        Raw Apify &amp; Places Discovery Sourcing
                      </h4>
                    </div>
                    <div className="flex items-center gap-2">
                      <button
                        onClick={(e) => {
                          e.stopPropagation();
                          copyJsonToClipboard(activeLead.raw, 'raw_sourcing');
                        }}
                        className="text-[11px] font-semibold text-indigo-600 hover:text-indigo-800 flex items-center gap-1"
                      >
                        {copiedId === 'raw_sourcing' ? <Check className="w-3 h-3 text-emerald-600" /> : <Copy className="w-3 h-3" />}
                        Copy Raw Payload
                      </button>
                      {expandedStageSections.raw_sourcing ? <ChevronDown className="w-4 h-4 text-slate-400" /> : <ChevronRight className="w-4 h-4 text-slate-400" />}
                    </div>
                  </div>

                  {expandedStageSections.raw_sourcing && (
                    <div className="p-4 bg-white dark:bg-slate-950 space-y-3 border-t border-slate-200 dark:border-slate-800 text-xs">
                      <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-[11px]">
                        <div className="p-2.5 bg-slate-50 dark:bg-slate-900 rounded-lg">
                          <span className="text-slate-400 block font-semibold">Place ID:</span>
                          <code className="text-indigo-600 dark:text-indigo-400 truncate block">{activeLead.placeId || activeLead.raw.placeId || 'Observed'}</code>
                        </div>
                        <div className="p-2.5 bg-slate-50 dark:bg-slate-900 rounded-lg">
                          <span className="text-slate-400 block font-semibold">Raw Rating &amp; Reviews:</span>
                          <span className="font-bold text-slate-800 dark:text-white">{activeLead.raw.rating || '—'} ★ ({activeLead.raw.userRatingsTotal || activeLead.raw.reviewsCount || 0} reviews)</span>
                        </div>
                        <div className="p-2.5 bg-slate-50 dark:bg-slate-900 rounded-lg">
                          <span className="text-slate-400 block font-semibold">Raw Phone:</span>
                          <span className="font-mono text-slate-800 dark:text-white">{activeLead.raw.phone || 'Not provided'}</span>
                        </div>
                        <div className="p-2.5 bg-slate-50 dark:bg-slate-900 rounded-lg">
                          <span className="text-slate-400 block font-semibold">Listed Website:</span>
                          <span className="truncate block text-slate-800 dark:text-white">{activeLead.raw.website || 'None'}</span>
                        </div>
                      </div>

                      <div className="space-y-2">
                        <span className="text-[10px] font-bold uppercase tracking-wider text-slate-400">Exact provider payload (before normalization)</span>
                        <div className="p-3 bg-slate-900 dark:bg-slate-950 rounded-xl text-slate-200 font-mono text-[11px] overflow-x-auto max-h-48 custom-scrollbar">
                          <pre>{JSON.stringify(activeLeadProviderPayload || { note: 'Provider payload is available in the matching Stage 1 event below.' }, null, 2)}</pre>
                        </div>
                        <span className="text-[10px] font-bold uppercase tracking-wider text-slate-400">Normalized RawLeadData passed downstream</span>
                        <div className="p-3 bg-slate-900 dark:bg-slate-950 rounded-xl text-slate-200 font-mono text-[11px] overflow-x-auto max-h-48 custom-scrollbar">
                          <pre>{JSON.stringify(activeLead.raw, null, 2)}</pre>
                        </div>
                      </div>
                    </div>
                  )}
                </div>

                {/* 2. Candidate selection and actions */}
                <div className="border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden">
                  <div onClick={() => toggleStageSection('selection')} className="p-3.5 bg-slate-50 dark:bg-slate-900/80 flex items-center justify-between cursor-pointer hover:bg-slate-100 dark:hover:bg-slate-800/80 transition">
                    <div className="flex items-center gap-2.5"><span className="px-2 py-0.5 rounded-md text-[10px] font-bold bg-indigo-100 text-indigo-800 dark:bg-indigo-950 dark:text-indigo-300">STAGE 2</span><h4 className="text-xs font-bold text-slate-900 dark:text-white">Candidate Selection, Gates &amp; Actions</h4></div>
                    {expandedStageSections.selection ? <ChevronDown className="w-4 h-4 text-slate-400" /> : <ChevronRight className="w-4 h-4 text-slate-400" />}
                  </div>
                  {expandedStageSections.selection && <div className="p-4 bg-white dark:bg-slate-950 space-y-3 border-t border-slate-200 dark:border-slate-800 text-xs">
                    <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-[11px]">
                      <div className="p-2.5 bg-slate-50 dark:bg-slate-900 rounded-lg"><span className="text-slate-400 block font-semibold">Verification</span><strong>{activeLead.raw.verificationStatus || 'unverified'}</strong></div>
                      <div className="p-2.5 bg-slate-50 dark:bg-slate-900 rounded-lg"><span className="text-slate-400 block font-semibold">Category Gate</span><strong>{activeLead.raw.categoryMatchStatus || 'unknown'}</strong></div>
                      <div className="p-2.5 bg-slate-50 dark:bg-slate-900 rounded-lg"><span className="text-slate-400 block font-semibold">Yield Band</span><strong>{activeLead.raw.yieldAssessment?.yieldBand || 'not evaluated'}</strong></div>
                      <div className="p-2.5 bg-slate-50 dark:bg-slate-900 rounded-lg"><span className="text-slate-400 block font-semibold">Selection Action</span><strong>{activeLead.raw.prequalificationStatus || activeLead.status}</strong></div>
                    </div>
                    <div className="p-3 bg-slate-900 dark:bg-slate-950 rounded-xl text-slate-200 font-mono text-[11px] overflow-x-auto max-h-56 custom-scrollbar"><pre>{JSON.stringify({ selection: { verificationStatus: activeLead.raw.verificationStatus, categoryMatchStatus: activeLead.raw.categoryMatchStatus, yieldAssessment: activeLead.raw.yieldAssessment, prequalificationStatus: activeLead.raw.prequalificationStatus }, sourceObservations: activeLead.raw.sourceObservations, providerPayloadAvailableInStage1Event: Boolean(activeLeadProviderPayload) }, null, 2)}</pre></div>
                  </div>}
                </div>

                {/* 3. Deep Enrichment & Tech Audit */}
                <div className="border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden">
                  <div
                    onClick={() => toggleStageSection('enrichment')}
                    className="p-3.5 bg-slate-50 dark:bg-slate-900/80 flex items-center justify-between cursor-pointer hover:bg-slate-100 dark:hover:bg-slate-800/80 transition"
                  >
                    <div className="flex items-center gap-2.5">
                      <span className="px-2 py-0.5 rounded-md text-[10px] font-bold bg-purple-100 text-purple-800 dark:bg-purple-950 dark:text-purple-300">
                        STAGE 3
                      </span>
                      <h4 className="text-xs font-bold text-slate-900 dark:text-white">
                        Deep Technical Enrichment &amp; HTML Audit
                      </h4>
                    </div>
                    <div className="flex items-center gap-2">
                      <button
                        onClick={(e) => {
                          e.stopPropagation();
                          copyJsonToClipboard(activeLead.enrichment, 'enrichment');
                        }}
                        className="text-[11px] font-semibold text-indigo-600 hover:text-indigo-800 flex items-center gap-1"
                      >
                        {copiedId === 'enrichment' ? <Check className="w-3 h-3 text-emerald-600" /> : <Copy className="w-3 h-3" />}
                        Copy Enrichment JSON
                      </button>
                      {expandedStageSections.enrichment ? <ChevronDown className="w-4 h-4 text-slate-400" /> : <ChevronRight className="w-4 h-4 text-slate-400" />}
                    </div>
                  </div>

                  {expandedStageSections.enrichment && (
                    <div className="p-4 bg-white dark:bg-slate-950 space-y-3 border-t border-slate-200 dark:border-slate-800 text-xs">
                      <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-[11px]">
                        <div className="p-2.5 bg-slate-50 dark:bg-slate-900 rounded-lg">
                          <span className="text-slate-400 block font-semibold">Website Quality:</span>
                          <span className="font-bold capitalize text-slate-800 dark:text-white">{activeLead.enrichment?.websiteQuality || 'Unknown'}</span>
                        </div>
                        <div className="p-2.5 bg-slate-50 dark:bg-slate-900 rounded-lg">
                          <span className="text-slate-400 block font-semibold">SSL &amp; Mobile:</span>
                          <span className="text-slate-800 dark:text-white">SSL: {activeLead.enrichment?.sslStatus || '—'} · Responsive: {activeLead.enrichment?.mobileDetectionStatus || '—'}</span>
                        </div>
                        <div className="p-2.5 bg-slate-50 dark:bg-slate-900 rounded-lg">
                          <span className="text-slate-400 block font-semibold">Detected Email:</span>
                          <span className="font-mono text-slate-800 dark:text-white">{activeLead.enrichment?.detectedEmail || 'Unverified'}</span>
                        </div>
                        <div className="p-2.5 bg-slate-50 dark:bg-slate-900 rounded-lg">
                          <span className="text-slate-400 block font-semibold">Audit Score:</span>
                          <span className="font-bold text-slate-800 dark:text-white">{activeLead.enrichment?.websiteAudit?.score || '—'}/100</span>
                        </div>
                      </div>

                      <div className="p-3 bg-slate-900 dark:bg-slate-950 rounded-xl text-slate-200 font-mono text-[11px] overflow-x-auto max-h-48 custom-scrollbar">
                        <pre>{JSON.stringify(activeLead.enrichment, null, 2)}</pre>
                      </div>
                    </div>
                  )}
                </div>

                {/* 4. Signal Harvesting & Review Intelligence */}
                <div className="border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden">
                  <div
                    onClick={() => toggleStageSection('signals')}
                    className="p-3.5 bg-slate-50 dark:bg-slate-900/80 flex items-center justify-between cursor-pointer hover:bg-slate-100 dark:hover:bg-slate-800/80 transition"
                  >
                    <div className="flex items-center gap-2.5">
                      <span className="px-2 py-0.5 rounded-md text-[10px] font-bold bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-300">
                        STAGE 4
                      </span>
                      <h4 className="text-xs font-bold text-slate-900 dark:text-white">
                        Harvested Signals &amp; Review Quotes Evidence ({activeLead.signalHarvest?.signals?.length || 0} signals)
                      </h4>
                    </div>
                    <div className="flex items-center gap-2">
                      <button
                        onClick={(e) => {
                          e.stopPropagation();
                          copyJsonToClipboard(activeLead.signalHarvest, 'signals');
                        }}
                        className="text-[11px] font-semibold text-indigo-600 hover:text-indigo-800 flex items-center gap-1"
                      >
                        {copiedId === 'signals' ? <Check className="w-3 h-3 text-emerald-600" /> : <Copy className="w-3 h-3" />}
                        Copy Signals JSON
                      </button>
                      {expandedStageSections.signals ? <ChevronDown className="w-4 h-4 text-slate-400" /> : <ChevronRight className="w-4 h-4 text-slate-400" />}
                    </div>
                  </div>

                  {expandedStageSections.signals && (
                    <div className="p-4 bg-white dark:bg-slate-950 space-y-3 border-t border-slate-200 dark:border-slate-800 text-xs">
                      <div className="space-y-2">
                        {(activeLead.signalHarvest?.signals || []).map((s, idx) => (
                          <div key={idx} className="p-3 bg-slate-50 dark:bg-slate-900 rounded-xl border border-slate-200 dark:border-slate-800 space-y-1">
                            <div className="flex items-center justify-between gap-2">
                              <div className="flex items-center gap-2">
                                <span className={`px-2 py-0.5 rounded-full text-[9px] font-bold uppercase ${
                                  s.kind === 'money' ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300' :
                                  s.kind === 'pain' ? 'bg-rose-100 text-rose-800 dark:bg-rose-950 dark:text-rose-300' :
                                  'bg-purple-100 text-purple-800 dark:bg-purple-950 dark:text-purple-300'
                                }`}>
                                  {s.kind}
                                </span>
                                <strong className="font-mono text-slate-900 dark:text-white">{s.type}</strong>
                              </div>
                              <span className="text-[11px] font-bold text-slate-500">Weight: +{s.weight}</span>
                            </div>
                            <p className="text-slate-700 dark:text-slate-300">{s.detail}</p>
                            <div className="text-[10px] text-slate-400 flex items-center justify-between pt-1">
                              <span>Source: {s.source}</span>
                              {s.freshness != null && <span>Freshness: {Math.round(s.freshness * 100)}%</span>}
                            </div>
                          </div>
                        ))}
                      </div>

                      <div className="p-3 bg-slate-900 dark:bg-slate-950 rounded-xl text-slate-200 font-mono text-[11px] overflow-x-auto max-h-48 custom-scrollbar">
                        <pre>{JSON.stringify(activeLead.signalHarvest, null, 2)}</pre>
                      </div>
                    </div>
                  )}
                </div>

                {/* 4. 4-Dimension Routing & Scoring */}
                <div className="border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden">
                  <div
                    onClick={() => toggleStageSection('routing')}
                    className="p-3.5 bg-slate-50 dark:bg-slate-900/80 flex items-center justify-between cursor-pointer hover:bg-slate-100 dark:hover:bg-slate-800/80 transition"
                  >
                    <div className="flex items-center gap-2.5">
                      <span className="px-2 py-0.5 rounded-md text-[10px] font-bold bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300">
                        STAGE 5
                      </span>
                      <h4 className="text-xs font-bold text-slate-900 dark:text-white">
                        4-Dimension Conservative Routing &amp; Arbiter Validation
                      </h4>
                    </div>
                    <div className="flex items-center gap-2">
                      <button
                        onClick={(e) => {
                          e.stopPropagation();
                          copyJsonToClipboard({ scoring: activeLead.scoring, arbiter: activeLead.arbiter }, 'routing');
                        }}
                        className="text-[11px] font-semibold text-indigo-600 hover:text-indigo-800 flex items-center gap-1"
                      >
                        {copiedId === 'routing' ? <Check className="w-3 h-3 text-emerald-600" /> : <Copy className="w-3 h-3" />}
                        Copy Routing JSON
                      </button>
                      {expandedStageSections.routing ? <ChevronDown className="w-4 h-4 text-slate-400" /> : <ChevronRight className="w-4 h-4 text-slate-400" />}
                    </div>
                  </div>

                  {expandedStageSections.routing && (
                    <div className="p-4 bg-white dark:bg-slate-950 space-y-3 border-t border-slate-200 dark:border-slate-800 text-xs">
                      <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-[11px] text-center">
                        <div className="p-2.5 bg-slate-50 dark:bg-slate-900 rounded-lg">
                          <span className="text-slate-400 block font-semibold uppercase text-[10px]">Identity Conf:</span>
                          <span className="font-bold text-slate-900 dark:text-white">{activeLead.identityConfidence != null ? `${activeLead.identityConfidence}%` : '—'}</span>
                        </div>
                        <div className="p-2.5 bg-slate-50 dark:bg-slate-900 rounded-lg">
                          <span className="text-slate-400 block font-semibold uppercase text-[10px]">Commercial Fit:</span>
                          <span className="font-bold text-emerald-600 dark:text-emerald-400">{activeLead.commercialFit != null ? `${activeLead.commercialFit}%` : '—'}</span>
                        </div>
                        <div className="p-2.5 bg-slate-50 dark:bg-slate-900 rounded-lg">
                          <span className="text-slate-400 block font-semibold uppercase text-[10px]">Pain Evidence:</span>
                          <span className="font-bold text-rose-600 dark:text-rose-400">{activeLead.painEvidence != null ? `${activeLead.painEvidence}%` : '—'}</span>
                        </div>
                        <div className="p-2.5 bg-slate-50 dark:bg-slate-900 rounded-lg">
                          <span className="text-slate-400 block font-semibold uppercase text-[10px]">Contact Ladder:</span>
                          <span className="font-bold text-indigo-600 dark:text-indigo-400">{activeLead.contactability || activeLead.contactabilityGrade || 'C0'}</span>
                        </div>
                      </div>

                      <div className="p-3 bg-slate-900 dark:bg-slate-950 rounded-xl text-slate-200 font-mono text-[11px] overflow-x-auto max-h-48 custom-scrollbar">
                        <pre>{JSON.stringify({ scoring: activeLead.scoring, arbiter: activeLead.arbiter }, null, 2)}</pre>
                      </div>
                    </div>
                  )}
                </div>

                {/* 5. Pitch Synthesis & Sequences */}
                <div className="border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden">
                  <div
                    onClick={() => toggleStageSection('pitch')}
                    className="p-3.5 bg-slate-50 dark:bg-slate-900/80 flex items-center justify-between cursor-pointer hover:bg-slate-100 dark:hover:bg-slate-800/80 transition"
                  >
                    <div className="flex items-center gap-2.5">
                      <span className="px-2 py-0.5 rounded-md text-[10px] font-bold bg-teal-100 text-teal-800 dark:bg-teal-950 dark:text-teal-300">
                        STAGE 6
                      </span>
                      <h4 className="text-xs font-bold text-slate-900 dark:text-white">
                        Synthesized 4-Touch Outreach Sequences (Days 0, 3, 8, 15)
                      </h4>
                    </div>
                    <div className="flex items-center gap-2">
                      <button
                        onClick={(e) => {
                          e.stopPropagation();
                          copyJsonToClipboard(activeLead.draft, 'pitch');
                        }}
                        className="text-[11px] font-semibold text-indigo-600 hover:text-indigo-800 flex items-center gap-1"
                      >
                        {copiedId === 'pitch' ? <Check className="w-3 h-3 text-emerald-600" /> : <Copy className="w-3 h-3" />}
                        Copy Draft JSON
                      </button>
                      {expandedStageSections.pitch ? <ChevronDown className="w-4 h-4 text-slate-400" /> : <ChevronRight className="w-4 h-4 text-slate-400" />}
                    </div>
                  </div>

                  {expandedStageSections.pitch && (
                    <div className="p-4 bg-white dark:bg-slate-950 space-y-3 border-t border-slate-200 dark:border-slate-800 text-xs">
                      {activeLead.draft?.sequence ? (
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                          {Object.entries(activeLead.draft.sequence).map(([touchKey, touchData]: [string, any]) => (
                            <div key={touchKey} className="p-3 bg-slate-50 dark:bg-slate-900 rounded-xl border border-slate-200 dark:border-slate-800 space-y-1">
                              <div className="flex items-center justify-between">
                                <span className="font-bold text-indigo-600 uppercase text-[10px]">
                                  {touchKey} (Day {touchData.delayDays})
                                </span>
                                {touchData.subject && <span className="text-[10.5px] text-slate-500 font-semibold truncate max-w-[160px]">{touchData.subject}</span>}
                              </div>
                              <p className="text-slate-700 dark:text-slate-300 text-[11px] whitespace-pre-wrap line-clamp-4">
                                {touchData.message}
                              </p>
                            </div>
                          ))}
                        </div>
                      ) : (
                        <p className="text-slate-500">No synthesized sequence generated yet.</p>
                      )}

                      <div className="p-3 bg-slate-900 dark:bg-slate-950 rounded-xl text-slate-200 font-mono text-[11px] overflow-x-auto max-h-48 custom-scrollbar">
                        <pre>{JSON.stringify(activeLead.draft, null, 2)}</pre>
                      </div>
                    </div>
                  )}
                </div>

                {/* 7. Actions, delivery, and operator outcomes */}
                <div className="border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden">
                  <div onClick={() => toggleStageSection('delivery')} className="p-3.5 bg-slate-50 dark:bg-slate-900/80 flex items-center justify-between cursor-pointer hover:bg-slate-100 dark:hover:bg-slate-800/80 transition">
                    <div className="flex items-center gap-2.5"><span className="px-2 py-0.5 rounded-md text-[10px] font-bold bg-rose-100 text-rose-800 dark:bg-rose-950 dark:text-rose-300">STAGE 7</span><h4 className="text-xs font-bold text-slate-900 dark:text-white">Actions, Delivery, Replies &amp; Operator Outcomes</h4></div>
                    {expandedStageSections.delivery ? <ChevronDown className="w-4 h-4 text-slate-400" /> : <ChevronRight className="w-4 h-4 text-slate-400" />}
                  </div>
                  {expandedStageSections.delivery && <div className="p-4 bg-white dark:bg-slate-950 space-y-3 border-t border-slate-200 dark:border-slate-800 text-xs">
                    <p className="text-slate-500">This view is event-backed. It shows the recorded actions for this lead; no event means that action has not occurred.</p>
                    <div className="p-3 bg-slate-900 dark:bg-slate-950 rounded-xl text-slate-200 font-mono text-[11px] overflow-x-auto max-h-56 custom-scrollbar"><pre>{JSON.stringify(filteredEvents.filter((event) => !event.leadId || event.leadId === activeLead.id).map((event) => ({ timestamp: event.timestamp, agent: event.agent, status: event.status, message: event.message, data: event.data })), null, 2)}</pre></div>
                  </div>}
                </div>
              </div>
            </div>
          )}

          {/* ============================================================
              5. RAW EVENT STREAM LOGS TABLE
              ============================================================ */}
          <div className="bg-white dark:bg-[#161b22] border border-slate-200 dark:border-slate-800 rounded-2xl p-5 shadow-xs space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3 pb-3 border-b border-slate-100 dark:border-slate-800">
              <div className="flex items-center gap-2">
                <ScrollText className="w-5 h-5 text-indigo-600 dark:text-indigo-400" />
                <h3 className="font-bold text-sm text-slate-900 dark:text-white">
                  Execution Trace &amp; Event Stream ({filteredEvents.length} records)
                </h3>
              </div>

              <span className="text-xs text-slate-500">
                Click any log event to inspect its complete raw JSON input/output payload.
              </span>
            </div>

            {filteredEvents.length === 0 ? (
              <div className="py-16 text-center text-slate-400 space-y-2">
                <AlertTriangle className="w-8 h-8 mx-auto text-amber-500/80" />
                <p className="text-sm font-semibold text-slate-700 dark:text-slate-300">No events matched the current filters</p>
                <p className="text-xs text-slate-500">Try broadening your search query or selecting "All Stages".</p>
              </div>
            ) : (
              <div className="space-y-2">
                {filteredEvents.map((evt) => {
                  const isExpanded = Boolean(expandedEventIds[evt.id]);

                  return (
                    <div
                      key={evt.id}
                      className="border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden transition hover:border-indigo-300 dark:hover:border-indigo-700"
                    >
                      <div
                        onClick={() => toggleEventExpand(evt.id)}
                        className="p-3 bg-slate-50/70 dark:bg-slate-900/60 flex flex-wrap items-center justify-between gap-2 cursor-pointer text-xs"
                      >
                        <div className="flex items-center gap-2.5 min-w-0">
                          {isExpanded ? <ChevronDown className="w-3.5 h-3.5 text-slate-400 shrink-0" /> : <ChevronRight className="w-3.5 h-3.5 text-slate-400 shrink-0" />}

                          <span className="font-mono text-[10.5px] text-slate-400 shrink-0">
                            {new Date(evt.timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })}
                          </span>

                          <span className="px-2 py-0.5 rounded text-[10px] font-bold uppercase bg-slate-200 dark:bg-slate-800 text-slate-800 dark:text-slate-200 shrink-0">
                            {evt.agent}
                          </span>

                          <span
                            className={`px-2 py-0.2 rounded text-[9.5px] font-bold uppercase shrink-0 ${
                              evt.status === 'completed'
                                ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300'
                                : evt.status === 'failed' || evt.status === 'rate_limited'
                                ? 'bg-rose-100 text-rose-800 dark:bg-rose-950 dark:text-rose-300'
                                : evt.status === 'started'
                                ? 'bg-blue-100 text-blue-800 dark:bg-blue-950 dark:text-blue-300'
                                : 'bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-300'
                            }`}
                          >
                            {evt.status}
                          </span>
                          {evt.data?.dataFlow?.kind && (
                            <span className="px-2 py-0.5 rounded text-[9.5px] font-bold uppercase bg-indigo-100 text-indigo-800 dark:bg-indigo-950 dark:text-indigo-300 shrink-0">
                              {String(evt.data.dataFlow.kind).replace(/_/g, ' ')}
                            </span>
                          )}

                          <p className="font-medium text-slate-800 dark:text-slate-200 truncate">
                            {evt.leadName ? <strong>[{evt.leadName}] </strong> : ''}
                            {evt.message}
                          </p>
                        </div>

                        <div className="flex items-center gap-3 shrink-0 text-[11px] text-slate-400">
                          {evt.latencyMs != null && <span>{evt.latencyMs}ms</span>}
                          {evt.costUsd != null && <span>${evt.costUsd.toFixed(4)}</span>}
                        </div>
                      </div>

                      {/* Expandable Raw JSON */}
                      {isExpanded && (
                        <div className="p-4 bg-slate-900 dark:bg-slate-950 border-t border-slate-800 text-[11px] font-mono space-y-2">
                          <div className="flex items-center justify-between text-slate-400 pb-1 border-b border-slate-800">
                            <span>Event ID: <code>{evt.id}</code></span>
                            <button
                              onClick={() => copyJsonToClipboard(evt, evt.id)}
                              className="text-indigo-400 hover:text-indigo-300 flex items-center gap-1 text-xs"
                            >
                              {copiedId === evt.id ? <Check className="w-3 h-3 text-emerald-400" /> : <Copy className="w-3 h-3" />}
                              Copy Event JSON
                            </button>
                          </div>
                          <div className="grid grid-cols-2 md:grid-cols-4 gap-2 text-[10px] text-slate-400 uppercase tracking-wide">
                            <span>Source: <strong className="text-slate-200">{evt.data?.dataFlow?.source || evt.agent}</strong></span>
                            <span>Stage: <strong className="text-slate-200">{evt.data?.dataFlow?.stage || 'execution'}</strong></span>
                            <span>Direction: <strong className="text-slate-200">{evt.data?.dataFlow?.direction || 'record'}</strong></span>
                            <span>Lead: <strong className="text-slate-200">{evt.leadId || 'run-wide'}</strong></span>
                          </div>
                          <div className="text-[10px] text-slate-400 uppercase tracking-wide">Complete raw event payload</div>
                          <pre className="text-slate-200 overflow-x-auto max-h-60 custom-scrollbar">
                            {JSON.stringify(evt, null, 2)}
                          </pre>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>

        {/* ============================================================
            6. FOOTER
            ============================================================ */}
        <div className="px-6 py-3 border-t border-slate-200 dark:border-slate-800 bg-white dark:bg-[#161b22] flex items-center justify-between shrink-0 text-xs text-slate-500">
          <span>
            Telemetry Engine Active · {filteredEvents.length} events logged · {availableLeads.length} leads in scope
          </span>
          <button
            onClick={onClose}
            className="px-4 py-1.5 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white font-bold transition shadow-xs"
          >
            Close Logs
          </button>
        </div>
      </div>
    </div>
  );
};
