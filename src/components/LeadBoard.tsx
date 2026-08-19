import React, { useState, useMemo, useEffect } from 'react';
import {
  Users,
  Search,
  CheckCircle,
  Send,
  Scale,
  ShieldAlert,
  Mail,
  MessageSquare,
  LayoutGrid,
  List as ListIcon,
  Filter,
  ArrowUpDown,
  Compass,
  Zap,
  TrendingUp,
  Award,
  Globe,
  Instagram,
  MapPin,
  CheckSquare,
  Square,
  RotateCcw,
  Check,
  ChevronLeft,
  ChevronRight,
  Clock,
  History,
  AlertTriangle,
  X,
} from 'lucide-react';
import { LeadRecord, LeadStatus, SalesPriority, LostReason, RunRecord } from '../types';

interface LeadBoardProps {
  leads: LeadRecord[];
  runs?: RunRecord[];
  onSelectLead: (leadId: string) => void;
  onApproveLead: (leadId: string) => void;
  onRejectLead: (leadId: string) => void;
  onSendLead: (leadId: string) => void;
  onBulkApprove?: (leadIds: string[]) => void;
  onBulkReject?: (leadIds: string[]) => void;
  onBulkSend?: (leadIds: string[]) => void;
  onUpdateOutcome?: (leadId: string, status: LeadStatus, lostReason?: string, notes?: string) => void;
  onFilteredLeadsChange?: (leads: LeadRecord[]) => void;
}

const STAGE_COLUMNS: {
  status: 'in_progress' | 'awaiting_approval' | 'approved_sent' | 'in_pipeline' | 'closed';
  label: string;
  badgeBg: string;
  text: string;
  desc: string;
  statuses: LeadStatus[];
}[] = [
  {
    status: 'in_progress',
    label: '1. Discovery & Audit',
    badgeBg: 'bg-[#E9EEF2]',
    text: 'text-[#5C7690]',
    desc: 'Auditing, scoring & forming angle…',
    statuses: ['found', 'enriching', 'enriched', 'intelligence_gathered', 'scoring', 'scored', 'arbitrating', 'arbitrated', 'drafting', 'drafted'],
  },
  {
    status: 'awaiting_approval',
    label: '2. Review & Approval',
    badgeBg: 'bg-[#F6ECDC]',
    text: 'text-[#A8763F]',
    desc: 'Pitch ready for human review',
    statuses: ['awaiting_approval', 'qualified_no_contact', 'verification_required'],
  },
  {
    status: 'approved_sent',
    label: '3. Approved / Outreach',
    badgeBg: 'bg-[#E9F0E9]',
    text: 'text-[#4B6B53]',
    desc: 'Cleared or dispatched outreach',
    statuses: ['approved', 'sent', 'contacted'],
  },
  {
    status: 'in_pipeline',
    label: '4. Active Pipeline',
    badgeBg: 'bg-[#EFE9F0]',
    text: 'text-[#7A6683]',
    desc: 'Replies, meetings & proposals',
    statuses: ['replied', 'interested', 'meeting_booked', 'proposal_sent'],
  },
  {
    status: 'closed',
    label: '5. Closed / Archive',
    badgeBg: 'bg-[#FAF8F4]',
    text: 'text-[#8C8478]',
    desc: 'Won, lost, nurture or passed',
    statuses: ['won', 'lost', 'nurture', 'rejected', 'not_interested', 'failed'],
  },
];

/**
 * Maps in-flight discovery & audit statuses to a 6-step progress indicator
 */
function getInFlightProgress(status: LeadStatus): { step: number; total: number; label: string; percent: number } {
  switch (status) {
    case 'found':
      return { step: 1, total: 6, label: 'Sourcing', percent: 16 };
    case 'enriching':
    case 'enriched':
      return { step: 2, total: 6, label: 'Tech & Web Audit', percent: 33 };
    case 'intelligence_gathered':
      return { step: 3, total: 6, label: 'Buyer Intelligence', percent: 50 };
    case 'scoring':
    case 'scored':
      return { step: 4, total: 6, label: '7-Dim Scoring', percent: 66 };
    case 'arbitrating':
    case 'arbitrated':
      return { step: 5, total: 6, label: 'Arbiter Validation', percent: 83 };
    case 'drafting':
    case 'drafted':
      return { step: 6, total: 6, label: 'Pitch Synthesis', percent: 95 };
    default:
      return { step: 1, total: 6, label: 'Processing', percent: 20 };
  }
}

