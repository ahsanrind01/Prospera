import React, { useMemo } from 'react';
import { BarChart3 } from 'lucide-react';
import { wasContacted } from '../../../lib/leadEngine/leadStateMachine';
import { serviceById, serviceOf } from '../../../lib/leadEngine/services';
import { findTrade } from '../../../lib/leadEngine/trades';
import { resultsBy } from '../../../lib/telemetry/results';
import type { LeadRecord } from '../../types';
import { readable } from '../../lib/labels';
import { ENOUGH, ResultsTable } from '../ResultsTable';

const CARD = 'rounded-2xl border border-slate-200 bg-white p-5 shadow-sm dark:border-slate-800 dark:bg-slate-900 space-y-3';

/** Which service, which reason to write and which trade bring good answers. Only businesses that got a message count. */
export const WhatWorks: React.FC<{ leads: LeadRecord[] }> = ({ leads }) => {
  const { services, reasons, trades } = useMemo(() => {
    const contacted = leads.filter(wasContacted);
    return {
      services: resultsBy(contacted, (lead) => [serviceById(serviceOf(lead))?.name || 'No service, only a question']),
      reasons: resultsBy(contacted, (lead) => [readable(lead.decisionSummary?.door) || 'No reason saved']),
      trades: resultsBy(contacted, (lead) => [(findTrade(lead.raw.category) || findTrade(lead.raw.requestedCategory))?.name || lead.raw.category || 'Unknown trade']),
    };
  }, [leads]);

  return (
    <div className="space-y-5">
      <div>
        <h2 className="flex items-center gap-2 text-xl font-bold text-slate-900 dark:text-white">
          <BarChart3 className="h-6 w-6 text-indigo-600 dark:text-indigo-400" />
          What works
        </h2>
        <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">Which emails bring good answers. A good answer is any answer that is not a no.</p>
      </div>
      {reasons.length === 0 ? (
        <div className="rounded-xl border-2 border-amber-400 bg-amber-50 px-4 py-3 text-sm font-semibold text-amber-900 dark:border-amber-500 dark:bg-amber-950/40 dark:text-amber-200">
          Nothing to compare yet. Contact some leads and write down what they answer, and the results show up here.
        </div>
      ) : (
        <>
          {[...services, ...reasons, ...trades].some((row) => row.contacted < ENOUGH) && (
            <p className="text-[13px] text-slate-600 dark:text-slate-300">Rows in grey have fewer than {ENOUGH} contacted businesses. That is too few to judge, so write about one or two services and one trade until there are more.</p>
          )}
          <div className={CARD}>
            <h3 className="text-sm font-bold text-slate-900 dark:text-white">By service</h3>
            <ResultsTable label="Service" rows={services} />
          </div>
          <div className={CARD}>
            <h3 className="text-sm font-bold text-slate-900 dark:text-white">By reason to write</h3>
            <ResultsTable label="Reason" rows={reasons} />
          </div>
          <div className={CARD}>
            <h3 className="text-sm font-bold text-slate-900 dark:text-white">By trade</h3>
            <ResultsTable label="Trade" rows={trades} />
          </div>
        </>
      )}
    </div>
  );
};
