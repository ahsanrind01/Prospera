import React, { useState, useEffect } from 'react';
import {
  MessageSquare,
  ShieldCheck,
  Building2,
  BarChart3,
  Sparkles,
  Sliders,
  Clock,
  Layers,
  CalendarClock,
  ClipboardCheck,
} from 'lucide-react';
import { apiClient } from '../../lib/apiClient';
import { conversationApi } from '../../lib/conversationApi';
import { useConversationStream } from '../../lib/useConversationStream';
import { ApprovalQueue } from './ApprovalQueue';
import { ConversationInbox } from './ConversationInbox';
import { ClientConsole } from './ClientConsole';
import { WhatWorks } from './WhatWorks';
import { LeadPages } from './LeadPages';
import { CalibrationPanel } from './CalibrationPanel';
import { RecordAnswer } from './RecordAnswer';
import { ReplySlaQueue } from './ReplySlaQueue';
import { OperatorOverview } from './OperatorOverview';
import { FollowUpQueue } from './FollowUpQueue';
import { ProspectReviewQueue } from './ProspectReviewQueue';
import { useDocumentVisibility } from '../../lib/useDocumentVisibility';
import type { LeadRecord } from '../../types';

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

// Daily work first, then clients, then the reports.
const TABS: { view: OperatorView; label: string; Icon: React.ElementType; startsGroup?: boolean }[] = [
  { view: 'overview', label: 'Summary', Icon: BarChart3 },
  { view: 'replies', label: 'Replies', Icon: Clock },
  { view: 'prospects', label: 'Leads to review', Icon: ClipboardCheck },
  { view: 'followups', label: 'Follow-ups', Icon: CalendarClock },
  { view: 'clients', label: 'Clients', Icon: Building2, startsGroup: true },
  { view: 'inbox', label: 'Conversations', Icon: MessageSquare },
  { view: 'approvals', label: 'AI replies to approve', Icon: ShieldCheck },
  { view: 'performance', label: 'What works', Icon: Layers },
  { view: 'calibration', label: 'Improve scoring', Icon: Sliders },
  { view: 'proofs', label: 'Pages and demos', Icon: Sparkles },
];

export const OperatorWorkspace: React.FC<{ leads: LeadRecord[]; onOpenLead?: (leadId: string) => void }> = ({ leads, onOpenLead }) => {
  // The SLA queue is the operator home because it is the shortest path from
  // attention to revenue. The measured overview remains one click away.
  const [currentView, setCurrentView] = useState<OperatorView>('replies');
  const [clients, setClients] = useState<any[]>([]);
  const [selectedClientId, setSelectedClientId] = useState<string | null>(null);
  const [pendingCount, setPendingCount] = useState<number>(0);
  const [pendingRepliesCount, setPendingRepliesCount] = useState<number>(0);
  const [pendingProspectsCount, setPendingProspectsCount] = useState<number>(0);
  /** The business whose answer the user wants to write down, chosen in the list of follow-ups. */
  const [answeredLeadId, setAnsweredLeadId] = useState<string | null>(null);
  const [savedAnswers, setSavedAnswers] = useState(0);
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
      setSelectedClientId((current) => current || cls[0]?.id || null);

      setPendingCount((await conversationApi.pendingApprovals()).length);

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
        <nav aria-label="Operations" className="flex flex-wrap items-center gap-1.5 text-[13px] font-medium">
          {TABS.map(({ view, label, Icon, startsGroup }) => {
            const count = { approvals: pendingCount, prospects: pendingProspectsCount, replies: pendingRepliesCount }[view as string] || 0;
            const active = currentView === view;
            return (
              <React.Fragment key={view}>
                {startsGroup && <span aria-hidden="true" className="mx-1 hidden h-6 w-px bg-slate-200 dark:bg-slate-700 sm:block" />}
                <button
                  type="button"
                  onClick={() => { setAnsweredLeadId(null); setCurrentView(view); }}
                  aria-current={active ? 'page' : undefined}
                  className={`flex items-center gap-1.5 rounded-xl px-3 py-2 transition ${
                    active ? 'bg-indigo-600 text-white shadow-sm' : 'text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800'
                  }`}
                >
                  <Icon className="h-4 w-4" />
                  {label}
                  {count > 0 && (
                    <span className={`rounded-full px-1.5 text-[11px] font-bold ${active ? 'bg-white text-indigo-700' : 'bg-amber-500 text-white'}`}>{count}</span>
                  )}
                </button>
              </React.Fragment>
            );
          })}
        </nav>

        {!isConnected && (
          <span className="px-2 text-[12px] text-amber-700 dark:text-amber-300">Live updates are off. Reconnecting…</span>
        )}
      </div>

      {/* Main View Area */}
      <div>
        {currentView === 'overview' && <OperatorOverview onReplyCountChange={setPendingRepliesCount} />}
        {currentView === 'approvals' && <ApprovalQueue onActionComplete={fetchClientsAndCounts} />}
        {currentView === 'prospects' && <ProspectReviewQueue onCountChange={setPendingProspectsCount} onOpenLead={onOpenLead} />}
        {currentView === 'replies' && (
          <div className="space-y-5">
            <RecordAnswer leadId={answeredLeadId} onSaved={() => setSavedAnswers((count) => count + 1)} />
            <ReplySlaQueue key={savedAnswers} onCountChange={setPendingRepliesCount} onOpenLead={onOpenLead} />
          </div>
        )}
        {currentView === 'inbox' && <ConversationInbox />}
        {currentView === 'followups' && <FollowUpQueue onOpenLead={onOpenLead} onAnswered={(leadId) => { setAnsweredLeadId(leadId); setCurrentView('replies'); }} />}
        {currentView === 'clients' && (
          <div className="space-y-4">
            <div className="flex items-center gap-3 bg-white dark:bg-slate-900 p-4 rounded-xl border border-slate-200 dark:border-slate-800">
              <label className="text-xs font-bold text-slate-700 dark:text-slate-300">Client</label>
              <select
                value={selectedClientId || ''}
                onChange={(e) => setSelectedClientId(e.target.value)}
                className="text-xs font-semibold px-3 py-1.5 bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-lg focus:outline-none focus:ring-1 focus:ring-indigo-500"
              >
                {clients.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.businessName} ({c.category}, {c.city})
                  </option>
                ))}
              </select>
            </div>

            {selectedClientId ? (
              <ClientConsole clientId={selectedClientId} />
            ) : (
              <div className="p-12 text-center text-slate-400">No clients yet.</div>
            )}
          </div>
        )}
        {currentView === 'performance' && <WhatWorks leads={leads} />}
        {currentView === 'proofs' && <LeadPages onOpenLead={onOpenLead} />}
        {currentView === 'calibration' && <CalibrationPanel />}
      </div>
    </div>
  );
};
