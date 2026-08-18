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
import { ShieldAlert, Search, Scale, Activity, ChevronDown, ChevronUp } from 'lucide-react';

export default function App() {
  const [runs, setRuns] = useState<RunRecord[]>([]);
  const [leads, setLeads] = useState<LeadRecord[]>([]);
  const [events, setEvents] = useState<TraceEvent[]>([]);
  const [activeRunId, setActiveRunId] = useState<string | null>(null);
  const [activeRun, setActiveRun] = useState<RunRecord | null>(null);
  const [isLoading, setIsLoading] = useState(false);
  const [sseConnected, setSseConnected] = useState(false);

  // Left sidebar tab selection: 'find' | 'second_opinion' | 'activity'
  const [sidebarTab, setSidebarTab] = useState<'find' | 'second_opinion' | 'activity'>('find');
  const [isActivityOpenInCockpit, setIsActivityOpenInCockpit] = useState(false);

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
    setIsLoading(true);
    try {
      const response = await fetch('/api/runs', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          category,
          city,
          limit,
        }),
      });

      if (!response.ok) {
        throw new Error('Failed to launch run');
      }

      const newRun: RunRecord = await response.json();
      setActiveRun(newRun);
      setActiveRunId(newRun.id);
      setRuns((prev) => [newRun, ...prev]);
    } catch (err: any) {
      console.error('[App] Start run failed:', err);
      setIsLoading(false);
    }
  };

  const handleSelectLead = (leadId: string) => {
    setSelectedLeadId(leadId);
    setIsDetailOpen(true);
  };

  const handleApproveLead = async (leadId: string) => {
    const targetLead = leads.find((l) => l.id === leadId);
    const leadName = targetLead?.raw.name || 'Lead';

    // Optimistic UI update
    const previousLeads = [...leads];
    setLeads((prev) => prev.map((l) => (l.id === leadId ? { ...l, status: 'approved' } : l)));

    // Cancel existing pending toast if any
    if (pendingToast) pendingToast.undo();

    const timeoutId = setTimeout(async () => {
      try {
        const res = await fetch(`/api/leads/${leadId}/approve`, { method: 'POST' });
        if (res.ok) {
          const updated = await res.json();
          setLeads((prev) => prev.map((l) => (l.id === leadId ? updated : l)));
        } else {
          setLeads(previousLeads);
        }
      } catch (err) {
        console.error('Approve failed:', err);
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

  const handleRejectLead = async (leadId: string) => {
    const targetLead = leads.find((l) => l.id === leadId);
    const leadName = targetLead?.raw.name || 'Lead';

    const previousLeads = [...leads];
    setLeads((prev) => prev.map((l) => (l.id === leadId ? { ...l, status: 'rejected' } : l)));

    if (pendingToast) pendingToast.undo();

    const timeoutId = setTimeout(async () => {
      try {
        const res = await fetch(`/api/leads/${leadId}/reject`, { method: 'POST' });
        if (res.ok) {
          const updated = await res.json();
          setLeads((prev) => prev.map((l) => (l.id === leadId ? updated : l)));
        } else {
          setLeads(previousLeads);
        }
      } catch (err) {
        console.error('Reject failed:', err);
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
        const responses = await Promise.all(
          leadIds.map((id) => fetch(`/api/leads/${id}/send`, { method: 'POST' }))
        );
        if (responses.every((response) => response.ok)) fetchAllData();
        else setLeads(previousLeads);
      } catch (err) {
        console.error('Bulk send failed:', err);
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
    <div className="min-h-screen bg-[#FAF8F4] text-[#2C2924] flex flex-col font-sans" id="prospera-app-root">
      {/* Top Header */}
      <Header
        runs={runs}
        leads={leads}
        activeRun={activeRun}
        sseConnected={sseConnected}
        onOpenSettings={() => setIsSettingsOpen(true)}
        onOpenDashboard={() => setIsDashboardOpen(true)}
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

      {/* Main Responsive Split Layout: 20% Sidebar Column + 80% Main Sales Intelligence Cockpit */}
      <main className="flex-1 flex flex-col lg:flex-row w-full max-w-[1760px] mx-auto">
        {/* Left Column Sidebar (~20-22% width on desktop) */}
        <aside className="w-full lg:w-[26%] xl:w-[22%] shrink-0 border-b lg:border-b-0 lg:border-r border-[#E6E0D4] bg-[#FAF8F4] p-4 sm:p-5 flex flex-col gap-4">
          {/* Navigation Tabs Header */}
          <div className="bg-[#F4EFDF] p-1 rounded-2xl flex items-center border border-[#E6E0D4] gap-1">
            <button
              type="button"
              onClick={() => setSidebarTab('find')}
              className={`flex-1 py-2 px-2 rounded-xl text-[12px] font-medium flex items-center justify-center gap-1.5 transition-all ${
                sidebarTab === 'find'
                  ? 'bg-white text-[#2C2924] shadow-sm font-semibold'
                  : 'text-[#8C8478] hover:text-[#58524A]'
              }`}
            >
              <Search className="h-3.5 w-3.5" strokeWidth={1.75} />
              <span>Find</span>
            </button>

            <button
              type="button"
              onClick={() => setSidebarTab('second_opinion')}
              className={`flex-1 py-2 px-1.5 rounded-xl text-[12px] font-medium flex items-center justify-center gap-1 transition-all ${
                sidebarTab === 'second_opinion'
                  ? 'bg-white text-[#2C2924] shadow-sm font-semibold'
                  : 'text-[#8C8478] hover:text-[#58524A]'
              }`}
            >
              <Scale className="h-3.5 w-3.5 shrink-0" strokeWidth={1.75} />
              <span className="truncate">2nd Opinion</span>
              {disagreedLeadsCount > 0 && (
                <span className="px-1.5 py-0.2 rounded-full text-[10px] bg-[#EFE9F0] text-[#7A6683] font-semibold shrink-0">
                  {disagreedLeadsCount}
                </span>
              )}
            </button>

            <button
              type="button"
              onClick={() => setSidebarTab('activity')}
              className={`flex-1 py-2 px-2 rounded-xl text-[12px] font-medium flex items-center justify-center gap-1.5 transition-all ${
                sidebarTab === 'activity'
                  ? 'bg-white text-[#2C2924] shadow-sm font-semibold'
                  : 'text-[#8C8478] hover:text-[#58524A]'
              }`}
            >
              <Activity className="h-3.5 w-3.5" strokeWidth={1.75} />
              <span>Activity</span>
            </button>
          </div>

          {/* Left Column Content according to selected tab */}
          <div className="flex-1 space-y-4">
            {sidebarTab === 'find' && (
              <SearchForm onStartRun={handleStartRun} isLoading={isLoading} compact={true} />
            )}

            {sidebarTab === 'second_opinion' && (
              <DisagreementShowcase leads={leads} onSelectLead={handleSelectLead} compact={true} />
            )}

            {sidebarTab === 'activity' && (
              <LiveTraceFeed
                events={events}
                activeRunId={activeRunId || undefined}
                onSelectLead={handleSelectLead}
                compact={true}
              />
            )}
          </div>
        </aside>

        {/* Right Main Screen: Sales Intelligence Cockpit (~78-80% width) */}
        <section className="flex-1 min-w-0 p-4 sm:p-6 lg:p-7 space-y-6">
          {/* Sales Intelligence Cockpit Board */}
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

          {/* Integrated Collapsible Agent Activity Panel in Cockpit */}
          <div className="bg-white border border-[#E6E0D4] rounded-3xl p-5 sm:p-6 space-y-4">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-3">
                <div className="h-8 w-8 rounded-full bg-[#E9EEF2] border border-[#CAD8E2] flex items-center justify-center text-[#5C7690]">
                  <Activity className="h-4 w-4" strokeWidth={1.75} />
                </div>
                <div>
                  <h3 className="text-[15px] font-serif font-medium text-[#2C2924] flex items-center gap-2">
                    <span>Live Agent Activity Stream</span>
                    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-[#E9F0E9] text-[#4B6B53] text-[10.5px] font-medium">
                      <span className="h-1.5 w-1.5 rounded-full bg-[#5B7F63] animate-ping" />
                      Live ({events.length})
                    </span>
                  </h3>
                  <p className="text-[12px] text-[#8C8478]">
                    Real-time execution log of search, enrichment, scoring, and drafting agents.
                  </p>
                </div>
              </div>

              <button
                type="button"
                onClick={() => setIsActivityOpenInCockpit(!isActivityOpenInCockpit)}
                className="px-3.5 py-1.5 rounded-full border border-[#E6E0D4] bg-[#FAF8F4] hover:bg-[#F4F1EA] text-[12px] font-medium text-[#58524A] flex items-center gap-1.5 transition-colors"
              >
                <span>{isActivityOpenInCockpit ? 'Collapse activity' : 'Expand live feed'}</span>
                {isActivityOpenInCockpit ? (
                  <ChevronUp className="h-3.5 w-3.5 text-[#8C8478]" />
                ) : (
                  <ChevronDown className="h-3.5 w-3.5 text-[#8C8478]" />
                )}
              </button>
            </div>

            {isActivityOpenInCockpit && (
              <div className="pt-3 border-t border-[#F0EBE0]">
                <LiveTraceFeed
                  events={events}
                  activeRunId={activeRunId || undefined}
                  onSelectLead={handleSelectLead}
                />
              </div>
            )}
          </div>
        </section>
      </main>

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
        onReject={handleRejectLead}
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
