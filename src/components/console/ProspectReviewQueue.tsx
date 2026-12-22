import React, { useEffect, useState } from 'react';
import { AlertTriangle, CheckCircle2, ClipboardCheck, Loader2, XCircle } from 'lucide-react';
import { apiClient, leadSchema } from '../../lib/apiClient';
import { LeadRecord } from '../../types';
import { useDocumentVisibility } from '../../lib/useDocumentVisibility';

interface ProspectReviewQueueProps {
  onCountChange?: (count: number) => void;
  onOpenLead?: (leadId: string) => void;
}

export const ProspectReviewQueue: React.FC<ProspectReviewQueueProps> = ({ onCountChange, onOpenLead }) => {
  const [items, setItems] = useState<LeadRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState<string | null>(null);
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
      setError(err?.message || 'Unable to load the prospect review queue.');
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
    let reason: string | undefined;
    if (action === 'reject') {
      reason = window.prompt('Why is this prospect not a fit?', 'Rejected by operator') || undefined;
      if (!reason) return;
    }
    setBusyId(lead.id);
    try {
      const updated = await apiClient.post<LeadRecord>(
        `/api/leads/${lead.id}/${action}`,
        action === 'reject' ? { reason } : undefined,
        { headers: { 'Idempotency-Key': `console:${action}:${lead.id}` } },
        leadSchema as any
      );
      setItems((current) => current.filter((item) => item.id !== lead.id));
      onCountChange?.(Math.max(0, items.length - 1));
      void updated;
    } catch (err: any) {
      setError(err?.message || `Could not ${action} this prospect.`);
    } finally {
      setBusyId(null);
    }
  };

  return (
    <section className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 space-y-4 shadow-sm">
      <div className="flex items-start justify-between gap-4">
        <div>
          <h2 className="text-xl font-bold text-slate-900 dark:text-white flex items-center gap-2"><ClipboardCheck className="w-6 h-6 text-indigo-600 dark:text-indigo-400" />Prospect Review Queue</h2>
          <p className="text-sm text-slate-500 dark:text-slate-400 mt-1">Check the recipient and opening email. Approval does not send a message or record consent.</p>
        </div>
        <span className="px-3 py-1 bg-indigo-50 dark:bg-indigo-900/30 text-indigo-700 dark:text-indigo-300 font-semibold rounded-full text-xs border border-indigo-200 dark:border-indigo-800">{items.length} Pending</span>
      </div>
      {error && <div className="rounded-xl border border-rose-200 bg-rose-50 text-rose-700 px-3 py-2 text-xs flex items-center gap-2"><AlertTriangle className="w-4 h-4" />{error}</div>}
      {loading && items.length === 0 ? <div className="py-10 text-center text-sm text-slate-400"><Loader2 className="w-6 h-6 animate-spin mx-auto mb-2" />Loading prospects…</div> : items.length === 0 ? <div className="py-10 text-center"><CheckCircle2 className="w-10 h-10 mx-auto mb-2 text-emerald-500" /><p className="font-semibold text-slate-800 dark:text-slate-200">Queue is clear</p><p className="text-sm text-slate-500 mt-1">Open a researched lead and choose “Prepare first email for review”.</p></div> : <div className="space-y-3">{items.map((lead) => {
        const score = lead.finalScore ?? lead.raw?.prequalificationScore;
        const busy = busyId === lead.id;
        return <div key={lead.id} className="rounded-xl border border-slate-200 dark:border-slate-800 p-4 flex flex-wrap items-center justify-between gap-4">
          <div className="min-w-0"><button type="button" onClick={() => onOpenLead?.(lead.id)} className="font-semibold text-indigo-700 dark:text-indigo-300 hover:underline truncate text-left">{lead.raw.name}</button><p className="text-xs text-slate-500 mt-1">{lead.raw.category || 'Uncategorized'} · {lead.raw.city || lead.raw.searchCityContext || 'Location needs verification'}</p><p className="text-[11px] text-slate-500 mt-1">{lead.disposition || 'Review required'} · {score != null ? `${score}/100 score` : 'Score unavailable'} · {lead.contactability || 'C0'} contactability</p></div>
          <div className="w-full break-words text-sm text-slate-800 dark:text-slate-100 space-y-2">
            <p>{lead.draft?.recipient} · {lead.draft?.reviewEvidence?.role || 'Check recipient role'}</p>
            {lead.draft?.reviewEvidence && <p className="text-xs">Source · {lead.draft.reviewEvidence.sourceUrl} · {lead.draft.reviewEvidence.confirmedAt.slice(0, 10)}</p>}
            <strong>{lead.draft?.sequence.touch1.subject}</strong>
            <p className="whitespace-pre-wrap">{lead.draft?.sequence.touch1.message}</p>
          </div>
          <div className="flex items-center gap-2 shrink-0"><button type="button" disabled={busy} onClick={() => void decide(lead, 'reject')} className="px-3 py-1.5 rounded-lg text-xs font-semibold text-rose-700 bg-rose-50 border border-rose-200 hover:bg-rose-100 disabled:opacity-50"><XCircle className="w-3.5 h-3.5 inline mr-1" />Reject</button><button type="button" disabled={busy} onClick={() => void decide(lead, 'approve')} className="px-3 py-1.5 rounded-lg text-xs font-semibold text-white bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50">{busy ? 'Saving…' : <><CheckCircle2 className="w-3.5 h-3.5 inline mr-1" />Approve draft</>}</button></div>
        </div>;
      })}</div>}
    </section>
  );
};
