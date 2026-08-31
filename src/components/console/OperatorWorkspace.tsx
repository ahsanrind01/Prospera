import React, { useState, useEffect } from 'react';
import {
  MessageSquare,
  ShieldCheck,
  Building2,
  BarChart3,
  Sparkles,
  Sliders,
  Radio,
  Clock,
  Layers,
  CalendarClock,
  ClipboardCheck,
} from 'lucide-react';
import { apiClient } from '../../lib/apiClient';
import { useConversationStream } from '../../lib/useConversationStream';
import { ApprovalQueue } from './ApprovalQueue';
import { ConversationInbox } from './ConversationInbox';
import { ClientConsole } from './ClientConsole';
import { ModePerformanceBoard } from './ModePerformanceBoard';
import { ProofReviewPanel } from './ProofReviewPanel';
import { CalibrationPanel } from './CalibrationPanel';
import { ReplySlaQueue } from './ReplySlaQueue';
import { OperatorOverview } from './OperatorOverview';
import { FollowUpQueue } from './FollowUpQueue';
import { ProspectReviewQueue } from './ProspectReviewQueue';
import { useDocumentVisibility } from '../../lib/useDocumentVisibility';

export type OperatorView =
  | 'overview'
  | 'approvals'
  | 'prospects'
  | 'replies'
  | 'followups'
  | 'inbox'
  | 'clients'
  | 'performance'
  | 'proofs'
  | 'calibration';

