import React from 'react';
import { FileText } from 'lucide-react';

/**
 * The server can create report pages and demo assistants for one lead, but has
 * no endpoint that lists them. Say so instead of showing an empty list.
 */
export const ProofReviewPanel: React.FC = () => (
  <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-10 text-center">
    <FileText className="mx-auto mb-3 h-8 w-8 text-slate-400" />
    <h2 className="text-lg font-semibold text-slate-900 dark:text-white">Reports and demos are not available here yet</h2>
    <p className="mx-auto mt-1.5 max-w-lg text-[13px] text-slate-500 dark:text-slate-400">
      This page will list the website reports and demo assistants made for your leads. That list is not connected yet, so nothing can be shown.
    </p>
  </div>
);
