import React from 'react';
import { AlertTriangle, X } from 'lucide-react';

/** One visible place for a failed load or action, so an error never looks like an empty list. */
export const Notice: React.FC<{ message: string | null; onDismiss?: () => void }> = ({ message, onDismiss }) =>
  message ? (
    <div role="alert" className="flex items-start gap-2 rounded-xl border border-rose-200 dark:border-rose-800 bg-rose-50 dark:bg-rose-950/40 px-3 py-2.5 text-[13px] text-rose-700 dark:text-rose-300">
      <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
      <span className="flex-1">{message}</span>
      {onDismiss && (
        <button type="button" onClick={onDismiss} aria-label="Hide this message" className="shrink-0">
          <X className="h-4 w-4" />
        </button>
      )}
    </div>
  ) : null;
