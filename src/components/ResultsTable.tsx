import React from 'react';
import { rateRange, type Results } from '../../lib/telemetry/results';

/** Below this many contacted businesses a percentage is mostly luck, so the table shows none. */
export const ENOUGH = 30;
const percent = (rate: number) => `${(rate * 100).toFixed(rate > 0 && rate < 0.1 ? 1 : 0)}%`;

/** The same columns and the same counting for every question about what works. */
export const ResultsTable: React.FC<{ label: string; rows: Results[]; name?: (key: string) => string }> = ({ label, rows, name = (key) => key }) => (
  <div className="overflow-x-auto">
    <table className="w-full text-left text-[12px]">
      <thead>
        <tr className="border-b border-slate-200 text-slate-500 dark:border-slate-700 dark:text-slate-400">
          <th className="px-2 pb-2 font-medium">{label}</th>
          <th className="px-2 pb-2 text-right font-medium">Contacted</th>
          <th className="px-2 pb-2 text-right font-medium">Answered</th>
          <th className="px-2 pb-2 text-right font-medium" title="An answer that was not a no">Good answers</th>
          <th className="px-2 pb-2 text-right font-medium">Meetings</th>
          <th className="px-2 pb-2 text-right font-medium">Won</th>
          <th className="px-2 pb-2 text-right font-medium">Good answers, %</th>
          <th className="px-2 pb-2 text-right font-medium" title="With few answers, chance decides a lot. The real rate lies in this range.">Real rate</th>
        </tr>
      </thead>
      <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
        {rows.filter((row) => row.contacted > 0).map((row) => {
          const range = rateRange(row.good, row.contacted);
          const few = row.contacted < ENOUGH;
          return (
            <tr key={row.key} className={few ? 'text-slate-500 dark:text-slate-400' : 'text-slate-800 dark:text-slate-100'}>
              <td className="px-2 py-2.5 font-semibold">{name(row.key)}</td>
              <td className="px-2 py-2.5 text-right">{row.contacted}</td>
              <td className="px-2 py-2.5 text-right">{row.answered}</td>
              <td className="px-2 py-2.5 text-right">{row.good}</td>
              <td className="px-2 py-2.5 text-right">{row.meetings}</td>
              <td className="px-2 py-2.5 text-right">{row.won}</td>
              <td className="px-2 py-2.5 text-right font-semibold">{few ? '–' : percent(row.good / row.contacted)}</td>
              <td className="px-2 py-2.5 text-right" title={few ? `Too few to judge: fewer than ${ENOUGH} contacted` : undefined}>
                {few ? 'Too few' : `${percent(range.low)} to ${percent(range.high)}`}
              </td>
            </tr>
          );
        })}
      </tbody>
    </table>
  </div>
);