export const OperatorWorkspace: React.FC<{ initialView?: OperatorView; onOpenLead?: (leadId: string) => void }> = ({ initialView = 'replies', onOpenLead }) => {
  // The SLA queue is the operator home because it is the shortest path from
  // attention to revenue. The measured overview remains one click away.
  const [currentView, setCurrentView] = useState<OperatorView>(initialView);
  const [clients, setClients] = useState<any[]>([]);
  const [selectedClientId, setSelectedClientId] = useState<string | null>(null);
  const [pendingCount, setPendingCount] = useState<number>(0);
  const [pendingRepliesCount, setPendingRepliesCount] = useState<number>(0);
  const [pendingProspectsCount, setPendingProspectsCount] = useState<number>(0);
  const isVisible = useDocumentVisibility();

  const { isConnected } = useConversationStream(undefined, (event) => {
    if (event.type === 'approval_required' || event.type === 'message_created') {
      fetchClientsAndCounts();
    }
  });

  const fetchClientsAndCounts = async () => {
    try {
      const cls = await apiClient.get<any[]>('/api/clients');
      setClients(cls);
      if (cls.length > 0 && !selectedClientId) {
        setSelectedClientId(cls[0].id);
      }

      let totalPending = 0;
      for (const c of cls) {
        try {
          const msgs = await apiClient.get<any[]>(`/api/clients/${c.id}/messages/pending`);
          totalPending += msgs.length;
        } catch {
          // ignore
        }
      }
      setPendingCount(totalPending);

      // Fetch pending SLA replies
      try {
        const replyRes = await apiClient.get<{ count?: number; queue?: any[] }>('/api/replies/queue?status=pending&requiresHuman=true');
        setPendingRepliesCount(replyRes?.count ?? (Array.isArray(replyRes) ? replyRes.length : (replyRes?.queue?.length ?? 0)));
      } catch {
        // ignore
      }
      try {
        const prospectRes = await apiClient.get<{ count?: number; items?: any[] }>('/api/leads/review-queue');
        setPendingProspectsCount(prospectRes?.count ?? prospectRes?.items?.length ?? 0);
      } catch {
        // Prospect review is independent from client-conversation operations.
      }
    } catch (err) {
      console.error('Failed to load operator clients:', err);
    }
  };

  useEffect(() => {
    if (!isVisible) return;
    fetchClientsAndCounts();
    const interval = setInterval(fetchClientsAndCounts, 12000);
    return () => clearInterval(interval);
  }, [isVisible]);

  return (
    <div className="space-y-6">
      {/* Sub-Navigation Bar */}
      <div className="bg-white dark:bg-slate-900 p-2.5 rounded-2xl border border-slate-200 dark:border-slate-800 shadow-sm flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-1.5 text-xs font-semibold">
          <button onClick={() => setCurrentView('overview')} className={`px-4 py-2 rounded-xl transition flex items-center gap-2 ${currentView === 'overview' ? 'bg-indigo-600 text-white shadow-sm' : 'text-slate-600 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800'}`}><BarChart3 className="w-4 h-4" />Overview</button>
          <button
            onClick={() => setCurrentView('approvals')}
            className={`px-4 py-2 rounded-xl transition flex items-center gap-2 ${
              currentView === 'approvals'
                ? 'bg-indigo-600 text-white shadow-sm'
                : 'text-slate-600 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800'
            }`}
          >
            <ShieldCheck className="w-4 h-4" />
            Approval Queue
            {pendingCount > 0 && (
              <span
                className={`px-1.5 py-0.2 rounded-full text-[10px] font-bold ${
                  currentView === 'approvals' ? 'bg-white text-indigo-700' : 'bg-rose-500 text-white'
                }`}
              >
                {pendingCount}
              </span>
            )}
          </button>

          <button
            onClick={() => setCurrentView('prospects')}
            className={`px-4 py-2 rounded-xl transition flex items-center gap-2 ${currentView === 'prospects' ? 'bg-indigo-600 text-white shadow-sm' : 'text-slate-600 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800'}`}
          >
            <ClipboardCheck className="w-4 h-4" />
            Prospect Review
            {pendingProspectsCount > 0 && <span className={`px-1.5 py-0.2 rounded-full text-[10px] font-bold ${currentView === 'prospects' ? 'bg-white text-indigo-700' : 'bg-indigo-500 text-white'}`}>{pendingProspectsCount}</span>}
          </button>

          <button
            onClick={() => setCurrentView('replies')}
            className={`px-4 py-2 rounded-xl transition flex items-center gap-2 ${
              currentView === 'replies'
                ? 'bg-indigo-600 text-white shadow-sm'
                : 'text-slate-600 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800'
            }`}
          >
            <Clock className="w-4 h-4" />
            Reply SLA Queue
            {pendingRepliesCount > 0 && (
              <span
                className={`px-1.5 py-0.2 rounded-full text-[10px] font-bold ${
                  currentView === 'replies' ? 'bg-white text-indigo-700' : 'bg-amber-500 text-white'
                }`}
              >
                {pendingRepliesCount}
              </span>
            )}
          </button>

          <button
            onClick={() => setCurrentView('inbox')}
            className={`px-4 py-2 rounded-xl transition flex items-center gap-2 ${
              currentView === 'inbox'
                ? 'bg-indigo-600 text-white shadow-sm'
                : 'text-slate-600 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800'
            }`}
          >
            <MessageSquare className="w-4 h-4" />
            Conversation Inbox
          </button>

          <button onClick={() => setCurrentView('followups')} className={`px-4 py-2 rounded-xl transition flex items-center gap-2 ${currentView === 'followups' ? 'bg-indigo-600 text-white shadow-sm' : 'text-slate-600 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800'}`}>
            <CalendarClock className="w-4 h-4" /> Manual Follow-ups
          </button>

          <button
            onClick={() => setCurrentView('clients')}
            className={`px-4 py-2 rounded-xl transition flex items-center gap-2 ${
              currentView === 'clients'
                ? 'bg-indigo-600 text-white shadow-sm'
                : 'text-slate-600 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800'
            }`}
          >
            <Building2 className="w-4 h-4" />
            Clients & Knowledge
          </button>

          <button
            onClick={() => setCurrentView('performance')}
            className={`px-4 py-2 rounded-xl transition flex items-center gap-2 ${
              currentView === 'performance'
                ? 'bg-indigo-600 text-white shadow-sm'
                : 'text-slate-600 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800'
            }`}
          >
            <BarChart3 className="w-4 h-4" />
            Modes Board
          </button>

          <button
            onClick={() => setCurrentView('proofs')}
            className={`px-4 py-2 rounded-xl transition flex items-center gap-2 ${
              currentView === 'proofs'
                ? 'bg-indigo-600 text-white shadow-sm'
                : 'text-slate-600 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800'
            }`}
          >
            <Sparkles className="w-4 h-4" />
            Proof & Demos
          </button>

          <button
            onClick={() => setCurrentView('calibration')}
            className={`px-4 py-2 rounded-xl transition flex items-center gap-2 ${
              currentView === 'calibration'
                ? 'bg-indigo-600 text-white shadow-sm'
                : 'text-slate-600 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800'
            }`}
          >
            <Sliders className="w-4 h-4" />
            Calibration & Weights
          </button>
        </div>

        {/* Live SSE Indicator */}
        <div className="flex items-center gap-2 px-3 py-1 bg-slate-50 dark:bg-slate-950 rounded-xl border border-slate-200 dark:border-slate-800 text-xs font-semibold text-slate-600 dark:text-slate-400">
          <span className={`w-2 h-2 rounded-full ${isConnected ? 'bg-emerald-500 animate-pulse' : 'bg-amber-500'}`} />
          <span>{isConnected ? 'Live Stream Active' : 'Connecting Stream...'}</span>
        </div>
      </div>

      {/* Main View Area */}
      <div>
        {currentView === 'overview' && <OperatorOverview onReplyCountChange={setPendingRepliesCount} />}
        {currentView === 'approvals' && <ApprovalQueue onActionComplete={fetchClientsAndCounts} />}
        {currentView === 'prospects' && <ProspectReviewQueue onCountChange={setPendingProspectsCount} onOpenLead={onOpenLead} />}
        {currentView === 'replies' && <ReplySlaQueue onCountChange={setPendingRepliesCount} />}
        {currentView === 'inbox' && <ConversationInbox initialClientId={selectedClientId || undefined} />}
        {currentView === 'followups' && <FollowUpQueue />}
        {currentView === 'clients' && (
          <div className="space-y-4">
            <div className="flex items-center gap-3 bg-white dark:bg-slate-900 p-4 rounded-xl border border-slate-200 dark:border-slate-800">
              <label className="text-xs font-bold text-slate-700 dark:text-slate-300">Select Client Workspace:</label>
              <select
                value={selectedClientId || ''}
                onChange={(e) => setSelectedClientId(e.target.value)}
                className="text-xs font-semibold px-3 py-1.5 bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-lg focus:outline-none focus:ring-1 focus:ring-indigo-500"
              >
                {clients.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.businessName} ({c.category} - {c.city})
                  </option>
                ))}
              </select>
            </div>

            {selectedClientId ? (
              <ClientConsole clientId={selectedClientId} />
            ) : (
              <div className="p-12 text-center text-slate-400">No client selected.</div>
            )}
          </div>
        )}
        {currentView === 'performance' && <ModePerformanceBoard />}
        {currentView === 'proofs' && <ProofReviewPanel />}
        {currentView === 'calibration' && <CalibrationPanel />}
      </div>
    </div>
  );
};
