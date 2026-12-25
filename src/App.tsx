import React, { lazy, Suspense, useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { Header } from './components/Header';
import { SearchForm } from './components/SearchForm';
import { LiveTraceFeed } from './components/LiveTraceFeed';
import { LeadBoard } from './components/LeadBoard';
import { BulkPreflightDialog, BulkResultReportDialog, BulkResultItem } from './components/BulkActionModals';
const LeadDetailModal = lazy(() => import('./components/LeadDetailModal').then((module) => ({ default: module.LeadDetailModal })));
const SalesDashboardModal = lazy(() => import('./components/SalesDashboardModal').then((module) => ({ default: module.SalesDashboardModal })));
const PipelineDataFlowModal = lazy(() => import('./components/PipelineDataFlowModal').then((module) => ({ default: module.PipelineDataFlowModal })));
const BudgetDashboardModal = lazy(() => import('./components/BudgetDashboardModal').then((module) => ({ default: module.BudgetDashboardModal })));
const SettingsModal = lazy(() => import('./components/SettingsModal').then((module) => ({ default: module.SettingsModal })));
const OperatorWorkspace = lazy(() => import('./components/console/OperatorWorkspace').then((module) => ({ default: module.OperatorWorkspace })));
import { LeadRecord, RunRecord, TraceEvent, SalesOutcomeStatus, ServiceId } from './types';
import { ShieldAlert, Activity, X, Square, Headset, CheckCircle2, AlertTriangle } from 'lucide-react';
import { z } from 'zod';
import {
  apiClient,
  LEAD_WORK_TIMEOUT_MS,
  leadSchema,
  leadNewsSchema,
  runSchema,
  runListSchema,
  configStatusSchema,
  humanReviewRecordSchema,
  traceEventsSchema,
  sendEmailNow,
} from './lib/apiClient';
import { useDocumentVisibility } from './lib/useDocumentVisibility';
import { useEscapeKey } from './lib/useEscapeKey';
import { approvalBlocker, statusLabel } from './lib/labels';
import { emailRoute } from '../lib/leadEngine/contactRoutes';
import { serviceById, serviceOf } from '../lib/leadEngine/services';

/** The oldest log lines leave the screen first. */
const MOST_EVENTS = 2000;

export default function App() {
  const [runs, setRuns] = useState<RunRecord[]>([]);
  const [leads, setLeads] = useState<LeadRecord[]>([]);
  const [events, setEvents] = useState<TraceEvent[]>([]);
  const [workspaceRunId, setWorkspaceRunId] = useState<string>(
    () => new URLSearchParams(window.location.search).get('runId') || 'all'
  );
  // The newest search is picked once, on the first load. After that the
  // operator's own choice stands, including "All searches".
  const hasPickedInitialRun = useRef(false);
  const [openedWithAllSearches] = useState(() => new URLSearchParams(window.location.search).get('runId') === 'all');
  const [initialLoad, setInitialLoad] = useState<'loading' | 'ready' | 'failed'>('loading');
  const [activeRun, setActiveRun] = useState<RunRecord | null>(null);
  const activeRunId = activeRun?.id ?? null;
  const [isStarting, setIsStarting] = useState(false);
  const [sseConnected, setSseConnected] = useState(false);
  const [liveUpdatesLost, setLiveUpdatesLost] = useState(false);
  const isDocumentVisible = useDocumentVisibility();

  // Bulk action preflight & results state
  const [bulkPreflight, setBulkPreflight] = useState<{
    action: 'approve' | 'reject' | 'send';
    eligible: Array<{ lead: LeadRecord }>;
    blocked: Array<{ lead: LeadRecord; reason: string }>;
    rejectionReason: string;
    useGenericRejection: boolean;
  } | null>(null);
  const [bulkBusy, setBulkBusy] = useState(false);
  const [bulkDoneId, setBulkDoneId] = useState(0);
  const [bulkResultReport, setBulkResultReport] = useState<{
    action: 'approve' | 'reject' | 'send';
    results: BulkResultItem[];
  } | null>(null);

  // Theme state: 'light' | 'dark'
  const [theme, setTheme] = useState<'light' | 'dark'>(() => {
    const saved = localStorage.getItem('prospera-theme');
    if (saved === 'dark' || saved === 'light') return saved;
    return window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  });

  useEffect(() => {
    const root = document.documentElement;
    if (theme === 'dark') {
      root.classList.add('dark');
    } else {
      root.classList.remove('dark');
    }
    localStorage.setItem('prospera-theme', theme);
  }, [theme]);

  const toggleTheme = () => {
    setTheme((prev) => (prev === 'dark' ? 'light' : 'dark'));
  };

  const [sidebarTab, setSidebarTab] = useState<'find' | 'operator_console'>('find');
  const [searchFormKey, setSearchFormKey] = useState(0);

  // Agent Activity right slide-over drawer state
  const [isActivityDrawerOpen, setIsActivityDrawerOpen] = useState(() => {
    try {
      return window.sessionStorage.getItem('prospera-activity-drawer-open') === 'true';
    } catch {
      return false;
    }
  });

  // Preserve the operator's activity view even if the dev server or browser
  // performs an unrelated refresh while a provider writes runtime telemetry.
  useEffect(() => {
    try {
      window.sessionStorage.setItem('prospera-activity-drawer-open', String(isActivityDrawerOpen));
    } catch {
      // Storage can be unavailable in privacy-restricted browser contexts.
    }
  }, [isActivityDrawerOpen]);

  // Selected lead for detail modal
  const [selectedLeadId, setSelectedLeadId] = useState<string | null>(null);
  const [isDetailOpen, setIsDetailOpen] = useState(false);
  const [activeFilteredLeads, setActiveFilteredLeads] = useState<LeadRecord[]>([]);

  // Short confirmation or error message for the last action.
  const [toast, setToast] = useState<{ id: number; message: string; tone: 'success' | 'error' } | null>(null);
  const notify = useCallback((message: string, tone: 'success' | 'error' = 'success') => {
    setToast({ id: Date.now(), message, tone });
  }, []);
  useEffect(() => {
    if (!toast) return;
    const timer = window.setTimeout(() => setToast(null), toast.tone === 'error' ? 10000 : 5000);
    return () => window.clearTimeout(timer);
  }, [toast]);

  // Asks the board to show one stage, e.g. from the header's "to review" count.
  const [stageRequest, setStageRequest] = useState<{ stage: string; id: number } | null>(null);

  // Sales Analytics Dashboard Modal
  const [isDashboardOpen, setIsDashboardOpen] = useState(false);

  // Raw Pipeline Data Flow & Logs Modal
  const [isDataFlowModalOpen, setIsDataFlowModalOpen] = useState(false);
  const [isBudgetDashboardOpen, setIsBudgetDashboardOpen] = useState(false);
  const [selectedLogsRunId, setSelectedLogsRunId] = useState<string | null>(null);

  const handleOpenLogs = useCallback((runId?: string) => {
    setSelectedLogsRunId(runId || (workspaceRunId !== 'all' ? workspaceRunId : (activeRunId || 'all')));
    setIsDataFlowModalOpen(true);
  }, [workspaceRunId, activeRunId]);

  // Settings modal
  const [isSettingsOpen, setIsSettingsOpen] = useState(false);
  const [configStatus, setConfigStatus] = useState<any>(null);
  const [uiError, setUiError] = useState<string | null>(null);

  const finishReview = async (
    leadId: string,
    reviewId: string | undefined,
    action: 'approved' | 'rejected' | 'score_overridden' | 'draft_edited' | 'closed',
    reason?: string
  ) => {
    if (!reviewId) return;
    try {
      await apiClient.post(
        `/api/leads/${leadId}/review/finish`,
        { reviewId, action, reason },
        { headers: { 'Idempotency-Key': `review:${reviewId}:${action}` } },
        humanReviewRecordSchema
      );
    } catch (err: any) {
      console.warn('[Review] finishReview warning:', err?.message || err);
    }
  };

  // ----------------------------------------------------
  // Initial Data Fetching
  // ----------------------------------------------------
  // What the list of leads already holds, so that the server only has to send what is new.
  const leadsRead = useRef({ since: '', ids: new Set<string>() });

  /** Brings the leads up to date. Only the first answer holds all of them. */
  const refreshLeads = useCallback(async (): Promise<void> => {
    const { since, ids } = leadsRead.current;
    const { items, total, next } = await apiClient.get(`/api/leads?since=${encodeURIComponent(since)}`, { timeoutMs: 60_000 }, leadNewsSchema);
    const news = items as unknown as LeadRecord[];
    news.forEach((lead) => ids.add(lead.id));
    if (since && ids.size !== total) {
      // Leads were deleted, or one was missed: read all of them again.
      leadsRead.current = { since: '', ids: new Set() };
      return refreshLeads();
    }
    leadsRead.current = { since: next, ids };
    setLeads((known) => {
      if (!since) return news;
      const shown = new Map<string, LeadRecord>(known.map((lead) => [lead.id, lead]));
      const changed = new Map<string, LeadRecord>(news.filter((lead) => shown.get(lead.id)?.updatedAt !== lead.updatedAt).map((lead) => [lead.id, lead]));
      if (!changed.size) return known;
      return [...[...changed.values()].filter((lead) => !shown.has(lead.id)), ...known.map((lead) => changed.get(lead.id) || lead)];
    });
  }, []);

  const refreshRun = useCallback(async (runId: string): Promise<void> => {
    const run = await apiClient.get(`/api/runs/${encodeURIComponent(runId)}`, undefined, runSchema) as unknown as RunRecord;
    setRuns((known) => (known.some(({ id }) => id === run.id) ? known.map((item) => (item.id === run.id ? run : item)) : [run, ...known]));
    setActiveRun((active) => (run.id === active?.id || (run.status === 'running' && active?.status !== 'running') ? run : active));
  }, []);

  const addEvents = useCallback((news: TraceEvent[]) => setEvents((known) => {
    const byId = new Map([...known, ...news].map((event) => [event.id, event]));
    return [...byId.values()].sort((a, b) => (a.timestamp < b.timestamp ? -1 : a.timestamp > b.timestamp ? 1 : 0)).slice(-MOST_EVENTS);
  }), []);

  /** The last steps of one search, or of all of them. */
  const loadEvents = useCallback(async (runId?: string): Promise<void> => {
    const which = runId ? `runId=${encodeURIComponent(runId)}&limit=500` : 'limit=100';
    addEvents(await apiClient.get(`/api/trace-events?${which}`, undefined, traceEventsSchema) as unknown as TraceEvent[]);
  }, [addEvents]);

  const fetchAllData = useCallback(async () => {
    const [runsData, leadsLoaded] = await Promise.all([
      apiClient.get<any>('/api/runs', undefined, runListSchema).catch(() => null),
      // What is on screen stays when this fails; an empty board would read as "you have no leads".
      refreshLeads().then(() => true, () => false),
      loadEvents().catch(() => undefined),
      apiClient.get<any>('/api/config-status', undefined, configStatusSchema).then(setConfigStatus, () => undefined),
    ]);

    if (runsData) {
      const runsList: RunRecord[] = Array.isArray(runsData) ? runsData : runsData.items || runsData.runs || [];
      const running = runsList.find((run) => run.status === 'running');
      setRuns(runsList);
      setActiveRun((active) => running || runsList.find((run) => run.id === active?.id) || active);
      if (!hasPickedInitialRun.current) {
        hasPickedInitialRun.current = true;
        const preferred = running?.id || runsList[0]?.id || 'all';
        setWorkspaceRunId((current) => ((current === 'all' ? openedWithAllSearches : runsList.some((run) => run.id === current)) ? current : preferred));
      }
    }
    if (runsData && leadsLoaded) return setInitialLoad('ready');
    setInitialLoad((current) => (current === 'ready' ? 'ready' : 'failed'));
    setUiError('Could not load your leads from the server. Check that it is running, then try again.');
  }, [refreshLeads, loadEvents]);

  useEffect(() => {
    fetchAllData();
  }, [fetchAllData]);

  // Historical raw logs are loaded only when the operator opens the Logs
  // screen. This keeps the normal workspace light without reducing pipeline
  // execution or the live SSE activity stream.
  useEffect(() => {
    if (!isDataFlowModalOpen) return;
    let cancelled = false;
    apiClient.get('/api/trace-events?limit=5000', undefined, traceEventsSchema)
      .then((loadedEvents) => {
        if (!cancelled && Array.isArray(loadedEvents)) setEvents(loadedEvents as unknown as TraceEvent[]);
      })
      .catch(() => undefined);
    return () => { cancelled = true; };
  }, [isDataFlowModalOpen]);

  // The steps of an older search are loaded when that search is chosen.
  useEffect(() => {
    if (workspaceRunId !== 'all') void loadEvents(workspaceRunId).catch(() => undefined);
  }, [workspaceRunId, loadEvents]);

  // The server sends every step while it happens.
  useEffect(() => {
    let source: EventSource | undefined;
    let waiting: TraceEvent[] = [];
    let wasLost = false;
    let showTimer: number | undefined;
    let refreshTimer: number | undefined;
    let connectTimer: number | undefined;

    const onStep = (event: TraceEvent) => {
      waiting.push(event);
      showTimer ??= window.setTimeout(() => {
        showTimer = undefined;
        addEvents(waiting);
        waiting = [];
      }, 200);
      // A finished step may have changed a lead.
      if (event.status !== 'completed' && event.status !== 'failed' && event.agent !== 'human_gate') return;
      refreshTimer ??= window.setTimeout(() => {
        refreshTimer = undefined;
        for (const work of [refreshLeads(), refreshRun(event.runId)]) work.catch((error) => console.warn('Could not load the news:', error));
      }, 2000);
    };

    const connect = () => {
      source = new EventSource('/api/orchestrator/stream');
      source.onopen = () => {
        setSseConnected(true);
        setLiveUpdatesLost(false);
        if (wasLost) void fetchAllData();
        wasLost = false;
      };
      source.onmessage = ({ data }) => {
        try {
          const message = JSON.parse(data);
          if (message.type !== 'connected') onStep(message as TraceEvent);
        } catch (error) {
          console.error('[SSE] Parse error:', error);
        }
      };
      source.onerror = () => {
        wasLost = true;
        setSseConnected(false);
        setLiveUpdatesLost(true);
        source?.close();
        connectTimer = window.setTimeout(connect, 3000);
      };
    };
    connect();

    return () => {
      for (const timer of [showTimer, refreshTimer, connectTimer]) window.clearTimeout(timer);
      source?.close();
    };
  }, [addEvents, refreshLeads, refreshRun, fetchAllData]);

  // A slow check of the search that runs, for when the live connection is blocked or a step got lost.
  const searchingRunId = activeRun?.status === 'running' ? activeRun.id : null;
  useEffect(() => {
    if (!searchingRunId || !isDocumentVisible) return;
    const check = () => {
      const work = [refreshRun(searchingRunId), refreshLeads(), ...(sseConnected ? [] : [loadEvents(searchingRunId)])];
      work.forEach((item) => item.catch(() => undefined));
    };
    check();
    const timer = window.setInterval(check, sseConnected ? 15_000 : 5_000);
    return () => window.clearInterval(timer);
  }, [searchingRunId, isDocumentVisible, sseConnected, refreshRun, refreshLeads, loadEvents]);

  // ----------------------------------------------------
  // Actions
  // ----------------------------------------------------
  const handleStartRun = async (category: string, city: string, country: string, limit: number, minQualifyingScore?: number) => {
    setUiError(null);
    setIsStarting(true);
    setIsActivityDrawerOpen(true);
    let timeout: number | undefined;
    try {
      const controller = new AbortController();
      timeout = window.setTimeout(() => controller.abort(), 15000);
      const newRun: RunRecord = await apiClient.post<RunRecord>('/api/runs', {
          category,
          city,
          country,
          limit,
          minQualifyingScore,
        }, { signal: controller.signal, timeoutMs: 15000, headers: { 'Idempotency-Key': `run:${category}:${city}:${country}:${limit}:${minQualifyingScore ?? ''}` } }, runSchema as unknown as z.ZodType<RunRecord>);
      setActiveRun(newRun);
      setWorkspaceRunId(newRun.id);
      setRuns((prev) => [newRun, ...prev.filter((run) => run.id !== newRun.id)]);
    } catch (err: any) {
      console.error('[App] Start run failed:', err);
      setUiError(err?.name === 'AbortError' ? 'The server did not respond within 15 seconds. Check the server terminal and try again.' : err?.message || 'Could not start the search.');
    } finally {
      setIsStarting(false);
      if (timeout !== undefined) window.clearTimeout(timeout);
    }
  };

  const handleCancelRun = async () => {
    if (!activeRunId) return;
    try {
      await apiClient.post(`/api/runs/${activeRunId}/cancel`, undefined, { headers: { 'Idempotency-Key': `cancel:${activeRunId}` } }, runSchema);
      await fetchAllData();
    } catch (error) {
      setUiError(error instanceof Error ? error.message : 'Unable to cancel the run.');
    }
  };

  const activeRunProgress = useMemo(() => {
    if (!activeRunId) return undefined;
    return events.filter((event) => event.runId === activeRunId).at(-1)?.message;
  }, [activeRunId, events]);

  const activityRunId = workspaceRunId === 'all' ? undefined : workspaceRunId;

  const handleRunTemporalMonitor = async () => {
    try {
      const body = await apiClient.post<{ accepted: boolean; message?: string }>(
        '/api/monitor/temporal',
        { limit: 25 }
      );
      setUiError(null);
      return body;
    } catch (err: any) {
      throw new Error(err?.message || 'Temporal monitoring could not be started.');
    }
  };

  const handleSelectLead = (leadId: string) => {
    setSelectedLeadId(leadId);
    setIsDetailOpen(true);

    // The board may contain a compact or just-updated lead projection. Fetch
    // the canonical record before the modal renders all optional enrichment,
    // scoring, and provenance sections.
    void apiClient.get<LeadRecord>(
      `/api/leads/${encodeURIComponent(leadId)}`,
      undefined,
      leadSchema as unknown as z.ZodType<LeadRecord>
    ).then((fullLead) => {
      setLeads((previous) => previous.some((lead) => lead.id === leadId)
        ? previous.map((lead) => lead.id === leadId ? fullLead : lead)
        : [...previous, fullLead]);
    }).catch((error) => {
      console.warn('[App] Could not hydrate selected lead:', error?.message || error);
    });
  };

  const handleCloseLeadDetail = () => {
    // Clear both pieces of state so the detail tree cannot remain mounted
    // against a stale selected lead after the modal is closed.
    setIsDetailOpen(false);
    setSelectedLeadId(null);
  };

  const handleApproveLead = async (leadId: string, reviewId?: string) => {
    const updated = await apiClient.post<LeadRecord>(
      `/api/leads/${leadId}/approve`,
      { reviewId },
      { headers: { 'Idempotency-Key': `approve:${leadId}:${reviewId || 'none'}` } },
      leadSchema as unknown as z.ZodType<LeadRecord>
    );
    setLeads((prev) => prev.map((l) => (l.id === leadId ? updated : l)));
    // In the lead window the next step is "Send email", and this note would cover the button.
    if (!(isDetailOpen && configStatus?.appSendsEmail)) notify(`Approved ${updated.raw?.name || 'lead'}. Find it under “Approved and sent”.`);
    return updated;
  };

  const handleRejectLead = async (leadId: string, reviewId?: string, reason?: string) => {
    const updated = await apiClient.post<LeadRecord>(
      `/api/leads/${leadId}/reject`,
      { reviewId, reason },
      { headers: { 'Idempotency-Key': `reject:${leadId}:${reviewId || 'none'}` } },
      leadSchema as unknown as z.ZodType<LeadRecord>
    );
    setLeads((prev) => prev.map((l) => (l.id === leadId ? updated : l)));
    notify(`Rejected ${updated.raw?.name || 'lead'}. Find it under “Not a fit”.`);
    return updated;
  };

  const putLead = (updated: LeadRecord) => {
    setLeads((known) => known.map((lead) => (lead.id === updated.id ? updated : lead)));
  };

  /** The user answered the open question, or wants this lead anyway. Says what came out of it. */
  const handleGoOnWithLead = async (leadId: string): Promise<string> => {
    const updated = await apiClient.post<LeadRecord>(
      `/api/leads/${leadId}/queue-review`,
      undefined,
      { timeoutMs: LEAD_WORK_TIMEOUT_MS },
      leadSchema as unknown as z.ZodType<LeadRecord>
    );
    putLead(updated);
    if (updated.status === 'awaiting_approval') return 'The email is ready. Read it, then approve it.';
    if (updated.status === 'qualified_no_contact') return 'The text is ready. Contact them by hand.';
    return `${statusLabel(updated.status)}. ${updated.scoring?.reasoning || ''}`.trim();
  };

  /** The user offers something else, so the decision and the message are made again. Says what came out of it. */
  const handleChooseService = async (leadId: string, service: ServiceId | null): Promise<string> => {
    const updated = await apiClient.post<LeadRecord>(
      `/api/leads/${leadId}/service`,
      { service },
      { timeoutMs: LEAD_WORK_TIMEOUT_MS },
      leadSchema as unknown as z.ZodType<LeadRecord>
    );
    putLead(updated);
    const name = serviceById(serviceOf(updated))?.name;
    return `${name ? `Offer: ${name}.` : 'The app finds no service for this lead.'} Now under “${statusLabel(updated.status)}”.`;
  };

  /** Reads the website, the reviews and the address again. Says what is new. */
  const handleCheckAgain = async (leadId: string): Promise<string> => {
    const { lead, changes, newReviews, errors } = await apiClient.post<{ lead: LeadRecord; changes: number; newReviews: number; errors: string[] }>(
      `/api/leads/${leadId}/check-again`,
      undefined,
      { timeoutMs: LEAD_WORK_TIMEOUT_MS }
    );
    const before = leads.find((item) => item.id === leadId)?.status;
    putLead(lead);
    const news = [
      changes > 0 && `${changes} ${changes === 1 ? 'change' : 'changes'}`,
      newReviews > 0 && `${newReviews} new ${newReviews === 1 ? 'review' : 'reviews'}`,
    ].filter(Boolean).join(' and ');
    return [
      `${lead.raw.name}: ${news || 'nothing new'}.`,
      before !== lead.status && `Now under “${statusLabel(lead.status)}”.`,
      errors[0],
    ].filter(Boolean).join(' ');
  };

  const handleOverrideScore = async (leadId: string, score: number, reviewId?: string, reason?: string) => {
    try {
      const updated = await apiClient.post<LeadRecord>(
        `/api/leads/${leadId}/override-score`,
        { score, reviewId, reason },
        undefined,
        leadSchema as unknown as z.ZodType<LeadRecord>
      );
      setLeads((prev) => prev.map((l) => (l.id === leadId ? updated : l)));
      return updated;
    } catch (err: any) {
      console.error('Score override failed:', err);
      setUiError(err?.message || 'Could not save the score override.');
      throw err;
    }
  };

  const handleSendLead = async (leadId: string) => {
    const updated = await apiClient.post<LeadRecord>(
      `/api/leads/${leadId}/mark-sent`,
      undefined,
      undefined,
      leadSchema as unknown as z.ZodType<LeadRecord>
    );
    setLeads((prev) => prev.map((l) => (l.id === leadId ? updated : l)));
    notify(`Marked ${updated.raw?.name || 'lead'} as sent. Prospera did not deliver the message itself.`);
    return updated;
  };

  /** The app sends the approved email itself. A test key delivers nothing, and the message says so. */
  const handleSendEmail = async (leadId: string) => {
    const result = await sendEmailNow(leadId, 1);
    putLead(result.lead);
    if (!result.test) notify(`${result.message} It went to ${result.lead.raw?.name || 'the business'}.`);
    return result;
  };

  // Card buttons on the board have no place of their own to show an error, so
  // a refused action is reported as a message instead of doing nothing.
  const runCardAction = (action: Promise<unknown>) => {
    action.catch((error) => notify(error instanceof Error ? error.message : 'That did not work. Please try again.', 'error'));
  };

  // Bulk Actions Handlers with Preflight and Result Reporting
  const handleBulkApprove = (leadIds: string[]) => {
    if (leadIds.length === 0) return;
    const eligible: Array<{ lead: LeadRecord }> = [];
    const blocked: Array<{ lead: LeadRecord; reason: string }> = [];

    leadIds.forEach((id) => {
      const lead = leads.find((l) => l.id === id);
      if (!lead) return;
      if (lead.isSynthetic || lead.raw?.isSynthetic) {
        blocked.push({ lead, reason: 'Sample lead, cannot be approved' });
      } else if (lead.status === 'approved') {
        blocked.push({ lead, reason: 'Already approved' });
      } else if (lead.status !== 'awaiting_approval') {
        blocked.push({ lead, reason: `Not waiting for review (${statusLabel(lead.status)})` });
      } else if (lead.raw?.commercialEligibility === 'excluded') {
        blocked.push({ lead, reason: 'Excluded by your business rules' });
      } else if (approvalBlocker(lead)) {
        blocked.push({ lead, reason: approvalBlocker(lead) as string });
      } else {
        eligible.push({ lead });
      }
    });

    setBulkPreflight({
      action: 'approve',
      eligible,
      blocked,
      rejectionReason: '',
      useGenericRejection: false,
    });
  };

  const handleBulkReject = (leadIds: string[]) => {
    if (leadIds.length === 0) return;
    const eligible: Array<{ lead: LeadRecord }> = [];
    const blocked: Array<{ lead: LeadRecord; reason: string }> = [];

    leadIds.forEach((id) => {
      const lead = leads.find((l) => l.id === id);
      if (!lead) return;
      if (lead.status === 'rejected') {
        blocked.push({ lead, reason: 'Already rejected' });
      } else if (!['awaiting_approval', 'approved'].includes(lead.status)) {
        blocked.push({ lead, reason: `Cannot be rejected at this stage (${statusLabel(lead.status)})` });
      } else {
        eligible.push({ lead });
      }
    });

    setBulkPreflight({
      action: 'reject',
      eligible,
      blocked,
      rejectionReason: '',
      useGenericRejection: false,
    });
  };

  const handleBulkSend = (leadIds: string[]) => {
    if (leadIds.length === 0) return;
    const eligible: Array<{ lead: LeadRecord }> = [];
    const blocked: Array<{ lead: LeadRecord; reason: string }> = [];

    leadIds.forEach((id) => {
      const lead = leads.find((l) => l.id === id);
      if (!lead) return;
      const suppressed = Boolean((lead.raw as any)?.suppressionState?.isSuppressed || lead.contactStrategy?.suppressionState?.isSuppressed);

      if (lead.isSynthetic || lead.raw?.isSynthetic) {
        blocked.push({ lead, reason: 'Sample lead, cannot be sent' });
      } else if (suppressed) {
        blocked.push({ lead, reason: 'On the do-not-contact list' });
      } else if (lead.status !== 'approved') {
        blocked.push({ lead, reason: `Not approved yet (${statusLabel(lead.status)})` });
      } else if (!lead.draft?.message) {
        blocked.push({ lead, reason: 'Has no message draft' });
      } else if (lead.draft.channel === 'email' && !emailRoute(lead.raw, lead.enrichment)) {
        blocked.push({ lead, reason: 'Has no email address that works' });
      } else {
        eligible.push({ lead });
      }
    });

    setBulkPreflight({
      action: 'send',
      eligible,
      blocked,
      rejectionReason: '',
      useGenericRejection: false,
    });
  };

  const executeBulkAction = async (targetEligible?: Array<{ lead: LeadRecord }>, actionOverride?: 'approve' | 'reject' | 'send') => {
    const action = actionOverride || bulkPreflight?.action;
    const eligible = targetEligible || bulkPreflight?.eligible || [];
    if (!action || eligible.length === 0) return;

    setBulkBusy(true);
    const results: BulkResultItem[] = [];

    // Pre-populate blocked items if coming from preflight dialog
    if (!targetEligible && bulkPreflight?.blocked) {
      bulkPreflight.blocked.forEach((b) => {
        results.push({
          id: b.lead.id,
          leadName: b.lead.raw?.name || 'Lead',
          status: 'blocked',
          error: b.reason,
        });
      });
    }

    const updatedLeadsMap = new Map<string, LeadRecord>();

    for (const item of eligible) {
      const id = item.lead.id;
      const leadName = item.lead.raw?.name || 'Lead';
      try {
        let endpoint = `/api/leads/${id}/approve`;
        let body: any = undefined;
        let idempotencyKey = `approve:${id}:bulk`;

        if (action === 'reject') {
          endpoint = `/api/leads/${id}/reject`;
          const reason =
            (bulkPreflight?.useGenericRejection
              ? 'No specific reason given'
              : bulkPreflight?.rejectionReason) || 'No specific reason given';
          body = { reason };
          idempotencyKey = `reject:${id}:bulk`;
        } else if (action === 'send') {
          endpoint = `/api/leads/${id}/mark-sent`;
        }

        const updated = await apiClient.post<LeadRecord>(
          endpoint,
          body,
          { headers: { 'Idempotency-Key': idempotencyKey } },
          leadSchema as unknown as z.ZodType<LeadRecord>
        );

        updatedLeadsMap.set(id, updated);
        results.push({ id, leadName, status: 'succeeded', updatedLead: updated });
      } catch (err: any) {
        if (err?.isConflict || err?.status === 409) {
          results.push({ id, leadName, status: 'conflict', error: 'Someone changed this lead in the meantime. Open it and try again.' });
        } else {
          results.push({ id, leadName, status: 'failed', error: err?.message || 'Did not work' });
        }
      }
    }

    if (updatedLeadsMap.size > 0) {
      setLeads((current) => current.map((lead) => updatedLeadsMap.get(lead.id) || lead));
    }

    setBulkBusy(false);
    setBulkPreflight(null);
    setBulkDoneId((id) => id + 1);
    setBulkResultReport({ action, results });
  };

  const handleRetryFailedBulk = async (failedIds: string[]) => {
    if (!bulkResultReport || failedIds.length === 0) return;
    const targetEligible = failedIds
      .map((id) => {
        const lead = leads.find((l) => l.id === id);
        return lead ? { lead } : null;
      })
      .filter((item): item is { lead: LeadRecord } => Boolean(item));

    await executeBulkAction(targetEligible, bulkResultReport.action);
  };

  const handleSaveDraft = async (
    leadId: string,
    message: string,
    subject: string | null,
    channel: 'whatsapp' | 'email',
    sequence?: any,
    reviewId?: string
  ) => {
    try {
      const updated = await apiClient.post<LeadRecord>(
        `/api/leads/${leadId}/edit-draft`,
        { message, subject, channel, sequence },
        undefined,
        leadSchema as unknown as z.ZodType<LeadRecord>
      );
      setLeads((prev) => prev.map((l) => (l.id === leadId ? updated : l)));
      if (reviewId) {
        await finishReview(leadId, reviewId, 'draft_edited');
      }
      return updated;
    } catch (err: any) {
      console.error('Save draft failed:', err);
      setUiError(err?.message || 'Could not save the draft.');
      throw err;
    }
  };

  const handleUpdateOutcome = async (
    leadId: string,
    status: SalesOutcomeStatus,
    lostReason?: string,
    notes?: string,
    revenue?: { amount?: number; currency?: string; type?: 'one_time' | 'recurring' | 'unknown' }
  ) => {
    try {
      const updated = await apiClient.post<LeadRecord>(
        `/api/leads/${leadId}/outcome`,
        {
          status,
          lostReason,
          notes,
          revenueAmount: revenue?.amount,
          revenueCurrency: revenue?.currency,
          revenueType: revenue?.type,
        },
        { headers: { 'Idempotency-Key': `outcome:${leadId}:${status}:${notes || ''}` } },
        leadSchema as unknown as z.ZodType<LeadRecord>
      );
      setLeads((prev) => prev.map((l) => (l.id === leadId ? updated : l)));
      return updated;
    } catch (err: any) {
      console.error('Update outcome failed:', err);
      setUiError(err?.message || 'Could not update the sales outcome.');
      throw err;
    }
  };

  const selectedLead = leads.find((l) => l.id === selectedLeadId) || null;

  const isDemoMode = Boolean(
    activeRun?.isDemoMode ||
    (runs.length > 0 && runs[0]?.isDemoMode) ||
    leads.some((l) => l.raw?.isSynthetic || l.isSynthetic)
  );

  const isRunActive = isStarting || Boolean(searchingRunId);
  useEscapeKey(isActivityDrawerOpen, () => setIsActivityDrawerOpen(false));

  const showBoardStage = (stage: string) => {
    setSidebarTab('find');
    setWorkspaceRunId('all');
    setStageRequest({ stage, id: Date.now() });
    window.requestAnimationFrame(() => document.getElementById('leads-board-panel')?.scrollIntoView({ behavior: 'smooth', block: 'start' }));
  };

  return (
    <div className="min-h-screen bg-[#FAF8F4] text-[#2C2924] flex flex-col font-sans relative" id="prospera-app-root">
      {/* Top Header */}
      <Header
        leads={leads}
        activeRun={activeRun}
        liveUpdatesLost={liveUpdatesLost}
        isRunActive={isRunActive}
        theme={theme}
        onToggleTheme={toggleTheme}
        onOpenSettings={() => setIsSettingsOpen(true)}
        onShowStage={showBoardStage}
        onOpenActivityDrawer={() => setIsActivityDrawerOpen(true)}
        onGoHome={() => setSidebarTab('find')}
        onCancelRun={handleCancelRun}
        onNewSearch={() => {
          setSidebarTab('find');
          setSearchFormKey((key) => key + 1);
          window.requestAnimationFrame(() => {
            document.getElementById('search-form-card')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
            document.getElementById('search-industry-select')?.focus();
          });
        }}
      />

      {/* Persistent Demo Mode Banner */}
      {isDemoMode && (
        <div
          id="demo-mode-warning-banner"
          className="bg-[#F6ECDC] border-b border-[#E6D3B2] px-4 py-2.5 text-[#8a6431] text-[12.5px] sm:text-[13px] flex items-center justify-center gap-2.5 sticky top-[68px] z-30"
        >
          <ShieldAlert className="h-4 w-4 text-[#A8763F] shrink-0" strokeWidth={1.75} />
          <span>
            <strong className="font-medium text-[#A8763F]">Demo mode.</strong>{' '}
            These are sample leads, because no business-search key is set up yet. Approving and sending are turned off.
          </span>
        </div>
      )}

      {configStatus?.persistenceMode === 'memory_fallback' && (
        <div role="alert" className="mx-4 mt-3 rounded-xl border border-[#EAD9BE] bg-[#FBF3E6] px-4 py-3 text-[13px] text-[#7A5525] dark:border-[#30363d] dark:bg-[rgba(210,153,34,0.1)] dark:text-[#e3b341]">
          <strong className="font-semibold">Nothing is being saved.</strong> The app is not connected to its database, so all leads are lost when it stops. Start the database (DATABASE_URL in your .env file), then restart the app.
        </div>
      )}

      {uiError && (
        <div role="alert" className="mx-4 mt-3 rounded-xl border border-[#E7B8B0] bg-[#FFF4F1] px-4 py-3 text-[13px] text-[#9A493D] flex items-center justify-between gap-3">
          <span>{uiError}</span>
          <span className="flex shrink-0 items-center gap-1">
            <button type="button" onClick={() => { setUiError(null); void fetchAllData(); }} className="rounded-lg px-2 py-1 font-semibold hover:bg-[#F9DDD8]">Reload</button>
            <button type="button" onClick={() => setUiError(null)} className="rounded-lg px-2 py-1 font-semibold hover:bg-[#F9DDD8]" aria-label="Dismiss error">Dismiss</button>
          </span>
        </div>
      )}

      {/* Main Responsive Split Layout: 20% Sidebar Column + 80% Main Content Area */}
      <main className="flex-1 flex flex-col lg:flex-row w-full max-w-[1760px] mx-auto min-h-[calc(100vh-68px)]">
        {/* Left Column Sidebar (~20-22% width on desktop) */}
        <aside className="w-full lg:w-[26%] xl:w-[22%] shrink-0 border-b lg:border-b-0 lg:border-r border-[#E6E0D4] dark:border-[#30363d] bg-[#FAF8F4] dark:bg-[#0d1117] p-4 sm:p-5 flex flex-col gap-4 overflow-x-hidden min-w-0">
          {/* Navigation Tabs Header */}
          <div role="group" aria-label="Main sections" className="bg-[#F4EFDF] dark:bg-[#21262d] p-1 rounded-2xl flex items-center border border-[#E6E0D4] dark:border-[#30363d] gap-1">
            <button
              type="button"
              onClick={() => setSidebarTab('find')}
              aria-pressed={sidebarTab === 'find'}
              className={`flex-auto min-w-0 py-2 px-1.5 rounded-xl text-[12px] font-medium flex items-center justify-center gap-1 transition-all cursor-pointer ${
                sidebarTab === 'find'
                  ? 'bg-white dark:bg-[#30363d] text-[#2C2924] dark:text-[#f0f6fc] shadow-xs font-semibold'
                  : 'text-[#736B60] dark:text-[#8b949e] hover:text-[#58524A] dark:hover:text-[#c9d1d9]'
              }`}
              title="Search for businesses and work through your leads"
            >
              <span className="truncate">Find leads</span>
            </button>

            <button
              type="button"
              onClick={() => setSidebarTab('operator_console')}
              aria-pressed={sidebarTab === 'operator_console'}
              className={`flex-auto min-w-0 py-2 px-1.5 rounded-xl text-[12px] font-medium flex items-center justify-center gap-1 transition-all cursor-pointer ${
                sidebarTab === 'operator_console'
                  ? 'bg-white dark:bg-[#30363d] text-[#2C2924] dark:text-[#f0f6fc] shadow-xs font-semibold'
                  : 'text-[#736B60] dark:text-[#8b949e] hover:text-[#58524A] dark:hover:text-[#c9d1d9]'
              }`}
              title="Replies, approvals, follow-ups and clients"
            >
              <span className="truncate">Operations</span>
            </button>
          </div>

          {/* Left Column Content according to selected tab */}
          <div className="flex-1 space-y-4">
            {sidebarTab === 'find' ? (
              <SearchForm
                key={searchFormKey}
                onStartRun={handleStartRun}
                onCancelRun={handleCancelRun}
                isLoading={isRunActive}
                progressMessage={activeRunProgress}
                compact={true}
              />
            ) : (
              <div className="bg-white dark:bg-[#161b22] border border-[#E6E0D4] dark:border-[#30363d] rounded-2xl p-4.5 space-y-3 shadow-xs">
                <div className="flex items-center gap-2.5 text-[#5B7F63] dark:text-[#7ee787]">
                  <Headset className="h-4.5 w-4.5" strokeWidth={1.75} />
                  <h4 className="text-[14px] font-serif font-medium text-[#2C2924] dark:text-[#f0f6fc]">
                    Operations
                  </h4>
                </div>
                <p className="text-[12.5px] text-[#736B60] dark:text-[#8b949e] leading-relaxed">
                  Your work after the first message: write down answers, send follow-ups, and see what works.
                </p>
              </div>
            )}
          </div>
        </aside>

        {/* Right Main Screen (Occupies full remaining screen space) */}
        <section className="flex-1 min-w-0 p-4 sm:p-6 lg:p-7 space-y-6">
          {sidebarTab === 'operator_console' ? (
            /* 1. Operator Console Workspace */
            <Suspense fallback={<div className="rounded-2xl border border-slate-200 bg-white p-8 text-sm text-slate-500">Loading…</div>}><OperatorWorkspace leads={leads} onOpenLead={handleSelectLead} /></Suspense>
          ) : (
            /* 2. The board with all leads */
            <LeadBoard
              leads={leads}
              runs={runs}
              onSelectLead={handleSelectLead}
              isInitialLoading={initialLoad === 'loading'}
              loadFailed={initialLoad === 'failed'}
              onRetryLoad={() => { setUiError(null); setInitialLoad('loading'); void fetchAllData(); }}
              stageRequest={stageRequest}
              onApproveLead={(leadId) => runCardAction(handleApproveLead(leadId))}
              onRejectLead={(leadId) => runCardAction(handleRejectLead(leadId))}
              onSendLead={(leadId) => runCardAction(handleSendLead(leadId))}
              appSendsEmail={Boolean(configStatus?.appSendsEmail)}
              onCheckAgain={(leadId) => {
                notify('Checking again. This can take a minute.');
                runCardAction(handleCheckAgain(leadId).then((note) => notify(note)));
              }}
              bulkDoneId={bulkDoneId}
              onBulkApprove={handleBulkApprove}
              onBulkReject={handleBulkReject}
              onBulkSend={handleBulkSend}
              onUpdateOutcome={handleUpdateOutcome}
              onFilteredLeadsChange={setActiveFilteredLeads}
              selectedRunId={workspaceRunId}
              onSelectedRunIdChange={setWorkspaceRunId}
              onOpenLogs={handleOpenLogs}
            />
          )}
        </section>
      </main>

      {/* Agent Activity Right Slide-Over Drawer (Crisp backdrop, no blur) */}
      {isActivityDrawerOpen && (
        <div className="fixed inset-0 z-50 overflow-hidden">
          {/* While a search is running the backdrop ignores clicks, so a stray
              click cannot hide the run being watched. Otherwise it closes. */}
          <div
            className="fixed inset-0 bg-black/20 transition-opacity animate-fade-in"
            aria-hidden="true"
            onClick={() => { if (!isRunActive) setIsActivityDrawerOpen(false); }}
          />

          {/* Slide-over Drawer Container */}
          <div className="fixed inset-y-0 right-0 max-w-full flex pl-10">
            <div role="dialog" aria-modal="true" aria-labelledby="activity-drawer-title" className="w-screen max-w-xl bg-white dark:bg-[#161b22] shadow-2xl flex flex-col border-l border-[#E6E0D4] dark:border-[#30363d] animate-slide-left relative">
              {/* Drawer Header */}
              <div className="px-6 py-4.5 border-b border-[#F0EBE0] dark:border-[#30363d] flex items-center justify-between bg-[#FAF8F4] dark:bg-[#0d1117] flex-wrap gap-2">
                <div className="flex items-center gap-3">
                  <div className="h-9 w-9 rounded-full bg-[#E9EEF2] dark:bg-[#21262d] border border-[#CAD8E2] dark:border-[#30363d] flex items-center justify-center text-[#5C7690] dark:text-[#79c0ff]">
                    <Activity className="h-4.5 w-4.5" strokeWidth={1.75} />
                  </div>
                  <div>
                    <div className="flex items-center gap-2">
                      <h3 id="activity-drawer-title" className="text-[16px] font-serif font-medium text-[#2C2924] dark:text-[#f0f6fc]">
                        Activity
                      </h3>
                      {isRunActive && (
                        <span className="flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-[#FFF4F1] dark:bg-[rgba(248,81,73,0.18)] text-[#9A493D] dark:text-[#ff7b72] text-[12px] font-medium border border-[#E7B8B0] dark:border-[rgba(248,81,73,0.35)]">
                          <span className="h-1.5 w-1.5 rounded-full bg-[#C45D50] animate-pulse" />
                          <span>Running</span>
                        </span>
                      )}
                    </div>
                    <p className="text-[12px] text-[#736B60] dark:text-[#8b949e]">
                      {workspaceRunId === 'all' ? 'What happened in all your searches.' : 'What happened in the search you selected.'}
                    </p>
                  </div>
                </div>

                <div className="flex items-center gap-2">
                  {isRunActive && (
                    <button
                      onClick={handleCancelRun}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-[12px] font-medium bg-[#FFF4F1] dark:bg-[rgba(248,81,73,0.18)] border border-[#E7B8B0] dark:border-[rgba(248,81,73,0.35)] text-[#9A493D] dark:text-[#ff7b72] hover:bg-[#F9DDD8] transition-colors cursor-pointer shadow-xs"
                      title="Stop the current search"
                    >
                      <Square className="h-3 w-3 fill-current" />
                      <span>Stop search</span>
                    </button>
                  )}

                  <button
                    onClick={() => setIsActivityDrawerOpen(false)}
                    className="p-2 rounded-full text-[#736B60] hover:text-[#2C2924] hover:bg-[#EFECE6] dark:hover:bg-[#30363d] dark:text-[#8b949e] dark:hover:text-[#f0f6fc] transition-colors cursor-pointer"
                    title="Close activity (Escape)"
                    aria-label="Close activity"
                  >
                    <X className="h-5 w-5" />
                  </button>
                </div>
              </div>

              {/* Drawer Scrollable Content */}
              <div className="flex-1 min-h-0 p-6 bg-[#FAF8F4] dark:bg-[#0d1117]">
                <LiveTraceFeed
                  events={events}
                  activeRunId={activityRunId}
                  onSelectLead={handleSelectLead}
                  isRunning={isRunActive}
                  drawerMode={true}
                />
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Result of the last action */}
      {toast && (
        <div
          key={toast.id}
          role={toast.tone === 'error' ? 'alert' : 'status'}
          className={`fixed bottom-6 left-4 right-4 sm:left-auto sm:right-6 sm:max-w-md z-[70] px-4 py-3 rounded-2xl shadow-xl flex items-center gap-3 border text-white animate-fade-in ${
            toast.tone === 'error' ? 'bg-[#743F33] border-[#A85F4F]' : 'bg-[#2C2924] border-[#4A453E]'
          }`}
        >
          {toast.tone === 'error' ? <AlertTriangle className="h-4 w-4 shrink-0" /> : <CheckCircle2 className="h-4 w-4 shrink-0" />}
          <span className="flex-1 text-[13px]">{toast.message}</span>
          <button
            type="button"
            onClick={() => setToast(null)}
            className="shrink-0 p-1 rounded-lg hover:bg-white/15 transition-colors"
            aria-label="Dismiss message"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      )}

      {/* Lead Detail & Agent Audit Trail Modal with Queue Navigation */}
      <Suspense fallback={null}>
          <LeadDetailModal
            lead={selectedLead}
            isOpen={isDetailOpen}
            onClose={handleCloseLeadDetail}
            onApprove={handleApproveLead}
            onRejectLead={handleRejectLead}
            onQueueForReview={handleGoOnWithLead}
            onCheckAgain={handleCheckAgain}
            onChooseService={handleChooseService}
            onOverrideScore={handleOverrideScore}
            onSaveDraft={handleSaveDraft}
            onSend={handleSendLead}
            onSendEmail={handleSendEmail}
            onLeadChanged={putLead}
            onUpdateOutcome={handleUpdateOutcome}
            leadsQueue={activeFilteredLeads}
            onNavigateLead={handleSelectLead}
          />

      {/* Sales Analytics Dashboard Modal */}
        <SalesDashboardModal
          isOpen={isDashboardOpen}
          onClose={() => setIsDashboardOpen(false)}
          leads={leads}
        />

      {/* Raw Pipeline Data Flow & Execution Logs Modal */}
        <PipelineDataFlowModal
          isOpen={isDataFlowModalOpen}
          onClose={() => setIsDataFlowModalOpen(false)}
          runs={runs}
          leads={leads}
          events={events}
          activeRunId={selectedLogsRunId || (workspaceRunId !== 'all' ? workspaceRunId : (activeRunId || 'all'))}
          sseConnected={sseConnected}
        />

      {/* Settings Modal */}
        <BudgetDashboardModal isOpen={isBudgetDashboardOpen} onClose={() => setIsBudgetDashboardOpen(false)} />
        <SettingsModal
          isOpen={isSettingsOpen}
          onClose={() => setIsSettingsOpen(false)}
          configStatus={configStatus}
          onRunTemporalMonitor={handleRunTemporalMonitor}
          onRefresh={fetchAllData}
          onOpenLogs={() => handleOpenLogs()}
          onOpenBudgets={() => setIsBudgetDashboardOpen(true)}
          onOpenAnalytics={() => setIsDashboardOpen(true)}
        />
      </Suspense>

      {/* Bulk Action Preflight Confirmation Dialog */}
      {bulkPreflight && (
        <BulkPreflightDialog
          isOpen={Boolean(bulkPreflight)}
          action={bulkPreflight.action}
          eligible={bulkPreflight.eligible}
          blocked={bulkPreflight.blocked}
          rejectionReason={bulkPreflight.rejectionReason}
          onRejectionReasonChange={(reason) => setBulkPreflight((prev) => prev ? { ...prev, rejectionReason: reason } : null)}
          useGenericRejection={bulkPreflight.useGenericRejection}
          onToggleGenericRejection={(val) => setBulkPreflight((prev) => prev ? { ...prev, useGenericRejection: val } : null)}
          onConfirm={() => void executeBulkAction()}
          onCancel={() => setBulkPreflight(null)}
          busy={bulkBusy}
        />
      )}

      {/* Bulk Action Result Reporting Dialog */}
      {bulkResultReport && (
        <BulkResultReportDialog
          isOpen={Boolean(bulkResultReport)}
          action={bulkResultReport.action}
          results={bulkResultReport.results}
          onRetryFailed={handleRetryFailedBulk}
          onClose={() => setBulkResultReport(null)}
        />
      )}
    </div>
  );
}
