import React, { lazy, Suspense, useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { Header } from './components/Header';
import { SearchForm } from './components/SearchForm';
import { LiveTraceFeed } from './components/LiveTraceFeed';
import { DisagreementShowcase } from './components/DisagreementShowcase';
import { LeadBoard } from './components/LeadBoard';
import { BulkPreflightDialog, BulkResultReportDialog, BulkResultItem } from './components/BulkActionModals';
import { LeadDetailErrorBoundary } from './components/LeadDetailErrorBoundary';
const LeadDetailModal = lazy(() => import('./components/LeadDetailModal').then((module) => ({ default: module.LeadDetailModal })));
const SalesDashboardModal = lazy(() => import('./components/SalesDashboardModal').then((module) => ({ default: module.SalesDashboardModal })));
const PipelineDataFlowModal = lazy(() => import('./components/PipelineDataFlowModal').then((module) => ({ default: module.PipelineDataFlowModal })));
const BudgetDashboardModal = lazy(() => import('./components/BudgetDashboardModal').then((module) => ({ default: module.BudgetDashboardModal })));
const SettingsModal = lazy(() => import('./components/SettingsModal').then((module) => ({ default: module.SettingsModal })));
const OperatorWorkspace = lazy(() => import('./components/console/OperatorWorkspace').then((module) => ({ default: module.OperatorWorkspace })));
import { LeadRecord, LeadStatus, RunRecord, TraceEvent, SalesOutcomeStatus } from './types';
import { ShieldAlert, Search, Scale, Activity, X, Square, Headset, CheckCircle2, AlertTriangle } from 'lucide-react';
import { z } from 'zod';
import {
  apiClient,
  leadSchema,
  leadListSchema,
  runSchema,
  runListSchema,
  configStatusSchema,
  humanReviewRecordSchema,
  ApiError,
  traceEventsSchema,
  authSessionSchema,
  runDetailsSchema,
} from './lib/apiClient';
import { useDocumentVisibility } from './lib/useDocumentVisibility';
import { useEscapeKey } from './lib/useEscapeKey';
import { approvalBlocker, statusLabel } from './lib/labels';

export default function App() {
  const [runs, setRuns] = useState<RunRecord[]>([]);
  const [leads, setLeads] = useState<LeadRecord[]>([]);
  const [events, setEvents] = useState<TraceEvent[]>([]);
  const [boardLeads, setBoardLeads] = useState<LeadRecord[]>([]);
  const [boardEvents, setBoardEvents] = useState<TraceEvent[]>([]);
  const [activeRunId, setActiveRunId] = useState<string | null>(null);
  const [workspaceRunId, setWorkspaceRunId] = useState<string>(
    () => new URLSearchParams(window.location.search).get('runId') || 'all'
  );
  // The newest search is picked once, on the first load. After that the
  // operator's own choice stands, including "All searches".
  const hasPickedInitialRun = useRef(false);
  const [initialLoad, setInitialLoad] = useState<'loading' | 'ready' | 'failed'>('loading');
  const [activeRun, setActiveRun] = useState<RunRecord | null>(null);
  const [isLoading, setIsLoading] = useState(false);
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

  // Left sidebar tab selection: 'find' | 'second_opinion' | 'operator_console'
  const [sidebarTab, setSidebarTab] = useState<'find' | 'second_opinion' | 'operator_console'>('find');
  const [operatorConsoleInitialView, setOperatorConsoleInitialView] = useState<'replies' | 'prospects'>('replies');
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
  const [authRequired, setAuthRequired] = useState(false);
  const [appToken, setAppToken] = useState('');
  const [adminToken, setAdminToken] = useState('');
  const [authBusy, setAuthBusy] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);

  const authenticate = async (event: React.FormEvent) => {
    event.preventDefault(); setAuthBusy(true); setAuthError(null);
    try {
      await apiClient.post('/api/auth/session', { appToken, adminToken: adminToken || undefined }, undefined, authSessionSchema);
      setAppToken(''); setAdminToken(''); setAuthRequired(false); await fetchAllData();
    } catch (error) { setAuthError(error instanceof Error ? error.message : 'Authentication failed.'); }
    finally { setAuthBusy(false); }
  };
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
  const fetchAllLeads = useCallback(async (): Promise<LeadRecord[]> => {
    const pageSize = 100;
    const all: LeadRecord[] = [];
    for (let page = 1; page <= 100; page++) {
      try {
        const payload = await apiClient.get<any>(
          `/api/leads?page=${page}&pageSize=${pageSize}`,
          undefined,
          leadListSchema
        );
        const items = Array.isArray(payload) ? payload : Array.isArray(payload?.items) ? payload.items : [];
        all.push(...(items as unknown as LeadRecord[]));
        if (Array.isArray(payload) || !payload?.hasMore || items.length === 0) break;
      } catch (err: any) {
        throw err;
      }
    }
    return all;
  }, []);

  const fetchAllData = useCallback(async () => {
    try {
      const [runsData, leadsRes, eventsRes, configData] = await Promise.all([
        apiClient.get<any>('/api/runs', undefined, runListSchema).catch(() => null),
        fetchAllLeads().catch(() => null),
        apiClient.get('/api/trace-events?limit=100', undefined, traceEventsSchema).catch(() => []),
        apiClient.get<any>('/api/config-status', undefined, configStatusSchema).catch(() => null),
      ]);

      if (runsData) {
        const runsList = Array.isArray(runsData) ? runsData : runsData.items || runsData.runs || [];
        setRuns(runsList);
        const running = runsList.find((r: RunRecord) => r.status === 'running');
        if (running) {
          setActiveRun(running);
          setActiveRunId(running.id);
          setIsLoading(true);
        } else {
          setIsLoading(false);
        }
        if (!hasPickedInitialRun.current) {
          hasPickedInitialRun.current = true;
          const preferred = running?.id || runsList[0]?.id || 'all';
          setWorkspaceRunId((current) =>
            current !== 'all' && runsList.some((r: RunRecord) => r.id === current) ? current : preferred
          );
        }
      }

      // Keep what is already on screen when a refresh fails; an empty board
      // would read as "you have no leads".
      if (leadsRes) {
        setLeads(leadsRes);
        setBoardLeads(leadsRes);
      }
      if (leadsRes && runsData) {
        setInitialLoad('ready');
      } else {
        setInitialLoad((current) => (current === 'ready' ? 'ready' : 'failed'));
        setUiError('Could not load your leads from the server. Check that it is running, then try again.');
      }

      const nextEvents = Array.isArray(eventsRes) ? eventsRes : [];
      setEvents(nextEvents);
      setBoardEvents(nextEvents);

      if (configData) {
        setConfigStatus(configData);
      }
    } catch (err) {
      console.error('[App] Error fetching initial data:', err);
      setInitialLoad((current) => (current === 'ready' ? 'ready' : 'failed'));
      setUiError('Could not load the latest data. Please try again.');
    }
  }, [fetchAllLeads]);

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
        if (!cancelled && Array.isArray(loadedEvents)) setEvents(loadedEvents);
      })
      .catch(() => undefined);
    return () => { cancelled = true; };
  }, [isDataFlowModalOpen]);

  // The board/activity workspace uses the scoped run endpoint when a run is
  // selected. Analytics and the detail modal continue using the full store.
  useEffect(() => {
    if (workspaceRunId === 'all') {
      setBoardLeads(leads);
      setBoardEvents(events);
      return;
    }
    let cancelled = false;
    apiClient
      .get<any>(
        `/api/runs/${encodeURIComponent(workspaceRunId)}`,
        undefined,
        runDetailsSchema
      )
      .then((data) => {
        if (cancelled) return;
        setBoardLeads(Array.isArray(data.leads) ? data.leads : []);
        setBoardEvents(Array.isArray(data.events) ? data.events : []);
      })
      .catch(() => {
        if (!cancelled) {
          setBoardLeads(leads.filter((lead) => lead.runId === workspaceRunId));
          setBoardEvents(events.filter((event) => event.runId === workspaceRunId));
        }
      });
    return () => {
      cancelled = true;
    };
  }, [workspaceRunId, leads]);

  // ----------------------------------------------------
  // SSE Streaming for Real-Time Trace Events (Lightweight Micro-Batched)
  // ----------------------------------------------------
  useEffect(() => {
    let eventSource: EventSource | null = null;
    let reconnectTimeout: any = null;
    let eventBatchBuffer: TraceEvent[] = [];
    let flushTimer: any = null;
    let leadRefreshTimer: any = null;

    const flushEventBatch = () => {
      if (eventBatchBuffer.length === 0) return;
      const batch = eventBatchBuffer;
      eventBatchBuffer = [];

      setEvents((prev) => {
        const existingIds = new Set(batch.map((e) => e.id));
        const filtered = prev.filter((e) => !existingIds.has(e.id));
        return [...filtered, ...batch].slice(-1000);
      });

      // The activity drawer renders the selected-run projection rather than
      // the historical global event store. Keep that projection in sync with
      // SSE as events arrive; previously it only changed when the run selector
      // changed, so live activity was invisible until a later refresh.
      setBoardEvents((prev) => {
        const relevant = workspaceRunId === 'all'
          ? batch
          : batch.filter((event) => event.runId === workspaceRunId);
        if (relevant.length === 0) return prev;
        const byId = new Map(prev.map((event) => [event.id, event]));
        for (const event of relevant) byId.set(event.id, event);
        return Array.from(byId.values()).slice(-1000);
      });
    };

    const scheduleDebouncedRefresh = (targetRunId?: string) => {
      if (leadRefreshTimer) return; // Already scheduled
      leadRefreshTimer = setTimeout(() => {
        leadRefreshTimer = null;
        fetchAllLeads()
          .then((updatedLeads) => {
            setLeads(updatedLeads);
            if (workspaceRunId === 'all') setBoardLeads(updatedLeads);
          })
          .catch((err) => console.warn('Could not refresh leads:', err));

        apiClient.get<any>('/api/runs', undefined, runListSchema)
          .then((updatedRuns) => {
            const runsList = Array.isArray(updatedRuns) ? updatedRuns : updatedRuns.runs || [];
            setRuns(runsList);
            if (targetRunId) {
              const current = runsList.find((r: RunRecord) => r.id === targetRunId);
              if (current) {
                setActiveRun(current);
                if (current.status !== 'running') {
                  setIsLoading(false);
                }
              }
            }
          })
          .catch((err) => console.warn('Could not refresh runs:', err));
      }, 1200);
    };

    const connectSSE = () => {
      eventSource = new EventSource('/api/orchestrator/stream');

      eventSource.onopen = () => {
        setSseConnected(true);
        setLiveUpdatesLost(false);
      };

      eventSource.onmessage = (e) => {
        try {
          const parsed = JSON.parse(e.data);
          if (parsed.type === 'connected') return;

          const traceEvt = parsed as TraceEvent;
          eventBatchBuffer.push(traceEvt);

          // Flush events in 200ms lightweight batches
          if (!flushTimer) {
            flushTimer = setTimeout(() => {
              flushTimer = null;
              flushEventBatch();
            }, 200);
          }

          // Debounced lead/run refresh on milestone changes
          if (
            traceEvt.status === 'completed' ||
            traceEvt.status === 'failed' ||
            traceEvt.agent === 'human_gate' ||
            traceEvt.runId === 'temporal-monitor'
          ) {
            scheduleDebouncedRefresh(traceEvt.runId);
          }
        } catch (err) {
          console.error('[SSE] Parse error:', err);
        }
      };

      eventSource.onerror = () => {
        setSseConnected(false);
        setLiveUpdatesLost(true);
        eventSource?.close();
        reconnectTimeout = setTimeout(connectSSE, 3000);
      };
    };

    connectSSE();

    return () => {
      if (flushTimer) clearTimeout(flushTimer);
      if (leadRefreshTimer) clearTimeout(leadRefreshTimer);
      if (reconnectTimeout) clearTimeout(reconnectTimeout);
      eventSource?.close();
    };
  }, [fetchAllLeads, workspaceRunId]);

  // SSE is the low-latency path, but persisted polling is the recovery path
  // for browser reconnects and events emitted during an SSE race. Scope this
  // to the active run and fetch only its compact run payload, rather than
  // polling every lead and every historical event in the workspace.
  useEffect(() => {
    if (!activeRunId || !isLoading) return;
    let cancelled = false;

    const refreshActiveRun = async () => {
      try {
        const details = await apiClient.get<any>(
          `/api/runs/${encodeURIComponent(activeRunId)}?eventsLimit=500`,
          undefined,
          runDetailsSchema
        );
        if (cancelled) return;
        const nextLeads = Array.isArray(details.leads) ? details.leads : [];
        const nextEvents = Array.isArray(details.events) ? details.events : [];
        setBoardLeads(nextLeads);
        setBoardEvents(nextEvents);
        if (nextLeads.length > 0) {
          setLeads((previous) => {
            const byId = new Map(previous.map((lead) => [lead.id, lead]));
            for (const lead of nextLeads) byId.set(lead.id, lead);
            return Array.from(byId.values());
          });
        }
        if (details.run) {
          setActiveRun(details.run);
          if (details.run.status !== 'running') setIsLoading(false);
        }
      } catch {
        // SSE remains the primary live path; a transient polling failure is
        // intentionally silent and will be retried on the next tick.
      }
    };

    if (isDocumentVisible) void refreshActiveRun();
    const timer = window.setInterval(() => {
      if (isDocumentVisible) void refreshActiveRun();
    }, 2500);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [activeRunId, isLoading, isDocumentVisible]);

  // ----------------------------------------------------
  // Actions
  // ----------------------------------------------------
  const handleStartRun = async (category: string, city: string, country: string, limit: number, minQualifyingScore?: number) => {
    setUiError(null);
    setIsLoading(true);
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
      setActiveRunId(newRun.id);
      setWorkspaceRunId(newRun.id);
      setRuns((prev) => [newRun, ...prev]);

      // Hydrate the accepted run immediately instead of waiting for the next
      // SSE poll/milestone. This makes the activity drawer useful from the
      // first provider action and also captures the initial trace events if
      // the SSE connection was still reconnecting when the run started.
      void apiClient.get<any>(
        `/api/runs/${encodeURIComponent(newRun.id)}`,
        undefined,
        runDetailsSchema
      ).then((details) => {
        setEvents((previous) => {
          const incoming = Array.isArray(details.events) ? details.events : [];
          const byId = new Map(previous.map((event) => [event.id, event]));
          for (const event of incoming) byId.set(event.id, event);
          return Array.from(byId.values()).slice(-1000);
        });
        setBoardEvents(Array.isArray(details.events) ? details.events : []);
      }).catch((error) => {
        console.warn('[App] Could not hydrate accepted run activity:', error?.message || error);
      });
    } catch (err: any) {
      console.error('[App] Start run failed:', err);
      setUiError(err?.name === 'AbortError' ? 'The server did not respond within 15 seconds. Check the server terminal and try again.' : err?.message || 'Could not start the search.');
      setIsLoading(false);
    } finally {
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
    const runEvents = events.filter((event) => event.runId === activeRunId && event.agent === 'finder');
    return runEvents[runEvents.length - 1]?.message;
  }, [activeRunId, events]);

  const activityRunId = workspaceRunId === 'all' ? undefined : workspaceRunId;

  const handleRunTemporalMonitor = async () => {
    try {
      const body = await apiClient.post<{ accepted: boolean; message?: string }>(
        '/api/monitor/temporal',
        { limit: 100 }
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
      setBoardLeads((previous) => previous.some((lead) => lead.id === leadId)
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
    notify(`Approved ${updated.raw?.name || 'lead'}. Find it under “Approved and sent”.`);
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

  const handleQueueLeadForReview = async (leadId: string) => {
    const updated = await apiClient.post<LeadRecord>(
      `/api/leads/${leadId}/queue-review`,
      undefined,
      { headers: { 'Idempotency-Key': `queue-review:${leadId}` } },
      leadSchema as unknown as z.ZodType<LeadRecord>
    );
    setLeads((prev) => prev.map((lead) => lead.id === leadId ? updated : lead));
    setBoardLeads((prev) => prev.map((lead) => lead.id === leadId ? updated : lead));
    setOperatorConsoleInitialView('prospects');
    setSidebarTab('operator_console');
    setIsDetailOpen(false);
    setSelectedLeadId(null);
    return updated;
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
      `/api/leads/${leadId}/send`,
      undefined,
      { headers: { 'Idempotency-Key': `send:${leadId}` } },
      leadSchema as unknown as z.ZodType<LeadRecord>
    );
    setLeads((prev) => prev.map((l) => (l.id === leadId ? updated : l)));
    notify(`Marked ${updated.raw?.name || 'lead'} as sent. Prospera did not deliver the message itself.`);
    return updated;
  };

  const handleReconcileLead = async (leadId: string) => {
    const result = await apiClient.post<{ changed: boolean }>(`/api/leads/${leadId}/reconcile`, {});
    if (!result.changed) {
      notify('Checked again. The stage is already right.');
      return;
    }
    const updated = await apiClient.get<LeadRecord>(`/api/leads/${encodeURIComponent(leadId)}`, undefined, leadSchema as unknown as z.ZodType<LeadRecord>);
    setLeads((prev) => prev.map((lead) => (lead.id === leadId ? updated : lead)));
    notify(`${updated.raw?.name || 'The lead'} moved to: ${statusLabel(updated.status)}.`);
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
      const channel = lead.draft?.channel;
      const verification = lead.raw?.contactVerification as any;
      const suppressed = Boolean((lead.raw as any)?.suppressionState?.isSuppressed || lead.contactStrategy?.suppressionState?.isSuppressed);

      if (lead.isSynthetic || lead.raw?.isSynthetic) {
        blocked.push({ lead, reason: 'Sample lead, cannot be sent' });
      } else if (suppressed) {
        blocked.push({ lead, reason: 'On the do-not-contact list' });
      } else if (lead.status !== 'approved') {
        blocked.push({ lead, reason: `Not approved yet (${statusLabel(lead.status)})` });
      } else if (!lead.draft?.message) {
        blocked.push({ lead, reason: 'Has no message draft' });
      } else if (
        !(
          (channel === 'email' && ['provider_verified', 'operator_verified'].includes(verification?.email)) ||
          (channel === 'whatsapp' && ['provider_verified', 'operator_verified'].includes(verification?.whatsapp))
        )
      ) {
        blocked.push({ lead, reason: channel ? `The ${channel === 'email' ? 'email address' : 'contact'} is not verified yet` : 'No contact channel chosen' });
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
          endpoint = `/api/leads/${id}/send`;
          idempotencyKey = `send:${id}:bulk`;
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

  const selectedLead = leads.find((l) => l.id === selectedLeadId) || boardLeads.find((l) => l.id === selectedLeadId) || null;

  const isDemoMode = Boolean(
    activeRun?.isDemoMode ||
    (runs.length > 0 && runs[0]?.isDemoMode) ||
    leads.some((l) => l.raw?.isSynthetic || l.isSynthetic)
  );

  const isRunActive = activeRun?.status === 'running' || isLoading;
  useEscapeKey(isActivityDrawerOpen, () => setIsActivityDrawerOpen(false));

  const showBoardStage = (stage: string) => {
    setSidebarTab('find');
    setWorkspaceRunId('all');
    setStageRequest({ stage, id: Date.now() });
    window.requestAnimationFrame(() => document.getElementById('leads-board-panel')?.scrollIntoView({ behavior: 'smooth', block: 'start' }));
  };

  const disagreedLeadsCount = leads.filter((l) => l.arbiter && !l.arbiter.agrees).length;

  return (
    <div className="min-h-screen bg-[#FAF8F4] text-[#2C2924] flex flex-col font-sans relative" id="prospera-app-root">
      {/* Top Header */}
      <Header
        runs={runs}
        leads={leads}
        activeRun={activeRun}
        liveUpdatesLost={liveUpdatesLost}
        isRunActive={isRunActive}
        theme={theme}
        onToggleTheme={toggleTheme}
        onOpenSettings={() => setIsSettingsOpen(true)}
        onOpenReviewQueue={() => showBoardStage('awaiting_approval')}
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
              <Search className="h-3.5 w-3.5 shrink-0" strokeWidth={1.75} />
              <span className="truncate">Find</span>
            </button>

            <button
              type="button"
              onClick={() => setSidebarTab('second_opinion')}
              aria-pressed={sidebarTab === 'second_opinion'}
              className={`flex-auto min-w-0 py-2 px-1.5 rounded-xl text-[12px] font-medium flex items-center justify-center gap-1 transition-all cursor-pointer ${
                sidebarTab === 'second_opinion'
                  ? 'bg-white dark:bg-[#30363d] text-[#2C2924] dark:text-[#f0f6fc] shadow-xs font-semibold'
                  : 'text-[#736B60] dark:text-[#8b949e] hover:text-[#58524A] dark:hover:text-[#c9d1d9]'
              }`}
              title="Leads whose score changed when it was double-checked"
            >
              <Scale className="h-3.5 w-3.5 shrink-0" strokeWidth={1.75} />
              <span className="truncate">Re-scored</span>
              {disagreedLeadsCount > 0 && (
                <span className="px-1.5 py-0.2 rounded-full text-[11px] bg-[#EFE9F0] dark:bg-[rgba(187,128,247,0.18)] text-[#7A6683] dark:text-[#d2a8ff] font-semibold shrink-0">
                  {disagreedLeadsCount}
                </span>
              )}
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
              <Headset className="h-3.5 w-3.5 shrink-0" strokeWidth={1.75} />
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
                isLoading={isLoading}
                progressMessage={activeRunProgress}
                compact={true}
              />
            ) : sidebarTab === 'second_opinion' ? (
              <div className="bg-white dark:bg-[#161b22] border border-[#D9CADD] dark:border-[#30363d] rounded-2xl p-4.5 space-y-3 shadow-xs">
                <div className="flex items-center gap-2.5 text-[#7A6683] dark:text-[#d2a8ff]">
                  <Scale className="h-4.5 w-4.5" strokeWidth={1.75} />
                  <h4 className="text-[14px] font-serif font-medium text-[#2C2924] dark:text-[#f0f6fc]">
                    Re-scored leads
                  </h4>
                </div>
                <p className="text-[12.5px] text-[#736B60] dark:text-[#8b949e] leading-relaxed">
                  Every score is checked a second time against the evidence. These are the leads where that check changed the score, so look at them before you decide.
                </p>
                <div className="pt-2 border-t border-[#F0EBE0] dark:border-[#30363d] flex items-center justify-between text-[12px]">
                  <span className="text-[#736B60] dark:text-[#8b949e]">Scores changed</span>
                  <span className="font-semibold text-[#7A6683] dark:text-[#d2a8ff] px-2 py-0.5 rounded-full bg-[#EFE9F0] dark:bg-[rgba(187,128,247,0.18)]">
                    {disagreedLeadsCount} {disagreedLeadsCount === 1 ? 'lead' : 'leads'}
                  </span>
                </div>
                <div className="pt-2 border-t border-[#F0EBE0] dark:border-[#30363d] grid grid-cols-2 gap-2 text-[12px]">
                  <div><span className="text-[#736B60] dark:text-[#8b949e] block">Searches run</span><strong className="text-[#2C2924] dark:text-[#f0f6fc]">{runs.length}</strong></div>
                  <div><span className="text-[#736B60] dark:text-[#8b949e] block">Businesses found</span><strong className="text-[#2C2924] dark:text-[#f0f6fc]">{runs.reduce((total, run) => total + (run.rawCandidatesDiscovered || run.totalLeadsFound || 0), 0) || leads.length}</strong></div>
                </div>
              </div>
            ) : (
              <div className="bg-white dark:bg-[#161b22] border border-[#E6E0D4] dark:border-[#30363d] rounded-2xl p-4.5 space-y-3 shadow-xs">
                <div className="flex items-center gap-2.5 text-[#5B7F63] dark:text-[#7ee787]">
                  <Headset className="h-4.5 w-4.5" strokeWidth={1.75} />
                  <h4 className="text-[14px] font-serif font-medium text-[#2C2924] dark:text-[#f0f6fc]">
                    Operations
                  </h4>
                </div>
                <p className="text-[12.5px] text-[#736B60] dark:text-[#8b949e] leading-relaxed">
                  Your daily work after a lead is found: answer replies, approve messages, do follow-ups, and look after clients.
                </p>
              </div>
            )}
          </div>
        </aside>

        {/* Right Main Screen (Occupies full remaining screen space) */}
        <section className="flex-1 min-w-0 p-4 sm:p-6 lg:p-7 space-y-6">
          {sidebarTab === 'operator_console' ? (
            /* 1. Operator Console Workspace */
            <Suspense fallback={<div className="rounded-2xl border border-slate-200 bg-white p-8 text-sm text-slate-500">Loading…</div>}><OperatorWorkspace initialView={operatorConsoleInitialView} onOpenLead={handleSelectLead} /></Suspense>
          ) : sidebarTab === 'find' ? (
            /* 2. Sales Intelligence Cockpit Board */
            <LeadBoard
              leads={boardLeads}
              runs={runs}
              onSelectLead={handleSelectLead}
              isInitialLoading={initialLoad === 'loading'}
              loadFailed={initialLoad === 'failed'}
              onRetryLoad={() => { setUiError(null); setInitialLoad('loading'); void fetchAllData(); }}
              stageRequest={stageRequest}
              onApproveLead={(leadId) => runCardAction(handleApproveLead(leadId))}
              onRejectLead={(leadId) => runCardAction(handleRejectLead(leadId))}
              onSendLead={(leadId) => runCardAction(handleSendLead(leadId))}
              onReconcileLead={(leadId) => runCardAction(handleReconcileLead(leadId))}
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
          ) : (
            /* 3. Leads with score changes */
            <DisagreementShowcase leads={leads} onSelectLead={handleSelectLead} />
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
                  events={boardEvents}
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
        <div key={selectedLeadId || 'no-lead'}>
        <LeadDetailErrorBoundary onClose={handleCloseLeadDetail}>
          <LeadDetailModal
            lead={selectedLead}
            isOpen={isDetailOpen}
            onClose={handleCloseLeadDetail}
            onApprove={handleApproveLead}
            onRejectLead={handleRejectLead}
            onQueueForReview={handleQueueLeadForReview}
            onOverrideScore={handleOverrideScore}
            onSaveDraft={handleSaveDraft}
            onSend={handleSendLead}
            onUpdateOutcome={handleUpdateOutcome}
            leadsQueue={activeFilteredLeads}
            onNavigateLead={handleSelectLead}
          />
        </LeadDetailErrorBoundary>
        </div>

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
          theme={theme}
          onToggleTheme={toggleTheme}
          runs={runs}
          onOpenConsole={() => setSidebarTab('operator_console')}
          onOpenActivity={() => setIsActivityDrawerOpen(true)}
          onOpenLogs={() => handleOpenLogs()}
          onOpenBudgets={() => setIsBudgetDashboardOpen(true)}
          onOpenAnalytics={() => setIsDashboardOpen(true)}
          onOpenReviewQueue={() => showBoardStage('awaiting_approval')}
          onOpenScoreChanges={() => { setSidebarTab('second_opinion'); window.requestAnimationFrame(() => window.scrollTo({ top: 0, behavior: 'smooth' })); }}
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
