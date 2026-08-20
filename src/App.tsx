import React, { useState, useEffect, useCallback, useMemo } from 'react';
import { Header } from './components/Header';
import { SearchForm } from './components/SearchForm';
import { LiveTraceFeed } from './components/LiveTraceFeed';
import { DisagreementShowcase } from './components/DisagreementShowcase';
import { LeadBoard } from './components/LeadBoard';
import { LeadDetailModal } from './components/LeadDetailModal';
import { SalesDashboardModal } from './components/SalesDashboardModal';
import { SettingsModal } from './components/SettingsModal';
import { LeadRecord, LeadStatus, RunRecord, TraceEvent } from './types';
import { ShieldAlert, Search, Scale, Activity, X, Square } from 'lucide-react';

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

  // Left sidebar tab selection: 'find' | 'second_opinion'
  const [sidebarTab, setSidebarTab] = useState<'find' | 'second_opinion'>('find');
  const [searchFormKey, setSearchFormKey] = useState(0);

  // Agent Activity right slide-over drawer state
  const [isActivityDrawerOpen, setIsActivityDrawerOpen] = useState(false);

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

  // ----------------------------------------------------
  // Initial Data Fetching
  // ----------------------------------------------------
  const fetchAllData = useCallback(async () => {
    try {
      const [runsRes, leadsRes, eventsRes, configRes] = await Promise.all([
        fetch('/api/runs'),
        fetch('/api/leads'),
        fetch('/api/trace-events'),
        fetch('/api/config-status'),
      ]);

      if (![runsRes, leadsRes, eventsRes, configRes].every((response) => response.ok)) {
        setUiError('Some workspace data is temporarily unavailable. Existing results remain visible while it reconnects.');
      }

      if (runsRes.ok) {
        const data = await runsRes.json();
        setRuns(data);
        const running = data.find((r: RunRecord) => r.status === 'running');
        if (running) {
          setActiveRun(running);
          setActiveRunId(running.id);
          setIsLoading(true);
          setWorkspaceRunId((current) => current === 'all' ? running.id : current);
        } else if (!data.some((r: RunRecord) => r.status === 'running')) {
          setIsLoading(false);
          // On a fresh load, scope the cockpit to the latest completed run.
          // Operators can still switch back to All runs in the board selector.
          if (data[0]?.id) setWorkspaceRunId((current) => current === 'all' ? data[0].id : current);
        }
      }

      if (leadsRes.ok) {
        const data = await leadsRes.json();
        setLeads(data);
        setBoardLeads(data);
      }

      if (eventsRes.ok) {
        const data = await eventsRes.json();
        const nextEvents = Array.isArray(data) ? data.slice(-150) : [];
        setEvents(nextEvents);
        setBoardEvents(nextEvents);
      }

      if (configRes.ok) {
        const data = await configRes.json();
        setConfigStatus(data);
      }
    } catch (err) {
      console.error('[App] Error fetching initial data:', err);
      setUiError('Could not load the latest workspace data. Please retry.');
    }
  }, []);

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
    fetch(`/api/runs/${encodeURIComponent(workspaceRunId)}`)
      .then((response) => {
        if (!response.ok) throw new Error('Run details unavailable');
        return response.json();
      })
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
    return () => { cancelled = true; };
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
            fetch('/api/leads')
              .then((r) => r.json())
              .then((updatedLeads) => setLeads(updatedLeads))
              .catch((err) => console.warn('Could not refresh leads:', err));

            fetch('/api/runs')
              .then((r) => r.json())
              .then((updatedRuns) => {
                setRuns(updatedRuns);
                const current = updatedRuns.find((r: RunRecord) => r.id === traceEvt.runId);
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
  }, []);

  // ----------------------------------------------------
  // Actions with Safety Gate & Undo Buffering
  // ----------------------------------------------------
  const handleStartRun = async (category: string, city: string, limit: number, minQualifyingScore?: number) => {
    setUiError(null);
    setIsLoading(true);
    setIsActivityDrawerOpen(true);
    try {
      const controller = new AbortController();
      const timeout = window.setTimeout(() => controller.abort(), 15000);
      const response = await fetch('/api/runs', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          category,
          city,
          limit,
          minQualifyingScore,
        }),
        signal: controller.signal,
      });
      window.clearTimeout(timeout);

      if (!response.ok) {
        let detail = '';
        try {
          const body = await response.json();
          detail = typeof body?.error === 'string' ? body.error : '';
        } catch {
          // Preserve the HTTP status when the server did not return JSON.
        }
        throw new Error(detail || `Failed to launch run (${response.status})`);
      }

      const newRun: RunRecord = await response.json();
      setActiveRun(newRun);
      setActiveRunId(newRun.id);
      setWorkspaceRunId(newRun.id);
      setRuns((prev) => [newRun, ...prev]);
    } catch (err: any) {
      console.error('[App] Start run failed:', err);
      setUiError(err?.name === 'AbortError' ? 'The server did not respond within 15 seconds. Check the server terminal and try again.' : err?.message || 'Could not start the search.');
      setIsLoading(false);
    }
  };

  const handleCancelRun = async () => {
    if (!activeRunId) return;
    try {
      const response = await fetch(`/api/runs/${activeRunId}/cancel`, { method: 'POST' });
      if (!response.ok) throw new Error('Unable to cancel the run');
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
    const response = await fetch('/api/monitor/temporal', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ limit: 100 }),
    });
    let body: any = null;
    try { body = await response.json(); } catch { /* preserve status below */ }
    if (!response.ok) throw new Error(body?.error || 'Temporal monitoring could not be started.');
    setUiError(null);
    return body;
  };

  const handleSelectLead = (leadId: string) => {
    setSelectedLeadId(leadId);
    setIsDetailOpen(true);
  };

  const handleApproveLead = async (leadId: string, reviewId?: string) => {
    const targetLead = leads.find((l) => l.id === leadId);
    const leadName = targetLead?.raw.name || 'Lead';

    // Optimistic UI update
    const previousLeads = [...leads];
    setLeads((prev) => prev.map((l) => (l.id === leadId ? { ...l, status: 'approved' } : l)));

    // Cancel existing pending toast if any
    if (pendingToast) pendingToast.undo();

    const timeoutId = setTimeout(async () => {
      try {
        const res = await fetch(`/api/leads/${leadId}/approve`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ reviewId }) });
        if (res.ok) {
          const updated = await res.json();
          setLeads((prev) => prev.map((l) => (l.id === leadId ? updated : l)));
        } else {
          setLeads(previousLeads);
        }
      } catch (err) {
        console.error('Approve failed:', err);
        setUiError('Could not approve this lead.');
        setLeads(previousLeads);
      }
      setPendingToast(null);
    }, 4500);

    setPendingToast({
      id: `toast_${Date.now()}`,
      message: `Approved "${leadName}" for outreach`,
      count: 1,
      type: 'approve',
      timeoutId,
      undo: () => {
        clearTimeout(timeoutId);
        setLeads(previousLeads);
        setPendingToast(null);
      },
    });
  };

  const handleRejectLead = async (leadId: string, reviewId?: string, reason?: string) => {
    const targetLead = leads.find((l) => l.id === leadId);
    const leadName = targetLead?.raw.name || 'Lead';

    const previousLeads = [...leads];
    setLeads((prev) => prev.map((l) => (l.id === leadId ? { ...l, status: 'rejected' } : l)));

    if (pendingToast) pendingToast.undo();

    const timeoutId = setTimeout(async () => {
      try {
        const res = await fetch(`/api/leads/${leadId}/reject`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ reviewId, reason }) });
        if (res.ok) {
          const updated = await res.json();
          setLeads((prev) => prev.map((l) => (l.id === leadId ? updated : l)));
        } else {
          setLeads(previousLeads);
        }
      } catch (err) {
        console.error('Reject failed:', err);
        setUiError('Could not reject this lead.');
        setLeads(previousLeads);
      }
      setPendingToast(null);
    }, 4500);

    setPendingToast({
      id: `toast_${Date.now()}`,
      message: `Passed on "${leadName}"`,
      count: 1,
      type: 'reject',
      timeoutId,
      undo: () => {
        clearTimeout(timeoutId);
        setLeads(previousLeads);
        setPendingToast(null);
      },
    });
  };

  const handleOverrideScore = async (leadId: string, score: number, reviewId?: string, reason?: string) => {
    try {
      const res = await fetch(`/api/leads/${leadId}/override-score`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ score, reviewId, reason }),
      });
      if (!res.ok) throw new Error('Score override failed');
      const updated = await res.json();
      setLeads((prev) => prev.map((l) => (l.id === leadId ? updated : l)));
    } catch (err) {
      console.error('Score override failed:', err);
      setUiError('Could not save the score override.');
    }
  };

  const handleSendLead = async (leadId: string) => {
    const targetLead = leads.find((l) => l.id === leadId);
    const leadName = targetLead?.raw.name || 'Lead';

    const previousLeads = [...leads];
    setLeads((prev) => prev.map((l) => (l.id === leadId ? { ...l, status: 'sent' } : l)));

    if (pendingToast) pendingToast.undo();

    const timeoutId = setTimeout(async () => {
      try {
        const res = await fetch(`/api/leads/${leadId}/send`, { method: 'POST' });
        if (res.ok) {
          const updated = await res.json();
          setLeads((prev) => prev.map((l) => (l.id === leadId ? updated : l)));
        } else {
          setLeads(previousLeads);
        }
      } catch (err) {
        console.error('Send failed:', err);
        setUiError('Could not queue this lead for outreach.');
        setLeads(previousLeads);
      }
      setPendingToast(null);
    }, 4500);

    setPendingToast({
      id: `toast_${Date.now()}`,
      message: `Dispatched outreach to "${leadName}"`,
      count: 1,
      type: 'send',
      timeoutId,
      undo: () => {
        clearTimeout(timeoutId);
        setLeads(previousLeads);
        setPendingToast(null);
      },
    });
  };

  // Bulk Actions Handlers
  const handleBulkApprove = async (leadIds: string[]) => {
    if (leadIds.length === 0) return;
    const previousLeads = [...leads];
    setLeads((prev) =>
      prev.map((l) => (leadIds.includes(l.id) ? { ...l, status: 'approved' } : l))
    );

    if (pendingToast) pendingToast.undo();

    const timeoutId = setTimeout(async () => {
      try {
        const responses = await Promise.all(
          leadIds.map((id) => fetch(`/api/leads/${id}/approve`, { method: 'POST' }))
        );
        if (responses.every((response) => response.ok)) fetchAllData();
        else setLeads(previousLeads);
      } catch (err) {
        console.error('Bulk approve failed:', err);
        setUiError('Could not approve the selected leads.');
        setLeads(previousLeads);
      }
      setPendingToast(null);
    }, 4500);

    setPendingToast({
      id: `toast_${Date.now()}`,
      message: `Approved ${leadIds.length} ${leadIds.length === 1 ? 'lead' : 'leads'} for outreach`,
      count: leadIds.length,
      type: 'approve',
      timeoutId,
      undo: () => {
        clearTimeout(timeoutId);
        setLeads(previousLeads);
        setPendingToast(null);
      },
    });
  };

  const handleBulkReject = async (leadIds: string[]) => {
    if (leadIds.length === 0) return;
    const previousLeads = [...leads];
    setLeads((prev) =>
      prev.map((l) => (leadIds.includes(l.id) ? { ...l, status: 'rejected' } : l))
    );

    if (pendingToast) pendingToast.undo();

    const timeoutId = setTimeout(async () => {
      try {
        const responses = await Promise.all(
          leadIds.map((id) => fetch(`/api/leads/${id}/reject`, { method: 'POST' }))
        );
        if (responses.every((response) => response.ok)) fetchAllData();
        else setLeads(previousLeads);
      } catch (err) {
        console.error('Bulk reject failed:', err);
        setUiError('Could not reject the selected leads.');
        setLeads(previousLeads);
      }
      setPendingToast(null);
    }, 4500);

    setPendingToast({
      id: `toast_${Date.now()}`,
      message: `Passed on ${leadIds.length} ${leadIds.length === 1 ? 'lead' : 'leads'}`,
      count: leadIds.length,
      type: 'reject',
      timeoutId,
      undo: () => {
        clearTimeout(timeoutId);
        setLeads(previousLeads);
        setPendingToast(null);
      },
    });
  };

  const handleBulkSend = async (leadIds: string[]) => {
    if (leadIds.length === 0) return;
    const previousLeads = [...leads];
    setLeads((prev) =>
      prev.map((l) => (leadIds.includes(l.id) ? { ...l, status: 'sent' } : l))
    );

    if (pendingToast) pendingToast.undo();

    const timeoutId = setTimeout(async () => {
      try {
        const results = await Promise.all(leadIds.map(async (id) => {
          try {
            const response = await fetch(`/api/leads/${id}/send`, { method: 'POST' });
            return { id, ok: response.ok, updated: response.ok ? await response.json() : null };
          } catch (error) {
            return { id, ok: false, updated: null };
          }
        }));
        const succeeded = new Map(results.filter((result) => result.ok && result.updated).map((result) => [result.id, result.updated]));
        setLeads((current) => current.map((lead) => succeeded.get(lead.id) || lead));
        const failed = results.filter((result) => !result.ok);
        if (failed.length > 0) {
          setUiError(`${failed.length} of ${leadIds.length} selected emails were not dispatched. Successful results were retained.`);
          fetchAllData();
        }
      } catch (err) {
        console.error('Bulk send failed:', err);
        setUiError('Could not queue the selected leads.');
        setLeads(previousLeads);
      }
      setPendingToast(null);
    }, 4500);

    setPendingToast({
      id: `toast_${Date.now()}`,
      message: `Dispatched outreach to ${leadIds.length} ${leadIds.length === 1 ? 'lead' : 'leads'}`,
      count: leadIds.length,
      type: 'send',
      timeoutId,
      undo: () => {
        clearTimeout(timeoutId);
        setLeads(previousLeads);
        setPendingToast(null);
      },
    });
  };

  const handleSaveDraft = async (
    leadId: string,
    message: string,
    subject: string | null,
    channel: 'whatsapp' | 'email',
    sequence?: any
  ) => {
    try {
      const res = await fetch(`/api/leads/${leadId}/edit-draft`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ message, subject, channel, sequence }),
      });
      if (res.ok) {
        const updated = await res.json();
        setLeads((prev) => prev.map((l) => (l.id === leadId ? updated : l)));
      } else {
        throw new Error('Draft save was rejected by the server.');
      }
    } catch (err) {
      console.error('Save draft failed:', err);
      setUiError('Could not save the draft.');
      throw err;
    }
  };

  const handleUpdateOutcome = async (
    leadId: string,
    status: LeadStatus,
    lostReason?: string,
    notes?: string
  ) => {
    try {
      const res = await fetch(`/api/leads/${leadId}/outcome`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ status, lostReason, notes }),
      });
      if (res.ok) {
        const updated = await res.json();
        setLeads((prev) => prev.map((l) => (l.id === leadId ? updated : l)));
      } else {
        throw new Error('Outcome update was rejected by the server.');
      }
    } catch (err) {
      console.error('Update outcome failed:', err);
      setUiError('Could not update the sales outcome.');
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
              className={`flex-1 py-2 px-2.5 rounded-xl text-[12px] font-medium flex items-center justify-center gap-1.5 transition-all cursor-pointer ${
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
              className={`flex-1 py-2 px-2.5 rounded-xl text-[12px] font-medium flex items-center justify-center gap-1.5 transition-all cursor-pointer ${
                sidebarTab === 'second_opinion'
                  ? 'bg-white dark:bg-[#30363d] text-[#2C2924] dark:text-[#f0f6fc] shadow-xs font-semibold'
                  : 'text-[#8C8478] dark:text-[#8b949e] hover:text-[#58524A] dark:hover:text-[#c9d1d9]'
              }`}
              title="Leads with score changes"
            >
              <Scale className="h-3.5 w-3.5 shrink-0" strokeWidth={1.75} />
              <span className="truncate">Score changes</span>
              {disagreedLeadsCount > 0 && (
                <span className="px-1.5 py-0.2 rounded-full text-[10px] bg-[#EFE9F0] dark:bg-[rgba(187,128,247,0.18)] text-[#7A6683] dark:text-[#d2a8ff] font-semibold shrink-0">
                  {disagreedLeadsCount}
                </span>
              )}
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
            ) : (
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
            )}
          </div>
        </aside>

        {/* Right Main Screen (Occupies full remaining screen space) */}
        <section className="flex-1 min-w-0 p-4 sm:p-6 lg:p-7 space-y-6">
          {sidebarTab === 'find' ? (
            /* 1. Sales Intelligence Cockpit Board */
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
            /* 2. Leads with score changes */
            <DisagreementShowcase leads={leads} onSelectLead={handleSelectLead} />
          )}
        </section>
      </main>

      {/* Agent Activity Right Slide-Over Drawer (Crisp backdrop, no blur) */}
      {isActivityDrawerOpen && (
        <div className="fixed inset-0 z-50 overflow-hidden">
          {/* Backdrop Overlay without Blur — clicking anywhere outside closes drawer */}
          <div
            className="fixed inset-0 bg-black/10 transition-opacity animate-fade-in cursor-pointer"
            onClick={() => setIsActivityDrawerOpen(false)}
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
    </div>
  );
}
