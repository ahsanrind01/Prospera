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
import { CalibrationReport, CalibrationStat } from '../../types';

export const ModePerformanceBoard: React.FC = () => {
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
    } catch (err) {
      console.error('Failed to load performance metrics:', err);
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
      <div>
        <h2 className="text-xl font-bold text-slate-900 dark:text-white flex items-center gap-2">
          <BarChart3 className="w-6 h-6 text-indigo-600 dark:text-indigo-400" />
          Lead Gen Mode Experiment Board
        </h2>
        <p className="text-sm text-slate-500 dark:text-slate-400 mt-1">
          Real-world conversion rates across Lead Gen Modes calibrated via Wilson 95% score bounds.
        </p>
        {modeStats.length === 0 && (
          <div className="mt-3 rounded-xl border-2 border-amber-400 bg-amber-50 px-4 py-3 text-sm font-semibold text-amber-900 dark:border-amber-500 dark:bg-amber-950/40 dark:text-amber-200">
            No measured outreach data yet. Conversion rates and Wilson bounds are intentionally hidden until real, non-simulated attempts are logged.
          </div>
        )}
      </div>

      {/* SVG Comparison Chart */}
      <div className="bg-white dark:bg-slate-900 p-6 rounded-2xl border border-slate-200 dark:border-slate-800 shadow-sm space-y-4">
        <h3 className="text-sm font-bold text-slate-900 dark:text-white flex items-center gap-2">
          <TrendingUp className="w-4 h-4 text-indigo-500" />
          Win Rate Comparison with Wilson 95% Confidence Bounds
        </h3>

        <div className="w-full min-h-64 flex items-end justify-between gap-6 pt-8 pb-4 px-8 bg-slate-50 dark:bg-slate-950/60 rounded-xl border border-slate-100 dark:border-slate-800 relative">
          {modeStats.length === 0 && <div className="w-full text-center text-sm text-slate-500 dark:text-slate-400">Awaiting measured data</div>}
          {modeStats.map((st) => {
            const winRatePct = Math.round((st.winRate || 0) * 100);
            const lowerBoundPct = Math.round((st.winRateLowerBound || 0) * 100);
            const barHeight = Math.max(15, winRatePct * 3.5); // scale height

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
                      title={`Wilson 95% Lower Bound: ${lowerBoundPct}%`}
                    >
                      <span className="text-[11px] bg-black text-amber-300 px-1 py-0.2 rounded -translate-y-4 font-mono opacity-0 group-hover:opacity-100 transition">
                        CI: {lowerBoundPct}%
                      </span>
                    </div>
                  </div>
                </div>

                <div className="mt-3 flex items-center gap-1 text-xs font-semibold text-slate-700 dark:text-slate-300 capitalize">
                  {getModeIcon(st.key)}
                  {st.key}
                </div>
              </div>
            );
          })}
        </div>
      </div>

      {/* Breakdown Table */}
      <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 overflow-hidden shadow-sm">
        <table className="w-full text-left text-xs">
          <thead className="bg-slate-50 dark:bg-slate-950/80 border-b border-slate-200 dark:border-slate-800 text-slate-500 font-semibold uppercase tracking-wider">
            <tr>
              <th className="py-3 px-4">Lead Gen Mode</th>
              <th className="py-3 px-4 text-center">Contacted</th>
              <th className="py-3 px-4 text-center">Replied</th>
              <th className="py-3 px-4 text-center">Won</th>
              <th className="py-3 px-4 text-center">Reply Rate</th>
              <th className="py-3 px-4 text-center">Win Rate (Observed)</th>
              <th className="py-3 px-4 text-center">Wilson 95% Lower Bound</th>
              <th className="py-3 px-4 text-center">Sample Status</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
            {modeStats.map((st) => (
              <tr key={st.key} className="hover:bg-slate-50/50 dark:hover:bg-slate-800/40">
                <td className="py-3 px-4 font-bold text-slate-900 dark:text-white flex items-center gap-2 capitalize">
                  {getModeIcon(st.key)}
                  {st.key}
                </td>
                <td className="py-3 px-4 text-center text-slate-700 dark:text-slate-300 font-semibold">{st.contacted}</td>
                <td className="py-3 px-4 text-center text-slate-700 dark:text-slate-300">{st.replied}</td>
                <td className="py-3 px-4 text-center font-bold text-emerald-600 dark:text-emerald-400">{st.won}</td>
                <td className="py-3 px-4 text-center font-semibold text-slate-900 dark:text-white">
                  {st.replyRate ? `${(st.replyRate * 100).toFixed(1)}%` : '—'}
                </td>
                <td className="py-3 px-4 text-center font-bold text-indigo-600 dark:text-indigo-400">
                  {st.winRate ? `${(st.winRate * 100).toFixed(1)}%` : '—'}
                </td>
                <td className="py-3 px-4 text-center font-mono text-amber-600 dark:text-amber-400">
                  {st.winRateLowerBound ? `${(st.winRateLowerBound * 100).toFixed(1)}%` : '—'}
                </td>
                <td className="py-3 px-4 text-center">
                  {st.sufficientSample ? (
                    <span className="px-2 py-0.5 bg-emerald-50 dark:bg-emerald-950 text-emerald-600 text-[11px] font-bold rounded-full">
                      Sufficient (n≥30)
                    </span>
                  ) : (
                    <span className="px-2 py-0.5 bg-amber-50 dark:bg-amber-950 text-amber-600 text-[11px] font-bold rounded-full flex items-center justify-center gap-1">
                      <AlertTriangle className="w-3 h-3" />
                      Low Sample (n&lt;30)
                    </span>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
};
