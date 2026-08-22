import React from 'react';
import { AlertTriangle, CheckCircle2, XCircle, RotateCcw, X, ShieldAlert, Sparkles, Send, Trash2, Check } from 'lucide-react';
import { LeadRecord } from '../types';

export interface BulkPreflightDialogProps {
  isOpen: boolean;
  action: 'approve' | 'reject' | 'send';
  eligible: Array<{ lead: LeadRecord }>;
  blocked: Array<{ lead: LeadRecord; reason: string }>;
  rejectionReason: string;
  onRejectionReasonChange: (val: string) => void;
  useGenericRejection: boolean;
  onToggleGenericRejection: (val: boolean) => void;
  onConfirm: () => void;
  onCancel: () => void;
  busy?: boolean;
}

export interface BulkResultItem {
  id: string;
  leadName: string;
  status: 'succeeded' | 'blocked' | 'conflict' | 'failed';
  error?: string;
  updatedLead?: LeadRecord;
}

export interface BulkResultReportDialogProps {
  isOpen: boolean;
  action: 'approve' | 'reject' | 'send';
  results: BulkResultItem[];
  onRetryFailed?: (failedIds: string[]) => void;
  onClose: () => void;
}

export const BulkPreflightDialog: React.FC<BulkPreflightDialogProps> = ({
  isOpen,
  action,
  eligible,
  blocked,
  rejectionReason,
  onRejectionReasonChange,
  useGenericRejection,
  onToggleGenericRejection,
  onConfirm,
  onCancel,
  busy,
}) => {
  if (!isOpen) return null;

  const total = eligible.length + blocked.length;
  const canProceed =
    eligible.length > 0 &&
    (action !== 'reject' || useGenericRejection || rejectionReason.trim().length > 0);

  const actionTitle =
    action === 'approve'
      ? 'Bulk Approve Outreach'
      : action === 'reject'
      ? 'Bulk Reject Leads'
      : 'Bulk Simulated Dispatch';

  return (
    <div
      role="presentation"
      className="fixed inset-0 z-50 overflow-y-auto bg-black/60 backdrop-blur-xs flex items-center justify-center p-4"
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="bulk-preflight-title"
        className="w-full max-w-2xl rounded-3xl bg-white dark:bg-[#161b22] border border-[#E6E0D4] dark:border-[#30363d] shadow-2xl overflow-hidden flex flex-col max-h-[85vh] text-[#2C2924] dark:text-[#f0f6fc]"
      >
        {/* Header */}
        <div className="p-5 border-b border-[#EAE4D9] dark:border-[#30363d] flex items-center justify-between">
          <div className="flex items-center gap-3">
            <div
              className={`h-10 w-10 rounded-2xl flex items-center justify-center border ${
                action === 'approve'
                  ? 'bg-[#E9F0E9] text-[#3F5A45] border-[#CDDCC9]'
                  : action === 'reject'
                  ? 'bg-[#FFF4F1] text-[#A85F4F] border-[#E7B8B0]'
                  : 'bg-[#E9EEF2] text-[#405B73] border-[#CAD8E2]'
              }`}
            >
              {action === 'approve' && <Check className="h-5 w-5" />}
              {action === 'reject' && <Trash2 className="h-5 w-5" />}
              {action === 'send' && <Send className="h-5 w-5" />}
            </div>
            <div>
              <h2 id="bulk-preflight-title" className="text-[17px] font-serif font-semibold">
                {actionTitle}
              </h2>
              <p className="text-[11.5px] text-[#8C8478]">
                Preflight verification for {total} selected {total === 1 ? 'lead' : 'leads'}
              </p>
            </div>
          </div>
          <button
            onClick={onCancel}
            className="p-1.5 rounded-full hover:bg-[#F4F1EA] dark:hover:bg-[#30363d] text-[#8C8478] hover:text-[#2C2924] transition-colors"
            aria-label="Close dialog"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        {/* Content Body */}
        <div className="p-5 overflow-y-auto space-y-4 text-[12.5px]">
          {/* Counts Overview Banner */}
          <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
            <div className="rounded-xl border border-[#E6E0D4] dark:border-[#30363d] bg-[#FAF8F4] dark:bg-[#0d1117] p-3 text-center">
              <span className="text-[10.5px] text-[#8C8478] block">Total Selected</span>
              <strong className="text-lg">{total}</strong>
            </div>
            <div className="rounded-xl border border-[#CDDCC9] dark:border-[rgba(46,160,67,0.35)] bg-[#E9F0E9] dark:bg-[rgba(46,160,67,0.12)] p-3 text-center text-[#3F5A45] dark:text-[#7ee787]">
              <span className="text-[10.5px] block">Eligible to Proceed</span>
              <strong className="text-lg">{eligible.length}</strong>
            </div>
            <div className="rounded-xl border border-[#E7B8B0] dark:border-[rgba(248,81,73,0.35)] bg-[#FFF4F1] dark:bg-[rgba(248,81,73,0.12)] p-3 text-center text-[#A85F4F] dark:text-[#ff7b72] col-span-2 sm:col-span-1">
              <span className="text-[10.5px] block">Blocked by Preflight</span>
              <strong className="text-lg">{blocked.length}</strong>
            </div>
          </div>

          {/* Rejection Reason Requirements (for Bulk Reject) */}
          {action === 'reject' && (
            <div className="rounded-2xl border border-[#E6E0D4] dark:border-[#30363d] bg-[#FAF8F4] dark:bg-[#0d1117] p-4 space-y-3">
              <span className="font-semibold text-[12px] block">Rejection Reason Requirement</span>
              <div className="space-y-2">
                <input
                  disabled={useGenericRejection}
                  value={rejectionReason}
                  onChange={(e) => onRejectionReasonChange(e.target.value)}
                  placeholder="Enter a shared rejection reason (e.g., 'Outside target radius' or 'Category mismatch')"
                  className="w-full rounded-xl border border-[#E6E0D4] dark:border-[#30363d] bg-white dark:bg-[#161b22] px-3 py-2 text-[12px] disabled:opacity-50"
                />
                <label className="flex items-center gap-2 text-[11.5px] text-[#58524A] dark:text-[#c9d1d9] cursor-pointer">
                  <input
                    type="checkbox"
                    checked={useGenericRejection}
                    onChange={(e) => onToggleGenericRejection(e.target.checked)}
                    className="rounded accent-[#5B7F63]"
                  />
                  <span>Use standard "Generic bulk operator rejection" note</span>
                </label>
              </div>
            </div>
          )}

          {/* Blocked Leads Section */}
          {blocked.length > 0 && (
            <div className="space-y-2">
              <span className="font-semibold text-[12px] text-[#A85F4F] flex items-center gap-1.5">
                <AlertTriangle className="h-4 w-4" /> Blocked Candidates ({blocked.length})
              </span>
              <div className="rounded-2xl border border-[#E7B8B0] dark:border-[rgba(248,81,73,0.35)] bg-[#FFF4F1] dark:bg-[rgba(248,81,73,0.08)] p-3 space-y-2 max-h-48 overflow-y-auto custom-scrollbar">
                {blocked.map((item, idx) => (
                  <div
                    key={idx}
                    className="flex items-start justify-between gap-3 text-[11.5px] border-b border-[#F5D8D3] dark:border-[#30363d] pb-1.5 last:border-0 last:pb-0"
                  >
                    <div>
                      <strong className="text-[#2C2924] dark:text-[#f0f6fc]">{item.lead.raw.name}</strong>
                      <p className="text-[10.5px] text-[#8C8478]">{item.lead.raw.city || item.lead.raw.address}</p>
                    </div>
                    <span className="text-[11px] font-medium text-[#A85F4F] dark:text-[#ff7b72] shrink-0 text-right">
                      {item.reason}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Eligible Leads Sample */}
          {eligible.length > 0 && (
            <div className="space-y-2">
              <span className="font-semibold text-[12px] text-[#3F5A45] flex items-center gap-1.5">
                <CheckCircle2 className="h-4 w-4" /> Verified Eligible ({eligible.length})
              </span>
              <div className="rounded-2xl border border-[#CDDCC9] dark:border-[rgba(46,160,67,0.35)] bg-[#FAF8F4] dark:bg-[#0d1117] p-3 space-y-1.5 max-h-40 overflow-y-auto custom-scrollbar">
                {eligible.map((item, idx) => (
                  <div key={idx} className="flex items-center justify-between text-[11.5px]">
                    <span className="text-[#2C2924] dark:text-[#f0f6fc] truncate">{item.lead.raw.name}</span>
                    <span className="text-[10.5px] text-[#8C8478] capitalize">
                      {item.lead.priority || 'P3'} · Score {item.lead.finalScore ?? item.lead.scoring?.score ?? '—'}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>

        {/* Footer Actions */}
        <div className="p-4 border-t border-[#EAE4D9] dark:border-[#30363d] bg-[#FAF8F4] dark:bg-[#0d1117] flex items-center justify-between gap-3">
          <button
            type="button"
            onClick={onCancel}
            className="px-4 py-2 rounded-xl text-[12px] font-medium text-[#58524A] hover:bg-[#EAE4D9] transition-colors"
          >
            Cancel
          </button>
          <button
            type="button"
            disabled={!canProceed || busy}
            onClick={onConfirm}
            className={`px-5 py-2 rounded-xl text-[12px] font-medium text-white shadow-xs transition-colors flex items-center gap-1.5 disabled:opacity-40 disabled:cursor-not-allowed ${
              action === 'reject'
                ? 'bg-[#A85F4F] hover:bg-[#8F4E40]'
                : action === 'send'
                ? 'bg-[#5C7690] hover:bg-[#48637F]'
                : 'bg-[#5B7F63] hover:bg-[#4B6B53]'
            }`}
          >
            {busy ? (
              <span>Executing ({eligible.length})...</span>
            ) : (
              <span>Proceed with {eligible.length} {eligible.length === 1 ? 'Lead' : 'Leads'}</span>
            )}
          </button>
        </div>
      </div>
    </div>
  );
};

export const BulkResultReportDialog: React.FC<BulkResultReportDialogProps> = ({
  isOpen,
  action,
  results,
  onRetryFailed,
  onClose,
}) => {
  if (!isOpen) return null;

  const succeeded = results.filter((r) => r.status === 'succeeded');
  const failed = results.filter((r) => r.status === 'failed' || r.status === 'conflict');
  const blocked = results.filter((r) => r.status === 'blocked');

  return (
    <div
      role="presentation"
      className="fixed inset-0 z-50 overflow-y-auto bg-black/60 backdrop-blur-xs flex items-center justify-center p-4"
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="bulk-result-title"
        className="w-full max-w-2xl rounded-3xl bg-white dark:bg-[#161b22] border border-[#E6E0D4] dark:border-[#30363d] shadow-2xl overflow-hidden flex flex-col max-h-[85vh] text-[#2C2924] dark:text-[#f0f6fc]"
      >
        {/* Header */}
        <div className="p-5 border-b border-[#EAE4D9] dark:border-[#30363d] flex items-center justify-between">
          <div>
            <h2 id="bulk-result-title" className="text-[17px] font-serif font-semibold">
              Bulk Operation Results
            </h2>
            <p className="text-[11.5px] text-[#8C8478]">
              {results.length} total operations processed
            </p>
          </div>
          <button
            onClick={onClose}
            className="p-1.5 rounded-full hover:bg-[#F4F1EA] dark:hover:bg-[#30363d] text-[#8C8478] hover:text-[#2C2924] transition-colors"
            aria-label="Close dialog"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        {/* Content Body */}
        <div className="p-5 overflow-y-auto space-y-4 text-[12.5px]">
          {/* Summary stats */}
          <div className="grid grid-cols-3 gap-2">
            <div className="rounded-xl border border-[#CDDCC9] bg-[#E9F0E9] dark:bg-[rgba(46,160,67,0.12)] p-3 text-center text-[#3F5A45] dark:text-[#7ee787]">
              <span className="text-[10.5px] block">Succeeded</span>
              <strong className="text-lg">{succeeded.length}</strong>
            </div>
            <div className="rounded-xl border border-[#E7B8B0] bg-[#FFF4F1] dark:bg-[rgba(248,81,73,0.12)] p-3 text-center text-[#A85F4F] dark:text-[#ff7b72]">
              <span className="text-[10.5px] block">Failed / Conflict</span>
              <strong className="text-lg">{failed.length}</strong>
            </div>
            <div className="rounded-xl border border-[#E6E0D4] bg-[#FAF8F4] dark:bg-[#0d1117] p-3 text-center text-[#8C8478]">
              <span className="text-[10.5px] block">Blocked</span>
              <strong className="text-lg">{blocked.length}</strong>
            </div>
          </div>

          {/* Itemized Results List */}
          <div className="rounded-2xl border border-[#E6E0D4] dark:border-[#30363d] bg-[#FAF8F4] dark:bg-[#0d1117] p-3 space-y-2 max-h-72 overflow-y-auto custom-scrollbar">
            {results.map((item) => (
              <div
                key={item.id}
                className="flex items-center justify-between gap-3 text-[11.5px] border-b border-[#F0EBE0] dark:border-[#30363d] pb-2 last:border-0 last:pb-0"
              >
                <div className="min-w-0 flex-1">
                  <span className="font-medium text-[#2C2924] dark:text-[#f0f6fc] truncate block">
                    {item.leadName}
                  </span>
                  {item.error && (
                    <span className="text-[10.5px] text-[#A85F4F] dark:text-[#ff7b72] block">
                      {item.error}
                    </span>
                  )}
                </div>
                <span
                  className={`rounded-full px-2.5 py-0.5 text-[10.5px] font-medium capitalize shrink-0 ${
                    item.status === 'succeeded'
                      ? 'bg-[#E9F0E9] text-[#3F5A45] dark:bg-[rgba(46,160,67,0.16)] dark:text-[#7ee787]'
                      : item.status === 'conflict'
                      ? 'bg-[#EFE9F0] text-[#7A6683] dark:bg-[rgba(163,113,247,0.12)] dark:text-[#d2a8ff]'
                      : item.status === 'failed'
                      ? 'bg-[#FFF4F1] text-[#A85F4F] dark:bg-[rgba(248,81,73,0.16)] dark:text-[#ff7b72]'
                      : 'bg-[#FAF8F4] text-[#8C8478]'
                  }`}
                >
                  {item.status}
                </span>
              </div>
            ))}
          </div>
        </div>

        {/* Footer */}
        <div className="p-4 border-t border-[#EAE4D9] dark:border-[#30363d] bg-[#FAF8F4] dark:bg-[#0d1117] flex items-center justify-between gap-3">
          {failed.length > 0 && onRetryFailed ? (
            <button
              type="button"
              onClick={() => onRetryFailed(failed.map((f) => f.id))}
              className="px-4 py-2 rounded-xl text-[12px] font-medium bg-[#FAF8F4] dark:bg-[#21262d] border border-[#E6E0D4] dark:border-[#30363d] text-[#58524A] dark:text-[#c9d1d9] hover:bg-[#EAE4D9] transition-colors flex items-center gap-1.5"
            >
              <RotateCcw className="h-3.5 w-3.5" /> Retry Failed ({failed.length})
            </button>
          ) : (
            <div />
          )}
          <button
            type="button"
            onClick={onClose}
            className="px-5 py-2 rounded-xl text-[12px] font-medium bg-[#5B7F63] hover:bg-[#4B6B53] text-white transition-colors"
          >
            Done
          </button>
        </div>
      </div>
    </div>
  );
};
