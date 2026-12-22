import React, { useState, useEffect } from 'react';
import {
  Sliders,
  Sparkles,
  CheckCircle2,
  XCircle,
  TrendingUp,
  RefreshCw,
  UserCheck,
  FileText,
  AlertTriangle,
  ToggleLeft,
  ToggleRight,
} from 'lucide-react';
import { apiClient } from '../../lib/apiClient';
import { Notice } from './Notice';
import { humanize } from '../../lib/labels';
import { CalibrationReport, CaseStudySnippet } from '../../types';

export const CalibrationPanel: React.FC = () => {
  const [loadError, setLoadError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [reports, setReports] = useState<CalibrationReport[]>([]);
  const [activeReport, setActiveReport] = useState<CalibrationReport | null>(null);
  const [activeWeights, setActiveWeights] = useState<Record<string, number>>({});
  const [caseStudies, setCaseStudies] = useState<CaseStudySnippet[]>([]);
  const [loading, setLoading] = useState(true);
  const [operatorName, setOperatorName] = useState('');
  const [recomputing, setRecomputing] = useState(false);
  const [applying, setApplying] = useState(false);

  const fetchCalibrationData = async () => {
    setLoading(true);
    try {
      const reps = await apiClient.get<CalibrationReport[]>('/api/calibration/reports');
      const wts = await apiClient.get<Record<string, number>>('/api/calibration/weights');
      const cs = await apiClient.get<CaseStudySnippet[]>('/api/case-studies');

      setReports(reps);
      setActiveWeights(wts);
      setCaseStudies(cs);

      if (reps && reps.length > 0) {
        setActiveReport(reps[0]);
      } else {
        // Trigger initial calculation
        const initial = await apiClient.post<CalibrationReport>('/api/calibration/recompute', {
          windowDays: 60,
        });
        setReports([initial]);
        setActiveReport(initial);
      }
      setLoadError(null);
    } catch (err) {
      setLoadError(err instanceof Error && err.message ? `Could not load calibration data. ${err.message}` : 'Could not load calibration data.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchCalibrationData();
  }, []);

  const handleRecompute = async () => {
    setRecomputing(true);
    try {
      const rep = await apiClient.post<CalibrationReport>('/api/calibration/recompute', {
        windowDays: 60,
      });
      await fetchCalibrationData();
      setActionError(null);
    } catch (err) {
      setActionError(err instanceof Error && err.message ? `Could not recompute calibration. ${err.message}` : 'Could not recompute calibration.');
    } finally {
      setRecomputing(false);
    }
  };

  const handleApplyReport = async () => {
    if (!activeReport) return;
    if (!operatorName.trim()) {
      setActionError('Enter your name first.');
      return;
    }

    setApplying(true);
    try {
      await apiClient.post(`/api/calibration/reports/${activeReport.id}/apply`, {
        appliedBy: operatorName.trim(),
      });
      await fetchCalibrationData();
      setActionError(null);
    } catch (err) {
      setActionError(err instanceof Error && err.message ? `Could not apply report. ${err.message}` : 'Could not apply report.');
    } finally {
      setApplying(false);
    }
  };

  const handleRejectReport = async () => {
    if (!activeReport) return;
    try {
      await apiClient.post(`/api/calibration/reports/${activeReport.id}/reject`, {
        rejectedBy: operatorName.trim() || 'operator',
      });
      await fetchCalibrationData();
      setActionError(null);
    } catch (err) {
      setActionError(err instanceof Error && err.message ? `Could not reject report. ${err.message}` : 'Could not reject report.');
    }
  };

  const handleToggleCaseStudy = async (id: string, current: boolean) => {
    try {
      await apiClient.post(`/api/case-studies/${id}/toggle`, { isActive: !current });
      setCaseStudies((prev) =>
        prev.map((c) => (c.id === id ? { ...c, isActive: !current } : c))
      );
      setActionError(null);
    } catch (err) {
      setActionError(err instanceof Error && err.message ? `Could not toggle case study. ${err.message}` : 'Could not toggle case study.');
    }
  };

  const handleGenerateCaseStudies = async () => {
    try {
      await apiClient.post('/api/case-studies/generate', {});
      const cs = await apiClient.get<CaseStudySnippet[]>('/api/case-studies');
      setCaseStudies(cs);
      setActionError(null);
    } catch (err) {
      setActionError(err instanceof Error && err.message ? `Could not generate case studies. ${err.message}` : 'Could not generate case studies.');
    }
  };

  return (
    <div className="space-y-6">
      <Notice message={actionError || loadError} onDismiss={actionError ? () => setActionError(null) : undefined} />
      {/* Header */}
      <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-4">
        <div>
          <h2 className="text-xl font-bold text-slate-900 dark:text-white flex items-center gap-2">
            <Sliders className="w-6 h-6 text-indigo-600 dark:text-indigo-400" />
            Improve scoring
          </h2>
          <p className="text-sm text-slate-500 dark:text-slate-400 mt-1">
            Learns from your results which facts about a business should count more. Nothing changes until you approve.
          </p>
        </div>

        <button
          onClick={handleRecompute}
          disabled={recomputing}
          className="px-4 py-2 bg-indigo-600 hover:bg-indigo-700 disabled:opacity-50 text-white rounded-xl text-xs font-semibold flex items-center gap-2 shadow-sm transition"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${recomputing ? 'animate-spin' : ''}`} />
          {recomputing ? 'Checking…' : 'Check again'}
        </button>
      </div>

      {loading ? (
        <div className="p-12 text-center text-slate-400">Loading…</div>
      ) : (
        <>
          {/* Active Report Banner */}
          {activeReport && (
            <div className="bg-white dark:bg-slate-900 p-6 rounded-2xl border border-slate-200 dark:border-slate-800 shadow-sm space-y-4">
              <div className="flex items-center justify-between border-b border-slate-100 dark:border-slate-800 pb-4">
                <div>
                  <div className="flex items-center gap-2">
                    <h3 className="font-bold text-base text-slate-900 dark:text-white">
                      Suggested score changes
                    </h3>
                    <span
                      className={`text-xs px-2.5 py-0.5 rounded-full font-bold ${
                        activeReport.status === 'applied'
                          ? 'bg-emerald-50 dark:bg-emerald-950 text-emerald-600'
                          : activeReport.status === 'rejected'
                          ? 'bg-rose-50 dark:bg-rose-950 text-rose-600'
                          : 'bg-amber-50 dark:bg-amber-950 text-amber-600'
                      }`}
                    >
                      {activeReport.status === 'proposed' ? (activeReport.proposals.length > 0 ? 'Waiting for you' : 'Nothing to decide') : humanize(activeReport.status)}
                    </span>
                  </div>
                  <p className="text-xs text-slate-500 mt-0.5">
                    Based on {new Date(activeReport.windowStart).toLocaleDateString()} – {new Date(activeReport.windowEnd).toLocaleDateString()}
                  </p>
                </div>

                <div className="text-right">
                  <div className="text-xs text-slate-400 font-semibold ">Average error in deal value</div>
                  <div className="text-lg font-bold text-indigo-600 dark:text-indigo-400">
                    {activeReport.dealValueMae != null ? `USD ${Math.round(activeReport.dealValueMae).toLocaleString()}` : '—'}
                  </div>
                </div>
              </div>

              {/* Proposed Weight Updates Table */}
              <div>
                <h4 className="text-xs font-bold text-slate-900 dark:text-white mb-2">
                  Changes ({activeReport.proposals.length})
                </h4>

                {activeReport.proposals.length === 0 ? (
                  <div className="p-4 bg-slate-50 dark:bg-slate-950 rounded-xl text-xs text-slate-400 text-center">
                    No changes suggested. This needs more recorded results, or the points already fit.
                  </div>
                ) : (
                  <div className="border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden">
                    <table className="w-full text-left text-xs">
                      <thead className="bg-slate-50 dark:bg-slate-950 text-slate-500 font-semibold ">
                        <tr>
                          <th className="py-2.5 px-4">Signal</th>
                          <th className="py-2.5 px-4 text-center">Points now</th>
                          <th className="py-2.5 px-4 text-center">Suggested</th>
                          <th className="py-2.5 px-4 text-center">Better results by</th>
                          <th className="py-2.5 px-4 text-center">Leads</th>
                          <th className="py-2.5 px-4">Why</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                        {activeReport.proposals.map((p) => {
                          const isUp = p.proposedWeight > p.currentWeight;
                          return (
                            <tr key={p.signalType} className="hover:bg-slate-50/50 dark:hover:bg-slate-800/40">
                              <td className="py-2.5 px-4 font-mono font-bold text-slate-900 dark:text-white">
                                {humanize(p.signalType)}
                              </td>
                              <td className="py-2.5 px-4 text-center text-slate-500 font-mono">{p.currentWeight}</td>
                              <td className="py-2.5 px-4 text-center font-mono font-bold text-indigo-600 dark:text-indigo-400">
                                {p.proposedWeight}
                                <span className={`text-[11px] ml-1 ${isUp ? 'text-emerald-500' : 'text-rose-500'}`}>
                                  ({isUp ? '+' : ''}{p.proposedWeight - p.currentWeight})
                                </span>
                              </td>
                              <td className="py-2.5 px-4 text-center font-bold text-emerald-600">
                                {p.liftVsBaseline >= 0 ? '+' : ''}{(p.liftVsBaseline * 100).toFixed(1)}%
                              </td>
                              <td className="py-2.5 px-4 text-center text-slate-600 dark:text-slate-400 font-mono">
                                {p.supportingSample}
                              </td>
                              <td className="py-2.5 px-4 text-slate-600 dark:text-slate-300">{p.rationale}</td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>

              {/* Operator Approval Form (Invariant: Explicit Operator Required) */}
              {activeReport.status === 'proposed' && activeReport.proposals.length > 0 && (
                <div className="p-4 bg-indigo-50/50 dark:bg-indigo-950/30 rounded-xl border border-indigo-200 dark:border-indigo-800/60 flex flex-col md:flex-row md:items-center md:justify-between gap-4">
                  <div className="flex items-center gap-3">
                    <UserCheck className="w-5 h-5 text-indigo-600 dark:text-indigo-400" />
                    <div>
                      <div className="text-xs font-bold text-indigo-900 dark:text-indigo-200">
                        Use these changes?
                      </div>
                      <div className="text-[12px] text-slate-500 dark:text-slate-400">
                        They change how new leads are scored. Your name is saved with the decision.
                      </div>
                    </div>
                  </div>

                  <div className="flex items-center gap-3">
                    <input
                      type="text"
                      value={operatorName}
                      onChange={(e) => setOperatorName(e.target.value)}
                      placeholder="Your name"
                        aria-label="Your name"
                      className="px-3 py-1.5 text-xs bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded-lg focus:outline-none focus:ring-1 focus:ring-indigo-500"
                    />

                    <button
                      onClick={handleRejectReport}
                      className="px-3 py-1.5 bg-slate-200 dark:bg-slate-800 hover:bg-slate-300 text-slate-700 dark:text-slate-300 rounded-lg text-xs font-semibold transition"
                    >
                      Reject
                    </button>

                    <button
                      onClick={handleApplyReport}
                      disabled={applying || !operatorName.trim()}
                      className="px-4 py-1.5 bg-indigo-600 hover:bg-indigo-700 disabled:opacity-50 text-white rounded-lg text-xs font-semibold shadow-sm transition flex items-center gap-1.5"
                    >
                      <CheckCircle2 className="w-3.5 h-3.5" />
                      {applying ? 'Saving…' : 'Use these changes'}
                    </button>
                  </div>
                </div>
              )}
            </div>
          )}

          {/* Case Studies Library */}
          <div className="bg-white dark:bg-slate-900 p-6 rounded-2xl border border-slate-200 dark:border-slate-800 shadow-sm space-y-4">
            <div className="flex items-center justify-between">
              <div>
                <h3 className="text-sm font-bold text-slate-900 dark:text-white flex items-center gap-2">
                  <FileText className="w-4 h-4 text-indigo-500" />
                  Success lines ({caseStudies.length})
                </h3>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                  One-sentence results from your clients. Lines that are on can be used in new messages.
                </p>
              </div>

              <button
                onClick={handleGenerateCaseStudies}
                className="px-3 py-1.5 bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 text-slate-700 dark:text-slate-300 rounded-lg text-xs font-semibold transition"
              >
                Look for new lines
              </button>
            </div>

            <div className="space-y-3">
              {caseStudies.length === 0 ? (
                <div className="p-6 text-center text-xs text-slate-400">
                  No lines yet. They are written from real client results, so you need some bookings first.
                </div>
              ) : (
                caseStudies.map((cs) => (
                  <div
                    key={cs.id}
                    className="p-4 bg-slate-50 dark:bg-slate-950 rounded-xl border border-slate-200 dark:border-slate-800 flex items-center justify-between gap-4"
                  >
                    <div className="flex-1">
                      <div className="flex items-center gap-2 mb-1">
                        <span className="text-[12px] font-bold px-2 py-0.5 bg-indigo-100 dark:bg-indigo-950 text-indigo-700 dark:text-indigo-300 rounded">
                          {cs.category} • {cs.city}
                        </span>
                        {cs.isActive ? (
                          <span className="text-[11px] text-emerald-600 font-bold">On, used in messages</span>
                        ) : (
                          <span className="text-[11px] text-slate-400">Off</span>
                        )}
                      </div>
                      <p className="text-xs text-slate-800 dark:text-slate-200 font-sans italic">
                        "{cs.metricSentence}"
                      </p>
                    </div>

                    <button
                      onClick={() => handleToggleCaseStudy(cs.id, cs.isActive)}
                      className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition flex items-center gap-1.5 ${
                        cs.isActive
                          ? 'bg-emerald-600 text-white'
                          : 'bg-slate-200 dark:bg-slate-800 text-slate-700 dark:text-slate-300'
                      }`}
                    >
                      {cs.isActive ? <ToggleRight className="w-4 h-4" /> : <ToggleLeft className="w-4 h-4" />}
                      {cs.isActive ? 'Turn off' : 'Turn on'}
                    </button>
                  </div>
                ))
              )}
            </div>
          </div>
        </>
      )}
    </div>
  );
};
