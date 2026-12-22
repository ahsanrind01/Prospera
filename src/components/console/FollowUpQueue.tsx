import React, { useEffect, useState } from 'react';
import { CalendarClock, AlertTriangle, CheckCircle2, Loader2 } from 'lucide-react';
import { apiClient } from '../../lib/apiClient';
import { channelLabel, humanize } from '../../lib/labels';
import { useDocumentVisibility } from '../../lib/useDocumentVisibility';

type FollowUpItem = { leadId: string; leadName: string; channel: string; touch: number; scheduledAt: string; status: 'due' | 'scheduled' | 'blocked'; reason?: string; contact?: string | null };

export const FollowUpQueue: React.FC = () => {
  const [items, setItems] = useState<FollowUpItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const isVisible = useDocumentVisibility();
  const load = async () => {
    try { const response = await apiClient.get<{ queue?: FollowUpItem[] }>('/api/outreach/follow-ups'); setItems(response?.queue || []); setError(null); }
    catch (err: any) { setError(err?.message || 'The follow-ups could not be loaded.'); }
    finally { setLoading(false); }
  };
  useEffect(() => {
    if (!isVisible) return;
    let active = true;
    void load(); const timer = window.setInterval(() => { if (active) void load(); }, 15000);
    return () => { active = false; window.clearInterval(timer); };
  }, [isVisible]);
  const recordFollowUp = async (item: FollowUpItem) => {
    setBusyId(item.leadId);
    try {
      await apiClient.post(`/api/leads/${item.leadId}/manual-outreach`, { channel: item.channel, contact: item.contact || undefined, outcome: `follow_up_touch_${item.touch}` });
      await load();
    } catch (err: any) { setError(err?.message || 'This could not be saved.'); }
    finally { setBusyId(null); }
  };
  return <section className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 space-y-4 shadow-sm">
    <div className="flex items-center gap-2"><CalendarClock className="w-4 h-4 text-indigo-500" /><div><h2 className="text-base font-bold text-slate-900 dark:text-white">Follow-ups</h2><p className="text-xs text-slate-500 mt-0.5">Second, third and fourth messages that are due. You send them yourself, then mark them here.</p></div></div>
    {error && <div className="rounded-xl bg-rose-50 dark:bg-rose-950/30 p-3 text-xs text-rose-700 dark:text-rose-300 flex gap-2"><AlertTriangle className="w-4 h-4" />{error}</div>}
    {loading && items.length === 0 ? <div className="py-8 text-center text-xs text-slate-500"><Loader2 className="w-4 h-4 animate-spin inline mr-2" />Loading…</div> : items.length === 0 ? error ? null : <div className="py-8 text-center text-xs text-slate-500"><CheckCircle2 className="w-7 h-7 mx-auto mb-2 text-emerald-500" />No follow-ups planned.</div> : <div className="space-y-2">{items.map((item) => <div key={`${item.leadId}:${item.touch}`} className="rounded-xl border border-slate-200 dark:border-slate-800 p-3 flex flex-wrap items-center justify-between gap-3"><div><p className="text-sm font-semibold text-slate-900 dark:text-white">{item.leadName}</p><p className="text-[12px] text-slate-500">Message {item.touch} · {channelLabel(item.channel)} · {item.contact || 'no contact saved'}</p></div><div className="text-right"><span className={`text-[12px] font-semibold ${item.status === 'due' ? 'text-rose-600' : item.status === 'blocked' ? 'text-amber-600' : 'text-indigo-600'}`}>{item.status === 'due' ? 'Due now' : item.status === 'blocked' ? 'On hold' : 'Planned'}</span><p className="text-[12px] text-slate-500">{new Date(item.scheduledAt).toLocaleString()}</p>{item.reason && <p className="text-[11px] text-amber-600">{humanize(item.reason)}</p>}{item.status === 'due' && <button type="button" onClick={() => void recordFollowUp(item)} disabled={busyId === item.leadId} className="mt-2 rounded-lg bg-indigo-600 px-2.5 py-1.5 text-[11px] font-bold text-white disabled:opacity-50">{busyId === item.leadId ? 'Saving…' : 'I sent it'}</button>}</div></div>)}</div>}
  </section>;
};
