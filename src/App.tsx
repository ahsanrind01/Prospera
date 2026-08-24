import React, { useState, useEffect, useCallback, useMemo } from 'react';
import { Header } from './components/Header';
import { SearchForm } from './components/SearchForm';
import { LiveTraceFeed } from './components/LiveTraceFeed';
import { DisagreementShowcase } from './components/DisagreementShowcase';
import { LeadBoard } from './components/LeadBoard';
import { LeadDetailModal } from './components/LeadDetailModal';
import { SalesDashboardModal } from './components/SalesDashboardModal';
import { SettingsModal } from './components/SettingsModal';
import { BulkPreflightDialog, BulkResultReportDialog, BulkResultItem } from './components/BulkActionModals';
import { OperatorWorkspace } from './components/console/OperatorWorkspace';
import { LeadRecord, LeadStatus, RunRecord, TraceEvent, SalesOutcomeStatus } from './types';
import { ShieldAlert, Search, Scale, Activity, X, Square, Sliders } from 'lucide-react';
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

export default function App() {
  const [runs, setRuns] = useState<RunRecord[]>([]);
  const [leads, setLeads] = useState<LeadRecord[]>([]);
  const [events, setEvents] = useState<TraceEvent[]>([]);
  const [boardLeads, setBoardLeads] = useState<LeadRecord[]>([]);
  const [boardEvents, setBoardEvents] = useState<TraceEvent[]>([]);
  const [activeRunId, setActiveRunId] = useState<string | null>(null);
  const [workspaceRunId, setWorkspaceRunId] = useState<string>('all');
  const [activeRun, setActiveRun] = useState<RunRecord | null>(null);
  const [isLoading, setIsLoading] = useState(false);
  const [sseConnected, setSseConnected] = useState(false);

  // Bulk action preflight & results state
  const [bulkPreflight, setBulkPreflight] = useState<{
    action: 'approve' | 'reject' | 'send';
    eligible: Array<{ lead: LeadRecord }>;
    blocked: Array<{ lead: LeadRecord; reason: string }>;
    rejectionReason: string;
    useGenericRejection: boolean;
  } | null>(null);
  const [bulkBusy, setBulkBusy] = useState(false);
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

  // Safety Gate: Pending Undo Toast Notification
  const [pendingToast, setPendingToast] = useState<{
    id: string;
    message: string;
    count: number;
    type: 'approve' | 'reject' | 'send';
    timeoutId: any;
    undo: () => void;
  } | null>(null);

  // Sales Analytics Dashboard Modal
  const [isDashboardOpen, setIsDashboardOpen] = useState(false);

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
        if (err?.isAuthError || err?.status === 401) {
          setAuthRequired(true);
          throw new Error('Authentication required');
        }
        throw err;
      }
    }
    return all;
  }, []);

  const fetchAllData = useCallback(async () => {
    try {
      const [runsData, leadsRes, eventsRes, configData] = await Promise.all([
        apiClient.get<any>('/api/runs', undefined, runListSchema).catch((err) => {
          if (err?.isAuthError) setAuthRequired(true);
          return null;
        }),
        fetchAllLeads().catch((err) => {
          if (err?.message === 'Authentication required') setAuthRequired(true);
          return [];
        }),
        apiClient.get('/api/trace-events', undefined, traceEventsSchema).catch(() => []),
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
          setWorkspaceRunId((current) => (current === 'all' ? running.id : current));
        } else if (!runsList.some((r: RunRecord) => r.status === 'running')) {
          setIsLoading(false);
          if (runsList[0]?.id) setWorkspaceRunId((current) => (current === 'all' ? runsList[0].id : current));
        }
      }

      setLeads(leadsRes);
      setBoardLeads(leadsRes);

      const nextEvents = Array.isArray(eventsRes) ? eventsRes.slice(-150) : [];
      setEvents(nextEvents);
      setBoardEvents(nextEvents);

      if (configData) {
        setConfigStatus(configData);
      }
    } catch (err) {
      console.error('[App] Error fetching initial data:', err);
      setUiError('Could not load the latest workspace data. Please retry.');
    }
  }, [fetchAllLeads]);

  useEffect(() => {
    fetchAllData();
  }, [fetchAllData]);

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
        setBoardEvents(Array.isArray(data.events) ? data.events.slice(-500) : []);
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
  }, [workspaceRunId, leads, events]);

  // ----------------------------------------------------
  // SSE Streaming for Real-Time Trace Events
  // ----------------------------------------------------
  useEffect(() => {
    let eventSource: EventSource | null = null;
    let reconnectTimeout: any = null;

    const connectSSE = () => {
      eventSource = new EventSource('/api/orchestrator/stream');

      eventSource.onopen = () => {
        setSseConnected(true);
      };

      eventSource.onmessage = (e) => {
        try {
          const parsed = JSON.parse(e.data);
          if (parsed.type === 'connected') return;

          const traceEvt = parsed as TraceEvent;
          setEvents((prev) => {
            const withoutDuplicate = prev.filter((event) => event.id !== traceEvt.id);
            return [...withoutDuplicate, traceEvt].slice(-150);
          });

          // Refresh leads & runs on state changes
          if (
            traceEvt.status === 'completed' ||
            traceEvt.status === 'failed' ||
            traceEvt.agent === 'human_gate'
          ) {
            fetchAllLeads()
              .then((updatedLeads) => setLeads(updatedLeads))
              .catch((err) => console.warn('Could not refresh leads:', err));

            apiClient.get<any>('/api/runs', undefined, runListSchema)
              .then((updatedRuns) => {
                const runsList = Array.isArray(updatedRuns) ? updatedRuns : updatedRuns.runs || [];
                setRuns(runsList);
                const current = runsList.find((r: RunRecord) => r.id === traceEvt.runId);
                if (current) {
                  setActiveRun(current);
                  if (current.status !== 'running') {
                    setIsLoading(false);
                  }
                }
              })
              .catch((err) => console.warn('Could not refresh runs:', err));
          }
        } catch (err) {
          console.error('[SSE] Parse error:', err);
        }
      };

      eventSource.onerror = () => {
        setSseConnected(false);
        setUiError('Live activity disconnected. Reconnecting…');
        eventSource?.close();
        // Reconnect after 3 seconds
        reconnectTimeout = setTimeout(connectSSE, 3000);
      };
    };

    connectSSE();

    return () => {
      if (eventSource) eventSource.close();
      if (reconnectTimeout) clearTimeout(reconnectTimeout);
    };
  }, [authRequired]);

  // ----------------------------------------------------
  // Actions with Safety Gate & Undo Buffering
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
  };

  const handleApproveLead = async (leadId: string, reviewId?: string) => {
    const updated = await apiClient.post<LeadRecord>(
      `/api/leads/${leadId}/approve`,
      { reviewId },
      { headers: { 'Idempotency-Key': `approve:${leadId}:${reviewId || 'none'}` } },
      leadSchema as unknown as z.ZodType<LeadRecord>
    );
    setLeads((prev) => prev.map((l) => (l.id === leadId ? updated : l)));
    setPendingToast({
      id: `toast_${Date.now()}`,
      message: `Approved "${updated.raw?.name || 'lead'}" for outreach`,
      count: 1,
      type: 'approve',
      timeoutId: 0,
      undo: () => setPendingToast(null),
    });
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
    setPendingToast({
      id: `toast_${Date.now()}`,
      message: `Passed on "${updated.raw?.name || 'lead'}"`,
      count: 1,
      type: 'reject',
      timeoutId: 0,
      undo: () => setPendingToast(null),
    });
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
    setPendingToast({
      id: `toast_${Date.now()}`,
      message: `Recorded simulated dispatch for "${updated.raw?.name || 'lead'}" (no external message transmitted)`,
      count: 1,
      type: 'send',
      timeoutId: 0,
      undo: () => setPendingToast(null),
    });
    return updated;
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
        blocked.push({ lead, reason: 'Synthetic demo lead cannot be approved' });
      } else if (lead.status === 'approved') {
        blocked.push({ lead, reason: 'Already in approved state' });
      } else if (lead.raw?.commercialEligibility === 'excluded') {
        blocked.push({ lead, reason: 'Excluded by commercial eligibility policy' });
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
        blocked.push({ lead, reason: 'Already in rejected state' });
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
      const suppressed = Boolean(lead.raw?.suppressionState?.isSuppressed || lead.contactStrategy?.suppressionState?.isSuppressed);

      if (lead.isSynthetic || lead.raw?.isSynthetic) {
        blocked.push({ lead, reason: 'Synthetic demo lead cannot be dispatched' });
      } else if (suppressed) {
        blocked.push({ lead, reason: 'Contact route is suppressed / opt-out active' });
      } else if (lead.status !== 'approved') {
        blocked.push({ lead, reason: `Status is '${lead.status.replace('_', ' ')}' (must be approved first)` });
      } else if (!lead.draft?.message) {
        blocked.push({ lead, reason: 'No outreach draft generated' });
      } else if (
        !(
          (channel === 'email' && ['provider_verified', 'operator_verified'].includes(verification?.email)) ||
          (channel === 'whatsapp' && ['provider_verified', 'operator_verified'].includes(verification?.whatsapp))
        )
      ) {
        blocked.push({ lead, reason: `Destination route is not verified deliverable (${channel || 'unselected'})` });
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
              ? 'Generic bulk operator rejection'
              : bulkPreflight?.rejectionReason) || 'Bulk operator review action';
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
          results.push({ id, leadName, status: 'conflict', error: 'Concurrent update conflict (409)' });
        } else {
          results.push({ id, leadName, status: 'failed', error: err?.message || 'Operation failed' });
        }
      }
    }

    if (updatedLeadsMap.size > 0) {
      setLeads((current) => current.map((lead) => updatedLeadsMap.get(lead.id) || lead));
    }

    setBulkBusy(false);
    setBulkPreflight(null);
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

  const disagreedLeadsCount = leads.filter((l) => l.arbiter && !l.arbiter.agrees).length;

  if (authRequired) {
    return <div className="min-h-screen bg-[#FAF8F4] flex items-center justify-center p-6"><form onSubmit={authenticate} className="w-full max-w-md rounded-3xl bg-white border border-[#E6E0D4] p-7 shadow-xl space-y-4"><h1 className="text-2xl font-serif font-semibold">Sign in to Prospera</h1><p className="text-sm text-[#58524A]">Credentials are exchanged for secure server cookies and are not stored in this browser.</p>{authError && <p className="rounded-xl bg-[#FFF4F1] p-3 text-sm text-[#A85F4F]">{authError}</p>}<input required type="password" value={appToken} onChange={(e) => setAppToken(e.target.value)} placeholder="Application access token" className="w-full rounded-xl border border-[#E6E0D4] px-3 py-2" /><input type="password" value={adminToken} onChange={(e) => setAdminToken(e.target.value)} placeholder="Admin token" className="w-full rounded-xl border border-[#E6E0D4] px-3 py-2" /><button disabled={authBusy} className="w-full rounded-xl bg-[#5B7F63] px-4 py-2 text-white disabled:opacity-50">{authBusy ? 'Signing in…' : 'Sign in'}</button></form></div>;
  }

  return (
    <div className="min-h-screen bg-[#FAF8F4] text-[#2C2924] flex flex-col font-sans relative" id="prospera-app-root">
      {/* Top Header */}
      <Header
        runs={runs}
        leads={leads}
        activeRun={activeRun}
        sseConnected={sseConnected}
        theme={theme}
        onToggleTheme={toggleTheme}
        onOpenSettings={() => setIsSettingsOpen(true)}
        onOpenDashboard={() => setIsDashboardOpen(true)}
        onOpenActivityDrawer={() => setIsActivityDrawerOpen(true)}
        onOpenOperatorConsole={() => setSidebarTab('operator_console')}
        onOpenReviewQueue={() => {
          setSidebarTab('find');
          window.requestAnimationFrame(() => document.getElementById('leads-board-panel')?.scrollIntoView({ behavior: 'smooth', block: 'start' }));
        }}
        onOpenScoreChanges={() => {
          setSidebarTab('second_opinion');
          window.requestAnimationFrame(() => window.scrollTo({ top: 0, behavior: 'smooth' }));
        }}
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
            No places API key configured, so we're showing sample leads. Approving and sending are turned off.
          </span>
        </div>
      )}

      {uiError && (
        <div role="alert" className="mx-4 mt-3 rounded-xl border border-[#E7B8B0] bg-[#FFF4F1] px-4 py-3 text-[13px] text-[#9A493D] flex items-center justify-between gap-3">
          <span>{uiError}</span>
          <button type="button" onClick={() => setUiError(null)} className="shrink-0 rounded-lg px-2 py-1 font-semibold hover:bg-[#F9DDD8]" aria-label="Dismiss error">Dismiss</button>
        </div>
      )}

      {/* Floating Right Trigger Button for Agent Activity Drawer */}
      <button
        onClick={() => setIsActivityDrawerOpen((prev) => !prev)}
        className="fixed right-0 top-1/2 -translate-y-1/2 z-40 bg-[#5C7690] hover:bg-[#48637F] text-white px-3 py-3 rounded-l-2xl shadow-xl flex items-center gap-2 transition-all cursor-pointer group"
        title={isActivityDrawerOpen ? "Close Live Agent Activity Drawer" : "Open Live Agent Activity Drawer"}
      >
        <Activity className="h-4.5 w-4.5" />
        {(activeRun?.status === 'running' || isLoading) && (
          <span className="h-2 w-2 rounded-full bg-[#f0883e] animate-ping" />
        )}
        <span className="text-[12px] font-medium hidden group-hover:inline-block pr-1 transition-all">
          {isActivityDrawerOpen ? 'Close Activity' : 'Agent Activity'}
        </span>
      </button>

      {/* Main Responsive Split Layout: 20% Sidebar Column + 80% Main Content Area */}
      <main className="flex-1 flex flex-col lg:flex-row w-full max-w-[1760px] mx-auto min-h-[calc(100vh-68px)]">
        {/* Left Column Sidebar (~20-22% width on desktop) */}
        <aside className="w-full lg:w-[26%] xl:w-[22%] shrink-0 border-b lg:border-b-0 lg:border-r border-[#E6E0D4] dark:border-[#30363d] bg-[#FAF8F4] dark:bg-[#0d1117] p-4 sm:p-5 flex flex-col gap-4 overflow-x-hidden min-w-0">
          {/* Navigation Tabs Header */}
          <div className="bg-[#F4EFDF] dark:bg-[#21262d] p-1 rounded-2xl flex items-center border border-[#E6E0D4] dark:border-[#30363d] gap-1">
            <button
              type="button"
              onClick={() => setSidebarTab('find')}
              className={`flex-1 py-2 px-2 rounded-xl text-[11.5px] font-medium flex items-center justify-center gap-1 transition-all cursor-pointer ${
                sidebarTab === 'find'
                  ? 'bg-white dark:bg-[#30363d] text-[#2C2924] dark:text-[#f0f6fc] shadow-xs font-semibold'
                  : 'text-[#8C8478] dark:text-[#8b949e] hover:text-[#58524A] dark:hover:text-[#c9d1d9]'
              }`}
              title="Find Businesses & Search Form"
            >
              <Search className="h-3.5 w-3.5 shrink-0" strokeWidth={1.75} />
              <span className="truncate">Find</span>
            </button>

            <button
              type="button"
              onClick={() => setSidebarTab('second_opinion')}
              className={`flex-1 py-2 px-2 rounded-xl text-[11.5px] font-medium flex items-center justify-center gap-1 transition-all cursor-pointer ${
                sidebarTab === 'second_opinion'
                  ? 'bg-white dark:bg-[#30363d] text-[#2C2924] dark:text-[#f0f6fc] shadow-xs font-semibold'
                  : 'text-[#8C8478] dark:text-[#8b949e] hover:text-[#58524A] dark:hover:text-[#c9d1d9]'
              }`}
              title="Leads with score changes"
            >
              <Scale className="h-3.5 w-3.5 shrink-0" strokeWidth={1.75} />
              <span className="truncate">Scores</span>
              {disagreedLeadsCount > 0 && (
                <span className="px-1.5 py-0.2 rounded-full text-[10px] bg-[#EFE9F0] dark:bg-[rgba(187,128,247,0.18)] text-[#7A6683] dark:text-[#d2a8ff] font-semibold shrink-0">
                  {disagreedLeadsCount}
                </span>
              )}
            </button>

            <button
              type="button"
              onClick={() => setSidebarTab('operator_console')}
              className={`flex-1 py-2 px-2 rounded-xl text-[11.5px] font-medium flex items-center justify-center gap-1 transition-all cursor-pointer ${
                sidebarTab === 'operator_console'
                  ? 'bg-white dark:bg-[#30363d] text-[#2C2924] dark:text-[#f0f6fc] shadow-xs font-semibold'
                  : 'text-[#8C8478] dark:text-[#8b949e] hover:text-[#58524A] dark:hover:text-[#c9d1d9]'
              }`}
              title="Operator Console & Assistant Approvals"
            >
              <Activity className="h-3.5 w-3.5 shrink-0 text-indigo-500" strokeWidth={1.75} />
              <span className="truncate">Console</span>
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
                    Score changes
                  </h4>
                </div>
                <p className="text-[12.5px] text-[#8C8478] dark:text-[#8b949e] leading-relaxed">
                  Leads where the score changed after an evidence review.
                </p>
                <div className="pt-2 border-t border-[#F0EBE0] dark:border-[#30363d] flex items-center justify-between text-[12px]">
                  <span className="text-[#8C8478] dark:text-[#8b949e]">Flagged reviews:</span>
                  <span className="font-semibold text-[#7A6683] dark:text-[#d2a8ff] px-2 py-0.5 rounded-full bg-[#EFE9F0] dark:bg-[rgba(187,128,247,0.18)]">
                    {disagreedLeadsCount} leads
                  </span>
                </div>
                <div className="pt-2 border-t border-[#F0EBE0] dark:border-[#30363d] grid grid-cols-2 gap-2 text-[12px]">
                  <div><span className="text-[#8C8478] dark:text-[#8b949e] block">Searches run</span><strong className="text-[#2C2924] dark:text-[#f0f6fc]">{runs.length}</strong></div>
                  <div><span className="text-[#8C8478] dark:text-[#8b949e] block">Candidates found</span><strong className="text-[#2C2924] dark:text-[#f0f6fc]">{runs.reduce((total, run) => total + (run.rawCandidatesDiscovered || run.totalLeadsFound || 0), 0) || leads.length}</strong></div>
                </div>
              </div>
            ) : (
              <div className="bg-white dark:bg-[#161b22] border border-indigo-200 dark:border-indigo-900/60 rounded-2xl p-4.5 space-y-3 shadow-xs">
                <div className="flex items-center gap-2.5 text-indigo-600 dark:text-indigo-400">
                  <Activity className="h-4.5 w-4.5" strokeWidth={1.75} />
                  <h4 className="text-[14px] font-bold text-slate-900 dark:text-white">
                    Operator Console
                  </h4>
                </div>
                <p className="text-[12px] text-slate-500 dark:text-slate-400 leading-relaxed">
                  Oversee live AI client assistants, review draft message approvals, manage client knowledge bases, and calibrate conversion weights.
                </p>
              </div>
            )}
          </div>
        </aside>

        {/* Right Main Screen (Occupies full remaining screen space) */}
        <section className="flex-1 min-w-0 p-4 sm:p-6 lg:p-7 space-y-6">
          {sidebarTab === 'operator_console' ? (
            /* 1. Operator Console Workspace */
            <OperatorWorkspace />
          ) : sidebarTab === 'find' ? (
            /* 2. Sales Intelligence Cockpit Board */
            <LeadBoard
              leads={boardLeads}
              runs={runs}
              onSelectLead={handleSelectLead}
              onApproveLead={handleApproveLead}
              onRejectLead={handleRejectLead}
              onSendLead={handleSendLead}
              onBulkApprove={handleBulkApprove}
              onBulkReject={handleBulkReject}
              onBulkSend={handleBulkSend}
              onUpdateOutcome={handleUpdateOutcome}
              onFilteredLeadsChange={setActiveFilteredLeads}
              selectedRunId={workspaceRunId}
              onSelectedRunIdChange={setWorkspaceRunId}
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
          {/* Backdrop is intentionally non-dismissable while activity is live.
              Accidental clicks during SSE updates used to close the drawer with
              a jarring jump and hide the run the operator was watching. */}
          <div
            className="fixed inset-0 bg-black/10 transition-opacity animate-fade-in"
            aria-hidden="true"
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
                      {(activeRun?.status === 'running' || isLoading) && (
                        <span className="flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-[#FFF4F1] dark:bg-[rgba(248,81,73,0.18)] text-[#9A493D] dark:text-[#ff7b72] text-[11px] font-medium border border-[#E7B8B0] dark:border-[rgba(248,81,73,0.35)]">
                          <span className="h-1.5 w-1.5 rounded-full bg-[#C45D50] animate-pulse" />
                          <span>Running</span>
                        </span>
                      )}
                    </div>
                    <p className="text-[12px] text-[#8C8478] dark:text-[#8b949e]">
                      {workspaceRunId === 'all' ? 'Showing activity from all runs.' : 'Showing activity for the selected run only.'}
                    </p>
                  </div>
                </div>

                <div className="flex items-center gap-2">
                  {(activeRun?.status === 'running' || isLoading) && (
                    <button
                      onClick={handleCancelRun}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-[12px] font-medium bg-[#FFF4F1] dark:bg-[rgba(248,81,73,0.18)] border border-[#E7B8B0] dark:border-[rgba(248,81,73,0.35)] text-[#9A493D] dark:text-[#ff7b72] hover:bg-[#F9DDD8] transition-colors cursor-pointer shadow-xs"
                      title="Stop the current search"
                    >
                      <Square className="h-3 w-3 fill-current" />
                      <span>Stop run</span>
                    </button>
                  )}

                  <button
                    onClick={() => setIsActivityDrawerOpen(false)}
                    className="p-2 rounded-full text-[#8C8478] hover:text-[#2C2924] hover:bg-[#EFECE6] dark:hover:bg-[#30363d] dark:text-[#8b949e] dark:hover:text-[#f0f6fc] transition-colors cursor-pointer"
                    title="Close Activity Drawer"
                  >
                    <X className="h-5 w-5" />
                  </button>
                </div>
              </div>

              {/* Drawer Scrollable Content */}
              <div className="flex-1 overflow-y-auto p-6 bg-[#FAF8F4] dark:bg-[#0d1117] custom-scrollbar">
                <LiveTraceFeed
                  events={boardEvents}
                  activeRunId={activityRunId}
                  onSelectLead={handleSelectLead}
                  drawerMode={true}
                />
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Interactive Undo Toast Banner (Gap 5 Fix) */}
      {pendingToast && (
        <div className="fixed bottom-6 right-6 z-50 bg-[#2C2924] text-white px-4 py-3 rounded-2xl shadow-xl flex items-center gap-3.5 border border-[#4A453E] animate-slide-up">
          <div className="flex items-center gap-2 text-[13px]">
            <span className="h-2 w-2 rounded-full bg-[#5B7F63] animate-ping" />
            <span>{pendingToast.message}</span>
          </div>
          <button
            onClick={pendingToast.undo}
            className="px-2.5 py-1 rounded-lg text-[12px] font-semibold bg-[#4A453E] hover:bg-[#5C554D] text-[#E8D9C0] hover:text-white transition-colors"
          >
            Undo (4s)
          </button>
        </div>
      )}

      {/* Lead Detail & Agent Audit Trail Modal with Queue Navigation */}
      <LeadDetailModal
        lead={selectedLead}
        isOpen={isDetailOpen}
        onClose={() => setIsDetailOpen(false)}
        onApprove={handleApproveLead}
        onRejectLead={handleRejectLead}
        onOverrideScore={handleOverrideScore}
        onSaveDraft={handleSaveDraft}
        onSend={handleSendLead}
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

      {/* Settings Modal */}
      <SettingsModal
        isOpen={isSettingsOpen}
        onClose={() => setIsSettingsOpen(false)}
        configStatus={configStatus}
        onRunTemporalMonitor={handleRunTemporalMonitor}
        onRefresh={fetchAllData}
        theme={theme}
        onToggleTheme={toggleTheme}
        runs={runs}
      />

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
