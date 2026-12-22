import React, { useState, useMemo, useEffect } from 'react';
import {
  Search,
  Send,
  Mail,
  LayoutGrid,
  List as ListIcon,
  Filter,
  ArrowUpDown,
  Compass,
  CheckSquare,
  Square,
  Check,
  ChevronLeft,
  ChevronRight,
  History,
  X,
  Maximize2,
  Minimize2,
  ListChecks,
  Loader2,
  AlertTriangle,
} from 'lucide-react';
import { LeadRecord, LeadStatus, RunRecord, SalesOutcomeStatus } from '../types';
import { sortLeadsByPriorityAndFreshness } from '../../lib/signals/changeSignals';
import { LeadCard, isLeadSuppressed, leadPriority, leadScore } from './LeadCard';
import { priorityLabel, firstCheckLabel, statusLabel, websiteLabel } from '../lib/labels';
import { useEscapeKey } from '../lib/useEscapeKey';

interface LeadBoardProps {
  leads: LeadRecord[];
  runs?: RunRecord[];
  activeRunId?: string | null;
  isInitialLoading?: boolean;
  loadFailed?: boolean;
  onRetryLoad?: () => void;
  /** Set from outside to jump to one stage; each new id is applied once. */
  stageRequest?: { stage: string; id: number } | null;
  /** Changes after a bulk action has finished, so the selection can be emptied. */
  bulkDoneId?: number;
  onSelectLead: (leadId: string) => void;
  onApproveLead?: (leadId: string) => void;
  onReconcileLead?: (leadId: string) => void;
  onOpenLogs?: (runId?: string) => void;
  onRejectLead: (leadId: string) => void;
  onSendLead: (leadId: string) => void;
  onBulkApprove?: (leadIds: string[]) => void;
  onBulkReject?: (leadIds: string[]) => void;
  onBulkSend?: (leadIds: string[]) => void;
  onUpdateOutcome?: (leadId: string, status: SalesOutcomeStatus, lostReason?: string, notes?: string) => void;
  onFilteredLeadsChange?: (leads: LeadRecord[]) => void;
  selectedRunId?: string;
  onSelectedRunIdChange?: (runId: string) => void;
}

const STAGE_COLUMNS: {
  status: 'in_progress' | 'awaiting_approval' | 'approved_sent' | 'in_pipeline' | 'follow_up' | 'closed_outcomes' | 'not_fit' | 'errors';
  label: string;
  badgeBg: string;
  text: string;
  desc: string;
  statuses: LeadStatus[];
}[] = [
  {
    status: 'in_progress',
    label: '1. Finding and checking',
    badgeBg: 'bg-[#E9EEF2]',
    text: 'text-[#5C7690]',
    desc: 'Prospera is still working on these',
    statuses: ['found', 'enriching', 'enriched', 'intelligence_gathered', 'scoring', 'scored', 'arbitrating', 'arbitrated', 'drafting', 'drafted'],
  },
  {
    status: 'awaiting_approval',
    label: '2. Waiting for review',
    badgeBg: 'bg-[#F6ECDC]',
    text: 'text-[#A8763F]',
    desc: 'The draft is ready. Approve or reject it',
    statuses: ['awaiting_approval'],
  },
  {
    status: 'approved_sent',
    label: '3. Approved and sent',
    badgeBg: 'bg-[#E9F0E9]',
    text: 'text-[#4B6B53]',
    desc: 'You approved these, or already contacted them',
    statuses: ['approved', 'sent', 'contacted'],
  },
  {
    status: 'in_pipeline',
    label: '4. In conversation',
    badgeBg: 'bg-[#EFE9F0]',
    text: 'text-[#7A6683]',
    desc: 'They replied, booked a meeting or got a proposal',
    statuses: ['replied', 'interested', 'meeting_booked', 'proposal_sent'],
  },
  {
    status: 'follow_up',
    label: '5. Follow up later',
    badgeBg: 'bg-[#FFF8E8]',
    text: 'text-[#8A6427]',
    desc: 'Good businesses that are not ready to contact yet',
    statuses: ['nurture', 'qualified_no_contact', 'verification_required'],
  },
  {
    status: 'closed_outcomes',
    label: '6. Won or lost',
    badgeBg: 'bg-[#E9F0E9]',
    text: 'text-[#4B6B53]',
    desc: 'Finished: won, lost or not interested',
    statuses: ['won', 'lost', 'not_interested'],
  },
  {
    status: 'not_fit',
    label: '7. Not a fit',
    badgeBg: 'bg-[#F5E9E5]',
    text: 'text-[#A85F4F]',
    desc: 'Rejected by you or by the checks',
    statuses: ['rejected'],
  },
  {
    status: 'errors',
    label: '8. Needs retry',
    badgeBg: 'bg-[#FFF8E8]',
    text: 'text-[#8A6427]',
    desc: 'Something went wrong while checking these',
    statuses: ['failed'],
  },
];

const SELECT_CLASS =
  'bg-[#FAF8F4] border border-[#E6E0D4] rounded-lg px-2.5 py-1.5 text-[12.5px] text-[#58524A] focus:outline-none focus:border-[#5B7F63] cursor-pointer';