export const LeadBoard: React.FC<LeadBoardProps> = ({
  leads,
  runs = [],
  onSelectLead,
  onApproveLead,
  onRejectLead,
  onSendLead,
  onBulkApprove,
  onBulkReject,
  onBulkSend,
  onUpdateOutcome,
  onFilteredLeadsChange,
}) => {
  // ----------------------------------------------------
  // Persistent State Initializers (URL + LocalStorage)
  // ----------------------------------------------------
  const getInitialState = () => {
    try {
      const searchParams = new URLSearchParams(window.location.search);
      const local = JSON.parse(localStorage.getItem('prospera_cockpit_view_state') || '{}');

      return {
        viewMode: (searchParams.get('view') as 'board' | 'table') || local.viewMode || 'board',
        searchQuery: searchParams.get('q') || local.searchQuery || '',
        priorityFilter: searchParams.get('priority') || local.priorityFilter || 'all',
        qualityFilter: searchParams.get('quality') || local.qualityFilter || 'all',
        stageFilter: searchParams.get('stage') || local.stageFilter || 'all',
        sortBy: (searchParams.get('sort') as any) || local.sortBy || 'score',
        selectedRunId: searchParams.get('runId') || local.selectedRunId || 'all',
      };
    } catch {
      return {
        viewMode: 'board' as const,
        searchQuery: '',
        priorityFilter: 'all',
        qualityFilter: 'all',
        stageFilter: 'all',
        sortBy: 'score' as const,
        selectedRunId: 'all',
      };
    }
  };

  const initial = getInitialState();
  const [viewMode, setViewMode] = useState<'board' | 'table'>(initial.viewMode);
  const [searchQuery, setSearchQuery] = useState(initial.searchQuery);
  const [priorityFilter, setPriorityFilter] = useState<string>(initial.priorityFilter);
  const [qualityFilter, setQualityFilter] = useState<string>(initial.qualityFilter);
  const [stageFilter, setStageFilter] = useState<string>(initial.stageFilter);
  const [confidenceFilter, setConfidenceFilter] = useState<'all' | 'high' | 'low'>('all');
  const [contactFilter, setContactFilter] = useState<'all' | 'ready' | 'missing'>('all');
  const [disagreementOnly, setDisagreementOnly] = useState(false);
  const [sortBy, setSortBy] = useState<'score' | 'confidence' | 'priority' | 'newest'>(initial.sortBy);
  const [selectedRunId, setSelectedRunId] = useState<string>(initial.selectedRunId);

  // Multi-select bulk state
  const [selectedLeadIds, setSelectedLeadIds] = useState<Set<string>>(new Set());
  const [showEmailPreview, setShowEmailPreview] = useState(false);
  const [emailDispatchEnabled, setEmailDispatchEnabled] = useState(false);

  // Table pagination state
  const [pageSize, setPageSize] = useState<number>(25);
  const [currentPage, setCurrentPage] = useState<number>(1);

  // Kanban column expand limits (for virtualization/scalability)
  const [colLimits, setColLimits] = useState<Record<string, number>>({
    in_progress: 20,
    awaiting_approval: 25,
    approved_sent: 20,
    in_pipeline: 20,
    closed: 20,
  });

  // Sync state to URL and LocalStorage
  useEffect(() => {
    const stateToSave = {
      viewMode,
      searchQuery,
      priorityFilter,
      qualityFilter,
      stageFilter,
      sortBy,
      selectedRunId,
    };
    localStorage.setItem('prospera_cockpit_view_state', JSON.stringify(stateToSave));

    const params = new URLSearchParams();
    if (viewMode !== 'board') params.set('view', viewMode);
    if (searchQuery) params.set('q', searchQuery);
    if (priorityFilter !== 'all') params.set('priority', priorityFilter);
    if (qualityFilter !== 'all') params.set('quality', qualityFilter);
    if (stageFilter !== 'all') params.set('stage', stageFilter);
    if (sortBy !== 'score') params.set('sort', sortBy);
    if (selectedRunId !== 'all') params.set('runId', selectedRunId);

    const newUrl = `${window.location.pathname}${params.toString() ? `?${params.toString()}` : ''}`;
    window.history.replaceState({}, '', newUrl);
  }, [viewMode, searchQuery, priorityFilter, qualityFilter, stageFilter, sortBy, selectedRunId]);

  // Reset pagination on filter change
  useEffect(() => {
    setCurrentPage(1);
  }, [searchQuery, priorityFilter, qualityFilter, stageFilter, sortBy, selectedRunId]);

  // ----------------------------------------------------
  // Filter and Sort Pipeline
  // ----------------------------------------------------
  const filteredAndSortedLeads = useMemo(() => {
    let result = leads.filter((lead) => {
      // 1. Run ID filter
      if (selectedRunId !== 'all' && lead.runId !== selectedRunId) {
        return false;
      }

      // 2. Search query match
      const query = searchQuery.trim().toLowerCase();
      const matchesSearch =
        query === '' ||
        lead.raw.name.toLowerCase().includes(query) ||
        lead.raw.address.toLowerCase().includes(query) ||
        (lead.raw.category && lead.raw.category.toLowerCase().includes(query)) ||
        (lead.raw.city && lead.raw.city.toLowerCase().includes(query)) ||
        (lead.raw.phone && lead.raw.phone.toLowerCase().includes(query)) ||
        (lead.raw.website && lead.raw.website.toLowerCase().includes(query)) ||
        (lead.raw.socialProfile?.handle && lead.raw.socialProfile.handle.toLowerCase().includes(query)) ||
        lead.raw.socialLinks?.some((link) => link.url.toLowerCase().includes(query) || link.platform.includes(query)) ||
        (lead.raw.socialDiscovery?.instagramHandle && lead.raw.socialDiscovery.instagramHandle.toLowerCase().includes(query)) ||
        (lead.buyerIntelligence?.likelyDecisionMakerRole && lead.buyerIntelligence.likelyDecisionMakerRole.toLowerCase().includes(query)) ||
        (lead.buyerIntelligence?.strongestSalesAngle && lead.buyerIntelligence.strongestSalesAngle.toLowerCase().includes(query));

      // 3. Priority filter
      const priority = lead.priority || lead.scoring?.priority || 'P3';
      const matchesPriority = priorityFilter === 'all' || priority === priorityFilter;

      // 4. Website quality filter
      const matchesQuality =
        qualityFilter === 'all' || lead.enrichment?.websiteQuality === qualityFilter;

      // 5. Stage filter
      const matchesStage =
        stageFilter === 'all' ||
        (stageFilter === 'action_needed' && lead.status === 'awaiting_approval') ||
        (stageFilter === 'pipeline' && ['replied', 'interested', 'meeting_booked', 'proposal_sent'].includes(lead.status)) ||
        lead.status === stageFilter;

      const confidence = lead.scoring?.evidenceConfidence ?? 0;
      const matchesConfidence = confidenceFilter === 'all' || (confidenceFilter === 'high' ? confidence >= 70 : confidence < 70);
      const hasContact = Boolean(lead.raw.phone || lead.raw.website || lead.raw.socialLinks?.length || lead.raw.socialProfile?.handle || lead.raw.socialDiscovery?.instagramHandle);
      const matchesContact = contactFilter === 'all' || (contactFilter === 'ready' ? hasContact : !hasContact);
      const matchesDisagreement = !disagreementOnly || Boolean(lead.arbiter && !lead.arbiter.agrees);

      return matchesSearch && matchesPriority && matchesQuality && matchesStage && matchesConfidence && matchesContact && matchesDisagreement;
    });

    result.sort((a, b) => {
      if (sortBy === 'score') {
        const scoreA = a.finalScore ?? a.scoring?.score ?? 0;
        const scoreB = b.finalScore ?? b.scoring?.score ?? 0;
        return scoreB - scoreA;
      }
      if (sortBy === 'confidence') {
        const confA = a.scoring?.evidenceConfidence ?? 0;
        const confB = b.scoring?.evidenceConfidence ?? 0;
        return confB - confA;
      }
      if (sortBy === 'priority') {
        const pOrder: Record<string, number> = { P1: 4, P2: 3, P3: 2, P4: 1, REJECT: 0 };
        const pA = pOrder[a.priority || a.scoring?.priority || 'P3'] ?? 2;
        const pB = pOrder[b.priority || b.scoring?.priority || 'P3'] ?? 2;
        return pB - pA;
      }
      // newest
      return new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime();
    });

    return result;
  }, [leads, selectedRunId, searchQuery, priorityFilter, qualityFilter, stageFilter, confidenceFilter, contactFilter, disagreementOnly, sortBy]);

  // Inform parent of current filtered queue for modal next/prev navigation
  useEffect(() => {
    if (onFilteredLeadsChange) {
      onFilteredLeadsChange(filteredAndSortedLeads);
    }
  }, [filteredAndSortedLeads, onFilteredLeadsChange]);

  const getStageGroup = (status: LeadStatus) => {
    for (const col of STAGE_COLUMNS) {
      if (col.statuses.includes(status)) {
        return col.status;
      }
    }
    return 'in_progress';
  };

  // ----------------------------------------------------
  // Multi-Select Helpers
  // ----------------------------------------------------
  const toggleSelectLead = (id: string, e: React.MouseEvent) => {
    e.stopPropagation();
    setSelectedLeadIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const selectAllVisible = () => {
    const visibleIds = filteredAndSortedLeads.map((l) => l.id);
    setSelectedLeadIds(new Set(visibleIds));
  };

  const selectAllP1 = () => {
    const p1Ids = filteredAndSortedLeads
      .filter((l) => (l.priority || l.scoring?.priority) === 'P1')
      .map((l) => l.id);
    setSelectedLeadIds(new Set(p1Ids));
  };

  const clearSelection = () => {
    setSelectedLeadIds(new Set());
  };

  // Table pagination slices
  const totalPages = Math.max(1, Math.ceil(filteredAndSortedLeads.length / pageSize));
  const paginatedTableLeads = useMemo(() => {
    const start = (currentPage - 1) * pageSize;
    return filteredAndSortedLeads.slice(start, start + pageSize);
  }, [filteredAndSortedLeads, currentPage, pageSize]);
  const selectedEmailLeads = useMemo(() => leads.filter((lead) => selectedLeadIds.has(lead.id) && lead.status === 'approved' && lead.draft?.channel === 'email'), [leads, selectedLeadIds]);

  return (
    <div className="bg-white border border-[#E6E0D4] rounded-3xl p-6 sm:p-7 shadow-sm relative" id="leads-board-panel">
      {/* Cockpit Header & Search Controls */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 pb-5 mb-5 border-b border-[#F0EBE0]">
        <div className="flex items-center gap-3.5">
          <div className="h-10 w-10 rounded-full bg-[#E9F0E9] border border-[#CDDCC9] flex items-center justify-center text-[#5B7F63]">
            <Compass className="h-5 w-5" strokeWidth={1.75} />
          </div>
          <div>
            <h3 className="text-[17px] font-serif font-medium text-[#2C2924] flex items-center gap-2">
              <span>Sales Intelligence Cockpit</span>
              <span className="text-[12.5px] text-[#8C8478] font-sans font-normal px-2 py-0.5 rounded-full bg-[#FAF8F4] border border-[#F0EBE0]">
                {filteredAndSortedLeads.length} leads
              </span>
            </h3>
            <p className="text-[12.5px] text-[#8C8478] mt-0.5">
              Ranked prospects with evidence-backed triggers, decision-maker archetypes, and closing angles.
            </p>
          </div>
        </div>

        {/* View Switcher & Search Bar */}
        <div className="flex flex-wrap items-center gap-2">
          {/* Run History Selector */}
          {runs && runs.length > 0 && (
            <div className="relative flex items-center">
              <History className="h-3.5 w-3.5 absolute left-3 text-[#B3AA9C] pointer-events-none" />
              <select
                value={selectedRunId}
                onChange={(e) => setSelectedRunId(e.target.value)}
                className="bg-[#FAF8F4] border border-[#E6E0D4] rounded-full pl-8 pr-4 py-1.5 text-[12px] text-[#58524A] focus:outline-none focus:border-[#5B7F63] transition-colors cursor-pointer max-w-[200px] truncate"
                title="Filter by search run batch"
              >
                <option value="all">All Search Runs ({leads.length})</option>
                {runs.map((r) => {
                  const runLeadsCount = leads.filter((l) => l.runId === r.id).length;
                  return (
                    <option key={r.id} value={r.id}>
                      {r.category} ({r.city}) · {runLeadsCount} leads
                    </option>
                  );
                })}
              </select>
            </div>
          )}

          <div className="relative">
            <Search className="h-3.5 w-3.5 absolute left-3.5 top-1/2 -translate-y-1/2 text-[#B3AA9C]" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search business, city, phone, social…"
              aria-label="Search leads by business, location, contact, social profile, or sales angle"
              className="bg-[#FAF8F4] border border-[#E6E0D4] rounded-full pl-9 pr-3.5 py-1.5 text-[12.5px] text-[#2C2924] placeholder-[#B3AA9C] focus:outline-none focus:border-[#5B7F63] w-44 sm:w-52 transition-colors"
            />
          </div>

          <div className="flex items-center bg-[#FAF8F4] border border-[#E6E0D4] rounded-full p-0.5">
            <button
              onClick={() => setViewMode('board')}
              className={`p-1.5 rounded-full transition-colors ${
                viewMode === 'board' ? 'bg-white shadow-xs text-[#2C2924]' : 'text-[#8C8478] hover:text-[#2C2924]'
              }`}
              title="Board View"
            >
              <LayoutGrid className="h-4 w-4" />
            </button>
            <button
              onClick={() => setViewMode('table')}
              className={`p-1.5 rounded-full transition-colors ${
                viewMode === 'table' ? 'bg-white shadow-xs text-[#2C2924]' : 'text-[#8C8478] hover:text-[#2C2924]'
              }`}
              title="Table View"
            >
              <ListIcon className="h-4 w-4" />
            </button>
          </div>
        </div>
      </div>

      {/* Filter Chips Bar */}
      <div className="flex flex-wrap items-center justify-between gap-2.5 pb-4 mb-4 border-b border-[#F0EBE0] text-[12px]">
        <div className="flex flex-wrap items-center gap-2">
          {/* Priority filter */}
          <select
            value={priorityFilter}
            onChange={(e) => setPriorityFilter(e.target.value)}
            className="bg-[#FAF8F4] border border-[#E6E0D4] rounded-lg px-2.5 py-1 text-[#58524A] focus:outline-none focus:border-[#5B7F63]"
          >
            <option value="all">All Priorities (P1-P4)</option>
            <option value="P1">Priority P1 (Immediate)</option>
            <option value="P2">Priority P2 (Strong)</option>
            <option value="P3">Priority P3 (Nurture)</option>
            <option value="P4">Priority P4 (Low)</option>
            <option value="REJECT">Disqualified / Reject</option>
          </select>

          <select aria-label="Filter by evidence confidence" value={confidenceFilter} onChange={(e) => setConfidenceFilter(e.target.value as 'all' | 'high' | 'low')} className="bg-[#FAF8F4] border border-[#E6E0D4] rounded-lg px-2.5 py-1 text-[#58524A] focus:outline-none focus:border-[#5B7F63]">
            <option value="all">All Confidence</option>
            <option value="high">High Evidence (70+)</option>
            <option value="low">Needs Evidence (&lt;70)</option>
          </select>

          <select aria-label="Filter by contact readiness" value={contactFilter} onChange={(e) => setContactFilter(e.target.value as 'all' | 'ready' | 'missing')} className="bg-[#FAF8F4] border border-[#E6E0D4] rounded-lg px-2.5 py-1 text-[#58524A] focus:outline-none focus:border-[#5B7F63]">
            <option value="all">All Contactability</option>
            <option value="ready">Has Contact Path</option>
            <option value="missing">Missing Contact Path</option>
          </select>

          <label className="flex items-center gap-1.5 text-[#58524A] px-1 cursor-pointer">
            <input type="checkbox" checked={disagreementOnly} onChange={(e) => setDisagreementOnly(e.target.checked)} className="accent-[#7A6683]" />
            Arbiter disagreements
          </label>

          {/* Website Quality */}
          <select
            value={qualityFilter}
            onChange={(e) => setQualityFilter(e.target.value)}
            className="bg-[#FAF8F4] border border-[#E6E0D4] rounded-lg px-2.5 py-1 text-[#58524A] focus:outline-none focus:border-[#5B7F63]"
          >
            <option value="all">All Website Statuses</option>
            <option value="none">No Website (Prime)</option>
            <option value="poor">Poor / Outdated</option>
            <option value="decent">Decent</option>
            <option value="good">Good</option>
            <option value="excellent">Excellent</option>
          </select>

          {/* Pipeline Stage */}
          <select
            value={stageFilter}
            onChange={(e) => setStageFilter(e.target.value)}
            className="bg-[#FAF8F4] border border-[#E6E0D4] rounded-lg px-2.5 py-1 text-[#58524A] focus:outline-none focus:border-[#5B7F63]"
          >
            <option value="all">All Pipeline Stages</option>
            <option value="action_needed">Action Needed (Waiting Review)</option>
            <option value="pipeline">Active Pipeline (Replied/Meetings)</option>
            <option value="approved">Approved</option>
            <option value="sent">Sent / Contacted</option>
            <option value="won">Won Deals</option>
            <option value="lost">Lost</option>
          </select>
        </div>

        {/* Sort By & Selection Count */}
        <div className="flex items-center gap-3">
          {selectedLeadIds.size > 0 && (
            <button
              onClick={clearSelection}
              className="text-[11.5px] text-[#A85F4F] hover:underline flex items-center gap-1"
            >
              <RotateCcw className="h-3 w-3" /> Clear ({selectedLeadIds.size})
            </button>
          )}

          <div className="flex items-center gap-1.5 text-[#8C8478]">
            <ArrowUpDown className="h-3.5 w-3.5" />
            <span>Sort by:</span>
            <select
              value={sortBy}
              onChange={(e) => setSortBy(e.target.value as any)}
              className="bg-transparent font-medium text-[#2C2924] focus:outline-none cursor-pointer"
            >
              <option value="score">Highest Opportunity</option>
              <option value="confidence">Highest Confidence</option>
              <option value="priority">Priority (P1 → REJECT)</option>
              <option value="newest">Newest First</option>
            </select>
          </div>
        </div>
      </div>

      {/* Floating Bulk Actions Bar when items selected */}
      {selectedLeadIds.size > 0 && (
        <div className="sticky top-[80px] z-20 mb-4 p-3 bg-[#2C2924] text-white rounded-2xl shadow-lg flex flex-wrap items-center justify-between gap-3 animate-fade-in">
          <div className="flex items-center gap-3">
            <span className="text-[13px] font-medium bg-[#4A453E] px-2.5 py-1 rounded-full">
              {selectedLeadIds.size} {selectedLeadIds.size === 1 ? 'lead' : 'leads'} selected
            </span>
            <div className="hidden sm:flex items-center gap-2 text-[11.5px] text-[#D8D2C7]">
              <button onClick={selectAllVisible} className="hover:text-white underline">
                Select visible ({filteredAndSortedLeads.length})
              </button>
              <span>·</span>
              <button onClick={selectAllP1} className="hover:text-white underline">
                Select all P1
              </button>
            </div>
          </div>

          <div className="flex items-center gap-2">
            {onBulkApprove && (
              <button
                onClick={() => {
                  onBulkApprove(Array.from(selectedLeadIds));
                  clearSelection();
                }}
                className="px-3 py-1.5 rounded-full text-[12px] font-medium bg-[#5B7F63] hover:bg-[#4B6B53] text-white flex items-center gap-1.5 transition-colors shadow-xs"
              >
                <Check className="h-3.5 w-3.5" /> Approve ({selectedLeadIds.size})
              </button>
            )}

            {onBulkReject && (
              <button
                onClick={() => {
                  onBulkReject(Array.from(selectedLeadIds));
                  clearSelection();
                }}
                className="px-3 py-1.5 rounded-full text-[12px] font-medium bg-[#4A453E] hover:bg-[#5C554D] text-[#E8BDB5] flex items-center gap-1.5 transition-colors"
              >
                Pass / Reject ({selectedLeadIds.size})
              </button>
            )}

            {onBulkSend && (
              <button
                onClick={() => {
                  setShowEmailPreview(true);
                }}
                className="px-3 py-1.5 rounded-full text-[12px] font-medium bg-[#5C7690] hover:bg-[#48637F] text-white flex items-center gap-1.5 transition-colors shadow-xs"
              >
                <Mail className="h-3.5 w-3.5" /> Preview Emails ({selectedEmailLeads.length})
              </button>
            )}

            <button
              onClick={clearSelection}
              className="p-1.5 text-[#B3AA9C] hover:text-white transition-colors"
              title="Clear selection"
            >
              <RotateCcw className="h-4 w-4" />
            </button>
          </div>
        </div>
      )}

      {filteredAndSortedLeads.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-[#D9D1C3] bg-[#FAF8F4] px-6 py-14 text-center">
          <Filter className="mx-auto h-7 w-7 text-[#B3AA9C]" />
          <h4 className="mt-3 text-[15px] font-serif text-[#2C2924]">{leads.length === 0 ? 'No leads discovered yet' : 'No leads match these filters'}</h4>
          <p className="mt-1 text-[12.5px] text-[#8C8478]">{leads.length === 0 ? 'Start a search to build your review queue.' : 'Try clearing a filter or broadening your search.'}</p>
          {leads.length > 0 && <button type="button" onClick={() => { setSearchQuery(''); setPriorityFilter('all'); setQualityFilter('all'); setStageFilter('all'); setConfidenceFilter('all'); setContactFilter('all'); setDisagreementOnly(false); }} className="mt-4 rounded-full bg-[#5B7F63] px-4 py-2 text-[12px] font-semibold text-white hover:bg-[#4B6B53]">Clear filters</button>}
        </div>
      ) : viewMode === 'board' ? (
        <div className="grid grid-cols-1 md:grid-cols-3 lg:grid-cols-5 gap-4 items-start">
          {STAGE_COLUMNS.map((col) => {
            const allColumnLeads = filteredAndSortedLeads.filter((l) => getStageGroup(l.status) === col.status);
            const limit = colLimits[col.status] || 25;
            const columnLeads = allColumnLeads.slice(0, limit);
            const hasMore = allColumnLeads.length > limit;

            return (
              <div
                key={col.status}
                className="bg-[#FAF8F4] rounded-2xl p-4 border border-[#EFEBE4] flex flex-col min-h-[500px]"
              >
                {/* Column Header */}
                <div className="flex items-center justify-between pb-3 mb-3 border-b border-[#EAE4D9]">
                  <div>
                    <span className={`text-[13.5px] font-bold block ${col.text}`}>{col.label}</span>
                    <span className="text-[11px] text-[#8C8478] block mt-0.5">{col.desc}</span>
                  </div>
                  <span className="text-[11.5px] font-bold px-2.5 py-0.5 rounded-full bg-white border border-[#E6E0D4] text-[#58524A] shadow-xs">
                    {allColumnLeads.length}
                  </span>
                </div>

                {/* Lead Cards List */}
                <div className="space-y-3 flex-1 overflow-y-auto max-h-[calc(100vh-260px)] pr-1 custom-scrollbar">
                  {allColumnLeads.length === 0 ? (
                    <div className="text-center py-8 text-[#B3AA9C] text-[11.5px] italic">No leads in stage</div>
                  ) : (
                    columnLeads.map((lead) => {
                      const finalScore = lead.finalScore ?? lead.scoring?.score ?? 0;
                      const priority = lead.priority || lead.scoring?.priority || 'P3';
                      const confidence = lead.scoring?.evidenceConfidence;
                      const isSynthetic = Boolean(lead.raw?.isSynthetic || lead.isSynthetic);
                      const hasDisagreement = lead.arbiter && !lead.arbiter.agrees;
                      const isSelected = selectedLeadIds.has(lead.id);

                      // In-flight progress calculation for Column 1
                      const inFlight = col.status === 'in_progress' ? getInFlightProgress(lead.status) : null;

                      // One line why this is a prospect
                      const whyProspect =
                        lead.buyerIntelligence?.strongestSalesAngle ||
                        (lead.enrichment?.commercialGaps?.[0]) ||
                        lead.enrichment?.summary ||
                        lead.scoring?.reasoning ||
                        'Evaluating sales opportunity…';

                      return (
                        <div
                          key={lead.id}
                          onClick={() => onSelectLead(lead.id)}
                          className={`bg-white p-3 rounded-xl border shadow-xs transition-all cursor-pointer space-y-2 group relative ${
                            isSelected
                              ? 'border-[#5B7F63] ring-1 ring-[#5B7F63]/30 bg-[#F9FAF8]'
                              : 'border-[#E6E0D4] hover:border-[#5B7F63]'
                          }`}
                        >
                          {/* Top Row: Checkbox + Name + Priority + Score */}
                          <div className="flex items-start justify-between gap-2">
                            <div className="flex items-start gap-2 flex-1 min-w-0">
                              <button
                                onClick={(e) => toggleSelectLead(lead.id, e)}
                                className={`mt-0.5 p-0.5 rounded transition-colors ${
                                  isSelected ? 'text-[#5B7F63]' : 'text-[#D8D2C7] group-hover:text-[#8C8478]'
                                }`}
                                title={isSelected ? 'Deselect lead' : 'Select lead for bulk action'}
                              >
                                {isSelected ? (
                                  <CheckSquare className="h-4 w-4 fill-[#E9F0E9]" />
                                ) : (
                                  <Square className="h-4 w-4" />
                                )}
                              </button>

                              <div className="flex-1 min-w-0">
                                <h4 className="text-[13px] font-medium text-[#2C2924] truncate group-hover:text-[#4B6B53] transition-colors">
                                  {lead.raw.name}
                                </h4>
                                <p className="text-[11px] text-[#8C8478] truncate">
                                  {lead.raw.category || 'Local Business'} · {lead.raw.city || lead.raw.address.split(',')[0]}
                                </p>
                                {lead.raw.commercialEligibility && lead.raw.commercialEligibility !== 'eligible' && (
                                  <p className="text-[10px] text-[#A8763F] truncate mt-0.5">
                                    {lead.raw.commercialEligibility === 'needs_review' ? 'Eligibility review required' : 'Excluded entity'}
                                  </p>
                                )}
                              </div>
                            </div>

                            {/* Score & Priority Badges */}
                            <div className="flex flex-col items-end shrink-0">
                              <div className="flex items-center gap-1">
                                <span
                                  className={`px-1.5 py-0.5 rounded text-[9.5px] font-bold ${
                                    priority === 'P1'
                                      ? 'bg-[#E9F0E9] text-[#4B6B53] border border-[#CDDCC9]'
                                      : priority === 'P2'
                                      ? 'bg-[#E9EEF2] text-[#5C7690] border border-[#CAD8E2]'
                                      : priority === 'P3'
                                      ? 'bg-[#F6ECDC] text-[#A8763F]'
                                      : 'bg-[#F4F1EA] text-[#8C8478]'
                                  }`}
                                >
                                  {priority}
                                </span>
                                {finalScore > 0 && (
                                  <div
                                    className={`px-1.5 py-0.5 rounded-full text-[11px] font-semibold ${
                                      finalScore >= 75
                                        ? 'bg-[#E9F0E9] text-[#4B6B53]'
                                        : finalScore >= 50
                                        ? 'bg-[#F6ECDC] text-[#A8763F]'
                                        : 'bg-[#F4F1EA] text-[#8C8478]'
                                    }`}
                                  >
                                    {finalScore}
                                  </div>
                                )}
                              </div>
                              {confidence !== undefined && (
                                <span className="text-[9px] text-[#B3AA9C] mt-0.5">{confidence}% conf</span>
                              )}
                            </div>
                          </div>

                          {/* Gap 1 Fix: In-Flight Micro-Progress Indicator for Column 1 */}
                          {inFlight && (
                            <div className="bg-[#FAF8F4] p-2 rounded-lg border border-[#EAE4D9] space-y-1.5">
                              <div className="flex items-center justify-between text-[10px]">
                                <span className="font-semibold text-[#5C7690] flex items-center gap-1">
                                  <span className="h-1.5 w-1.5 rounded-full bg-[#5C7690] animate-pulse"></span>
                                  Step {inFlight.step}/6: {inFlight.label}
                                </span>
                                <span className="text-[#8C8478] font-mono">{inFlight.percent}%</span>
                              </div>
                              <div className="grid grid-cols-6 gap-1 h-1.5 w-full">
                                {[1, 2, 3, 4, 5, 6].map((st) => (
                                  <div
                                    key={st}
                                    className={`rounded-full transition-all duration-300 ${
                                      st < inFlight.step
                                        ? 'bg-[#5B7F63]'
                                        : st === inFlight.step
                                        ? 'bg-[#5C7690] animate-pulse'
                                        : 'bg-[#E6E0D4]'
                                    }`}
                                  />
                                ))}
                              </div>
                            </div>
                          )}

                          {/* One-Line "Why This is a Prospect" Callout */}
                          <p className="text-[11.5px] text-[#4A453E] line-clamp-2 leading-tight bg-[#FAF8F4] p-1.5 rounded-md border border-[#F0EBE0] italic">
                            "{whyProspect}"
                          </p>

                          {/* Badges: Website Status, Discovery Source, Decision Maker, Channel */}
                          <div className="flex flex-wrap items-center gap-1 text-[10px]">
                            {lead.raw.socialDiscovery?.discoverySource === 'web_search' && (
                              <span
                                className="px-1.5 py-0.5 rounded-full bg-[#EDE9FE] text-[#6D28D9] border border-[#DDD6FE] flex items-center gap-0.5 font-medium"
                                title="Discovered via Organic Web Search"
                              >
                                <Globe className="h-2.5 w-2.5" /> Web Search
                              </span>
                            )}
                            {lead.raw.socialDiscovery?.discoverySource === 'social_first' && (
                              <span
                                className="px-1.5 py-0.5 rounded-full bg-[#FCE7F3] text-[#BE185D] border border-[#FBCFE8] flex items-center gap-0.5 font-medium"
                                title="Discovered via Social Media"
                              >
                                <Instagram className="h-2.5 w-2.5" /> Social
                              </span>
                            )}
                            {lead.raw.socialLinks?.map((link) => (
                              <a key={`${link.platform}:${link.url}`} href={link.url} target="_blank" rel="noreferrer" className="px-1.5 py-0.5 rounded-full bg-[#FCE7F3] text-[#BE185D] border border-[#FBCFE8] flex items-center gap-0.5 font-medium" title={`Directory ${link.platform} page`}>
                                {link.platform === 'facebook' ? 'Facebook' : link.platform.charAt(0).toUpperCase() + link.platform.slice(1)}
                              </a>
                            ))}
                            {lead.enrichment?.websiteQuality && (
                              <span
                                className={`px-2 py-0.5 rounded-full capitalize font-medium ${
                                  lead.enrichment.websiteQuality === 'none'
                                    ? 'bg-[#F6ECDC] text-[#A8763F]'
                                    : lead.enrichment.websiteQuality === 'poor'
                                    ? 'bg-[#F5E9E5] text-[#A85F4F]'
                                    : 'bg-[#FAF8F4] text-[#8C8478]'
                                }`}
                              >
                                {lead.enrichment.websiteQuality === 'none' ? 'No Site' : `Site: ${lead.enrichment.websiteQuality}`}
                              </span>
                            )}

                            {lead.buyerIntelligence?.likelyDecisionMakerRole && (
                              <span className="px-2 py-0.5 rounded-full bg-[#E6F3F7] text-[#3B7A8C] capitalize truncate max-w-[110px]">
                                {lead.buyerIntelligence.likelyDecisionMakerRole}
                              </span>
                            )}

                            {lead.draft?.channel && (
                              <span className="px-1.5 py-0.5 rounded-full bg-[#E9EEF2] text-[#5C7690] flex items-center gap-0.5">
                                {lead.draft.channel === 'whatsapp' ? (
                                  <MessageSquare className="h-2.5 w-2.5" />
                                ) : (
                                  <Mail className="h-2.5 w-2.5" />
                                )}
                                {lead.draft.channel}
                              </span>
                            )}

                            {hasDisagreement && (
                              <span className="px-1.5 py-0.5 rounded-full bg-[#EFE9F0] text-[#7A6683] flex items-center gap-0.5">
                                <Scale className="h-2.5 w-2.5" /> Rev
                              </span>
                            )}
                          </div>

                          {/* Gap 7 Fix: Prominent Disagreement Banner at Decision Point */}
                          {hasDisagreement && (
                            <div className="p-2 rounded-lg bg-[#FAF5FF] border border-[#E9D5FF] text-[10.5px] text-[#6B21A8] space-y-0.5">
                              <div className="flex items-center gap-1 font-semibold">
                                <Scale className="h-3 w-3 text-[#7E22CE]" />
                                <span>Arbiter Overruled Scoring</span>
                              </div>
                              <p className="line-clamp-2 text-[#581C87] text-[10px] leading-tight">
                                Adjusted to {lead.arbiter?.adjustedScore || lead.finalScore} pts: "{lead.arbiter?.reasoning}"
                              </p>
                            </div>
                          )}

                          {/* Quick Action Footer */}
                          {lead.status === 'awaiting_approval' && (
                            <div className="pt-2 border-t border-[#F0EBE0] flex items-center gap-1.5">
                              <button
                                onClick={(e) => {
                                  e.stopPropagation();
                                  onRejectLead(lead.id);
                                }}
                                className="flex-1 py-1 px-2 rounded-full text-[10.5px] font-medium text-[#A85F4F] bg-[#F5E9E5] hover:bg-[#efdcd6] transition-colors"
                              >
                                Pass
                              </button>
                              <button
                                onClick={(e) => {
                                  e.stopPropagation();
                                  if (!isSynthetic) onApproveLead(lead.id);
                                }}
                                disabled={isSynthetic}
                                className={`flex-1 py-1 px-2 rounded-full text-[10.5px] font-medium transition-colors ${
                                  isSynthetic
                                    ? 'bg-[#F4F1EA] text-[#B3AA9C] cursor-not-allowed'
                                    : 'bg-[#5B7F63] hover:bg-[#4B6B53] text-white'
                                }`}
                              >
                                Approve
                              </button>
                            </div>
                          )}

                          {lead.status === 'approved' && (
                            <button
                              onClick={(e) => {
                                e.stopPropagation();
                                if (!isSynthetic) onSendLead(lead.id);
                              }}
                              disabled={isSynthetic}
                              className="w-full py-1 px-2 rounded-full text-[10.5px] font-medium bg-[#5C7690] hover:bg-[#48637F] text-white flex items-center justify-center gap-1 transition-colors"
                            >
                              <Send className="h-2.5 w-2.5" />
                              Send Outreach
                            </button>
                          )}
                        </div>
                      );
                    })
                  )}

                  {/* Load more button for column scalability */}
                  {hasMore && (
                    <button
                      onClick={() =>
                        setColLimits((prev) => ({
                          ...prev,
                          [col.status]: (prev[col.status] || 25) + 25,
                        }))
                      }
                      className="w-full py-1.5 text-[11px] font-medium text-[#5B7F63] bg-white border border-[#E6E0D4] rounded-lg hover:bg-[#FAF8F4] transition-colors"
                    >
                      Show {allColumnLeads.length - limit} more cards
                    </button>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      ) : (
        /* Table View */
        <div className="space-y-4">
          <div className="overflow-x-auto">
            <table className="w-full text-left text-[12.5px]">
              <thead>
                <tr className="border-b border-[#F0EBE0] text-[#8C8478] text-[11px] uppercase tracking-wider">
                  <th className="py-2.5 px-3 w-8">
                    <button
                      onClick={selectedLeadIds.size === paginatedTableLeads.length ? clearSelection : selectAllVisible}
                      className="p-0.5 text-[#8C8478] hover:text-[#2C2924]"
                    >
                      {selectedLeadIds.size > 0 && selectedLeadIds.size === paginatedTableLeads.length ? (
                        <CheckSquare className="h-3.5 w-3.5 text-[#5B7F63]" />
                      ) : (
                        <Square className="h-3.5 w-3.5" />
                      )}
                    </button>
                  </th>
                  <th className="py-2.5 px-3">Business</th>
                  <th className="py-2.5 px-3">Category</th>
                  <th className="py-2.5 px-3">Priority / Score</th>
                  <th className="py-2.5 px-3">Confidence</th>
                  <th className="py-2.5 px-3">Website Gap</th>
                  <th className="py-2.5 px-3">Decision Maker</th>
                  <th className="py-2.5 px-3">Stage</th>
                  <th className="py-2.5 px-3 text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#F0EBE0]">
                {paginatedTableLeads.map((lead) => {
                  const finalScore = lead.finalScore ?? lead.scoring?.score ?? 0;
                  const priority = lead.priority || lead.scoring?.priority || 'P3';
                  const isSelected = selectedLeadIds.has(lead.id);

                  return (
                    <tr
                      key={lead.id}
                      onClick={() => onSelectLead(lead.id)}
                      className={`hover:bg-[#FAF8F4] transition-colors cursor-pointer ${
                        isSelected ? 'bg-[#F9FAF8]' : ''
                      }`}
                    >
                      <td className="py-3 px-3">
                        <button
                          onClick={(e) => toggleSelectLead(lead.id, e)}
                          className={`p-0.5 rounded transition-colors ${
                            isSelected ? 'text-[#5B7F63]' : 'text-[#D8D2C7] hover:text-[#8C8478]'
                          }`}
                        >
                          {isSelected ? (
                            <CheckSquare className="h-4 w-4 fill-[#E9F0E9]" />
                          ) : (
                            <Square className="h-4 w-4" />
                          )}
                        </button>
                      </td>
                      <td className="py-3 px-3 font-medium text-[#2C2924]">
                        <div className="flex items-center gap-1.5">
                          <span>{lead.raw.name}</span>
                          {lead.raw.socialDiscovery?.discoverySource === 'web_search' && (
                            <span className="px-1.5 py-0.2 rounded text-[9.5px] font-semibold bg-[#EDE9FE] text-[#6D28D9] border border-[#DDD6FE]">
                              Web
                            </span>
                          )}
                          {lead.raw.socialDiscovery?.discoverySource === 'social_first' && (
                            <span className="px-1.5 py-0.2 rounded text-[9.5px] font-semibold bg-[#FCE7F3] text-[#BE185D] border border-[#FBCFE8]">
                              Social
                            </span>
                          )}
                        </div>
                        <div className="text-[11px] text-[#8C8478]">{lead.raw.city || lead.raw.address}</div>
                      </td>
                      <td className="py-3 px-3 text-[#58524A]">{lead.raw.category || 'Local Business'}</td>
                      <td className="py-3 px-3">
                        <div className="flex items-center gap-1.5">
                          <span className="px-1.5 py-0.5 rounded text-[10px] font-bold bg-[#E9F0E9] text-[#4B6B53]">
                            {priority}
                          </span>
                          <span className="font-semibold text-[#2C2924]">{finalScore}</span>
                        </div>
                      </td>
                      <td className="py-3 px-3 text-[#8C8478]">
                        {lead.scoring?.evidenceConfidence ? `${lead.scoring.evidenceConfidence}%` : '—'}
                      </td>
                      <td className="py-3 px-3 capitalize">
                        {lead.enrichment?.websiteQuality || (lead.raw.website ? 'audited' : 'none')}
                      </td>
                      <td className="py-3 px-3 text-[#3B7A8C] capitalize">
                        {lead.buyerIntelligence?.likelyDecisionMakerRole || 'Owner / Manager'}
                      </td>
                      <td className="py-3 px-3">
                        <span className="px-2 py-0.5 rounded-full text-[11px] bg-[#FAF8F4] border border-[#E6E0D4] text-[#58524A] capitalize">
                          {lead.status.replace('_', ' ')}
                        </span>
                      </td>
                      <td className="py-3 px-3 text-right">
                        <button
                          onClick={(e) => {
                            e.stopPropagation();
                            onSelectLead(lead.id);
                          }}
                          className="text-[11.5px] font-medium text-[#5B7F63] hover:underline"
                        >
                          Inspect
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          {/* Gap 8 Fix: Pagination Controls */}
          <div className="flex flex-col sm:flex-row items-center justify-between gap-3 pt-3 border-t border-[#F0EBE0] text-[12px] text-[#8C8478]">
            <div className="flex items-center gap-2">
              <span>Rows per page:</span>
              <select
                value={pageSize}
                onChange={(e) => {
                  setPageSize(Number(e.target.value));
                  setCurrentPage(1);
                }}
                className="bg-[#FAF8F4] border border-[#E6E0D4] rounded px-2 py-0.5 text-[#2C2924] focus:outline-none"
              >
                <option value={15}>15</option>
                <option value={25}>25</option>
                <option value={50}>50</option>
              </select>
              <span>
                Showing {Math.min(filteredAndSortedLeads.length, (currentPage - 1) * pageSize + 1)}–
                {Math.min(filteredAndSortedLeads.length, currentPage * pageSize)} of {filteredAndSortedLeads.length} leads
              </span>
            </div>

            <div className="flex items-center gap-1.5">
              <button
                onClick={() => setCurrentPage((p) => Math.max(1, p - 1))}
                disabled={currentPage === 1}
                className={`px-2.5 py-1 rounded border border-[#E6E0D4] flex items-center gap-1 ${
                  currentPage === 1 ? 'opacity-40 cursor-not-allowed' : 'hover:bg-[#FAF8F4] text-[#2C2924]'
                }`}
              >
                <ChevronLeft className="h-3.5 w-3.5" /> Prev
              </button>
              <span className="px-2 font-mono text-[#2C2924]">
                {currentPage} / {totalPages}
              </span>
              <button
                onClick={() => setCurrentPage((p) => Math.min(totalPages, p + 1))}
                disabled={currentPage === totalPages}
                className={`px-2.5 py-1 rounded border border-[#E6E0D4] flex items-center gap-1 ${
                  currentPage === totalPages ? 'opacity-40 cursor-not-allowed' : 'hover:bg-[#FAF8F4] text-[#2C2924]'
                }`}
              >
                Next <ChevronRight className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>
        </div>
      )}

      {showEmailPreview && (
        <div className="fixed inset-0 z-50 bg-black/40 flex items-center justify-center p-4" role="dialog" aria-modal="true" aria-label="Preview selected emails">
          <div className="w-full max-w-3xl max-h-[85vh] overflow-hidden rounded-2xl bg-white border border-[#E6E0D4] shadow-2xl flex flex-col">
            <div className="p-5 border-b border-[#F0EBE0] flex items-center justify-between">
              <div>
                <h3 className="text-[17px] font-serif text-[#2C2924]">Preview selected emails</h3>
                <p className="text-[12px] text-[#8C8478] mt-1">Review the subject and opening content before dispatch.</p>
              </div>
              <button type="button" onClick={() => setShowEmailPreview(false)} className="text-[#8C8478] hover:text-[#2C2924]" aria-label="Close preview"><X className="h-5 w-5" /></button>
            </div>
            <div className="p-5 overflow-y-auto space-y-3">
              {selectedEmailLeads.length === 0 ? (
                <p className="text-[13px] text-[#A85F4F]">No selected leads are approved with email drafts ready to send.</p>
              ) : selectedEmailLeads.map((lead) => (
                <div key={lead.id} className="rounded-xl border border-[#E6E0D4] bg-[#FAF8F4] p-3">
                  <div className="flex items-center justify-between gap-3">
                    <span className="font-semibold text-[13px] text-[#2C2924]">{lead.raw.name}</span>
                    <span className="text-[11px] text-[#8C8478]">{lead.raw.phone || 'Email destination validated server-side'}</span>
                  </div>
                  <div className="text-[12px] text-[#58524A] mt-2"><span className="font-semibold">Subject:</span> {lead.draft?.sequence?.touch1?.subject || lead.draft?.subject || '(no subject)'}</div>
                  <div className="text-[12px] text-[#58524A] mt-1 line-clamp-3 whitespace-pre-wrap">{lead.draft?.sequence?.touch1?.message || lead.draft?.message || '(no message)'}</div>
                </div>
              ))}
            </div>
            <div className="p-5 border-t border-[#F0EBE0] bg-[#FAF8F4] space-y-3">
              <label className="flex items-start gap-2 text-[12px] text-[#58524A]">
                <input type="checkbox" checked={emailDispatchEnabled} onChange={(event) => setEmailDispatchEnabled(event.target.checked)} className="mt-0.5 accent-[#5B7F63]" />
                <span>I reviewed these email previews and enable dispatch for the selected approved leads. Consent, suppression, approval, and duplicate-send checks still apply.</span>
              </label>
              <div className="flex justify-end gap-2">
                <button type="button" onClick={() => setShowEmailPreview(false)} className="px-4 py-2 rounded-full text-[12px] text-[#58524A] border border-[#E6E0D4]">Cancel</button>
                <button type="button" disabled={!emailDispatchEnabled || selectedEmailLeads.length === 0} onClick={() => { onBulkSend?.(selectedEmailLeads.map((lead) => lead.id)); setShowEmailPreview(false); setEmailDispatchEnabled(false); clearSelection(); }} className="px-4 py-2 rounded-full text-[12px] font-semibold bg-[#5C7690] text-white disabled:opacity-40 disabled:cursor-not-allowed"><Send className="inline h-3.5 w-3.5 mr-1" /> Send {selectedEmailLeads.length} approved emails</button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
