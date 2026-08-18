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
import { ShieldAlert } from 'lucide-react';

export default function App() {
  const [runs, setRuns] = useState<RunRecord[]>([]);
  const [leads, setLeads] = useState<LeadRecord[]>([]);
  const [events, setEvents] = useState<TraceEvent[]>([]);
  const [activeRunId, setActiveRunId] = useState<string | null>(null);
  const [activeRun, setActiveRun] = useState<RunRecord | null>(null);
  const [isLoading, setIsLoading] = useState(false);
  const [sseConnected, setSseConnected] = useState(false);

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
          window.scrollTo({ top: 0, behavior: 'smooth' });
        }}
      />

      {/* Persistent Demo Mode Banner — quiet notice, not an alarm */}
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

      {/* Main Content Area */}
      <main className="flex-1 max-w-6xl w-full mx-auto px-5 sm:px-8 py-8 space-y-6">
        {/* 1. Search & Pipeline Starter */}
        <SearchForm onStartRun={handleStartRun} isLoading={isLoading} />

        {/* 2. Lead Pipeline Board (Cockpit Kanban & Table Views) */}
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

        {/* 3. Live Agent Activity Stream (Full Width Panel) */}
        <LiveTraceFeed
          events={events}
          activeRunId={activeRunId || undefined}
          onSelectLead={handleSelectLead}
        />

        {/* 4. Arbitration & Disagreement Showcase ("Second opinions worth a look") */}
        <DisagreementShowcase leads={leads} onSelectLead={handleSelectLead} />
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