export const LeadBoard: React.FC<LeadBoardProps> = ({
  leads,
  runs = [],
  isInitialLoading,
  loadFailed,
  onRetryLoad,
  stageRequest,
  bulkDoneId,
  onSelectLead,
  onApproveLead,
  onReconcileLead,
  onOpenLogs,
  onRejectLead,
  onSendLead,
  onBulkApprove,
  onBulkReject,
  onBulkSend,
  onFilteredLeadsChange,
  selectedRunId: selectedRunIdProp,
  onSelectedRunIdChange,
}) => {
  // ----------------------------------------------------
  // Persistent State Initializers (URL + LocalStorage)
  // ----------------------------------------------------
  const getInitialState = () => {
    try {
      const searchParams = new URLSearchParams(window.location.search);
        const local = JSON.parse(localStorage.getItem('prospera_cockpit_view_state_v3') || '{}');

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
  const [contactabilityFilter, setContactabilityFilter] = useState<string>('all');
  const [dispositionFilter, setDispositionFilter] = useState<string>('all');
  const [yieldFilter, setYieldFilter] = useState<'all' | 'high' | 'medium' | 'near_miss' | 'unviable'>('all');
  const [eligibilityFilter, setEligibilityFilter] = useState<'all' | 'eligible' | 'needs_review' | 'excluded' | 'unknown'>('all');
  const [visualFilter, setVisualFilter] = useState<'all' | 'completed' | 'skipped' | 'failed'>('all');
  const [freshnessFilter, setFreshnessFilter] = useState<'all' | 'fresh_only' | 'stale_only'>('all');
  const [suppressionFilter, setSuppressionFilter] = useState<'all' | 'clear' | 'suppressed'>('all');
  const [disagreementOnly, setDisagreementOnly] = useState(false);
  const [showAdvancedFilters, setShowAdvancedFilters] = useState(false);
  const [sortBy, setSortBy] = useState<'score' | 'confidence' | 'priority' | 'newest'>(initial.sortBy);

  const [selectedRunId, setSelectedRunId] = useState<string>(initial.selectedRunId);

  useEffect(() => {
    if (selectedRunIdProp !== undefined && selectedRunIdProp !== selectedRunId) {
      setSelectedRunId(selectedRunIdProp);
    }
  }, [selectedRunIdProp]);

  useEffect(() => {
    if (!stageRequest) return;
    resetFilters();
    setExpandedColumn(null);
    setStageFilter(stageRequest.stage);
  }, [stageRequest?.id]);

  // Multi-select bulk state
  const [selectedLeadIds, setSelectedLeadIds] = useState<Set<string>>(new Set());
  const [showEmailPreview, setShowEmailPreview] = useState(false);
  const [emailDispatchEnabled, setEmailDispatchEnabled] = useState(false);

  useEscapeKey(showEmailPreview, () => setShowEmailPreview(false));
  useEffect(() => {
    if (bulkDoneId) setSelectedLeadIds(new Set());
  }, [bulkDoneId]);

  const resetFilters = () => {
    setSearchQuery('');
    setPriorityFilter('all');
    setQualityFilter('all');
    setStageFilter('all');
    setConfidenceFilter('all');
    setContactFilter('all');
    setContactabilityFilter('all');
    setDispositionFilter('all');
    setYieldFilter('all');
    setEligibilityFilter('all');
    setVisualFilter('all');
    setFreshnessFilter('all');
    setSuppressionFilter('all');
    setDisagreementOnly(false);
  };
  const advancedFilterCount =
    [confidenceFilter, contactFilter, yieldFilter, eligibilityFilter, visualFilter, freshnessFilter, suppressionFilter].filter((value) => value !== 'all').length +
    (disagreementOnly ? 1 : 0);
  const activeFilterCount =
    advancedFilterCount +
    [priorityFilter, qualityFilter, stageFilter, contactabilityFilter, dispositionFilter].filter((value) => value !== 'all').length +
    (searchQuery.trim() ? 1 : 0);

  // Table pagination state
  const [pageSize, setPageSize] = useState<number>(25);
  const [currentPage, setCurrentPage] = useState<number>(1);

  // Kanban column expand limits (for virtualization/scalability)
  const [colLimits, setColLimits] = useState<Record<string, number>>({
    in_progress: 20,
    awaiting_approval: 25,
    approved_sent: 20,
    in_pipeline: 20,
    follow_up: 20,
    closed_outcomes: 20,
    not_fit: 20,
    errors: 20,
  });

  // Focused expanded column state
  const [expandedColumn, setExpandedColumn] = useState<string | null>(null);

  // Helper to toggle selection for all leads in a specific stage column
  const toggleSelectColumn = (columnLeads: LeadRecord[], e?: React.MouseEvent) => {
    if (e) e.stopPropagation();
    const columnLeadIds = columnLeads.map((l) => l.id);
    setSelectedLeadIds((prev) => {
      const next = new Set(prev);
      const allSelected = columnLeadIds.length > 0 && columnLeadIds.every((id) => next.has(id));
      if (allSelected) {
        columnLeadIds.forEach((id) => next.delete(id));
      } else {
        columnLeadIds.forEach((id) => next.add(id));
      }
      return next;
    });
  };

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
    localStorage.setItem('prospera_cockpit_view_state_v3', JSON.stringify(stateToSave));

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
  }, [searchQuery, priorityFilter, qualityFilter, stageFilter, sortBy, selectedRunId, confidenceFilter, contactFilter, contactabilityFilter, dispositionFilter, yieldFilter, eligibilityFilter, visualFilter, freshnessFilter, suppressionFilter, disagreementOnly, pageSize]);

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
        (lead.raw.address || '').toLowerCase().includes(query) ||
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
      const priority = leadPriority(lead);
      const matchesPriority = priorityFilter === 'all' || priority === priorityFilter;

      // 4. Website quality filter
      const matchesQuality =
        qualityFilter === 'all' || lead.enrichment?.websiteQuality === qualityFilter;

      // 5. Stage filter (Fix: Sent/Contacted includes both statuses)
      const matchesStage =
        stageFilter === 'all' ||
        (stageFilter === 'action_needed' && ['awaiting_approval', 'approved', 'sent', 'contacted'].includes(lead.status)) ||
        (stageFilter === 'pipeline' && ['replied', 'interested', 'meeting_booked', 'proposal_sent'].includes(lead.status)) ||
        (stageFilter === 'sent' || stageFilter === 'contacted' ? (lead.status === 'sent' || lead.status === 'contacted') : lead.status === stageFilter);

      const confidence = lead.scoring?.evidenceConfidence ?? 0;
      const matchesConfidence = confidenceFilter === 'all' || (confidenceFilter === 'high' ? confidence >= 70 : confidence < 70);

      // Contact readiness: MUST require an actual supported verified route
      const verification: any = lead.raw.contactVerification;
      const hasVerifiedRoute = Boolean(
        lead.raw.contactVerification?.hasActuallyVerifiedPath ||
        ((verification?.email === 'provider_verified' || verification?.email === 'operator_verified') && (lead.enrichment?.detectedEmail || lead.raw.email)) ||
        ((verification?.phone === 'provider_verified' || verification?.phone === 'operator_verified') && (verification?.phoneNormalized || lead.raw.phone))
      );
      const matchesContact = contactFilter === 'all' || (contactFilter === 'ready' ? hasVerifiedRoute : !hasVerifiedRoute);

      // Yield filter
      const yieldBand = lead.raw.yieldAssessment?.yieldBand;
      const matchesYield = yieldFilter === 'all' || yieldBand === yieldFilter;

      // Eligibility filter
      const elig = lead.raw.eligibilityDecision || lead.raw.commercialEligibility || 'unknown';
      const matchesElig = eligibilityFilter === 'all' || elig === eligibilityFilter;

      // Visual audit filter
      const visualStatus = lead.raw.visualAudit?.status;
      const matchesVisual = visualFilter === 'all' || visualStatus === visualFilter;

      // Freshness filter
      const isStale = Boolean(lead.contactStrategy?.routeFreshness?.stalenessWarning || (lead.raw.businessFreshness?.status as string | undefined) === 'stale');
      const matchesFreshness = freshnessFilter === 'all' || (freshnessFilter === 'stale_only' ? isStale : !isStale);

      // Suppression filter
      const isSuppressed = isLeadSuppressed(lead);
      const matchesSuppression = suppressionFilter === 'all' || (suppressionFilter === 'suppressed' ? isSuppressed : !isSuppressed);

      // Contactability Rung filter
      const rung = lead.contactabilityGrade || 'C0';
      const matchesContactability = contactabilityFilter === 'all' || rung === contactabilityFilter;

      // Disposition filter
      const disp = lead.disposition || '';
      const matchesDisposition = dispositionFilter === 'all' || disp.toLowerCase() === dispositionFilter.toLowerCase();

      const matchesDisagreement = !disagreementOnly || Boolean(lead.arbiter && !lead.arbiter.agrees);

      return (
        matchesSearch &&
        matchesPriority &&
        matchesQuality &&
        matchesStage &&
        matchesConfidence &&
        matchesContact &&
        matchesContactability &&
        matchesDisposition &&
        matchesYield &&
        matchesElig &&
        matchesVisual &&
        matchesFreshness &&
        matchesSuppression &&
        matchesDisagreement
      );
    });

    if (sortBy === 'score') {
      result = sortLeadsByPriorityAndFreshness(result);
    }
    result.sort((a, b) => {
      if (sortBy === 'score') {
        const freshnessA = Math.max(...(a.signalHarvest?.signals || []).filter((signal) => signal.kind === 'change').map((signal) => signal.freshness || 0), 0);
        const freshnessB = Math.max(...(b.signalHarvest?.signals || []).filter((signal) => signal.kind === 'change').map((signal) => signal.freshness || 0), 0);
        if (Math.abs(freshnessA - freshnessB) > 0.05) return freshnessB - freshnessA;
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
  }, [leads, selectedRunId, searchQuery, priorityFilter, qualityFilter, stageFilter, confidenceFilter, contactFilter, contactabilityFilter, dispositionFilter, yieldFilter, eligibilityFilter, visualFilter, freshnessFilter, suppressionFilter, disagreementOnly, sortBy]);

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
  const isPageSelected = paginatedTableLeads.length > 0 && paginatedTableLeads.every((lead) => selectedLeadIds.has(lead.id));
  const togglePageSelection = () => {
    setSelectedLeadIds((prev) => {
      const next = new Set(prev);
      paginatedTableLeads.forEach((lead) => (isPageSelected ? next.delete(lead.id) : next.add(lead.id)));
      return next;
    });
  };
  const visibleIds = useMemo(() => new Set(filteredAndSortedLeads.map((lead) => lead.id)), [filteredAndSortedLeads]);
  const hiddenSelectedCount = Array.from(selectedLeadIds).filter((id) => !visibleIds.has(id)).length;
  const selectedRun = runs.find((run) => run.id === selectedRunId);
  const renderCard = (lead: LeadRecord, column: (typeof STAGE_COLUMNS)[number], detailed: boolean) => (
    <LeadCard
      key={lead.id}
      lead={lead}
      detailed={detailed}
      showStatus={column.status !== 'in_progress' && column.statuses.length > 1}
      isSelected={selectedLeadIds.has(lead.id)}
      isDuplicate={checkIsDuplicate(lead)}
      onOpen={() => onSelectLead(lead.id)}
      onToggleSelect={(event) => toggleSelectLead(lead.id, event)}
      onApprove={onApproveLead ? () => onApproveLead(lead.id) : undefined}
      onReject={() => onRejectLead(lead.id)}
      onSend={() => onSendLead(lead.id)}
      onReconcile={onReconcileLead ? () => onReconcileLead(lead.id) : undefined}
    />
  );
  const selectedEmailLeads = useMemo(() => leads.filter((lead) => selectedLeadIds.has(lead.id) && lead.status === 'approved' && lead.draft?.channel === 'email'), [leads, selectedLeadIds]);

  // Robust multi-field duplicate detection (placeId, normalized phone, website domain, name+city)
  const duplicateKeys = useMemo(() => {
    const counts = new Map<string, number>();
    leads.forEach((lead) => {
      const placeKey = lead.placeId || lead.raw?.placeId;
      if (placeKey) counts.set(`place:${placeKey}`, (counts.get(`place:${placeKey}`) || 0) + 1);
      const phoneKey = lead.raw?.phone ? lead.raw.phone.replace(/\D/g, '') : null;
      if (phoneKey && phoneKey.length >= 7) counts.set(`phone:${phoneKey}`, (counts.get(`phone:${phoneKey}`) || 0) + 1);
      const domainKey = lead.raw?.website ? lead.raw.website.toLowerCase().replace(/^https?:\/\/(www\.)?/, '').split('/')[0] : null;
      if (domainKey && domainKey.length > 3) counts.set(`domain:${domainKey}`, (counts.get(`domain:${domainKey}`) || 0) + 1);
      const nameCityKey = `${lead.raw?.name?.trim().toLowerCase()}_${lead.raw?.city?.trim().toLowerCase() || ''}`;
      counts.set(`name_city:${nameCityKey}`, (counts.get(`name_city:${nameCityKey}`) || 0) + 1);
    });
    return counts;
  }, [leads]);

  const checkIsDuplicate = (lead: LeadRecord): boolean => {
    if (lead.possibleDuplicateUnresolved) return true;
    const placeKey = lead.placeId || lead.raw?.placeId;
    if (placeKey && (duplicateKeys.get(`place:${placeKey}`) || 0) > 1) return true;
    const phoneKey = lead.raw?.phone ? lead.raw.phone.replace(/\D/g, '') : null;
    if (phoneKey && phoneKey.length >= 7 && (duplicateKeys.get(`phone:${phoneKey}`) || 0) > 1) return true;
    const domainKey = lead.raw?.website ? lead.raw.website.toLowerCase().replace(/^https?:\/\/(www\.)?/, '').split('/')[0] : null;
    if (domainKey && domainKey.length > 3 && (duplicateKeys.get(`domain:${domainKey}`) || 0) > 1) return true;
    const nameCityKey = `${lead.raw?.name?.trim().toLowerCase()}_${lead.raw?.city?.trim().toLowerCase() || ''}`;
    return (duplicateKeys.get(`name_city:${nameCityKey}`) || 0) > 1;
  };

  return (
    <div className="bg-white border border-[#E6E0D4] rounded-3xl p-4 sm:p-6 lg:p-7 shadow-sm relative" id="leads-board-panel">
      {/* Cockpit Header & Search Controls */}
      <div className="flex flex-col xl:flex-row xl:items-center justify-between gap-4 pb-5 mb-4 border-b border-[#F0EBE0]">
        <div className="flex items-center gap-3.5 min-w-0">
          <div className="h-10 w-10 shrink-0 rounded-full bg-[#E9F0E9] border border-[#CDDCC9] flex items-center justify-center text-[#5B7F63]">
            <Compass className="h-5 w-5" strokeWidth={1.75} />
          </div>
          <div>
            <h3 className="text-[17px] font-serif font-medium text-[#2C2924]">
              Your leads
            </h3>
            <p className="text-[12.5px] text-[#736B60] mt-0.5">
              Best ones first. Open a lead to see why it was picked and read the draft.
            </p>
          </div>
        </div>

        {/* View Switcher & Search Bar */}
        <div className="flex flex-wrap xl:flex-nowrap items-center gap-2 xl:shrink-0">
          {/* Run History Selector */}
          {runs && runs.length > 0 && (
            <div className="relative flex items-center">
              <History className="h-3.5 w-3.5 absolute left-3 text-[#857C70] pointer-events-none" />
              <select
                value={selectedRunId}
                onChange={(e) => {
                  setSelectedRunId(e.target.value);
                  onSelectedRunIdChange?.(e.target.value);
                }}
                className="bg-[#FAF8F4] border border-[#E6E0D4] rounded-full pl-8 pr-4 py-1.5 text-[12px] text-[#58524A] focus:outline-none focus:border-[#5B7F63] transition-colors cursor-pointer max-w-[220px] truncate"
                title="Choose which search to show"
                aria-label="Choose which search to show"
              >
                <option value="all">All searches</option>
                {runs.map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.id === runs[0]?.id ? 'Latest: ' : ''}{r.category} · {r.city}
                  </option>
                ))}
              </select>
            </div>
          )}

          <div className="relative">
            <Search className="h-3.5 w-3.5 absolute left-3.5 top-1/2 -translate-y-1/2 text-[#857C70]" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search leads…"
              aria-label="Search leads by business, location, contact, social profile, or sales angle"
              className="bg-[#FAF8F4] border border-[#E6E0D4] rounded-full pl-9 pr-3.5 py-1.5 text-[12.5px] text-[#2C2924] placeholder-[#857C70] focus:outline-none focus:border-[#5B7F63] w-44 sm:w-52 transition-colors"
            />
          </div>

          <div className="flex items-center bg-[#FAF8F4] border border-[#E6E0D4] rounded-full p-0.5">
            <button
              onClick={() => setViewMode('board')}
              className={`p-1.5 rounded-full transition-colors ${
                viewMode === 'board' ? 'bg-white shadow-xs text-[#2C2924]' : 'text-[#736B60] hover:text-[#2C2924]'
              }`}
              title="Show as board"
              aria-label="Show as board"
              aria-pressed={viewMode === 'board'}
            >
              <LayoutGrid className="h-4 w-4" />
            </button>
            <button
              onClick={() => setViewMode('table')}
              className={`p-1.5 rounded-full transition-colors ${
                viewMode === 'table' ? 'bg-white shadow-xs text-[#2C2924]' : 'text-[#736B60] hover:text-[#2C2924]'
              }`}
              title="Show as table"
              aria-label="Show as table"
              aria-pressed={viewMode === 'table'}
            >
              <ListIcon className="h-4 w-4" />
            </button>
          </div>
        </div>
      </div>

      {/* What the board is showing right now */}
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1.5 mb-3 text-[12.5px] text-[#58524A]">
        <p aria-live="polite">
          <strong className="text-[#2C2924]">{filteredAndSortedLeads.length}</strong>
          {activeFilterCount > 0 ? ' matching' : ''} {filteredAndSortedLeads.length === 1 ? 'lead' : 'leads'} from{' '}
          {selectedRunId === 'all' ? 'all searches' : `the search “${selectedRun ? `${selectedRun.category} in ${selectedRun.city}` : 'selected'}”`}
        </p>
        {selectedRunId !== 'all' && onOpenLogs && (
          <button
            type="button"
            onClick={() => onOpenLogs(selectedRunId)}
            className="inline-flex items-center gap-1.5 px-2 py-1 rounded-lg text-[12px] font-medium text-[#58524A] hover:bg-[#F4F1EA] transition-colors cursor-pointer"
            title="Open the technical record of this search"
          >
            <ListChecks className="h-3.5 w-3.5 text-[#736B60]" />
            How this search ran
          </button>
        )}
      </div>

      {/* Filter Chips Bar */}
      <div className="flex flex-wrap items-center justify-between gap-2.5 pb-4 mb-4 border-b border-[#F0EBE0] text-[12px]">
        <div className="flex flex-wrap items-center gap-2">
          <select aria-label="Filter by stage" value={stageFilter} onChange={(e) => setStageFilter(e.target.value)} className={SELECT_CLASS}>
            <option value="all">All stages</option>
            <option value="awaiting_approval">Waiting for review</option>
            <option value="approved">Approved</option>
            <option value="sent">Marked as sent or contacted</option>
            <option value="action_needed">In review or approved</option>
            <option value="pipeline">In conversation</option>
            <option value="nurture">Follow up later</option>
            <option value="qualified_no_contact">Good fit, no email found</option>
            <option value="verification_required">Needs re-checking</option>
            <option value="won">Won</option>
            <option value="lost">Lost</option>
            <option value="rejected">Not a fit</option>
            <option value="failed">Needs retry</option>
          </select>

          <select aria-label="Filter by priority" value={priorityFilter} onChange={(e) => setPriorityFilter(e.target.value)} className={SELECT_CLASS}>
            <option value="all">Any priority</option>
            <option value="P1">Highest priority</option>
            <option value="P2">Strong</option>
            <option value="P3">Moderate</option>
            <option value="P4">Low</option>
            <option value="REJECT">Not a fit</option>
          </select>

          <select aria-label="Filter by website quality" value={qualityFilter} onChange={(e) => setQualityFilter(e.target.value)} className={SELECT_CLASS}>
            <option value="all">Any website</option>
            <option value="none">No website</option>
            <option value="poor">Weak website</option>
            <option value="decent">Decent website</option>
            <option value="good">Good website</option>
            <option value="excellent">Excellent website</option>
          </select>

          <select aria-label="Filter by interest level" value={dispositionFilter} onChange={(e) => setDispositionFilter(e.target.value)} className={SELECT_CLASS} title="How promising the lead is overall">
            <option value="all">Hot, warm or cold</option>
            <option value="hot">Hot</option>
            <option value="warm">Warm</option>
            <option value="nurture">Follow up later</option>
            <option value="reject">Not a fit</option>
          </select>

          <select aria-label="Filter by way to contact" value={contactabilityFilter} onChange={(e) => setContactabilityFilter(e.target.value)} className={SELECT_CLASS} title="The best way found to contact the business">
            <option value="all">Any contact route</option>
            <option value="C1">Named person, verified</option>
            <option value="C2">Named person, likely</option>
            <option value="C3">Shared inbox or form</option>
            <option value="C4">Contact form only</option>
            <option value="C5">Phone or social only</option>
            <option value="C0">No contact route</option>
          </select>

          <button type="button" onClick={() => setShowAdvancedFilters((value) => !value)} aria-expanded={showAdvancedFilters} className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border border-[#E6E0D4] text-[12.5px] text-[#58524A] hover:bg-[#F4F1EA] transition-colors cursor-pointer">
            <Filter className="h-3 w-3" /> {showAdvancedFilters ? 'Fewer filters' : 'More filters'}{!showAdvancedFilters && advancedFilterCount > 0 ? ` (${advancedFilterCount} on)` : ''}
          </button>

          {showAdvancedFilters && <>
            <select aria-label="Filter by evidence confidence" value={confidenceFilter} onChange={(e) => setConfidenceFilter(e.target.value as 'all' | 'high' | 'low')} className={SELECT_CLASS}>
              <option value="all">Any evidence</option>
              <option value="high">Strong evidence</option>
              <option value="low">Weak evidence</option>
            </select>

            <select aria-label="Filter by contact readiness" value={contactFilter} onChange={(e) => setContactFilter(e.target.value as 'all' | 'ready' | 'missing')} className={SELECT_CLASS}>
              <option value="all">Contact verified or not</option>
              <option value="ready">Verified contact</option>
              <option value="missing">Not verified</option>
            </select>

            <select aria-label="Filter by yield band" value={yieldFilter} onChange={(e) => setYieldFilter(e.target.value as any)} className={SELECT_CLASS}>
              <option value="all">Any first check</option>
              <option value="high">First check: strong</option>
              <option value="medium">First check: fair</option>
              <option value="near_miss">First check: weak</option>
              <option value="unviable">First check: too weak</option>
            </select>

            <select aria-label="Filter by commercial eligibility" value={eligibilityFilter} onChange={(e) => setEligibilityFilter(e.target.value as any)} className={SELECT_CLASS}>
              <option value="all">Any business rule result</option>
              <option value="eligible">Passes your rules</option>
              <option value="needs_review">Needs review</option>
              <option value="excluded">Excluded by your rules</option>
              <option value="unknown">Not checked</option>
            </select>

            <select aria-label="Filter by visual audit" value={visualFilter} onChange={(e) => setVisualFilter(e.target.value as any)} className={SELECT_CLASS}>
              <option value="all">Website screenshots: any</option>
              <option value="completed">Screenshots taken</option>
              <option value="skipped">Screenshots skipped</option>
              <option value="failed">Screenshots failed</option>
            </select>

            <select aria-label="Filter by freshness" value={freshnessFilter} onChange={(e) => setFreshnessFilter(e.target.value as any)} className={SELECT_CLASS}>
              <option value="all">Any data age</option>
              <option value="fresh_only">Recent data</option>
              <option value="stale_only">Old data</option>
            </select>

            <select aria-label="Filter by suppression" value={suppressionFilter} onChange={(e) => setSuppressionFilter(e.target.value as any)} className={SELECT_CLASS}>
              <option value="all">Contact allowed or not</option>
              <option value="clear">Allowed to contact</option>
              <option value="suppressed">Do not contact</option>
            </select>

            <label className="flex items-center gap-1.5 text-[#58524A] px-1 cursor-pointer">
              <input type="checkbox" checked={disagreementOnly} onChange={(e) => setDisagreementOnly(e.target.checked)} className="accent-[#7A6683]" />
              Only re-scored leads
            </label>
          </>}

          {activeFilterCount > 0 && (
            <button type="button" onClick={resetFilters} className="inline-flex items-center gap-1 px-2 py-1.5 rounded-lg text-[12.5px] font-medium text-[#A85F4F] hover:bg-[#FFF4F1] transition-colors cursor-pointer">
              <X className="h-3.5 w-3.5" /> Clear filters
            </button>
          )}
        </div>

        {/* Sort By & Selection Count */}
        <div className="flex items-center gap-3">
          <div className="flex items-center gap-1.5 text-[#736B60]">
            <ArrowUpDown className="h-3.5 w-3.5" />
            <label htmlFor="lead-sort">Sort by</label>
            <select
              id="lead-sort"
              value={sortBy}
              onChange={(e) => setSortBy(e.target.value as any)}
              className="bg-transparent font-medium text-[#2C2924] focus:outline-none cursor-pointer"
            >
              <option value="score">Best score</option>
              <option value="confidence">Strongest evidence</option>
              <option value="priority">Priority</option>
              <option value="newest">Newest</option>
            </select>
          </div>
        </div>
      </div>

      {/* Floating Bulk Actions Bar when items selected */}
      {selectedLeadIds.size > 0 && (
        <div className="sticky top-[80px] z-20 mb-4 p-3 bg-[#2C2924] text-white rounded-2xl shadow-lg flex flex-wrap items-center justify-between gap-3 animate-fade-in">
          <div className="flex items-center gap-3">
            <span className="text-[13px] font-medium bg-[#4A453E] px-2.5 py-1 rounded-full">
              {selectedLeadIds.size} selected{hiddenSelectedCount > 0 ? ` (${hiddenSelectedCount} hidden by filters)` : ''}
            </span>
            <div className="hidden sm:flex items-center gap-2 text-[12px] text-[#D8D2C7]">
              <button onClick={selectAllVisible} className="hover:text-white underline">
                Select all {filteredAndSortedLeads.length}
              </button>
              <span>·</span>
              <button onClick={selectAllP1} className="hover:text-white underline">
                Select highest priority
              </button>
            </div>
          </div>

          <div className="flex items-center gap-2">
            {onBulkApprove && (
              <button
                onClick={() => {
                  onBulkApprove(Array.from(selectedLeadIds));
                }}
                className="px-3 py-1.5 rounded-full text-[12px] font-medium bg-[#5B7F63] hover:bg-[#4B6B53] text-white flex items-center gap-1.5 transition-colors shadow-xs"
              >
                <Check className="h-3.5 w-3.5" /> Approve
              </button>
            )}

            {onBulkReject && (
              <button
                onClick={() => {
                  onBulkReject(Array.from(selectedLeadIds));
                }}
                className="px-3 py-1.5 rounded-full text-[12px] font-medium bg-[#4A453E] hover:bg-[#5C554D] text-[#E8BDB5] flex items-center gap-1.5 transition-colors"
              >
                Reject
              </button>
            )}

            {onBulkSend && (
              <button
                onClick={() => setShowEmailPreview(true)}
                disabled={selectedEmailLeads.length === 0}
                title={selectedEmailLeads.length === 0 ? 'None of the selected leads is approved with an email draft' : 'Read the emails, then record them as sent'}
                className="px-3 py-1.5 rounded-full text-[12px] font-medium bg-[#5C7690] hover:bg-[#48637F] text-white flex items-center gap-1.5 transition-colors shadow-xs disabled:opacity-50 disabled:cursor-not-allowed"
              >
                <Mail className="h-3.5 w-3.5" /> Mark as sent… ({selectedEmailLeads.length})
              </button>
            )}

            <button
              onClick={clearSelection}
              className="p-1.5 rounded-full text-[#D8D2C7] hover:text-white hover:bg-white/10 transition-colors"
              title="Clear selection"
              aria-label="Clear selection"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>
      )}

      {leads.length === 0 && isInitialLoading ? (
        <div role="status" className="rounded-2xl border border-[#E6E0D4] bg-[#FAF8F4] px-6 py-14 text-center text-[13px] text-[#736B60]">
          <Loader2 className="mx-auto mb-3 h-6 w-6 animate-spin text-[#5B7F63]" />
          Loading your leads…
        </div>
      ) : leads.length === 0 && loadFailed ? (
        <div className="rounded-2xl border border-[#E7B8B0] bg-[#FFF4F1] px-6 py-14 text-center">
          <AlertTriangle className="mx-auto h-7 w-7 text-[#A85F4F]" />
          <h4 className="mt-3 text-[15px] font-serif text-[#2C2924]">Your leads could not be loaded</h4>
          <p className="mt-1 text-[12.5px] text-[#58524A]">They are not lost. The app could not reach the server.</p>
          {onRetryLoad && <button type="button" onClick={onRetryLoad} className="mt-4 rounded-full bg-[#5B7F63] px-4 py-2 text-[12.5px] font-semibold text-white hover:bg-[#4B6B53] cursor-pointer">Try again</button>}
        </div>
      ) : filteredAndSortedLeads.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-[#D9D1C3] bg-[#FAF8F4] px-6 py-14 text-center">
          <Filter className="mx-auto h-7 w-7 text-[#857C70]" />
          <h4 className="mt-3 text-[15px] font-serif text-[#2C2924]">
            {activeFilterCount > 0 ? 'No leads match these filters' : selectedRunId === 'all' ? 'No leads yet' : 'This search has no leads yet'}
          </h4>
          <p className="mt-1 text-[12.5px] text-[#736B60]">
            {activeFilterCount > 0
              ? 'Clear the filters to see everything again.'
              : selectedRunId === 'all'
              ? 'Choose an industry and a city, then press “Find leads”.'
              : 'If it is still running, leads appear here one by one.'}
          </p>
          {activeFilterCount > 0 ? (
            <button type="button" onClick={resetFilters} className="mt-4 rounded-full bg-[#5B7F63] px-4 py-2 text-[12.5px] font-semibold text-white hover:bg-[#4B6B53] cursor-pointer">Clear filters</button>
          ) : selectedRunId !== 'all' && runs.length > 1 ? (
            <button type="button" onClick={() => { setSelectedRunId('all'); onSelectedRunIdChange?.('all'); }} className="mt-4 rounded-full bg-[#5B7F63] px-4 py-2 text-[12.5px] font-semibold text-white hover:bg-[#4B6B53] cursor-pointer">Show all searches</button>
          ) : null}
        </div>
      ) : viewMode === 'board' ? (
        expandedColumn ? (
          /* ============================================================
             EXPANDED FOCUSED STAGE VIEW (Single column opened full-width)
             ============================================================ */
          (() => {
            const activeCol = STAGE_COLUMNS.find((c) => c.status === expandedColumn) || STAGE_COLUMNS[0];
            const allColumnLeads = filteredAndSortedLeads.filter((l) => getStageGroup(l.status) === activeCol.status);
            const isAllColSelected =
              allColumnLeads.length > 0 && allColumnLeads.every((l) => selectedLeadIds.has(l.id));

            return (
              <div className="space-y-3 animate-fade-in">
                {/* Expanded Stage Header Strip */}
                <div className="bg-[#FAF8F4] dark:bg-[#161b22] border border-[#EFEBE4] dark:border-[#30363d] rounded-2xl px-5 py-3.5 flex items-center justify-between flex-wrap gap-3">
                  <div className="flex items-center gap-3">
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <span className={`text-[15px] font-bold ${activeCol.text}`}>{activeCol.label}</span>
                        <span className="text-[12px] font-bold px-2 py-0.5 rounded-full bg-white dark:bg-[#21262d] border border-[#E6E0D4] dark:border-[#30363d] text-[#58524A] dark:text-[#c9d1d9]">
                          {allColumnLeads.length} {allColumnLeads.length === 1 ? 'lead' : 'leads'}
                        </span>
                      </div>
                      <span className="text-[12px] text-[#736B60] dark:text-[#8b949e]">{activeCol.desc}</span>
                    </div>
                  </div>

                  {/* Stage Switcher Pills */}
                  <div className="flex items-center gap-1 bg-white dark:bg-[#21262d] p-1 rounded-xl border border-[#E6E0D4] dark:border-[#30363d] overflow-x-auto text-[12px]">
                    {STAGE_COLUMNS.map((col) => {
                      const count = filteredAndSortedLeads.filter((l) => getStageGroup(l.status) === col.status).length;
                      return (
                        <button
                          key={col.status}
                          onClick={() => setExpandedColumn(col.status)}
                          className={`px-2.5 py-1 rounded-lg font-medium transition-colors whitespace-nowrap cursor-pointer ${
                            expandedColumn === col.status
                              ? 'bg-[#E9F0E9] dark:bg-[rgba(46,160,67,0.2)] text-[#4B6B53] dark:text-[#7ee787] shadow-xs'
                              : 'text-[#736B60] dark:text-[#8b949e] hover:text-[#2C2924] dark:hover:text-[#f0f6fc]'
                          }`}
                        >
                          {col.label.split('.')[1] || col.label} ({count})
                        </button>
                      );
                    })}
                  </div>

                  {/* Actions: Select all in stage + Collapse Column */}
                  <div className="flex items-center gap-2">
                    <button
                      onClick={(e) => toggleSelectColumn(allColumnLeads, e)}
                      className="px-3 py-1.5 rounded-xl border border-[#E6E0D4] dark:border-[#30363d] bg-white dark:bg-[#21262d] text-[12px] font-medium text-[#58524A] dark:text-[#c9d1d9] hover:bg-[#F4F1EA] dark:hover:bg-[#2d333b] flex items-center gap-1.5 transition-colors cursor-pointer"
                    >
                      {isAllColSelected ? (
                        <CheckSquare className="h-3.5 w-3.5 text-[#5B7F63] dark:text-[#7ee787]" />
                      ) : (
                        <Square className="h-3.5 w-3.5" />
                      )}
                      <span>{isAllColSelected ? 'Deselect all' : `Select all ${allColumnLeads.length}`}</span>
                    </button>

                    <button
                      onClick={() => setExpandedColumn(null)}
                      className="px-3 py-1.5 rounded-xl bg-[#5B7F63] hover:bg-[#4B6B53] text-white text-[12px] font-medium flex items-center gap-1.5 transition-colors cursor-pointer shadow-xs"
                      title="Show all stages side by side"
                    >
                      <Minimize2 className="h-3.5 w-3.5" />
                      <span>Back to board</span>
                    </button>
                  </div>
                </div>

                {/* Expanded Grid Area (Fixed Viewport Height) */}
                <div className="h-[calc(100vh-270px)] min-h-[580px] max-h-[760px] overflow-y-auto p-4 custom-scrollbar bg-[#FAF8F4] dark:bg-[#161b22] rounded-2xl border border-[#EFEBE4] dark:border-[#30363d]">
                  {allColumnLeads.length === 0 ? (
                    <div className="text-center py-20 text-[#857C70] dark:text-[#6e7681] text-[13px] italic">
                      No leads in this stage
                    </div>
                  ) : (
                    <>
                      {activeCol.status === 'follow_up' && (
                        <div className="mb-3 grid grid-cols-1 sm:grid-cols-3 gap-2.5 text-[12px]">
                          {(() => {
                            const verCount = allColumnLeads.filter((l) => l.status === 'verification_required').length;
                            const qnCount = allColumnLeads.filter((l) => l.status === 'qualified_no_contact').length;
                            const nutCount = allColumnLeads.filter((l) => l.status === 'nurture').length;
                            return [
                              { title: 'Needs re-checking', sub: 'checked again automatically or by you', count: verCount, accent: 'border-[#CAD8E2]', bg: 'bg-[#E9EEF2]', text: 'text-[#405B73]' },
                              { title: 'Good fit, no email found', sub: 'try phone, form or social instead', count: qnCount, accent: 'border-slate-300 dark:border-slate-700', bg: 'bg-slate-50 dark:bg-slate-900/40', text: 'text-slate-700 dark:text-slate-300' },
                              { title: 'Follow up later', sub: 'no clear problem to solve right now', count: nutCount, accent: 'border-amber-300 dark:border-amber-800', bg: 'bg-amber-50 dark:bg-amber-950/30', text: 'text-amber-800 dark:text-amber-300' },
                            ].map((b) => (
                              <div key={b.title} className={`rounded-xl border ${b.accent} ${b.bg} px-3 py-2`}>
                                <div className={`text-[12px] font-bold ${b.text}`}>{b.title}</div>
                                <div className={`text-[11px] text-[#736B60] dark:text-[#8b949e]`}>{b.sub}</div>
                                <div className={`mt-1 text-[14px] font-extrabold ${b.text}`}>
                                  {b.count} {b.count === 1 ? 'lead' : 'leads'}
                                </div>
                              </div>
                            ));
                          })()}
                        </div>
                      )}
                      <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 xl:grid-cols-4 gap-3.5">
                        {allColumnLeads.map((lead) => renderCard(lead, activeCol, true))}
                      </div>
                    </>
                  )}
                </div>
              </div>
            );
          })()
        ) : (
          /* ============================================================
             PIPELINE BOARD (Fixed Height Columns)
             ============================================================ */
          <div className="overflow-x-auto pb-2 custom-scrollbar">
            <div className="flex gap-3 items-start">
            {STAGE_COLUMNS.map((col) => {
              const allColumnLeads = filteredAndSortedLeads.filter((l) => getStageGroup(l.status) === col.status);
              const limit = colLimits[col.status] || 25;
              const columnLeads = allColumnLeads.slice(0, limit);
              const hasMore = allColumnLeads.length > limit;
              const isAllColSelected =
                allColumnLeads.length > 0 && allColumnLeads.every((l) => selectedLeadIds.has(l.id));
              const isSomeColSelected =
                !isAllColSelected && allColumnLeads.some((l) => selectedLeadIds.has(l.id));

              // An empty stage shrinks to a labelled strip, so the stages that
              // hold leads fit on screen with less sideways scrolling.
              if (allColumnLeads.length === 0) {
                return (
                  <div
                    key={col.status}
                    title={`${col.label}: no leads. ${col.desc}`}
                    className="w-11 shrink-0 rounded-2xl border border-dashed border-[#E6E0D4] bg-[#FAF8F4] h-[calc(100vh-270px)] min-h-[580px] max-h-[760px] flex flex-col items-center gap-3 py-3"
                  >
                    <span className="text-[12px] text-[#736B60]">0</span>
                    <span className="text-[12.5px] font-medium text-[#736B60] [writing-mode:vertical-rl]">{col.label}</span>
                  </div>
                );
              }

              return (
                <div
                  key={col.status}
                  className="w-[264px] shrink-0 xl:flex-1 xl:min-w-[264px] bg-[#FAF8F4] dark:bg-[#161b22] rounded-2xl p-3 border border-[#EFEBE4] dark:border-[#30363d] h-[calc(100vh-270px)] min-h-[580px] max-h-[760px] flex flex-col overflow-hidden shadow-xs"
                >
                  {/* Column Header */}
                  <div className="pb-2.5 mb-2 border-b border-[#EAE4D9] dark:border-[#30363d] flex items-center justify-between gap-1.5 shrink-0">
                    <div className="flex items-center gap-1.5 min-w-0 flex-1">
                      {/* Select All In Column Checkbox */}
                      <button
                        onClick={(e) => toggleSelectColumn(allColumnLeads, e)}
                        className={`p-1 rounded-md transition-colors cursor-pointer shrink-0 ${
                          isAllColSelected
                            ? 'text-[#5B7F63] dark:text-[#7ee787]'
                            : isSomeColSelected
                            ? 'text-[#5B7F63] dark:text-[#7ee787]'
                            : 'text-[#857C70] dark:text-[#6e7681] hover:text-[#2C2924] dark:hover:text-[#f0f6fc]'
                        }`}
                        title={isAllColSelected ? 'Deselect all in this stage' : `Select all ${allColumnLeads.length} in this stage`}
                        aria-label={isAllColSelected ? `Deselect all in ${col.label}` : `Select all in ${col.label}`}
                      >
                        {isAllColSelected ? (
                          <CheckSquare className="h-3.5 w-3.5 fill-[#E9F0E9] dark:fill-[#1b2f23]" />
                        ) : isSomeColSelected ? (
                          <div className="h-3.5 w-3.5 border border-[#5B7F63] dark:border-[#7ee787] rounded flex items-center justify-center">
                            <div className="h-1.5 w-1.5 bg-[#5B7F63] dark:bg-[#7ee787] rounded-xs" />
                          </div>
                        ) : (
                          <Square className="h-3.5 w-3.5" />
                        )}
                      </button>

                      <div className="min-w-0 flex-1">
                        <span title={col.desc} className={`text-[13px] font-semibold block truncate ${col.text}`}>{col.label}</span>
                      </div>
                    </div>

                    <div className="flex items-center gap-1 shrink-0">
                      <span className="text-[12px] font-bold px-2 py-0.5 rounded-full bg-white dark:bg-[#21262d] border border-[#E6E0D4] dark:border-[#30363d] text-[#58524A] dark:text-[#c9d1d9] shadow-xs">
                        {allColumnLeads.length}
                      </span>
                      {/* Open / Maximize Column Button */}
                      <button
                        onClick={() => setExpandedColumn(col.status)}
                        className="p-1 rounded-md text-[#736B60] dark:text-[#8b949e] hover:text-[#2C2924] dark:hover:text-[#f0f6fc] hover:bg-white dark:hover:bg-[#21262d] transition-colors cursor-pointer"
                        title="Open this stage with more detail"
                        aria-label={`Open ${col.label} with more detail`}
                      >
                        <Maximize2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </div>

                  {/* Lead Cards List (Clean, Compact, Easy to Scan) */}
                  <div className="space-y-2 flex-1 overflow-y-auto pr-1 custom-scrollbar">
                    {columnLeads.map((lead) => renderCard(lead, col, false))}

                    {/* Load more button for column scalability */}
                    {hasMore && (
                      <button
                        onClick={() =>
                          setColLimits((prev) => ({
                            ...prev,
                            [col.status]: (prev[col.status] || 25) + 25,
                          }))
                        }
                        className="w-full py-1.5 text-[12px] font-medium text-[#5B7F63] dark:text-[#7ee787] bg-white dark:bg-[#1c2128] border border-[#E6E0D4] dark:border-[#30363d] rounded-lg hover:bg-[#FAF8F4] dark:hover:bg-[#21262d] transition-colors cursor-pointer"
                      >
                        Show {Math.min(25, allColumnLeads.length - limit)} more
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
          </div>
        )
      ) : (
        /* Table View */
        <div className="space-y-4">
          <div className="overflow-x-auto">
            <table className="w-full text-left text-[12.5px]">
              <thead>
                <tr className="border-b border-[#F0EBE0] text-[#736B60] text-[12px] font-medium">
                  <th className="py-2.5 px-3 w-8">
                    <button
                      onClick={togglePageSelection}
                      aria-label={isPageSelected ? 'Deselect this page' : 'Select this page'}
                      title={isPageSelected ? 'Deselect this page' : 'Select this page'}
                      className="p-1 text-[#736B60] hover:text-[#2C2924]"
                    >
                      {isPageSelected ? (
                        <CheckSquare className="h-3.5 w-3.5 text-[#5B7F63]" />
                      ) : (
                        <Square className="h-3.5 w-3.5" />
                      )}
                    </button>
                  </th>
                  <th className="py-2.5 px-3">Business</th>
                  <th className="py-2.5 px-3">Score</th>
                  <th className="py-2.5 px-3">Stage</th>
                  <th className="py-2.5 px-3">Website</th>
                  <th className="py-2.5 px-3">First check</th>
                  <th className="py-2.5 px-3">Contact</th>
                  <th className="py-2.5 px-3">Decision maker</th>
                  <th className="py-2.5 px-3"><span className="sr-only">Action</span></th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#F0EBE0]">
                {paginatedTableLeads.map((lead) => {
                  const score = leadScore(lead);
                  const eligibility = lead.raw.eligibilityDecision || lead.raw.commercialEligibility;
                  const isSelected = selectedLeadIds.has(lead.id);
                  const isDuplicate = checkIsDuplicate(lead);
                  const isSuppressed = isLeadSuppressed(lead);
                  const verification = lead.raw.contactVerification as any;
                  const hasVerified = Boolean(verification?.hasActuallyVerifiedPath || ((verification?.email === 'provider_verified' || verification?.email === 'operator_verified') && (lead.enrichment?.detectedEmail || lead.raw.email)));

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
                            isSelected ? 'text-[#5B7F63]' : 'text-[#857C70] hover:text-[#2C2924]'
                          }`}
                          aria-pressed={isSelected}
                          aria-label={`${isSelected ? 'Deselect' : 'Select'} ${lead.raw.name}`}
                        >
                          {isSelected ? (
                            <CheckSquare className="h-4 w-4 fill-[#E9F0E9]" />
                          ) : (
                            <Square className="h-4 w-4" />
                          )}
                        </button>
                      </td>
                      <td className="py-3 px-3 font-medium text-[#2C2924]">
                        <div className="flex items-center gap-1.5 flex-wrap">
                          <span>{lead.raw.name}</span>
                          {isDuplicate && (
                            <span className="px-1.5 py-0.2 rounded text-[11px] font-semibold bg-[#FFF8E8] text-[#8A6427] border border-[#E7C98B]">
                              Possible duplicate
                            </span>
                          )}
                          {isSuppressed && (
                            <span className="px-1.5 py-0.2 rounded text-[11px] font-semibold bg-[#FFF4F1] text-[#A85F4F] border border-[#E7B8B0]">
                              Do not contact
                            </span>
                          )}
                          {(eligibility === 'excluded' || eligibility === 'needs_review') && (
                            <span className="px-1.5 py-0.2 rounded text-[11px] font-semibold bg-[#FFF8E8] text-[#8A6427] border border-[#E7C98B]">
                              {eligibility === 'excluded' ? 'Excluded by your rules' : 'Check business type'}
                            </span>
                          )}
                        </div>
                        <div className="text-[12px] text-[#736B60]">{lead.raw.category ? `${lead.raw.category} · ` : ''}{lead.raw.city || lead.raw.address}</div>
                      </td>
                      <td className="py-3 px-3 whitespace-nowrap">
                        <span className="font-semibold text-[#2C2924]">{score ?? '—'}</span>
                        <div className="text-[12px] text-[#736B60]">{score === null ? 'No score yet' : priorityLabel(leadPriority(lead))}</div>
                      </td>
                      <td className="py-3 px-3 text-[#2C2924]">{statusLabel(lead.status)}</td>
                      <td className="py-3 px-3 text-[#58524A]">{websiteLabel(lead.enrichment?.websiteQuality)}</td>
                      <td className="py-3 px-3 text-[#58524A]">{firstCheckLabel(lead.raw.yieldAssessment?.yieldBand)}</td>
                      <td className="py-3 px-3">
                        <span className={hasVerified ? 'font-medium text-[#4B6B53]' : 'text-[#736B60]'}>
                          {hasVerified ? 'Verified' : 'Not verified'}
                        </span>
                      </td>
                      <td className="py-3 px-3 text-[#58524A]">{lead.buyerIntelligence?.likelyDecisionMakerRole || 'Not found'}</td>
                      <td className="py-3 px-3 text-right">
                        <button
                          onClick={(e) => {
                            e.stopPropagation();
                            onSelectLead(lead.id);
                          }}
                          aria-label={`Open ${lead.raw.name}`}
                          className="px-2 py-1 rounded-lg text-[12.5px] font-medium text-[#5B7F63] hover:bg-[#E9F0E9] cursor-pointer"
                        >
                          Open
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          {/* Gap 8 Fix: Pagination Controls */}
          <div className="flex flex-col sm:flex-row items-center justify-between gap-3 pt-3 border-t border-[#F0EBE0] text-[12px] text-[#736B60]">
            <div className="flex items-center gap-2">
              <label htmlFor="lead-page-size">Rows per page</label>
              <select
                id="lead-page-size"
                value={pageSize}
                onChange={(e) => {
                  setPageSize(Number(e.target.value));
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
              <span className="px-2 text-[#2C2924]">
                Page {currentPage} of {totalPages}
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
        <div className="fixed inset-0 z-50 bg-black/40 flex items-center justify-center p-4" onClick={(event) => { if (event.target === event.currentTarget) setShowEmailPreview(false); }} role="dialog" aria-modal="true" aria-label="Preview selected emails">
          <div className="w-full max-w-3xl max-h-[85vh] overflow-hidden rounded-2xl bg-white border border-[#E6E0D4] shadow-2xl flex flex-col">
            <div className="p-5 border-b border-[#F0EBE0] flex items-center justify-between">
              <div>
                <h3 className="text-[17px] font-serif text-[#2C2924]">Read before you mark as sent</h3>
                <p className="text-[12px] text-[#736B60] mt-1">Prospera records these as sent. It does not deliver them, so send them from your own email first.</p>
              </div>
              <button type="button" onClick={() => setShowEmailPreview(false)} className="text-[#736B60] hover:text-[#2C2924]" aria-label="Close preview"><X className="h-5 w-5" /></button>
            </div>
            <div className="p-5 overflow-y-auto space-y-3">
              {selectedEmailLeads.length === 0 ? (
                <p className="text-[13px] text-[#A85F4F]">No selected leads are approved with email drafts ready to send.</p>
              ) : selectedEmailLeads.map((lead) => (
                <div key={lead.id} className="rounded-xl border border-[#E6E0D4] bg-[#FAF8F4] p-3">
                  <div className="flex items-center justify-between gap-3">
                    <span className="font-semibold text-[13px] text-[#2C2924]">{lead.raw.name}</span>
                    <span className="text-[12px] text-[#736B60]">{lead.raw.email || lead.enrichment?.detectedEmail || 'No email address'}</span>
                  </div>
                  <div className="text-[12px] text-[#58524A] mt-2"><span className="font-semibold">Subject:</span> {lead.draft?.sequence?.touch1?.subject || lead.draft?.subject || '(no subject)'}</div>
                  <div className="text-[12px] text-[#58524A] mt-1 line-clamp-3 whitespace-pre-wrap">{lead.draft?.sequence?.touch1?.message || lead.draft?.message || '(no message)'}</div>
                </div>
              ))}
            </div>
            <div className="p-5 border-t border-[#F0EBE0] bg-[#FAF8F4] space-y-3">
              <label className="flex items-start gap-2 text-[12px] text-[#58524A]">
                <input type="checkbox" checked={emailDispatchEnabled} onChange={(event) => setEmailDispatchEnabled(event.target.checked)} className="mt-0.5 accent-[#5B7F63]" />
                <span>I have read these emails. Leads without consent, on the do-not-contact list, or contacted recently will still be refused.</span>
              </label>
              <div className="flex justify-end gap-2">
                <button type="button" onClick={() => setShowEmailPreview(false)} className="px-4 py-2 rounded-full text-[12px] text-[#58524A] border border-[#E6E0D4]">Cancel</button>
                <button type="button" disabled={!emailDispatchEnabled || selectedEmailLeads.length === 0} onClick={() => { onBulkSend?.(selectedEmailLeads.map((lead) => lead.id)); setShowEmailPreview(false); setEmailDispatchEnabled(false); }} className="px-4 py-2 rounded-full text-[12px] font-semibold bg-[#5C7690] text-white disabled:opacity-40 disabled:cursor-not-allowed"><Send className="inline h-3.5 w-3.5 mr-1" /> Continue with {selectedEmailLeads.length} {selectedEmailLeads.length === 1 ? 'email' : 'emails'}</button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
