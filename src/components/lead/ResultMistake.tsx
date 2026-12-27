import React, { useEffect, useState } from 'react';
import { apiClient } from '../../lib/apiClient';
import { statusLabel } from '../../lib/labels';
import type { LeadRecord, ResultUndo } from '../../types';

/** Says since when a lead stands at its result, and takes a wrong one back. */
export const ResultMistake: React.FC<{ lead: LeadRecord; onUndone: (lead: LeadRecord) => void }> = ({ lead, onUndone }) => {
  const [undo, setUndo] = useState<ResultUndo | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let current = true;
    apiClient.get<{ undo: ResultUndo | null }>(`/api/leads/${lead.id}/undo-result`)
      .then((answer) => { if (current) setUndo(answer.undo); })
      .catch(() => { if (current) setUndo(null); });
    return () => { current = false; };
  }, [lead.id, lead.status, lead.updatedAt]);

  if (!undo || undo.status !== lead.status) return null;

  const takeBack = async () => {
    setBusy(true);
    setError(null);
    try {
      onUndone(await apiClient.post<LeadRecord>(`/api/leads/${lead.id}/undo-result`, { status: undo.status }));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'This could not be taken back.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-2 rounded-xl border border-[#E6E0D4] bg-[#FAF8F4] p-3 text-[12.5px] text-[#58524A] dark:border-[#30363d] dark:bg-[#0d1117] dark:text-[#c9d1d9]">
      <p>
        <strong className="text-[#2C2924] dark:text-[#f0f6fc]">{statusLabel(undo.status)}</strong>
        {undo.at && ` since ${new Date(undo.at).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })}`}
        {undo.reason && !undo.blocked && `. Saved reason: ${undo.reason}`}
      </p>
      {undo.blocked ? <p>{undo.blocked}</p> : (
        <>
          <button type="button" onClick={() => void takeBack()} disabled={busy} className="w-full rounded-lg border border-[#A85F4F] px-3 py-2 text-[12.5px] font-medium text-[#A85F4F] transition-colors hover:bg-[#F8ECE8] disabled:opacity-50 dark:border-[#ff7b72] dark:text-[#ff7b72] dark:hover:bg-[#21262d] cursor-pointer">
            {busy ? 'Taking it back…' : `A mistake? Take back “${statusLabel(undo.status)}”`}
          </button>
          <p>
            The lead goes back to “{statusLabel(undo.back)}”.
            {undo.reason && ' It also leaves the do-not-contact list, and an answer that you wrote down for it is deleted.'}
            {undo.forgetsContact && ' The app then counts this business as not contacted.'}
          </p>
        </>
      )}
      {error && <p role="alert" className="font-medium text-[#A85F4F] dark:text-[#ff7b72]">{error}</p>}
    </div>
  );
};
