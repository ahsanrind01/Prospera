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
} from 'lucide-react';
import { apiClient } from '../../lib/apiClient';
import { useConversationStream } from '../../lib/useConversationStream';
import { ApprovalQueue } from './ApprovalQueue';
import { ConversationInbox } from './ConversationInbox';
import { ClientConsole } from './ClientConsole';
import { ModePerformanceBoard } from './ModePerformanceBoard';
import { ProofReviewPanel } from './ProofReviewPanel';
import { CalibrationPanel } from './CalibrationPanel';

export type OperatorView =
  | 'approvals'
  | 'inbox'
  | 'clients'
  | 'performance'
  | 'proofs'
  | 'calibration';

export const OperatorWorkspace: React.FC = () => {
  const [currentView, setCurrentView] = useState<OperatorView>('approvals');
  const [clients, setClients] = useState<any[]>([]);
  const [selectedClientId, setSelectedClientId] = useState<string | null>(null);
  const [pendingCount, setPendingCount] = useState<number>(0);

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
    } catch (err) {
      console.error('Failed to load operator clients:', err);
    }
  };

  useEffect(() => {
    fetchClientsAndCounts();
    const interval = setInterval(fetchClientsAndCounts, 12000);
    return () => clearInterval(interval);
  }, []);

  return (
    <div className="space-y-6">
      {/* Sub-Navigation Bar */}
      <div className="bg-white dark:bg-slate-900 p-2.5 rounded-2xl border border-slate-200 dark:border-slate-800 shadow-sm flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-1.5 text-xs font-semibold">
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
        {currentView === 'approvals' && <ApprovalQueue onActionComplete={fetchClientsAndCounts} />}
        {currentView === 'inbox' && <ConversationInbox initialClientId={selectedClientId || undefined} />}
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
