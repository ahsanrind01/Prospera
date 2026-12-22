import React, { useState, useEffect } from 'react';
import {
  BarChart3,
  TrendingUp,
  AlertTriangle,
  CheckCircle2,
  Layers,
  Globe,
  Instagram,
  Facebook,
  Bot,
  Filter,
} from 'lucide-react';
import { apiClient } from '../../lib/apiClient';
import { Notice } from './Notice';
import { humanize } from '../../lib/labels';
import { CalibrationReport, CalibrationStat } from '../../types';

export const ModePerformanceBoard: React.FC = () => {
  const [loadError, setLoadError] = useState<string | null>(null);
  const [report, setReport] = useState<CalibrationReport | null>(null);
  const [loading, setLoading] = useState(true);

  const fetchPerformance = async () => {
    setLoading(true);
    try {
      const reports = await apiClient.get<CalibrationReport[]>('/api/calibration/reports');
      if (reports && reports.length > 0) {
        setReport(reports[0]);
      } else {
        // Trigger calculation if none exists
        const generated = await apiClient.post<CalibrationReport>('/api/calibration/recompute', {
          windowDays: 60,
        });
        setReport(generated);
      }
      setLoadError(null);
    } catch (err) {
      setLoadError(err instanceof Error && err.message ? `Could not load performance metrics. ${err.message}` : 'Could not load performance metrics.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchPerformance();
  }, []);

  // Never manufacture conversion data. Until real, non-simulated outreach is
  // recorded, the board must remain empty and explicitly say why.
  const modeStats = report?.stats.filter((s) => s.dimension === 'mode') || [];

  const modeLabel = (mode: string) => (mode === 'ai_agent' ? 'AI assistant' : humanize(mode));

  const getModeIcon = (mode: string) => {
    switch (mode) {
      case 'website':
        return <Globe className="w-4 h-4 text-blue-500" />;
      case 'instagram':
        return <Instagram className="w-4 h-4 text-pink-500" />;
      case 'facebook':
        return <Facebook className="w-4 h-4 text-indigo-500" />;
      case 'ai_agent':
        return <Bot className="w-4 h-4 text-emerald-500" />;
      default:
        return <Layers className="w-4 h-4 text-slate-500" />;
    }
  };

  return (
    <div className="space-y-6">
      <Notice message={loadError} />
      <div>
        <h2 className="text-xl font-bold text-slate-900 dark:text-white flex items-center gap-2">
          <BarChart3 className="w-6 h-6 text-indigo-600 dark:text-indigo-400" />
          Which way of finding leads works best
        </h2>
        <p className="text-sm text-slate-500 dark:text-slate-400 mt-1">
          Compares the search types by how many leads replied and became customers.
        </p>
        {!loading && !loadError && modeStats.length === 0 && (
          <div className="mt-3 rounded-xl border-2 border-amber-400 bg-amber-50 px-4 py-3 text-sm font-semibold text-amber-900 dark:border-amber-500 dark:bg-amber-950/40 dark:text-amber-200">
            Nothing to compare yet. Contact some leads and record what happened, and the results show up here.
          </div>
        )}
      </div>

      {modeStats.length > 0 && <>
      {/* SVG Comparison Chart */}
      <div className="bg-white dark:bg-slate-900 p-6 rounded-2xl border border-slate-200 dark:border-slate-800 shadow-sm space-y-4">
        <h3 className="text-sm font-bold text-slate-900 dark:text-white flex items-center gap-2">
          <TrendingUp className="w-4 h-4 text-indigo-500" />
          Share of leads that became customers
        </h3>

        <div className="w-full min-h-48 flex items-end justify-between gap-6 pt-8 pb-4 px-8 bg-slate-50 dark:bg-slate-950/60 rounded-xl border border-slate-100 dark:border-slate-800 relative">
          {modeStats.map((st) => {
            const winRatePct = Math.round((st.winRate || 0) * 100);
            const lowerBoundPct = Math.round((st.winRateLowerBound || 0) * 100);
            const barHeight = Math.max(2, winRatePct * 3.5); // scale height

            return (
              <div key={st.key} className="flex-1 flex flex-col items-center h-full justify-end group">
                <div className="text-xs font-bold text-indigo-600 dark:text-indigo-400 mb-1">
                  {winRatePct}%
                </div>

                {/* Bar */}
                <div className="w-full max-w-[60px] relative flex flex-col items-center">
                  <div
                    style={{ height: `${barHeight}px` }}
                    className="w-full bg-gradient-to-t from-indigo-600 to-indigo-400 dark:from-indigo-700 dark:to-indigo-500 rounded-t-lg shadow-sm group-hover:brightness-110 transition relative"
                  >
                    {/* Wilson Lower Bound Error Bar Tick */}
                    <div
                      style={{ bottom: `${lowerBoundPct * 3.5}px` }}
                      className="absolute left-0 right-0 border-b-2 border-amber-300 dark:border-amber-400 flex justify-center"
                      title={`Very likely at least ${lowerBoundPct}%`}
                    >
                      <span className="text-[11px] bg-black text-amber-300 px-1 py-0.2 rounded -translate-y-4 font-mono opacity-0 group-hover:opacity-100 transition">
                        at least {lowerBoundPct}%
                      </span>
                    </div>
                  </div>
                </div>

                <div className="mt-3 flex items-center gap-1 text-xs font-semibold text-slate-700 dark:text-slate-300">
                  {getModeIcon(st.key)}
                  {modeLabel(st.key)}
                </div>
              </div>
            );
          })}
        </div>
      </div>

      {/* Breakdown Table */}
      <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 overflow-hidden shadow-sm">
        <table className="w-full text-left text-xs">
          <thead className="bg-slate-50 dark:bg-slate-950/80 border-b border-slate-200 dark:border-slate-800 text-slate-500 font-semibold ">
            <tr>
              <th className="py-3 px-4">Search type</th>
              <th className="py-3 px-4 text-center">Leads</th>
              <th className="py-3 px-4 text-center">Replied</th>
              <th className="py-3 px-4 text-center">Won</th>
              <th className="py-3 px-4 text-center">Replied, %</th>
              <th className="py-3 px-4 text-center">Won, %</th>
              <th className="py-3 px-4 text-center">Very likely at least</th>
              <th className="py-3 px-4 text-center">Enough data?</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
            {modeStats.map((st) => (
              <tr key={st.key} className="hover:bg-slate-50/50 dark:hover:bg-slate-800/40">
                <td className="py-3 px-4 font-bold text-slate-900 dark:text-white flex items-center gap-2">
                  {getModeIcon(st.key)}
                  {modeLabel(st.key)}
                </td>
                <td className="py-3 px-4 text-center text-slate-700 dark:text-slate-300 font-semibold">{st.contacted}</td>
                <td className="py-3 px-4 text-center text-slate-700 dark:text-slate-300">{st.replied}</td>
                <td className="py-3 px-4 text-center font-bold text-emerald-600 dark:text-emerald-400">{st.won}</td>
                <td className="py-3 px-4 text-center font-semibold text-slate-900 dark:text-white">
                  {st.replyRate != null ? `${(st.replyRate * 100).toFixed(1)}%` : '—'}
                </td>
                <td className="py-3 px-4 text-center font-bold text-indigo-600 dark:text-indigo-400">
                  {st.winRate != null ? `${(st.winRate * 100).toFixed(1)}%` : '—'}
                </td>
                <td className="py-3 px-4 text-center font-mono text-amber-600 dark:text-amber-400">
                  {st.winRateLowerBound != null ? `${(st.winRateLowerBound * 100).toFixed(1)}%` : '—'}
                </td>
                <td className="py-3 px-4 text-center">
                  {st.sufficientSample ? (
                    <span className="px-2 py-0.5 bg-emerald-50 dark:bg-emerald-950 text-emerald-600 text-[11px] font-bold rounded-full">
                      Yes
                    </span>
                  ) : (
                    <span className="px-2 py-0.5 bg-amber-50 dark:bg-amber-950 text-amber-600 text-[11px] font-bold rounded-full flex items-center justify-center gap-1">
                      <AlertTriangle className="w-3 h-3" />
                      Not yet (under 30)
                    </span>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      </>}
    </div>
  );
};
