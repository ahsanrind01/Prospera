import React, { useEffect, useState } from 'react';
import { CalendarClock, AlertTriangle, Check, CheckCircle2, Copy, Loader2 } from 'lucide-react';
import type { EmailSending } from '../../types';
import { apiClient, sendEmailNow } from '../../lib/apiClient';
import { channelLabel } from '../../lib/labels';
import { useDocumentVisibility } from '../../lib/useDocumentVisibility';

type FollowUpItem = { leadId: string; leadName: string; channel: string; touch: number; scheduledAt: string; status: 'due' | 'scheduled'; subject: string | null; message: string; contact: string | null; sending?: EmailSending };

const canSend = (item: FollowUpItem) => Boolean(item.sending?.on && !item.sending.blocked);

const FollowUpText: React.FC<{ item: FollowUpItem }> = ({ item }) => <div className="space-y-2">
  {item.subject && <p className="text-[12px] text-slate-600 dark:text-slate-300">Subject: <strong>{item.subject}</strong></p>}
  <p className="whitespace-pre-wrap break-words rounded-lg bg-slate-50 dark:bg-slate-950 p-3 text-[13px] leading-relaxed text-slate-800 dark:text-slate-200">{item.message}</p>
</div>;

export const FollowUpQueue: React.FC<{ onOpenLead?: (leadId: string) => void; onAnswered: (leadId: string) => void }> = ({ onOpenLead, onAnswered }) => {
  const [items, setItems] = useState<FollowUpItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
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
  const send = async (item: FollowUpItem) => {
    setBusyId(item.leadId);
    setNote(null);
    let problem: string | null = null;
    try { setNote((await sendEmailNow(item.leadId, item.touch)).message); }
    catch (err: any) { problem = err?.message || 'The email could not be sent.'; }
    await load();
    if (problem) setError(problem);
    setBusyId(null);
  };
  const copy = async (item: FollowUpItem) => {
    try { await navigator.clipboard.writeText(item.message); setCopiedId(item.leadId); }
    catch { setError('The text could not be copied. Select it and copy it by hand.'); }
  };
  return <section className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 space-y-4 shadow-sm">
    <div className="flex items-center gap-2"><CalendarClock className="w-4 h-4 shrink-0 text-indigo-500" /><div><h2 className="text-base font-bold text-slate-900 dark:text-white">Follow-ups</h2><p className="text-xs text-slate-500 mt-0.5">Second, third and fourth messages. Each one goes out only when you say so. Look in your mailbox first: who answered gets no more of them.</p></div></div>
    {error && <div className="rounded-xl bg-rose-50 dark:bg-rose-950/30 p-3 text-xs text-rose-700 dark:text-rose-300 flex gap-2"><AlertTriangle className="w-4 h-4" />{error}</div>}
    {note && <p role="status" className="rounded-xl bg-emerald-50 dark:bg-emerald-950/30 p-3 text-xs text-emerald-800 dark:text-emerald-300">{note}</p>}
    {loading && items.length === 0 ? <div className="py-8 text-center text-xs text-slate-500"><Loader2 className="w-4 h-4 animate-spin inline mr-2" />Loading…</div> : items.length === 0 ? error ? null : <div className="py-8 text-center text-xs text-slate-500"><CheckCircle2 className="w-7 h-7 mx-auto mb-2 text-emerald-500" />No follow-ups planned.</div> : <div className="space-y-2">{items.map((item) => <div key={`${item.leadId}:${item.touch}`} className="rounded-xl border border-slate-200 dark:border-slate-800 p-3 space-y-2">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <button type="button" onClick={() => onOpenLead?.(item.leadId)} className="text-sm font-semibold text-indigo-700 dark:text-indigo-300 hover:underline text-left">{item.leadName}</button>
          <p className="text-[12px] text-slate-500">Message {item.touch} · {channelLabel(item.channel)} · {item.contact || 'no contact saved'}</p>
        </div>
        <div className="text-right">
          <span className={`text-[12px] font-semibold ${item.status === 'due' ? 'text-rose-600' : 'text-indigo-600'}`}>{item.status === 'due' ? 'Due now' : 'Planned'}</span>
          <p className="text-[12px] text-slate-500">{new Date(item.scheduledAt).toLocaleDateString()}</p>
        </div>
      </div>
      {item.status !== 'due' && <div className="space-y-2">
        <details>
          <summary className="cursor-pointer py-1.5 text-[12px] font-semibold text-slate-700 dark:text-slate-200">Read the text</summary>
          <FollowUpText item={item} />
        </details>
        <button type="button" onClick={() => onAnswered(item.leadId)} className="block rounded-lg border border-slate-200 dark:border-slate-700 px-2.5 py-1.5 text-[12px] font-semibold text-slate-700 dark:text-slate-200">Write down their answer</button>
      </div>}
      {item.status === 'due' && <>
        <FollowUpText item={item} />
        {item.sending?.on && item.sending.blocked && <p className="text-[12px] text-amber-800 dark:text-amber-300">{item.sending.blocked}</p>}
        <div className="flex flex-wrap justify-end gap-2">
          <button type="button" onClick={() => onAnswered(item.leadId)} className="rounded-lg border border-slate-200 dark:border-slate-700 px-2.5 py-1.5 text-[12px] font-semibold text-slate-700 dark:text-slate-200">Write down their answer</button>
          <button type="button" onClick={() => void copy(item)} className="inline-flex items-center gap-1 rounded-lg border border-slate-200 dark:border-slate-700 px-2.5 py-1.5 text-[12px] font-semibold text-slate-700 dark:text-slate-200">{copiedId === item.leadId ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />} {copiedId === item.leadId ? 'Copied' : 'Copy text'}</button>
          <button type="button" onClick={() => void recordFollowUp(item)} disabled={busyId === item.leadId} className={canSend(item) ? 'rounded-lg border border-slate-200 dark:border-slate-700 px-2.5 py-1.5 text-[12px] font-semibold text-slate-700 dark:text-slate-200 disabled:opacity-50' : 'rounded-lg bg-indigo-600 px-2.5 py-1.5 text-[12px] font-bold text-white disabled:opacity-50'}>{busyId === item.leadId && !canSend(item) ? 'Saving…' : 'I sent it'}</button>
          {canSend(item) && <button type="button" onClick={() => void send(item)} disabled={busyId === item.leadId} className="rounded-lg bg-indigo-600 px-2.5 py-1.5 text-[12px] font-bold text-white disabled:opacity-50">{busyId === item.leadId ? 'Sending…' : 'Send email'}</button>}
        </div>
      </>}
    </div>)}</div>}
  </section>;
};
