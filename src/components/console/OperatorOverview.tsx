import React, { useEffect, useMemo, useState } from 'react';
import { AlertCircle, CalendarClock, Eye, Inbox, Send } from 'lucide-react';
import { apiClient } from '../../lib/apiClient';
import { leadsByStage } from '../../lib/boardFilters';
import { useDocumentVisibility } from '../../lib/useDocumentVisibility';
import type { LeadRecord } from '../../types';
import type { OperatorView } from './OperatorWorkspace';

const BOX = 'text-left border border-slate-200 dark:border-slate-800 hover:border-indigo-500 dark:hover:border-indigo-500 transition-colors cursor-pointer';

type OverviewData = {
  repliesWaiting: number;
  followUps: number;
  artifactViews: number;
  sends: number;
  bounceRate: number | null;
};

export const OperatorOverview: React.FC<{
  leads: LeadRecord[];
  onReplyCountChange: (count: number) => void;
  onOpenView: (view: OperatorView) => void;
  /** Opens the board with only the leads of this stage. */
  onShowStage: (stage: string) => void;
}> = ({ leads, onReplyCountChange, onOpenView, onShowStage }) => {
  const stages = useMemo(() => leadsByStage(leads), [leads]);
  const [data, setData] = useState<OverviewData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const isVisible = useDocumentVisibility();

  useEffect(() => {
    if (!isVisible) return;
    let cancelled = false;
    const load = async () => {
      try {
        const overview = await apiClient.get<any>('/api/operator-overview');
        if (cancelled) return;
        setData({ repliesWaiting: overview.repliesWaiting, followUps: overview.followUpsDue, artifactViews: overview.artifactViews48h, sends: overview.sendsToday, bounceRate: overview.bounceRate });
        onReplyCountChange(overview.repliesWaiting);
        setError(null);
      } catch (err) {
        // The last numbers stay. Zeros would read as "nothing to do".
        if (!cancelled) setError(err instanceof Error ? err.message : 'The numbers could not be loaded.');
      }
    };
    void load();
    const timer = window.setInterval(() => void load(), 15000);
    return () => { cancelled = true; window.clearInterval(timer); };
  }, [onReplyCountChange, isVisible]);

  const cards: Array<{ Icon: React.ElementType; label: string; value: string | number | null | undefined; note: string; view: OperatorView }> = [
    { Icon: Inbox, label: 'Replies waiting', value: data?.repliesWaiting, note: 'need an answer', view: 'replies' },
    { Icon: CalendarClock, label: 'Follow-ups to send', value: data?.followUps, note: 'due now', view: 'followups' },
    { Icon: Eye, label: 'Opened your page', value: data?.artifactViews, note: 'businesses, last 48 hours', view: 'proofs' },
    { Icon: Send, label: 'Messages today', value: data?.sends, note: 'sent or marked as sent', view: 'sent' },
    {
      Icon: AlertCircle, label: 'Emails that came back', value: data?.bounceRate == null ? null : `${(data.bounceRate * 100).toFixed(1)}%`,
      note: data?.bounceRate == null ? 'no emails in the last 30 days' : 'last 30 days, stop above 3%', view: 'sent',
    },
  ];
  return <div className="space-y-5">
    <div><h2 className="text-xl font-semibold text-slate-900 dark:text-slate-100">Summary</h2><p className="text-[13px] text-slate-600 dark:text-slate-400 mt-1">What needs you today, and how the work is going. Click a box to open it.</p></div>
    {error && <div role="alert" className="rounded-xl bg-rose-50 dark:bg-rose-950/30 text-rose-700 dark:text-rose-300 p-3 text-xs flex items-center gap-2"><AlertCircle className="w-4 h-4" />{error}</div>}
    <div className="grid grid-cols-2 lg:grid-cols-5 gap-3">
      {cards.map(({ Icon, label, value, note, view }) => (
        <button key={label} type="button" onClick={() => onOpenView(view)} className={`rounded-2xl bg-white dark:bg-slate-900 p-4 ${BOX}`}>
          <Icon className="w-4 h-4 text-indigo-500 mb-2" />
          <span className="block text-[12px] text-slate-600 dark:text-slate-400">{label}</span>
          <strong className="block text-lg text-slate-900 dark:text-slate-100 mt-1">{value ?? '—'}</strong>
          <span className="block text-[12px] text-slate-600 dark:text-slate-400">{note}</span>
        </button>
      ))}
    </div>
    {leads.length > 0 && (
      <div className="rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-4 space-y-3">
        <div>
          <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">Your {leads.length} leads by stage</h3>
          <p className="text-[12px] text-slate-600 dark:text-slate-400">Every lead counts once. Click a stage to see its leads.</p>
        </div>
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2">
          {stages.map(({ stage, label, count }) => (
            <button key={stage} type="button" onClick={() => onShowStage(stage)} className={`rounded-xl bg-slate-50 dark:bg-slate-950 p-2.5 ${BOX}`}>
              <span className="block text-[12px] text-slate-600 dark:text-slate-400">{label}</span>
              <strong className="text-lg text-slate-900 dark:text-slate-100">{count}</strong>
            </button>
          ))}
        </div>
      </div>
    )}
  </div>;
};
