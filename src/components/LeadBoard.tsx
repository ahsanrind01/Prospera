import React, { useState, useMemo, useEffect, useCallback } from 'react';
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
  Maximize2,
  Minimize2,
  Phone,
  Terminal,
} from 'lucide-react';
import { LeadRecord, LeadStatus, SalesPriority, LostReason, RunRecord, SalesOutcomeStatus } from '../types';
import { sortLeadsByPriorityAndFreshness } from '../../lib/signals/changeSignals';

interface LeadBoardProps {
  leads: LeadRecord[];
  runs?: RunRecord[];
  activeRunId?: string | null;
  onSelectLead: (lead: LeadRecord) => void;
  onApproveLead?: (lead: LeadRecord) => void;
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
    desc: 'Auditing, scoring & forming angle…',
    statuses: ['found', 'enriching', 'enriched', 'intelligence_gathered', 'scoring', 'scored', 'arbitrating', 'arbitrated', 'drafting', 'drafted'],
  },
  {
    status: 'awaiting_approval',
    label: '2. Review queue',
    badgeBg: 'bg-[#F6ECDC]',
    text: 'text-[#A8763F]',
    desc: 'Pitch ready for human review',
    statuses: ['awaiting_approval'],
  },
  {
    status: 'approved_sent',
    label: '3. Approved',
    badgeBg: 'bg-[#E9F0E9]',
    text: 'text-[#4B6B53]',
    desc: 'Cleared or dispatched outreach',
    statuses: ['approved', 'sent', 'contacted'],
  },
  {
    status: 'in_pipeline',
    label: '4. In progress',
    badgeBg: 'bg-[#EFE9F0]',
    text: 'text-[#7A6683]',
    desc: 'Replies, meetings & proposals',
    statuses: ['replied', 'interested', 'meeting_booked', 'proposal_sent'],
  },
  {
    status: 'follow_up',
    label: '5. Follow up later',
    badgeBg: 'bg-[#FFF8E8]',
    text: 'text-[#8A6427]',
    desc: 'Nurture, fallback routes and scheduled verification retries',
    statuses: ['nurture', 'qualified_no_contact', 'verification_required'],
  },
  {
    status: 'closed_outcomes',
    label: '6. Closed outcomes',
    badgeBg: 'bg-[#E9F0E9]',
    text: 'text-[#4B6B53]',
    desc: 'Won, lost or not interested',
    statuses: ['won', 'lost', 'not_interested'],
  },
  {
    status: 'not_fit',
    label: '7. Not a fit',
    badgeBg: 'bg-[#F5E9E5]',
    text: 'text-[#A85F4F]',
    desc: 'Confirmed disqualifications',
    statuses: ['rejected'],
  },
  {
    status: 'errors',
    label: '8. Needs retry',
    badgeBg: 'bg-[#FFF8E8]',
    text: 'text-[#8A6427]',
    desc: 'Search or agent processing failed',
    statuses: ['failed'],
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

function getDispositionBadge(disposition?: string) {
  if (!disposition) return null;
  const d = disposition.toLowerCase();
  if (d === 'hot') {
    return <span className="px-1.5 py-0.5 rounded text-[9px] font-bold bg-rose-100 dark:bg-rose-950 text-rose-700 dark:text-rose-300 border border-rose-300 dark:border-rose-800">HOT 🔥</span>;
  }
  if (d === 'warm') {
    return <span className="px-1.5 py-0.5 rounded text-[9px] font-bold bg-amber-100 dark:bg-amber-950 text-amber-800 dark:text-amber-300 border border-amber-300 dark:border-amber-800">WARM ⚡</span>;
  }
  if (d === 'nurture') {
    return <span className="px-1.5 py-0.5 rounded text-[9px] font-bold bg-blue-100 dark:bg-blue-950 text-blue-800 dark:text-blue-300 border border-blue-300 dark:border-blue-800">NURTURE ⏳</span>;
  }
  if (d === 'reject') {
    return <span className="px-1.5 py-0.5 rounded text-[9px] font-bold bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-400 border border-slate-300 dark:border-slate-700">REJECT</span>;
  }
  return null;
}

function getContactabilityBadge(rung?: string) {
  if (!rung) return null;
  const colors: Record<string, string> = {
    C1: 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300 border-emerald-300 dark:border-emerald-800',
    C2: 'bg-teal-100 text-teal-800 dark:bg-teal-950 dark:text-teal-300 border-teal-300 dark:border-teal-800',
    C3: 'bg-blue-100 text-blue-800 dark:bg-blue-950 dark:text-blue-300 border-blue-300 dark:border-blue-800',
    C4: 'bg-indigo-100 text-indigo-800 dark:bg-indigo-950 dark:text-indigo-300 border-indigo-300 dark:border-indigo-800',
    C5: 'bg-slate-100 text-slate-800 dark:bg-slate-800 dark:text-slate-300 border-slate-300 dark:border-slate-700',
    C0: 'bg-rose-100 text-rose-800 dark:bg-rose-950 dark:text-rose-300 border-rose-300 dark:border-rose-800',
  };
  const titles: Record<string, string> = {
    C1: 'C1: Named Provider Verified',
    C2: 'C2: Named Inferred/Validated',
    C3: 'C3: Role Inbox or Verified Form',
    C4: 'C4: Contact/Booking Form Only',
    C5: 'C5: Phone/Social Route Only',
    C0: 'C0: Uncontactable',
  };
  return (
    <span
      className={`px-1.5 py-0.5 rounded text-[9px] font-bold border ${colors[rung] || colors.C0}`}
      title={titles[rung] || rung}
    >
      {rung}
    </span>
  );
}

export const LeadBoard: React.FC<LeadBoardProps> = ({
  leads,
  runs = [],
  onSelectLead,
  onApproveLead,
  onOpenLogs,
  onRejectLead,
  onSendLead,
  onBulkApprove,
  onBulkReject,
  onBulkSend,
  onUpdateOutcome,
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

  const reconcile = useCallback(async (leadId: string) => {
    try {
      await fetch(`/api/leads/${leadId}/reconcile`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({}) });
      if (typeof window !== 'undefined') window.location.reload();
    } catch {
      /* swallow — operator can retry */
    }
  }, []);
  const [selectedRunId, setSelectedRunId] = useState<string>(initial.selectedRunId);

  useEffect(() => {
    if (selectedRunIdProp !== undefined && selectedRunIdProp !== selectedRunId) {
      setSelectedRunId(selectedRunIdProp);
    }
  }, [selectedRunIdProp]);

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
  }, [searchQuery, priorityFilter, qualityFilter, stageFilter, sortBy, selectedRunId, yieldFilter, eligibilityFilter, visualFilter, freshnessFilter, suppressionFilter]);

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
      const isStale = Boolean(lead.contactStrategy?.routeFreshness?.stalenessWarning || lead.raw.businessFreshness?.status === 'stale');
      const matchesFreshness = freshnessFilter === 'all' || (freshnessFilter === 'stale_only' ? isStale : !isStale);

      // Suppression filter
      const isSuppressed = Boolean(lead.contactStrategy?.suppressionState?.isSuppressed || lead.raw.suppressionState?.isSuppressed);
      const matchesSuppression = suppressionFilter === 'all' || (suppressionFilter === 'suppressed' ? isSuppressed : !isSuppressed);

      // Contactability Rung filter
      const rung = lead.contactabilityGrade || lead.fourDimensionProfile?.contactability || 'C0';
      const matchesContactability = contactabilityFilter === 'all' || rung === contactabilityFilter;

      // Disposition filter
      const disp = lead.disposition || lead.fourDimensionProfile?.disposition || 'nurture';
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

  const selectCurrentPage = () => {
    const pageIds = paginatedTableLeads.map((l) => l.id);
    setSelectedLeadIds(new Set(pageIds));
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
    <div className="bg-white border border-[#E6E0D4] rounded-3xl p-6 sm:p-7 shadow-sm relative" id="leads-board-panel">
      {/* Cockpit Header & Search Controls */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 pb-5 mb-5 border-b border-[#F0EBE0]">
        <div className="flex items-center gap-3.5">
          <div className="h-10 w-10 rounded-full bg-[#E9F0E9] border border-[#CDDCC9] flex items-center justify-center text-[#5B7F63]">
            <Compass className="h-5 w-5" strokeWidth={1.75} />
          </div>
          <div>
            <h3 className="text-[17px] font-serif font-medium text-[#2C2924] flex items-center gap-2">
              <span>{stageFilter === 'action_needed' ? 'Review workspace' : 'Leads'}</span>
              <span className="text-[12.5px] text-[#8C8478] font-sans font-normal px-2 py-0.5 rounded-full bg-[#FAF8F4] border border-[#F0EBE0]">
                {filteredAndSortedLeads.length} leads
              </span>
            </h3>
            <p className="text-[12.5px] text-[#8C8478] mt-0.5">
              {stageFilter === 'action_needed' ? 'Review waiting leads and track approved outreach.' : 'Review the strongest opportunities first. Open a lead to see the evidence and draft.'}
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
                onChange={(e) => {
                  setSelectedRunId(e.target.value);
                  onSelectedRunIdChange?.(e.target.value);
                }}
                className="bg-[#FAF8F4] border border-[#E6E0D4] rounded-full pl-8 pr-4 py-1.5 text-[12px] text-[#58524A] focus:outline-none focus:border-[#5B7F63] transition-colors cursor-pointer max-w-[200px] truncate"
                title="Filter by search run batch"
              >
                <option value="all">All runs · {leads.length} leads</option>
                {runs.map((r) => {
                  const runLeadsCount = leads.filter((l) => l.runId === r.id).length;
                  return (
                    <option key={r.id} value={r.id}>
                      {r.id === runs[0]?.id ? 'Current run · ' : ''}{r.category} · {r.city} · {runLeadsCount} leads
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
              placeholder="Search leads…"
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

      {/* Visible Board Scope Indicator */}
      <div className="flex flex-wrap items-center justify-between gap-3 mb-3 px-3.5 py-2.5 rounded-xl bg-[#FAF8F4] dark:bg-[#161b22] border border-[#E6E0D4] dark:border-[#30363d] text-[11.5px]">
        <div className="flex flex-wrap items-center gap-2 text-[#58524A] dark:text-[#c9d1d9]">
          <span className="font-semibold uppercase tracking-wider text-[10px] text-[#8C8478]">Board Scope:</span>
          {selectedRunId === 'all' ? (
            <span><strong>All Runs</strong> · {leads.length} total leads across workspace</span>
          ) : (
            <span>
              <strong>Run {selectedRunId.slice(0, 8)}</strong> ({runs?.find((r) => r.id === selectedRunId)?.city || 'City'} {runs?.find((r) => r.id === selectedRunId)?.category || 'Category'}) · {filteredAndSortedLeads.length} leads in scope
            </span>
          )}
        </div>
        <div className="flex items-center gap-3">
          {selectedRunId !== 'all' && onOpenLogs && (
            <button
              onClick={() => onOpenLogs(selectedRunId)}
              className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-[11px] font-semibold bg-indigo-50 dark:bg-indigo-950/60 border border-indigo-200 dark:border-indigo-800 text-indigo-700 dark:text-indigo-300 hover:bg-indigo-100 dark:hover:bg-indigo-900 transition shadow-xs"
              title="Inspect raw data flow and execution trace for this run only"
            >
              <Terminal className="h-3 w-3 text-indigo-600 dark:text-indigo-400" />
              <span>View Run Raw Data Flow</span>
            </button>
          )}
          <span className="text-[11px] text-[#8C8478]">
            Showing {filteredAndSortedLeads.length} of {leads.length} leads
          </span>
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
            <option value="all">All priorities</option>
            <option value="P1">P1 · Highest</option>
            <option value="P2">P2 · Strong</option>
            <option value="P3">P3 · Nurture</option>
            <option value="P4">P4 · Low</option>
            <option value="REJECT">Rejected</option>
          </select>

          {/* Website Quality */}
          <select
            value={qualityFilter}
            onChange={(e) => setQualityFilter(e.target.value)}
            className="bg-[#FAF8F4] border border-[#E6E0D4] rounded-lg px-2.5 py-1 text-[#58524A] focus:outline-none focus:border-[#5B7F63]"
          >
            <option value="all">All website status</option>
            <option value="none">No website</option>
            <option value="poor">Poor / outdated</option>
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
            <option value="all">All stages</option>
            <option value="action_needed">Needs review</option>
            <option value="pipeline">In progress</option>
            <option value="approved">Approved</option>
            <option value="sent">Sent / Contacted</option>
            <option value="nurture">Follow up later</option>
            <option value="won">Won Deals</option>
            <option value="lost">Lost</option>
            <option value="rejected">Not a fit / rejected</option>
            <option value="failed">Needs retry</option>
          </select>

          {/* Disposition */}
          <select
            value={dispositionFilter}
            onChange={(e) => setDispositionFilter(e.target.value)}
            className="bg-[#FAF8F4] border border-[#E6E0D4] rounded-lg px-2.5 py-1 text-[#58524A] focus:outline-none focus:border-[#5B7F63]"
            title="Filter by 4-Dimension Lead Disposition"
          >
            <option value="all">All Dispositions</option>
            <option value="hot">HOT 🔥</option>
            <option value="warm">WARM ⚡</option>
            <option value="nurture">NURTURE ⏳</option>
            <option value="reject">REJECT</option>
          </select>

          {/* Contactability Rung */}
          <select
            value={contactabilityFilter}
            onChange={(e) => setContactabilityFilter(e.target.value)}
            className="bg-[#FAF8F4] border border-[#E6E0D4] rounded-lg px-2.5 py-1 text-[#58524A] focus:outline-none focus:border-[#5B7F63]"
            title="Filter by Contactability Ladder (C0 - C5)"
          >
            <option value="all">All Contactability</option>
            <option value="C1">C1 · Named Verified</option>
            <option value="C2">C2 · Named Valid</option>
            <option value="C3">C3 · Role / Form</option>
            <option value="C4">C4 · Form Only</option>
            <option value="C5">C5 · Phone / Social</option>
            <option value="C0">C0 · Uncontactable</option>
          </select>

          <button type="button" onClick={() => setShowAdvancedFilters((value) => !value)} className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border border-[#E6E0D4] text-[#58524A] hover:bg-[#F4F1EA] transition-colors">
            <Filter className="h-3 w-3" /> {showAdvancedFilters ? 'Less filters' : 'More filters'}
          </button>

          {showAdvancedFilters && <>
            <select aria-label="Filter by evidence confidence" value={confidenceFilter} onChange={(e) => setConfidenceFilter(e.target.value as 'all' | 'high' | 'low')} className="bg-[#FAF8F4] border border-[#E6E0D4] rounded-lg px-2.5 py-1 text-[#58524A] focus:outline-none focus:border-[#5B7F63]">
              <option value="all">All evidence</option>
              <option value="high">Strong evidence</option>
              <option value="low">Needs evidence</option>
            </select>

            <select aria-label="Filter by contact readiness" value={contactFilter} onChange={(e) => setContactFilter(e.target.value as 'all' | 'ready' | 'missing')} className="bg-[#FAF8F4] border border-[#E6E0D4] rounded-lg px-2.5 py-1 text-[#58524A] focus:outline-none focus:border-[#5B7F63]">
              <option value="all">All contact</option>
              <option value="ready">Verified Route</option>
              <option value="missing">Unverified Route</option>
            </select>

            <select aria-label="Filter by yield band" value={yieldFilter} onChange={(e) => setYieldFilter(e.target.value as any)} className="bg-[#FAF8F4] border border-[#E6E0D4] rounded-lg px-2.5 py-1 text-[#58524A] focus:outline-none focus:border-[#5B7F63]">
              <option value="all">All yield</option>
              <option value="high">High yield</option>
              <option value="medium">Medium yield</option>
              <option value="near_miss">Near miss</option>
              <option value="unviable">Unviable</option>
            </select>

            <select aria-label="Filter by commercial eligibility" value={eligibilityFilter} onChange={(e) => setEligibilityFilter(e.target.value as any)} className="bg-[#FAF8F4] border border-[#E6E0D4] rounded-lg px-2.5 py-1 text-[#58524A] focus:outline-none focus:border-[#5B7F63]">
              <option value="all">All eligibility</option>
              <option value="eligible">Eligible</option>
              <option value="needs_review">Needs review</option>
              <option value="excluded">Excluded</option>
              <option value="unknown">Unknown</option>
            </select>

            <select aria-label="Filter by visual audit" value={visualFilter} onChange={(e) => setVisualFilter(e.target.value as any)} className="bg-[#FAF8F4] border border-[#E6E0D4] rounded-lg px-2.5 py-1 text-[#58524A] focus:outline-none focus:border-[#5B7F63]">
              <option value="all">All visual status</option>
              <option value="completed">Visual audit done</option>
              <option value="skipped">Visual skipped</option>
              <option value="failed">Visual failed</option>
            </select>

            <select aria-label="Filter by freshness" value={freshnessFilter} onChange={(e) => setFreshnessFilter(e.target.value as any)} className="bg-[#FAF8F4] border border-[#E6E0D4] rounded-lg px-2.5 py-1 text-[#58524A] focus:outline-none focus:border-[#5B7F63]">
              <option value="all">All freshness</option>
              <option value="fresh_only">Fresh only</option>
              <option value="stale_only">Stale warning</option>
            </select>

            <select aria-label="Filter by suppression" value={suppressionFilter} onChange={(e) => setSuppressionFilter(e.target.value as any)} className="bg-[#FAF8F4] border border-[#E6E0D4] rounded-lg px-2.5 py-1 text-[#58524A] focus:outline-none focus:border-[#5B7F63]">
              <option value="all">All suppression</option>
              <option value="clear">Clear to contact</option>
              <option value="suppressed">Suppressed only</option>
            </select>

            <label className="flex items-center gap-1.5 text-[#58524A] px-1 cursor-pointer">
              <input type="checkbox" checked={disagreementOnly} onChange={(e) => setDisagreementOnly(e.target.checked)} className="accent-[#7A6683]" />
              Score changed
            </label>
          </>}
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
            <span>Sort:</span>
            <select
              value={sortBy}
              onChange={(e) => setSortBy(e.target.value as any)}
              className="bg-transparent font-medium text-[#2C2924] focus:outline-none cursor-pointer"
            >
              <option value="score">Score</option>
              <option value="confidence">Evidence</option>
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
                Reject ({selectedLeadIds.size})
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
        <div className="rounded-2xl border border-dashed border-[#D9D1C3] bg-[#FAF8F4] dark:bg-[#161b22] px-6 py-14 text-center">
          <Filter className="mx-auto h-7 w-7 text-[#B3AA9C] dark:text-[#6e7681]" />
          <h4 className="mt-3 text-[15px] font-serif text-[#2C2924] dark:text-[#f0f6fc]">{leads.length === 0 ? 'No leads discovered yet' : 'No leads match these filters'}</h4>
          <p className="mt-1 text-[12.5px] text-[#8C8478] dark:text-[#8b949e]">{leads.length === 0 ? 'Start a search to build your review queue.' : 'Try clearing a filter or broadening your search.'}</p>
          {leads.length > 0 && <button type="button" onClick={() => { setSelectedRunId('all'); onSelectedRunIdChange?.('all'); setSearchQuery(''); setPriorityFilter('all'); setQualityFilter('all'); setStageFilter('all'); setConfidenceFilter('all'); setContactFilter('all'); setDisagreementOnly(false); }} className="mt-4 rounded-full bg-[#5B7F63] px-4 py-2 text-[12px] font-semibold text-white hover:bg-[#4B6B53]">Clear filters</button>}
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
                        <span className="text-[11.5px] font-bold px-2 py-0.5 rounded-full bg-white dark:bg-[#21262d] border border-[#E6E0D4] dark:border-[#30363d] text-[#58524A] dark:text-[#c9d1d9]">
                          {allColumnLeads.length} {allColumnLeads.length === 1 ? 'Lead' : 'Leads'}
                        </span>
                      </div>
                      <span className="text-[12px] text-[#8C8478] dark:text-[#8b949e]">{activeCol.desc}</span>
                    </div>
                  </div>

                  {/* Stage Switcher Pills */}
                  <div className="flex items-center gap-1 bg-white dark:bg-[#21262d] p-1 rounded-xl border border-[#E6E0D4] dark:border-[#30363d] overflow-x-auto text-[11.5px]">
                    {STAGE_COLUMNS.map((col) => {
                      const count = filteredAndSortedLeads.filter((l) => getStageGroup(l.status) === col.status).length;
                      return (
                        <button
                          key={col.status}
                          onClick={() => setExpandedColumn(col.status)}
                          className={`px-2.5 py-1 rounded-lg font-medium transition-colors whitespace-nowrap cursor-pointer ${
                            expandedColumn === col.status
                              ? 'bg-[#E9F0E9] dark:bg-[rgba(46,160,67,0.2)] text-[#4B6B53] dark:text-[#7ee787] shadow-xs'
                              : 'text-[#8C8478] dark:text-[#8b949e] hover:text-[#2C2924] dark:hover:text-[#f0f6fc]'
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
                      className="px-3 py-1.5 rounded-xl border border-[#E6E0D4] dark:border-[#30363d] bg-white dark:bg-[#21262d] text-[11.5px] font-medium text-[#58524A] dark:text-[#c9d1d9] hover:bg-[#F4F1EA] dark:hover:bg-[#2d333b] flex items-center gap-1.5 transition-colors cursor-pointer"
                    >
                      {isAllColSelected ? (
                        <CheckSquare className="h-3.5 w-3.5 text-[#5B7F63] dark:text-[#7ee787]" />
                      ) : (
                        <Square className="h-3.5 w-3.5" />
                      )}
                      <span>{isAllColSelected ? 'Deselect Stage' : `Select All (${allColumnLeads.length})`}</span>
                    </button>

                    <button
                      onClick={() => setExpandedColumn(null)}
                      className="px-3 py-1.5 rounded-xl bg-[#5B7F63] hover:bg-[#4B6B53] text-white text-[11.5px] font-medium flex items-center gap-1.5 transition-colors cursor-pointer shadow-xs"
                      title="Return to 5-column view"
                    >
                      <Minimize2 className="h-3.5 w-3.5" />
                      <span>5-Column View</span>
                    </button>
                  </div>
                </div>

                {/* Expanded Grid Area (Fixed Viewport Height) */}
                <div className="h-[calc(100vh-270px)] min-h-[580px] max-h-[760px] overflow-y-auto p-4 custom-scrollbar bg-[#FAF8F4] dark:bg-[#161b22] rounded-2xl border border-[#EFEBE4] dark:border-[#30363d]">
                  {allColumnLeads.length === 0 ? (
                    <div className="text-center py-20 text-[#B3AA9C] dark:text-[#6e7681] text-[13px] italic">
                      No leads currently in this stage
                    </div>
                  ) : (
                    <>
                      {activeCol.status === 'follow_up' && (
                        <div className="mb-3 grid grid-cols-3 gap-2.5 text-[11.5px]">
                          {(() => {
                            const verCount = allColumnLeads.filter((l) => l.status === 'verification_required').length;
                            const qnCount = allColumnLeads.filter((l) => l.status === 'qualified_no_contact').length;
                            const nutCount = allColumnLeads.filter((l) => l.status === 'nurture').length;
                            return [
                              { title: 'Verification required', sub: 'recheck queued or manual check needed', count: verCount, accent: 'border-blue-300 dark:border-blue-800', bg: 'bg-blue-50 dark:bg-blue-950/30', text: 'text-blue-800 dark:text-blue-300' },
                              { title: 'Qualified, no cold route', sub: 'no dialable phone or real email', count: qnCount, accent: 'border-slate-300 dark:border-slate-700', bg: 'bg-slate-50 dark:bg-slate-900/40', text: 'text-slate-700 dark:text-slate-300' },
                              { title: 'Nurture until next trigger', sub: 'no current pain gate', count: nutCount, accent: 'border-amber-300 dark:border-amber-800', bg: 'bg-amber-50 dark:bg-amber-950/30', text: 'text-amber-800 dark:text-amber-300' },
                            ].map((b) => (
                              <div key={b.title} className={`rounded-xl border ${b.accent} ${b.bg} px-3 py-2`}>
                                <div className={`text-[12px] font-bold ${b.text}`}>{b.title}</div>
                                <div className={`text-[10.5px] text-[#8C8478] dark:text-[#8b949e]`}>{b.sub}</div>
                                <div className={`mt-1 text-[14px] font-extrabold ${b.text}`}>
                                  {b.count} {b.count === 1 ? 'lead' : 'leads'}
                                </div>
                              </div>
                            ));
                          })()}
                        </div>
                      )}
                      <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 xl:grid-cols-4 gap-3.5">
                      {allColumnLeads.map((lead) => {
                        const finalScore = lead.finalScore ?? lead.scoring?.score ?? 0;
                        const priority = lead.priority || lead.scoring?.priority || 'P3';
                        const isSelected = selectedLeadIds.has(lead.id);
                        const hasDisagreement = lead.arbiter && !lead.arbiter.agrees;
                        const isSynthetic = Boolean(lead.raw?.isSynthetic || lead.isSynthetic);
                        const inFlight = activeCol.status === 'in_progress' ? getInFlightProgress(lead.status) : null;

                        return (
                          <div
                            key={lead.id}
                            onClick={() => onSelectLead(lead.id)}
                            className={`p-3.5 rounded-2xl border shadow-xs transition-all cursor-pointer space-y-2.5 group relative flex flex-col justify-between ${
                              isSelected
                                ? 'border-[#5B7F63] dark:border-[#3fb950] ring-1 ring-[#5B7F63]/30 bg-[#F9FAF8] dark:bg-[rgba(46,160,67,0.12)]'
                                : 'bg-white dark:bg-[#1c2128] border-[#E6E0D4] dark:border-[#30363d] hover:border-[#5B7F63] dark:hover:border-[#5B7F63]'
                            }`}
                          >
                            <div className="space-y-2">
                              {/* Top Row: Checkbox + Name + Priority & Score */}
                              <div className="flex items-start justify-between gap-2">
                                <div className="flex items-start gap-2 flex-1 min-w-0">
                                  <button
                                    onClick={(e) => toggleSelectLead(lead.id, e)}
                                    className={`mt-0.5 p-0.5 rounded transition-colors ${
                                      isSelected ? 'text-[#5B7F63] dark:text-[#7ee787]' : 'text-[#D8D2C7] dark:text-[#6e7681] group-hover:text-[#8C8478]'
                                    }`}
                                    title={isSelected ? 'Deselect lead' : 'Select lead for bulk action'}
                                  >
                                    {isSelected ? (
                                      <CheckSquare className="h-4 w-4 fill-[#E9F0E9] dark:fill-[#1b2f23]" />
                                    ) : (
                                      <Square className="h-4 w-4" />
                                    )}
                                  </button>

                                  <div className="flex-1 min-w-0">
                                    <h4 className="text-[13.5px] font-semibold text-[#2C2924] dark:text-[#f0f6fc] truncate group-hover:text-[#4B6B53] dark:group-hover:text-[#7ee787] transition-colors">
                                      {lead.raw.name}
                                    </h4>
                                    <p className="text-[11.5px] text-[#8C8478] dark:text-[#8b949e] truncate mt-0.5">
                                      {lead.raw.category || 'Local Business'} · {lead.raw.city || lead.raw.address.split(',')[0]}
                                    </p>
                                  </div>
                                </div>

                                <div className="flex items-center gap-1 shrink-0 flex-wrap justify-end">
                                  {getDispositionBadge(lead.disposition || lead.fourDimensionProfile?.disposition)}
                                  {getContactabilityBadge(lead.contactabilityGrade || lead.fourDimensionProfile?.contactability)}
                                  {(lead.commercialFit ?? lead.fourDimensionProfile?.commercialFit) != null && (
                                    <span className="px-1.5 py-0.5 rounded-md bg-sky-50 text-sky-800 dark:bg-sky-950/60 dark:text-sky-300 border border-sky-200 dark:border-sky-900 font-semibold" title="4D commercial fit">
                                      Fit {lead.commercialFit ?? lead.fourDimensionProfile?.commercialFit}
                                    </span>
                                  )}
                                  {(lead.painEvidence ?? lead.fourDimensionProfile?.painEvidence) != null && (
                                    <span className="px-1.5 py-0.5 rounded-md bg-rose-50 text-rose-800 dark:bg-rose-950/60 dark:text-rose-300 border border-rose-200 dark:border-rose-900 font-semibold" title="4D pain evidence">
                                      Pain {lead.painEvidence ?? lead.fourDimensionProfile?.painEvidence}
                                    </span>
                                  )}
                                  <span
                                    className={`px-1.5 py-0.5 rounded text-[9.5px] font-bold ${
                                      priority === 'P1'
                                        ? 'bg-[#E9F0E9] dark:bg-[rgba(46,160,67,0.18)] text-[#4B6B53] dark:text-[#7ee787] border border-[#CDDCC9] dark:border-[rgba(46,160,67,0.35)]'
                                        : priority === 'P2'
                                        ? 'bg-[#E9EEF2] dark:bg-[rgba(88,166,255,0.18)] text-[#5C7690] dark:text-[#79c0ff] border border-[#CAD8E2] dark:border-[rgba(88,166,255,0.35)]'
                                        : priority === 'P3'
                                        ? 'bg-[#F6ECDC] dark:bg-[rgba(210,153,34,0.18)] text-[#A8763F] dark:text-[#f0883e] border border-[#E6D3B2] dark:border-[rgba(210,153,34,0.35)]'
                                        : 'bg-[#F4F1EA] dark:bg-[#21262d] text-[#8C8478] dark:text-[#8b949e] border border-[#E6E0D4] dark:border-[#30363d]'
                                    }`}
                                  >
                                    {priority}
                                  </span>
                                  {finalScore > 0 && (
                                    <div
                                      className={`px-1.5 py-0.5 rounded-full text-[11px] font-semibold ${
                                        finalScore >= 75
                                          ? 'bg-[#E9F0E9] dark:bg-[rgba(46,160,67,0.18)] text-[#4B6B53] dark:text-[#7ee787]'
                                          : finalScore >= 50
                                          ? 'bg-[#F6ECDC] dark:bg-[rgba(210,153,34,0.18)] text-[#A8763F] dark:text-[#f0883e]'
                                          : 'bg-[#F4F1EA] dark:bg-[#21262d] text-[#8C8478] dark:text-[#8b949e]'
                                      }`}
                                    >
                                      {finalScore}
                                    </div>
                                  )}
                                </div>
                              </div>

                              {/* Progress bar if in-flight */}
                              {inFlight && (
                                <div className="bg-[#FAF8F4] dark:bg-[#21262d] p-2 rounded-xl border border-[#EAE4D9] dark:border-[#30363d] space-y-1">
                                  <div className="flex items-center justify-between text-[10.5px]">
                                    <span className="font-semibold text-[#5C7690] dark:text-[#79c0ff]">
                                      Step {inFlight.step}/6: {inFlight.label}
                                    </span>
                                    <span className="text-[#8C8478] dark:text-[#8b949e] font-mono">{inFlight.percent}%</span>
                                  </div>
                                  <div className="grid grid-cols-6 gap-1 h-1.5 w-full">
                                    {[1, 2, 3, 4, 5, 6].map((st) => (
                                      <div
                                        key={st}
                                        className={`rounded-full ${
                                          st <= inFlight.step ? 'bg-[#5B7F63] dark:bg-[#3fb950]' : 'bg-[#E6E0D4] dark:bg-[#30363d]'
                                        }`}
                                      />
                                    ))}
                                  </div>
                                </div>
                              )}

                              {/* Concise Signals row */}
                              <div className="flex flex-wrap items-center gap-1.5 text-[10.5px]">
                                {lead.status === 'awaiting_approval' && (
                                  <span className="px-1.5 py-0.5 rounded-md bg-amber-50 text-amber-800 dark:bg-amber-950/60 dark:text-amber-300 border border-amber-200 dark:border-amber-900 font-bold">
                                    Email approval queue
                                  </span>
                                )}
                                {lead.status === 'qualified_no_contact' && (
                                  <span className="px-1.5 py-0.5 rounded-md bg-slate-50 text-slate-700 dark:bg-slate-800 dark:text-slate-300 border border-slate-200 dark:border-slate-700 font-semibold">
                                    Fallback route only
                                  </span>
                                )}
                                {lead.status === 'verification_required' && (
                                  <span className="px-1.5 py-0.5 rounded-md bg-blue-50 text-blue-800 dark:bg-blue-950/60 dark:text-blue-300 border border-blue-200 dark:border-blue-900 font-semibold">
                                    {lead.enrichment?.promptInjectionDetected || (lead.verificationReasons || []).some((reason) => /prompt injection|instruction-like|external.*metadata/i.test(reason))
                                      ? 'Manual verification required'
                                      : 'Automated re-verification queued'}
                                  </span>
                                )}
                                {(lead.moneyScore != null || lead.signalHarvest?.moneyScore != null) && (
                                  <span className="px-1.5 py-0.5 rounded-md bg-emerald-50 text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-900 font-semibold flex items-center gap-1" title="Money Score: Commercial Infrastructure / Spend">
                                    💰 M: {lead.moneyScore ?? lead.signalHarvest?.moneyScore}
                                  </span>
                                )}
                                {(lead.painScore != null || lead.signalHarvest?.painScore != null) && (
                                  <span className="px-1.5 py-0.5 rounded-md bg-rose-50 text-rose-800 dark:bg-rose-950/60 dark:text-rose-300 border border-rose-200 dark:border-rose-900 font-semibold flex items-center gap-1" title="Pain Score: Capture / Inquiry Defect Severity">
                                    🔥 P: {lead.painScore ?? lead.signalHarvest?.painScore}
                                  </span>
                                )}
                                {lead.offerAssessment?.offerTier && (
                                  <span className="px-1.5 py-0.5 rounded-md bg-purple-50 text-purple-700 dark:bg-purple-950/60 dark:text-purple-300 border border-purple-200 dark:border-purple-900 font-bold" title={`Offer Tier: ${lead.offerAssessment.offerTier} (${lead.offerAssessment.primaryOffer})`}>
                                    Tier {lead.offerAssessment.offerTier}
                                  </span>
                                )}
                                {lead.signalHarvest?.signals?.some((s) => s.type === 'ads_to_weak_landing') && (
                                  <span className="px-1.5 py-0.5 rounded-md bg-amber-50 text-amber-800 dark:bg-amber-950/60 dark:text-amber-300 border border-amber-300 dark:border-amber-900 font-semibold flex items-center gap-1" title="Paid ads leaking to broken or slow mobile page">
                                    ⚠️ Ad Funnel Leak
                                  </span>
                                )}
                                {lead.signalHarvest?.signals?.some((s) => s.type === 'customer_reported_unreachable' || s.type === 'unanswered_phone') && (
                                  <span className="px-1.5 py-0.5 rounded-md bg-rose-50 text-rose-700 dark:bg-rose-950/60 dark:text-rose-300 border border-rose-200 dark:border-rose-900 flex items-center gap-1 font-semibold" title="Customers reported unreachable by phone in reviews">
                                    <Phone className="h-2.5 w-2.5" /> Unreachable (Reviews)
                                  </span>
                                )}
                                {lead.signalHarvest?.signals?.some((s) => s.type === 'meta_active_ads' || s.type === 'meta_sustained_ads') && (
                                  <span className="px-1.5 py-0.5 rounded-md bg-blue-50 text-blue-700 dark:bg-blue-950/60 dark:text-blue-300 border border-blue-200 dark:border-blue-900 font-semibold">
                                    Meta Ads Active
                                  </span>
                                )}
                                {lead.signalHarvest?.signals?.some((s) => s.type === 'meta_pixel') && (
                                  <span className="px-1.5 py-0.5 rounded-md bg-blue-50 text-blue-700 dark:bg-blue-950/60 dark:text-blue-300 border border-blue-200 dark:border-blue-900 font-semibold" title="Meta Pixel detected on the website">
                                    Meta Pixel
                                  </span>
                                )}
                                {lead.signalHarvest?.signals?.some((s) => s.type === 'google_ads_pixel') && (
                                  <span className="px-1.5 py-0.5 rounded-md bg-orange-50 text-orange-700 dark:bg-orange-950/60 dark:text-orange-300 border border-orange-200 dark:border-orange-900 font-semibold" title="Google Ads conversion tag detected on the website">
                                    Google Ads Pixel
                                  </span>
                                )}
                                {lead.signalHarvest?.signals?.some((s) => s.type === 'booking_saas') && (
                                  <span className="px-1.5 py-0.5 rounded-md bg-indigo-50 text-indigo-700 dark:bg-indigo-950/60 dark:text-indigo-300 border border-indigo-200 dark:border-indigo-900 font-semibold">
                                    Booking SaaS
                                  </span>
                                )}
                                {lead.signalHarvest?.signals?.some((s) => s.type === 'aggregator_listing') && (
                                  <span className="px-1.5 py-0.5 rounded-md bg-teal-50 text-teal-700 dark:bg-teal-950/60 dark:text-teal-300 border border-teal-200 dark:border-teal-900 font-semibold">
                                    Marketplace Listed
                                  </span>
                                )}
                                {lead.enrichment?.websiteQuality && (
                                  <span className="px-2 py-0.5 rounded-md bg-[#FAF8F4] dark:bg-[#21262d] border border-[#EAE4D9] dark:border-[#30363d] text-[#58524A] dark:text-[#c9d1d9] capitalize">
                                    {lead.enrichment.websiteQuality === 'none' ? 'Website: None' : `Website: ${lead.enrichment.websiteQuality}`}
                                  </span>
                                )}
                                {lead.raw.yieldAssessment?.yieldBand && <span className="px-2 py-0.5 rounded-md bg-[#FFF8E8] text-[#8A6427] border border-[#E7C98B]">Yield: {lead.raw.yieldAssessment.yieldBand}</span>}
                                {lead.raw.visualAudit?.status && <span className="px-2 py-0.5 rounded-md bg-[#E9EEF2] text-[#5C7690]">Visual: {lead.raw.visualAudit.status}</span>}
                                {lead.raw.contactVerification && <span className="px-2 py-0.5 rounded-md bg-[#FAF8F4] text-[#58524A] border border-[#EAE4D9]">Contact: {lead.raw.contactVerification.hasActuallyVerifiedPath ? 'verified' : 'observed only'}</span>}
                                {/* Email provenance chip: distinguishes an address the
                                    business published itself (high reply rate) from an
                                    SMTP-inferred role pattern (low reply rate). */}
                                {(lead.raw.discoverySources || []).includes('apify_contact_email') && (
                                  <span className="px-1.5 py-0.5 rounded-md bg-emerald-50 text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-900 font-bold" title="This business published its email on its Google Business Profile. Self-published addresses reply at a materially higher rate than inferred role patterns.">
                                    ✉ Google-published
                                  </span>
                                )}
                                {!(lead.raw.discoverySources || []).includes('apify_contact_email')
                                  && (lead.enrichment?.contactDiscovery?.emails || []).some((e) => e.source === 'prospera_inference') && (
                                  <span className="px-1.5 py-0.5 rounded-md bg-amber-50 text-amber-800 dark:bg-amber-950/60 dark:text-amber-300 border border-amber-200 dark:border-amber-900 font-semibold" title="Address was generated from a common role pattern (info@/hello@/contact@) and MX-checked. The business never published it. Expect a lower reply rate.">
                                    ✉ Pattern-inferred
                                  </span>
                                )}
                                {(lead.enrichment?.contactDiscovery?.emails || []).some((e) => e.source === 'prospera_deep_crawl') && (
                                  <span className="px-1.5 py-0.5 rounded-md bg-emerald-50 text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-900 font-semibold" title="Address was extracted from the business website contact/about page.">
                                    ✉ Contact page
                                  </span>
                                )}
                                {(lead.enrichment?.contactDiscovery?.emails || []).some((e) => e.source === 'prospera_social_bio') && (
                                  <span className="px-1.5 py-0.5 rounded-md bg-sky-50 text-sky-800 dark:bg-sky-950/60 dark:text-sky-300 border border-sky-200 dark:border-sky-900 font-semibold" title="Address was extracted from a public social profile bio.">
                                    ✉ Social bio
                                  </span>
                                )}
                                {(lead.contactStrategy?.suppressionState?.isSuppressed || lead.raw.suppressionState?.isSuppressed) && <span className="px-2 py-0.5 rounded-md bg-[#FFF4F1] text-[#A85F4F]">Suppressed</span>}
                                {lead.buyerIntelligence?.likelyDecisionMakerRole && (
                                  <span className="px-2 py-0.5 rounded-md bg-[#E9EEF2] dark:bg-[rgba(88,166,255,0.18)] text-[#5C7690] dark:text-[#79c0ff] capitalize truncate max-w-[120px]">
                                    {lead.buyerIntelligence.likelyDecisionMakerRole}
                                  </span>
                                )}
                                {lead.draft?.channel && (
                                  <span className="px-1.5 py-0.5 rounded-md bg-[#E9F0E9] dark:bg-[rgba(46,160,67,0.18)] text-[#4B6B53] dark:text-[#7ee787] flex items-center gap-1">
                                    {lead.draft.channel === 'whatsapp' ? <MessageSquare className="h-3 w-3" /> : <Mail className="h-3 w-3" />}
                                    {lead.draft.channel === 'whatsapp' ? 'WhatsApp' : 'Email'}
                                  </span>
                                )}
                                {lead.contactStrategy?.recommendedChannel && !lead.draft?.channel && (
                                  <span className="px-1.5 py-0.5 rounded-md bg-[#EEF2FF] dark:bg-[rgba(79,70,229,0.16)] text-[#4F46E5] dark:text-[#a5b4fc] capitalize" title={lead.contactStrategy.approach}>
                                    Route: {lead.contactStrategy.recommendedChannel}
                                  </span>
                                )}
                                {hasDisagreement && (
                                  <span className="px-1.5 py-0.5 rounded-md bg-[#EFE9F0] dark:bg-[rgba(187,128,247,0.18)] text-[#7A6683] dark:text-[#d2a8ff] flex items-center gap-1" title="Arbiter revised score">
                                    <Scale className="h-3 w-3" /> Score changed
                                  </span>
                                )}
                                {finalScore <= 0 && lead.status !== 'verification_required' && <span className="px-1.5 py-0.5 rounded-md bg-[#FFF8E8] dark:bg-[rgba(210,153,34,0.12)] text-[#8A6427] dark:text-[#f2cc60]">Score unavailable</span>}
                                {checkIsDuplicate(lead) && <span className="px-1.5 py-0.5 rounded-md bg-[#FFF8E8] dark:bg-[rgba(210,153,34,0.12)] text-[#8A6427] dark:text-[#f2cc60]">Possible duplicate</span>}
                                {lead.status === 'verification_required' && (lead.finalScore == null || lead.finalScore <= 0) && lead.disposition === 'hot' && (
                                  <>
                                    <span className="px-1.5 py-0.5 rounded-md bg-rose-50 text-rose-800 dark:bg-rose-950/60 dark:text-rose-300 border border-rose-200 dark:border-rose-900 font-bold" title="Card shows contradictions: Hot + verification_required + no score. Use the Reconcile button to consolidate.">
                                      ⚠️ State inconsistency
                                    </span>
                                    <button
                                      type="button"
                                      onClick={(e) => { e.stopPropagation(); void reconcile(lead.id); }}
                                      className="px-1.5 py-0.5 rounded-md bg-blue-600 hover:bg-blue-700 text-white font-bold transition-colors cursor-pointer text-[10px]"
                                      title="Force a single-pass state reconciliation via /api/leads/:id/reconcile"
                                    >
                                      Reconcile
                                    </button>
                                  </>
                                )}
                                {(lead.status === 'verification_required' || lead.status === 'qualified_no_contact' || lead.status === 'nurture') && !((lead.finalScore == null || lead.finalScore <= 0) && lead.disposition === 'hot') && (
                                  <button
                                    type="button"
                                    onClick={(e) => { e.stopPropagation(); void reconcile(lead.id); }}
                                    className="px-1.5 py-0.5 rounded-md bg-blue-50 dark:bg-blue-950/40 border border-blue-300 dark:border-blue-800 text-blue-800 dark:text-blue-300 hover:bg-blue-100 dark:hover:bg-blue-950/60 transition-colors cursor-pointer text-[10px] font-bold"
                                    title="Force a single-pass state reconciliation. Use when the card shows a contradictory priority/disposition/score combination."
                                  >
                                    Reconcile
                                  </button>
                                )}
                                {(lead.disposition === 'nurture' || lead.status === 'nurture') && (lead.nurtureReason || (lead as any).recheckAfter) && (
                                  <div className="w-full text-[10px] text-blue-800 dark:text-blue-300 bg-blue-50 dark:bg-blue-950/40 p-1.5 rounded-md border border-blue-200 dark:border-blue-900 mt-1">
                                    {lead.nurtureReason && <span><strong className="font-semibold">Nurture:</strong> {lead.nurtureReason}</span>}
                                    {(lead as any).recheckAfter && <span className="ml-1 text-slate-500">· Recheck {new Date((lead as any).recheckAfter).toLocaleDateString()}</span>}
                                  </div>
                                )}
                                {lead.status === 'verification_required' && !(lead.enrichment?.promptInjectionDetected || (lead.verificationReasons || []).some((reason) => /prompt injection|instruction-like|external.*metadata/i.test(reason))) && (
                                  <div className="w-full text-[10px] text-blue-800 dark:text-blue-300 bg-blue-50 dark:bg-blue-950/40 p-1.5 rounded-md border border-blue-200 dark:border-blue-900 mt-1">
                                    <strong className="font-semibold">Re-verification:</strong>{' '}
                                    {(lead as any).nextReviewAt || (lead as any).recheckAfter
                                      ? `next check ${new Date((lead as any).nextReviewAt || (lead as any).recheckAfter).toLocaleDateString()}`
                                      : 'scheduled automatically'}
                                  </div>
                                )}
                              </div>
                            </div>

                            {/* Quick Action Footer */}
                            {lead.status === 'awaiting_approval' && (
                              <div className="pt-2 border-t border-[#F0EBE0] dark:border-[#30363d] flex items-center gap-2 mt-2">
                                <button
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    onRejectLead(lead.id);
                                  }}
                                  className="flex-1 py-1 px-2.5 rounded-lg text-[11px] font-medium text-[#A85F4F] dark:text-[#ff7b72] bg-[#FFF4F1] dark:bg-[rgba(248,81,73,0.18)] hover:bg-[#F9DDD8] transition-colors cursor-pointer"
                                >
                                  Reject
                                </button>
                                <button
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    if (!isSynthetic) onApproveLead(lead.id);
                                  }}
                                  disabled={isSynthetic}
                                  className={`flex-1 py-1 px-2.5 rounded-lg text-[11px] font-medium transition-colors cursor-pointer ${
                                    isSynthetic
                                      ? 'bg-[#F4F1EA] dark:bg-[#21262d] text-[#B3AA9C] dark:text-[#6e7681] cursor-not-allowed'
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
                                className="w-full mt-2 py-1 px-2.5 rounded-lg text-[11px] font-medium bg-[#5C7690] hover:bg-[#48637F] text-white flex items-center justify-center gap-1 transition-colors cursor-pointer"
                              >
                                <Send className="h-3 w-3" /> Record Simulated Dispatch
                              </button>
                            )}
                          </div>
                        );
                      })}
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
            <div className="grid grid-cols-8 min-w-[2100px] gap-3.5 items-start">
            {STAGE_COLUMNS.map((col) => {
              const allColumnLeads = filteredAndSortedLeads.filter((l) => getStageGroup(l.status) === col.status);
              const limit = colLimits[col.status] || 25;
              const columnLeads = allColumnLeads.slice(0, limit);
              const hasMore = allColumnLeads.length > limit;
              const isAllColSelected =
                allColumnLeads.length > 0 && allColumnLeads.every((l) => selectedLeadIds.has(l.id));
              const isSomeColSelected =
                !isAllColSelected && allColumnLeads.some((l) => selectedLeadIds.has(l.id));

              return (
                <div
                  key={col.status}
                  className="bg-[#FAF8F4] dark:bg-[#161b22] rounded-2xl p-3 border border-[#EFEBE4] dark:border-[#30363d] h-[calc(100vh-270px)] min-h-[580px] max-h-[760px] flex flex-col overflow-hidden shadow-xs"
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
                            : 'text-[#B3AA9C] dark:text-[#6e7681] hover:text-[#2C2924] dark:hover:text-[#f0f6fc]'
                        }`}
                        title={isAllColSelected ? 'Deselect all in stage' : `Select all (${allColumnLeads.length})`}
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
                        <span className={`text-[12.5px] font-bold block truncate ${col.text}`}>{col.label}</span>
                      </div>
                    </div>

                    <div className="flex items-center gap-1 shrink-0">
                      <span className="text-[11px] font-bold px-2 py-0.5 rounded-full bg-white dark:bg-[#21262d] border border-[#E6E0D4] dark:border-[#30363d] text-[#58524A] dark:text-[#c9d1d9] shadow-xs">
                        {allColumnLeads.length}
                      </span>
                      {/* Open / Maximize Column Button */}
                      <button
                        onClick={() => setExpandedColumn(col.status)}
                        className="p-1 rounded-md text-[#8C8478] dark:text-[#8b949e] hover:text-[#2C2924] dark:hover:text-[#f0f6fc] hover:bg-white dark:hover:bg-[#21262d] transition-colors cursor-pointer"
                        title="Expand & focus this column"
                      >
                        <Maximize2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </div>

                  {/* Lead Cards List (Clean, Compact, Easy to Scan) */}
                  <div className="space-y-2 flex-1 overflow-y-auto pr-1 custom-scrollbar">
                    {allColumnLeads.length === 0 ? (
                      <div className="text-center py-12 text-[#B3AA9C] dark:text-[#6e7681] text-[11.5px] italic">
                        No leads in stage
                      </div>
                    ) : (
                      columnLeads.map((lead) => {
                        const finalScore = lead.finalScore ?? lead.scoring?.score ?? 0;
                        const priority = lead.priority || lead.scoring?.priority || 'P3';
                        const isSynthetic = Boolean(lead.raw?.isSynthetic || lead.isSynthetic);
                        const hasDisagreement = lead.arbiter && !lead.arbiter.agrees;
                        const isSelected = selectedLeadIds.has(lead.id);
                        const inFlight = col.status === 'in_progress' ? getInFlightProgress(lead.status) : null;

                        return (
                          <div
                            key={lead.id}
                            onClick={() => onSelectLead(lead.id)}
                            className={`p-2.5 rounded-xl border shadow-xs transition-all cursor-pointer space-y-2 group relative ${
                              isSelected
                                ? 'border-[#5B7F63] dark:border-[#3fb950] ring-1 ring-[#5B7F63]/30 bg-[#F9FAF8] dark:bg-[rgba(46,160,67,0.12)]'
                                : 'bg-white dark:bg-[#1c2128] border-[#E6E0D4] dark:border-[#30363d] hover:border-[#5B7F63] dark:hover:border-[#5B7F63]'
                            }`}
                          >
                            {/* Top Row: Checkbox + Name + Priority + Score */}
                            <div className="flex items-start justify-between gap-1.5">
                              <div className="flex items-start gap-1.5 flex-1 min-w-0">
                                <button
                                  onClick={(e) => toggleSelectLead(lead.id, e)}
                                  className={`mt-0.5 p-0.5 rounded transition-colors ${
                                    isSelected ? 'text-[#5B7F63] dark:text-[#7ee787]' : 'text-[#D8D2C7] dark:text-[#6e7681] group-hover:text-[#8C8478]'
                                  }`}
                                  title={isSelected ? 'Deselect lead' : 'Select lead'}
                                >
                                  {isSelected ? (
                                    <CheckSquare className="h-3.5 w-3.5 fill-[#E9F0E9] dark:fill-[#1b2f23]" />
                                  ) : (
                                    <Square className="h-3.5 w-3.5" />
                                  )}
                                </button>

                                <div className="flex-1 min-w-0">
                                  <h4 className="text-[12.5px] font-semibold text-[#2C2924] dark:text-[#f0f6fc] truncate group-hover:text-[#4B6B53] dark:group-hover:text-[#7ee787] transition-colors leading-tight">
                                    {lead.raw.name}
                                  </h4>
                                  <p className="text-[10.5px] text-[#8C8478] dark:text-[#8b949e] truncate mt-0.5">
                                    {lead.raw.category || 'Local Business'} · {lead.raw.city || lead.raw.address.split(',')[0]}
                                  </p>
                                </div>
                              </div>

                              <div className="flex items-center gap-1 shrink-0">
                                <span
                                  className={`px-1.5 py-0.5 rounded text-[9px] font-bold ${
                                    priority === 'P1'
                                      ? 'bg-[#E9F0E9] dark:bg-[rgba(46,160,67,0.18)] text-[#4B6B53] dark:text-[#7ee787] border border-[#CDDCC9] dark:border-[rgba(46,160,67,0.35)]'
                                      : priority === 'P2'
                                      ? 'bg-[#E9EEF2] dark:bg-[rgba(88,166,255,0.18)] text-[#5C7690] dark:text-[#79c0ff] border border-[#CAD8E2] dark:border-[rgba(88,166,255,0.35)]'
                                      : priority === 'P3'
                                      ? 'bg-[#F6ECDC] dark:bg-[rgba(210,153,34,0.18)] text-[#A8763F] dark:text-[#f0883e] border border-[#E6D3B2] dark:border-[rgba(210,153,34,0.35)]'
                                      : 'bg-[#F4F1EA] dark:bg-[#21262d] text-[#8C8478] dark:text-[#8b949e] border border-[#E6E0D4] dark:border-[#30363d]'
                                  }`}
                                >
                                  {priority}
                                </span>
                                {finalScore > 0 && (
                                  <div
                                    className={`px-1.5 py-0.5 rounded-full text-[10.5px] font-semibold ${
                                      finalScore >= 75
                                        ? 'bg-[#E9F0E9] dark:bg-[rgba(46,160,67,0.18)] text-[#4B6B53] dark:text-[#7ee787]'
                                        : finalScore >= 50
                                        ? 'bg-[#F6ECDC] dark:bg-[rgba(210,153,34,0.18)] text-[#A8763F] dark:text-[#f0883e]'
                                        : 'bg-[#F4F1EA] dark:bg-[#21262d] text-[#8C8478] dark:text-[#8b949e]'
                                    }`}
                                  >
                                    {finalScore}
                                  </div>
                                )}
                              </div>
                            </div>

                            {/* In-Flight Progress Indicator */}
                            {inFlight && (
                              <div className="bg-[#FAF8F4] dark:bg-[#21262d] p-1.5 rounded-lg border border-[#EAE4D9] dark:border-[#30363d] space-y-1">
                                <div className="flex items-center justify-between text-[9.5px]">
                                  <span className="font-semibold text-[#5C7690] dark:text-[#79c0ff] truncate">
                                    Step {inFlight.step}/6: {inFlight.label}
                                  </span>
                                  <span className="text-[#8C8478] dark:text-[#8b949e] font-mono">{inFlight.percent}%</span>
                                </div>
                                <div className="grid grid-cols-6 gap-0.5 h-1 w-full">
                                  {[1, 2, 3, 4, 5, 6].map((st) => (
                                    <div
                                      key={st}
                                      className={`rounded-full ${
                                        st <= inFlight.step ? 'bg-[#5B7F63] dark:bg-[#3fb950]' : 'bg-[#E6E0D4] dark:bg-[#30363d]'
                                      }`}
                                    />
                                  ))}
                                </div>
                              </div>
                            )}

                            {/* Badges: Website Status & Channel Indicator */}
                            <div className="flex flex-wrap items-center gap-1 text-[9.5px]">
                              {lead.enrichment?.websiteQuality && (
                                <span className="px-1.5 py-0.5 rounded bg-[#FAF8F4] dark:bg-[#21262d] border border-[#EAE4D9] dark:border-[#30363d] text-[#58524A] dark:text-[#c9d1d9] capitalize">
                                  {lead.enrichment.websiteQuality === 'none' ? 'Website: None' : `Website: ${lead.enrichment.websiteQuality}`}
                                </span>
                              )}
                              {lead.raw.yieldAssessment?.yieldBand && <span className="px-1.5 py-0.5 rounded bg-[#FFF8E8] text-[#8A6427]">Yield: {lead.raw.yieldAssessment.yieldBand}</span>}
                              {lead.raw.visualAudit?.status && <span className="px-1.5 py-0.5 rounded bg-[#E9EEF2] text-[#5C7690]">Visual: {lead.raw.visualAudit.status}</span>}
                              {(lead.contactStrategy?.suppressionState?.isSuppressed || lead.raw.suppressionState?.isSuppressed) && <span className="px-1.5 py-0.5 rounded bg-[#FFF4F1] text-[#A85F4F]">Suppressed</span>}
                              {lead.draft?.channel && (
                                <span className="px-1.5 py-0.5 rounded bg-[#E9EEF2] dark:bg-[rgba(88,166,255,0.18)] text-[#5C7690] dark:text-[#79c0ff] flex items-center gap-0.5">
                                  {lead.draft.channel === 'whatsapp' ? <MessageSquare className="h-2.5 w-2.5" /> : <Mail className="h-2.5 w-2.5" />}
                                  {lead.draft.channel === 'whatsapp' ? 'WhatsApp' : 'Email'}
                                </span>
                              )}
                              {lead.contactStrategy?.recommendedChannel && !lead.draft?.channel && (
                                <span className="px-1.5 py-0.5 rounded bg-[#EEF2FF] dark:bg-[rgba(79,70,229,0.16)] text-[#4F46E5] dark:text-[#a5b4fc] capitalize" title={lead.contactStrategy.approach}>
                                  Route: {lead.contactStrategy.recommendedChannel}
                                </span>
                              )}
                                {hasDisagreement && (
                                  <span className="px-1.5 py-0.5 rounded bg-[#EFE9F0] dark:bg-[rgba(187,128,247,0.18)] text-[#7A6683] dark:text-[#d2a8ff] flex items-center gap-0.5" title="Arbiter revised score">
                                    <Scale className="h-2.5 w-2.5" /> Score changed
                                  </span>
                                )}
                                {finalScore <= 0 && <span className="px-1.5 py-0.5 rounded bg-[#FFF8E8] dark:bg-[rgba(210,153,34,0.12)] text-[#8A6427] dark:text-[#f2cc60]">Score unavailable</span>}
                                {checkIsDuplicate(lead) && <span className="px-1.5 py-0.5 rounded bg-[#FFF8E8] dark:bg-[rgba(210,153,34,0.12)] text-[#8A6427] dark:text-[#f2cc60]">Possible duplicate</span>}
                            </div>

                            {/* Quick Action Footer */}
                            {lead.status === 'awaiting_approval' && (
                              <div className="pt-1.5 border-t border-[#F0EBE0] dark:border-[#30363d] flex items-center gap-1.5">
                                <button
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    onRejectLead(lead.id);
                                  }}
                                  className="flex-1 py-0.5 px-2 rounded-lg text-[10px] font-medium text-[#A85F4F] dark:text-[#ff7b72] bg-[#FFF4F1] dark:bg-[rgba(248,81,73,0.18)] hover:bg-[#F9DDD8] transition-colors cursor-pointer"
                                >
                                  Pass
                                </button>
                                <button
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    if (!isSynthetic) onApproveLead(lead.id);
                                  }}
                                  disabled={isSynthetic}
                                  className={`flex-1 py-0.5 px-2 rounded-lg text-[10px] font-medium transition-colors cursor-pointer ${
                                    isSynthetic
                                      ? 'bg-[#F4F1EA] dark:bg-[#21262d] text-[#B3AA9C] dark:text-[#6e7681] cursor-not-allowed'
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
                                className="w-full py-0.5 px-2 rounded-lg text-[10px] font-medium bg-[#5C7690] hover:bg-[#48637F] text-white flex items-center justify-center gap-1 transition-colors cursor-pointer"
                              >
                                <Send className="h-2.5 w-2.5" /> Send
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
                        className="w-full py-1 text-[10.5px] font-medium text-[#5B7F63] dark:text-[#7ee787] bg-white dark:bg-[#1c2128] border border-[#E6E0D4] dark:border-[#30363d] rounded-lg hover:bg-[#FAF8F4] dark:hover:bg-[#21262d] transition-colors cursor-pointer"
                      >
                        +{allColumnLeads.length - limit} more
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
                  <th className="py-2.5 px-3">Yield / Readiness</th>
                  <th className="py-2.5 px-3">Eligibility</th>
                  <th className="py-2.5 px-3">Priority / Score</th>
                  <th className="py-2.5 px-3">Contact Route</th>
                  <th className="py-2.5 px-3">Visual Audit</th>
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
                  const isDuplicate = checkIsDuplicate(lead);
                  const isSuppressed = Boolean(lead.contactStrategy?.suppressionState?.isSuppressed || lead.raw.suppressionState?.isSuppressed);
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
                        <div className="flex items-center gap-1.5 flex-wrap">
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
                          {isDuplicate && (
                            <span className="px-1.5 py-0.2 rounded text-[9.5px] font-semibold bg-[#FFF8E8] text-[#8A6427] border border-[#E7C98B]">
                              Duplicate
                            </span>
                          )}
                          {isSuppressed && (
                            <span className="px-1.5 py-0.2 rounded text-[9.5px] font-semibold bg-[#FFF4F1] text-[#A85F4F] border border-[#E7B8B0]">
                              Suppressed
                            </span>
                          )}
                        </div>
                        <div className="text-[11px] text-[#8C8478]">{lead.raw.city || lead.raw.address}</div>
                      </td>
                      <td className="py-3 px-3">
                        <div className="flex items-center gap-1.5">
                          <span className="font-semibold text-[#2C2924]">{lead.raw.yieldAssessment?.yieldScore ?? '—'}</span>
                          {lead.raw.yieldAssessment?.yieldBand && (
                            <span className="px-1.5 py-0.5 rounded text-[9.5px] font-semibold bg-[#FFF8E8] text-[#8A6427] border border-[#E7C98B] capitalize">
                              {lead.raw.yieldAssessment.yieldBand.replace('_', ' ')}
                            </span>
                          )}
                        </div>
                      </td>
                      <td className="py-3 px-3">
                        <span className="px-2 py-0.5 rounded-full text-[10.5px] bg-[#FAF8F4] border border-[#E6E0D4] text-[#58524A] capitalize">
                          {String(lead.raw.eligibilityDecision || lead.raw.commercialEligibility || 'unknown').replace('_', ' ')}
                        </span>
                      </td>
                      <td className="py-3 px-3">
                        <div className="flex items-center gap-1.5">
                          <span className="px-1.5 py-0.5 rounded text-[10px] font-bold bg-[#E9F0E9] text-[#4B6B53]">
                            {priority}
                          </span>
                          <span className="font-semibold text-[#2C2924]">{finalScore}</span>
                        </div>
                      </td>
                      <td className="py-3 px-3">
                        <span className={`px-2 py-0.5 rounded-full text-[10.5px] border ${hasVerified ? 'bg-[#E9F0E9] text-[#3F5A45] border-[#CDDCC9]' : 'bg-[#FAF8F4] text-[#8C8478] border-[#E6E0D4]'}`}>
                          {hasVerified ? 'Verified' : 'Observed only'}
                        </span>
                      </td>
                      <td className="py-3 px-3">
                        <span className="px-2 py-0.5 rounded text-[10.5px] bg-[#FAF8F4] border border-[#E6E0D4] text-[#58524A] capitalize">
                          {lead.raw.visualAudit?.status || (lead.raw.website ? 'none' : 'skipped')}
                        </span>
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
