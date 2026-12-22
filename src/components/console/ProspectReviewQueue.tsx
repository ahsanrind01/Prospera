import React, { useEffect, useState } from 'react';
import { AlertTriangle, CheckCircle2, ClipboardCheck, Loader2, XCircle } from 'lucide-react';
import { apiClient, leadSchema } from '../../lib/apiClient';
import { LeadRecord } from '../../types';
import { approvalBlocker, contactGrade, dispositionLabel } from '../../lib/labels';
import { useDocumentVisibility } from '../../lib/useDocumentVisibility';

interface ProspectReviewQueueProps {
  onCountChange?: (count: number) => void;
  onOpenLead?: (leadId: string) => void;
}

export const ProspectReviewQueue: React.FC<ProspectReviewQueueProps> = ({ onCountChange, onOpenLead }) => {
  const [items, setItems] = useState<LeadRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [rejectingId, setRejectingId] = useState<string | null>(null);
  const [rejectReason, setRejectReason] = useState('');
  const [error, setError] = useState<string | null>(null);
  const isVisible = useDocumentVisibility();

  const load = async () => {
    try {
      const response = await apiClient.get<{ items?: LeadRecord[]; count?: number }>('/api/leads/review-queue');
      const next = Array.isArray(response) ? response : response.items || [];
      setItems(next);
      onCountChange?.(response?.count ?? next.length);
      setError(null);
    } catch (err: any) {
      setError(err?.message || 'The leads could not be loaded.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (!isVisible) return;
    void load();
    const timer = window.setInterval(() => void load(), 10000);
    return () => window.clearInterval(timer);
  }, [isVisible]);

  const decide = async (lead: LeadRecord, action: 'approve' | 'reject') => {
    if (busyId) return;
    const reason = action === 'reject' ? rejectReason.trim() || 'Rejected by operator' : undefined;
    setBusyId(lead.id);
    try {
      await apiClient.post<LeadRecord>(
        `/api/leads/${lead.id}/${action}`,
        action === 'reject' ? { reason } : undefined,
        { headers: { 'Idempotency-Key': `console:${action}:${lead.id}` } },
        leadSchema as any
      );
      setItems((current) => current.filter((item) => item.id !== lead.id));
      onCountChange?.(Math.max(0, items.length - 1));
      setRejectingId(null);
      setRejectReason('');
    } catch (err: any) {
      setError(err?.message || `Could not ${action} this lead.`);
    } finally {
      setBusyId(null);
    }
  };

  return (
    <section className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 space-y-4 shadow-sm">
      <div className="flex items-start justify-between gap-4">
        <div>
          <h2 className="text-xl font-bold text-slate-900 dark:text-white flex items-center gap-2"><ClipboardCheck className="w-6 h-6 text-indigo-600 dark:text-indigo-400" />Leads to review</h2>
          <p className="text-sm text-slate-500 dark:text-slate-400 mt-1">Decide which researched leads are worth contacting. Open a lead to read its message first.</p>
        </div>
        <span className="px-3 py-1 bg-indigo-50 dark:bg-indigo-900/30 text-indigo-700 dark:text-indigo-300 font-semibold rounded-full text-xs border border-indigo-200 dark:border-indigo-800">{items.length} waiting</span>
      </div>
      {error && <div className="rounded-xl border border-rose-200 bg-rose-50 text-rose-700 px-3 py-2 text-xs flex items-center gap-2"><AlertTriangle className="w-4 h-4" />{error}</div>}
      {loading && items.length === 0 ? <div className="py-10 text-center text-sm text-slate-400"><Loader2 className="w-6 h-6 animate-spin mx-auto mb-2" />Loading…</div> : items.length === 0 ? error ? null : <div className="py-10 text-center"><CheckCircle2 className="w-10 h-10 mx-auto mb-2 text-emerald-500" /><p className="font-semibold text-slate-800 dark:text-slate-200">Nothing to review</p><p className="text-sm text-slate-500 mt-1">Leads show up here when a search finishes, or when you choose “Send to review” in a lead.</p></div> : <div className="space-y-3">{items.map((lead) => {
        const score = lead.finalScore ?? lead.raw?.prequalificationScore;
        const busy = busyId === lead.id;
        const blocker = approvalBlocker(lead);
        return <div key={lead.id} className="rounded-xl border border-slate-200 dark:border-slate-800 p-4 flex flex-wrap items-center justify-between gap-4">
          <div className="min-w-0"><button type="button" onClick={() => onOpenLead?.(lead.id)} className="font-semibold text-indigo-700 dark:text-indigo-300 hover:underline truncate text-left">{lead.raw.name}</button><p className="text-xs text-slate-500 mt-1">{lead.raw.category || 'No type'} · {lead.raw.city || lead.raw.searchCityContext || 'City not known'}</p><p className="text-[12px] text-slate-500 mt-1">{dispositionLabel(lead.disposition)} · {score != null ? `Score ${score}/100` : 'Not scored'} · {contactGrade(lead.contactability).label}</p></div>
          <div className="flex items-center gap-2 shrink-0"><button type="button" disabled={busy} onClick={() => { setRejectingId(lead.id); setRejectReason(''); }} className="px-3 py-1.5 rounded-lg text-xs font-semibold text-rose-700 bg-rose-50 border border-rose-200 hover:bg-rose-100 disabled:opacity-50"><XCircle className="w-3.5 h-3.5 inline mr-1" />Reject</button><button type="button" disabled={busy || Boolean(blocker)} title={blocker || undefined} onClick={() => void decide(lead, 'approve')} className="px-3 py-1.5 rounded-lg text-xs font-semibold text-white bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50">{busy ? 'Saving…' : <><CheckCircle2 className="w-3.5 h-3.5 inline mr-1" />Approve message</>}</button></div>
          {blocker && <p className="basis-full text-[12px] text-amber-700 dark:text-amber-300">{blocker}</p>}
          {rejectingId === lead.id && <form className="basis-full flex flex-wrap items-center gap-2" onSubmit={(event) => { event.preventDefault(); void decide(lead, 'reject'); }}>
            <input autoFocus value={rejectReason} onChange={(event) => setRejectReason(event.target.value)} aria-label="Why is this lead not a fit?" placeholder="Why is it not a fit? (optional)" className="min-w-0 flex-1 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 py-1.5 text-[13px]" />
            <button type="button" onClick={() => setRejectingId(null)} className="px-3 py-1.5 text-xs font-semibold text-slate-600 dark:text-slate-300">Cancel</button>
            <button type="submit" disabled={busy} className="rounded-lg bg-rose-600 px-3 py-1.5 text-xs font-semibold text-white disabled:opacity-50">Reject lead</button>
          </form>}
        </div>;
      })}</div>}
    </section>
  );
};
