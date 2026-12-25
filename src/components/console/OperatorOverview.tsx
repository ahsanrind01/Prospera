import React, { useEffect, useState } from 'react';
import { AlertCircle, Eye, Inbox, Send } from 'lucide-react';
import { apiClient } from '../../lib/apiClient';
import { useDocumentVisibility } from '../../lib/useDocumentVisibility';

type OverviewData = {
  repliesWaiting: number;
  artifactViews: number;
  sends: number;
  bounceRate: number | null;
  funnelCapacity?: { discovered: number; good: number; verificationRequired: number; nurture: number; outreachReady: number; manualChannelReady: number };
};

export const OperatorOverview: React.FC<{ onReplyCountChange: (count: number) => void }> = ({ onReplyCountChange }) => {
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
        setData({ repliesWaiting: overview.repliesWaiting, artifactViews: overview.artifactViews48h, sends: overview.sendsToday, bounceRate: overview.bounceRate, funnelCapacity: overview.funnelCapacity });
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

  const measured = (value: number | null | undefined, suffix = '') => value == null ? '—' : `${value}${suffix}`;
  const rate = (value: number | null | undefined) => value == null ? '—' : `${(value * 100).toFixed(2)}%`;
  return <div className="space-y-5">
    <div><h2 className="text-xl font-semibold text-slate-900 dark:text-slate-100">Summary</h2><p className="text-xs text-slate-500 mt-1">What needs you today, and how the work is going.</p></div>
    {error && <div className="rounded-xl bg-rose-50 dark:bg-rose-950/30 text-rose-700 dark:text-rose-300 p-3 text-xs flex items-center gap-2"><AlertCircle className="w-4 h-4" />{error}</div>}
    <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
      {([
        [Inbox, 'Replies waiting', data?.repliesWaiting, 'need an answer'],
        [Eye, 'Opened your page', data?.artifactViews, 'businesses, last 48 hours'],
        [Send, 'Messages today', data?.sends, 'sent or marked as sent'],
        [AlertCircle, 'Emails that came back', data?.bounceRate, data?.bounceRate == null ? 'no emails in the last 30 days' : 'last 30 days, stop above 3%'],
      ] as [React.ElementType, string, number | null | undefined, string][]).map(([Icon, label, value, note]) => <div key={String(label)} className="rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-4"><Icon className="w-4 h-4 text-indigo-500 mb-2" /><p className="text-[12px] text-slate-500">{String(label)}</p><strong className="block text-lg text-slate-900 dark:text-slate-100 mt-1">{label === 'Emails that came back' ? rate(value as number | null) : measured(value as number)}</strong><span className="text-[11px] text-slate-400">{String(note)}</span></div>)}
    </div>
    {data?.funnelCapacity && <div className="rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-4 space-y-3"><div><h3 className="text-sm font-semibold">Your leads by stage</h3><p className="text-[12px] text-slate-500">Counted from all saved leads.</p></div><div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2">{[['Checked', data.funnelCapacity.discovered], ['Worth contacting', data.funnelCapacity.good], ['Email ready or approved', data.funnelCapacity.outreachReady - data.funnelCapacity.manualChannelReady], ['Contact by hand', data.funnelCapacity.manualChannelReady], ['Waits for your answer', data.funnelCapacity.verificationRequired], ['Follow up later', data.funnelCapacity.nurture]].map(([label, value]) => <div key={String(label)} className="rounded-xl bg-slate-50 dark:bg-slate-950 p-2.5"><span className="block text-[11px] text-slate-500">{label}</span><strong className="text-lg">{String(value)}</strong></div>)}</div></div>}
  </div>;
};
