import React, { useEffect, useState } from 'react';
import { AlertCircle, BarChart3, Eye, Inbox, Send } from 'lucide-react';
import { apiClient } from '../../lib/apiClient';
import { humanize } from '../../lib/labels';
import { useDocumentVisibility } from '../../lib/useDocumentVisibility';

type OverviewData = {
  repliesWaiting: number;
  artifactViews: number;
  sends: number;
  bounceRate: number | null;
  complaintRate: number | null;
  signalCounts: Array<{ type: string; count: number }>;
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
      const [overviewResult, emissionsResult] = await Promise.allSettled([
        apiClient.get<any>('/api/operator-overview'),
        apiClient.get<any>('/api/signal-emissions?days=30'),
      ]);
      const overview = overviewResult.status === 'fulfilled' ? overviewResult.value : null;
      const emissions = emissionsResult.status === 'fulfilled' ? emissionsResult.value : null;
      const counts = (emissions?.emissions || []).map((item: any) => ({ type: String(item.type), count: Number(item.count || 0) }));
      const repliesWaiting = Number(overview?.repliesWaiting || 0);
      if (!cancelled) {
        setData({ repliesWaiting, artifactViews: Number(overview?.artifactViews48h || 0), sends: Number(overview?.sendsToday || 0), bounceRate: overview?.bounceRate ?? null, complaintRate: overview?.complaintRate ?? null, signalCounts: counts, funnelCapacity: overview?.funnelCapacity });
        onReplyCountChange(repliesWaiting);
        if (overviewResult.status === 'rejected' && emissionsResult.status === 'rejected') {
          const firstError = overviewResult.reason instanceof Error ? overviewResult.reason.message : 'The numbers could not be loaded.';
          setError(firstError);
        } else {
          setError(null);
        }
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
    <div className="grid grid-cols-2 lg:grid-cols-5 gap-3">
      {([
        [Inbox, 'Replies waiting', data?.repliesWaiting, 'need an answer'],
        [Eye, 'Opened your page', data?.artifactViews, 'businesses, last 48 hours'],
        [Send, 'Messages today', data?.sends, 'sent or marked as sent'],
        [AlertCircle, 'Emails that came back', data?.bounceRate, data?.bounceRate == null ? 'no emails in the last 30 days' : 'last 30 days, stop above 3%'],
        [AlertCircle, 'Marked as spam', data?.complaintRate, 'not measured yet'],
      ] as [React.ElementType, string, number | null | undefined, string][]).map(([Icon, label, value, note]) => <div key={String(label)} className="rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-4"><Icon className="w-4 h-4 text-indigo-500 mb-2" /><p className="text-[12px] text-slate-500">{String(label)}</p><strong className="block text-lg text-slate-900 dark:text-slate-100 mt-1">{label === 'Emails that came back' || label === 'Marked as spam' ? rate(value as number | null) : measured(value as number)}</strong><span className="text-[11px] text-slate-400">{String(note)}</span></div>)}
    </div>
    {data?.signalCounts.some((item) => item.count > 0) && <div className="rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-4"><div className="flex items-center gap-2 mb-3"><BarChart3 className="w-4 h-4 text-indigo-500" /><h3 className="text-sm font-semibold">Signals found in 30 days</h3></div><div className="flex flex-wrap gap-2">{data?.signalCounts.filter((item) => item.count > 0).map((item) => <span key={item.type} className={`rounded-lg px-2.5 py-1.5 text-[11px] ${item.count > 0 ? 'bg-indigo-50 text-indigo-700 dark:bg-indigo-950/50 dark:text-indigo-300' : 'bg-slate-100 text-slate-500 dark:bg-slate-800 dark:text-slate-400'}`}>{humanize(item.type)} · {item.count}</span>)}{!data && <span className="text-xs text-slate-500">Loading…</span>}</div></div>}
    {data?.funnelCapacity && <div className="rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-4 space-y-3"><div><h3 className="text-sm font-semibold">Your leads by stage</h3><p className="text-[12px] text-slate-500">Counted from all saved leads.</p></div><div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2">{[['Found', data.funnelCapacity.discovered], ['Worth contacting', data.funnelCapacity.good], ['Waits for your answer', data.funnelCapacity.verificationRequired], ['Keep for later', data.funnelCapacity.nurture], ['Ready to contact', data.funnelCapacity.outreachReady], ['Ready, not by email', data.funnelCapacity.manualChannelReady]].map(([label, value]) => <div key={String(label)} className="rounded-xl bg-slate-50 dark:bg-slate-950 p-2.5"><span className="block text-[11px] text-slate-500">{label}</span><strong className="text-lg">{String(value)}</strong></div>)}</div></div>}
  </div>;
};
