import React, { useState, useEffect, useCallback } from 'react';
import { Header } from './components/Header';
import { SearchForm } from './components/SearchForm';
import { LiveTraceFeed } from './components/LiveTraceFeed';
import { DisagreementShowcase } from './components/DisagreementShowcase';
import { LeadBoard } from './components/LeadBoard';
import { LeadDetailModal } from './components/LeadDetailModal';
import { SalesDashboardModal } from './components/SalesDashboardModal';
import { SettingsModal } from './components/SettingsModal';
import { LeadRecord, LeadStatus, RunRecord, TraceEvent } from './types';
import { ShieldAlert, Search, Scale, Activity, X } from 'lucide-react';

export default function App() {
  const [runs, setRuns] = useState<RunRecord[]>([]);
  const [leads, setLeads] = useState<LeadRecord[]>([]);
  const [events, setEvents] = useState<TraceEvent[]>([]);
  const [activeRunId, setActiveRunId] = useState<string | null>(null);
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

      if (runsRes.ok) {
        const data = await runsRes.json();
        setRuns(data);
        const running = data.find((r: RunRecord) => r.status === 'running');
        if (running) {
          setActiveRun(running);
          setActiveRunId(running.id);
          setIsLoading(true);
        }
      }

      if (leadsRes.ok) {
        const data = await leadsRes.json();
        setLeads(data);
      }

      if (eventsRes.ok) {
        const data = await eventsRes.json();
        setEvents(data);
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
          setEvents((prev) => [...prev, traceEvt]);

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
  const handleStartRun = async (category: string, city: string, limit: number) => {
    setUiError(null);
    setIsLoading(true);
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
      setRuns((prev) => [newRun, ...prev]);
    } catch (err: any) {
      console.error('[App] Start run failed:', err);
      setUiError(err?.name === 'AbortError' ? 'The server did not respond within 15 seconds. Check the server terminal and try again.' : err?.message || 'Could not start the search.');
      setIsLoading(false);
    }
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
      }
    } catch (err) {
      console.error('Save draft failed:', err);
      setUiError('Could not save the draft.');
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
      }
    } catch (err) {
      console.error('Update outcome failed:', err);
      setUiError('Could not update the sales outcome.');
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
        onNewSearch={() => {
          setSidebarTab('find');
          window.scrollTo({ top: 0, behavior: 'smooth' });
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
        onClick={() => setIsActivityDrawerOpen(true)}
        className="fixed right-0 top-1/2 -translate-y-1/2 z-40 bg-[#5C7690] hover:bg-[#48637F] text-white px-3 py-3 rounded-l-2xl shadow-xl flex items-center gap-2 transition-all cursor-pointer group"
        title="Open Live Agent Activity Drawer"
      >
        <Activity className="h-4.5 w-4.5" />
        <span className="text-[12px] font-medium hidden group-hover:inline-block pr-1 transition-all">
          Agent Activity
        </span>
      </button>

      {/* Main Responsive Split Layout: 20% Sidebar Column + 80% Main Content Area */}
      <main className="flex-1 flex flex-col lg:flex-row w-full max-w-[1760px] mx-auto min-h-[calc(100vh-68px)]">
        {/* Left Column Sidebar (~20-22% width on desktop) */}
        <aside className="w-full lg:w-[26%] xl:w-[22%] shrink-0 border-b lg:border-b-0 lg:border-r border-[#E6E0D4] bg-[#FAF8F4] p-4 sm:p-5 flex flex-col gap-4 overflow-x-hidden min-w-0">
          {/* Navigation Tabs Header */}
          <div className="bg-[#F4EFDF] p-1 rounded-2xl flex items-center border border-[#E6E0D4] gap-1">
            <button
              type="button"
              onClick={() => setSidebarTab('find')}
              className={`flex-1 py-2 px-2.5 rounded-xl text-[12px] font-medium flex items-center justify-center gap-1.5 transition-all cursor-pointer ${
                sidebarTab === 'find'
                  ? 'bg-white text-[#2C2924] shadow-xs font-semibold'
                  : 'text-[#8C8478] hover:text-[#58524A]'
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
                  ? 'bg-white text-[#2C2924] shadow-xs font-semibold'
                  : 'text-[#8C8478] hover:text-[#58524A]'
              }`}
              title="Second Opinions & Skeptical Audits"
            >
              <Scale className="h-3.5 w-3.5 shrink-0" strokeWidth={1.75} />
              <span className="truncate">2nd Opinions</span>
              {disagreedLeadsCount > 0 && (
                <span className="px-1.5 py-0.2 rounded-full text-[10px] bg-[#EFE9F0] text-[#7A6683] font-semibold shrink-0">
                  {disagreedLeadsCount}
                </span>
              )}
            </button>
          </div>

          {/* Left Column Content according to selected tab */}
          <div className="flex-1 space-y-4">
            {sidebarTab === 'find' ? (
              <SearchForm onStartRun={handleStartRun} isLoading={isLoading} compact={true} />
            ) : (
              <div className="bg-white border border-[#D9CADD] rounded-2xl p-4.5 space-y-3 shadow-xs">
                <div className="flex items-center gap-2.5 text-[#7A6683]">
                  <Scale className="h-4.5 w-4.5" strokeWidth={1.75} />
                  <h4 className="text-[14px] font-serif font-medium text-[#2C2924]">
                    Second Opinions &amp; Audits
                  </h4>
                </div>
                <p className="text-[12.5px] text-[#8C8478] leading-relaxed">
                  Viewing leads where our Arbiter agent conducted a second, skeptical audit and revised commercial opportunity scores based on risk signals.
                </p>
                <div className="pt-2 border-t border-[#F0EBE0] flex items-center justify-between text-[12px]">
                  <span className="text-[#8C8478]">Flagged reviews:</span>
                  <span className="font-semibold text-[#7A6683] px-2 py-0.5 rounded-full bg-[#EFE9F0]">
                    {disagreedLeadsCount} leads
                  </span>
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
              leads={leads}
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
            />
          ) : (
            /* 2. Full Screen Second Opinions Showcase */
            <DisagreementShowcase leads={leads} onSelectLead={handleSelectLead} />
          )}
        </section>
      </main>

      {/* Agent Activity Right Slide-Over Drawer with Blurred Backdrop */}
      {isActivityDrawerOpen && (
        <div className="fixed inset-0 z-50 overflow-hidden">
          {/* Backdrop Overlay with Blur — clicking anywhere closes drawer */}
          <div
            className="fixed inset-0 bg-black/40 backdrop-blur-md transition-opacity animate-fade-in cursor-pointer"
            onClick={() => setIsActivityDrawerOpen(false)}
          />

          {/* Slide-over Drawer Container */}
          <div className="fixed inset-y-0 right-0 max-w-full flex pl-10">
            <div role="dialog" aria-modal="true" aria-labelledby="activity-drawer-title" className="w-screen max-w-xl bg-white shadow-2xl flex flex-col border-l border-[#E6E0D4] animate-slide-left relative">
              {/* Drawer Header */}
              <div className="px-6 py-5 border-b border-[#F0EBE0] flex items-center justify-between bg-[#FAF8F4]">
                <div className="flex items-center gap-3">
                  <div className="h-9 w-9 rounded-full bg-[#E9EEF2] border border-[#CAD8E2] flex items-center justify-center text-[#5C7690]">
                    <Activity className="h-4.5 w-4.5" strokeWidth={1.75} />
                  </div>
                  <div>
                    <h3 id="activity-drawer-title" className="text-[16.5px] font-serif font-medium text-[#2C2924]">
                      Live Agent Activity Stream
                    </h3>
                    <p className="text-[12.5px] text-[#8C8478]">
                      Real-time audit log of active search, enrichment, scoring &amp; drafting agents.
                    </p>
                  </div>
                </div>

                <button
                  onClick={() => setIsActivityDrawerOpen(false)}
                  className="p-2 rounded-full text-[#8C8478] hover:text-[#2C2924] hover:bg-[#EFECE6] transition-colors cursor-pointer"
                  title="Close Activity Drawer"
                >
                  <X className="h-5 w-5" />
                </button>
              </div>

              {/* Drawer Scrollable Content */}
              <div className="flex-1 overflow-y-auto p-6 bg-[#FAF8F4] custom-scrollbar">
                <LiveTraceFeed
                  events={events}
                  activeRunId={activeRunId || undefined}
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
      />
    </div>
  );
}
