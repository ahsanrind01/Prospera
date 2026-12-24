import React, { useState, useEffect } from 'react';
import { CheckCircle2, FileText, RefreshCw, Sliders, ToggleLeft, ToggleRight, Undo2 } from 'lucide-react';
import { apiClient } from '../../lib/apiClient';
import { Notice } from './Notice';
import { humanize } from '../../lib/labels';
import { CalibrationReport, CaseStudySnippet } from '../../types';

/** A change that is in use: these points are added to the signal's own points. */
type Adjustment = { signalType: string; points: number; appliedBy: string; appliedAt: string };

const CARD = 'bg-white dark:bg-slate-900 p-6 rounded-2xl border border-slate-200 dark:border-slate-800 shadow-sm space-y-4';
const percent = (rate: number | null) => rate == null ? '—' : `${(rate * 100).toFixed(1)}%`;
const signed = (points: number) => `${points > 0 ? '+' : ''}${points}`;
const reasonOf = (err: unknown, fallback: string) => err instanceof Error && err.message ? err.message : fallback;

export const CalibrationPanel: React.FC = () => {
  const [loadError, setLoadError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [report, setReport] = useState<CalibrationReport | null>(null);
  const [adjustments, setAdjustments] = useState<Adjustment[]>([]);
  const [caseStudies, setCaseStudies] = useState<CaseStudySnippet[]>([]);
  const [picked, setPicked] = useState<string[]>([]);
  const [operatorName, setOperatorName] = useState('');
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<'check' | 'apply' | 'reject' | string | null>(null);

  const load = async () => {
    try {
      const [reports, inUse, lines] = await Promise.all([
        apiClient.get<CalibrationReport[]>('/api/calibration/reports'),
        apiClient.get<Adjustment[]>('/api/calibration/adjustments'),
        apiClient.get<CaseStudySnippet[]>('/api/case-studies'),
      ]);
      setReport(reports[0] || await apiClient.post<CalibrationReport>('/api/calibration/recompute', {}));
      setAdjustments(inUse);
      setCaseStudies(lines);
      setLoadError(null);
    } catch (err) {
      setLoadError(reasonOf(err, 'This page could not be loaded.'));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load();
  }, []);

  const run = async (name: string, work: () => Promise<unknown>, failure: string) => {
    setBusy(name);
    try {
      await work();
      setPicked([]);
      setActionError(null);
      await load();
    } catch (err) {
      setActionError(reasonOf(err, failure));
    } finally {
      setBusy(null);
    }
  };

  const checkAgain = () => run('check', () => apiClient.post('/api/calibration/recompute', {}), 'The check did not work.');
  const decide = (choice: 'apply' | 'reject') => run(choice, () => apiClient.post(`/api/calibration/reports/${report!.id}/${choice}`, choice === 'apply'
    ? { appliedBy: operatorName.trim(), acceptedSignalTypes: picked }
    : { rejectedBy: operatorName.trim() || 'operator' }), 'This could not be saved.');
  const undo = (signalType: string) => run(signalType, () => apiClient.delete(`/api/calibration/adjustments/${signalType}`), 'This could not be taken back.');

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

  const all = report?.stats.find((stat) => stat.dimension === 'all');
  const waiting = report?.status === 'proposed' && report.proposals.length > 0;

  return (
    <div className="space-y-6">
      <Notice message={actionError || loadError} onDismiss={actionError ? () => setActionError(null) : undefined} />
      <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-4">
        <div>
          <h2 className="text-xl font-bold text-slate-900 dark:text-white flex items-center gap-2">
            <Sliders className="w-6 h-6 text-indigo-600 dark:text-indigo-400" />
            Improve scoring
          </h2>
          <p className="text-sm text-slate-500 dark:text-slate-400 mt-1">
            Learns from the answers you recorded which facts about a business should count more. Nothing changes until you pick it.
          </p>
        </div>
        <button
          onClick={() => void checkAgain()}
          disabled={busy !== null}
          className="shrink-0 whitespace-nowrap px-4 py-2 bg-indigo-600 hover:bg-indigo-700 disabled:opacity-50 text-white rounded-xl text-xs font-semibold flex items-center gap-2 shadow-sm transition"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${busy === 'check' ? 'animate-spin' : ''}`} />
          {busy === 'check' ? 'Checking…' : 'Check again'}
        </button>
      </div>

      {loading ? (
        <div className="p-12 text-center text-slate-400">Loading…</div>
      ) : (
        <>
          {report && (
            <div className={CARD}>
              <div className="border-b border-slate-100 dark:border-slate-800 pb-4">
                <div className="flex items-center gap-2">
                  <h3 className="font-bold text-base text-slate-900 dark:text-white">Suggested changes</h3>
                  <span className={`text-xs px-2.5 py-0.5 rounded-full font-bold ${waiting ? 'bg-amber-50 dark:bg-amber-950 text-amber-700 dark:text-amber-300' : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300'}`}>
                    {waiting ? 'Waiting for you' : report.status === 'applied' ? 'In use' : report.status === 'rejected' ? 'Not used' : 'Nothing to decide'}
                  </span>
                </div>
                <p className="text-[13px] text-slate-600 dark:text-slate-300 mt-1">
                  {all
                    ? `${all.replied} of ${all.contacted} businesses gave a good answer (${percent(all.replyRate)}). Counted are the ones you first wrote to between ${new Date(report.windowStart).toLocaleDateString()} and ${new Date(report.windowEnd).toLocaleDateString()}, so that each had three weeks to answer.`
                    : 'No business has had three weeks to answer yet. The first emails need that time before they can teach anything.'}
                </p>
              </div>

              {report.proposals.length === 0 ? (
                <div className="p-4 bg-slate-50 dark:bg-slate-950 rounded-xl text-[13px] text-slate-600 dark:text-slate-300">
                  No changes suggested. A change is suggested only when the difference is larger than luck: at least 30 contacted businesses with the same signal, and at least 5 good answers to count it higher.
                </div>
              ) : (
                <div className="border border-slate-200 dark:border-slate-800 rounded-xl overflow-x-auto">
                  <table className="w-full text-left text-xs">
                    <thead className="bg-slate-50 dark:bg-slate-950 text-slate-500 font-semibold">
                      <tr>
                        {waiting && <th className="py-2.5 pl-4 w-8"><span className="sr-only">Use</span></th>}
                        <th className="py-2.5 px-4">Signal</th>
                        <th className="py-2.5 px-4 text-center">Points now</th>
                        <th className="py-2.5 px-4 text-center">Suggested</th>
                        <th className="py-2.5 px-4">Why</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                      {report.proposals.map((proposal) => {
                        const points = proposal.proposedWeight - proposal.currentWeight;
                        return (
                          <tr key={proposal.signalType}>
                            {waiting && (
                              <td className="py-2.5 pl-4">
                                <input
                                  type="checkbox"
                                  aria-label={`Use the change for ${humanize(proposal.signalType)}`}
                                  checked={picked.includes(proposal.signalType)}
                                  onChange={(e) => setPicked((now) => e.target.checked ? [...now, proposal.signalType] : now.filter((type) => type !== proposal.signalType))}
                                />
                              </td>
                            )}
                            <td className="py-2.5 px-4 font-semibold text-slate-900 dark:text-white">{humanize(proposal.signalType)}</td>
                            <td className="py-2.5 px-4 text-center text-slate-500">{proposal.currentWeight}</td>
                            <td className="py-2.5 px-4 text-center font-bold text-slate-900 dark:text-white">
                              {proposal.proposedWeight} <span className={points > 0 ? 'text-emerald-600' : 'text-rose-600'}>({signed(points)})</span>
                            </td>
                            <td className="py-2.5 px-4 text-slate-600 dark:text-slate-300">{proposal.rationale}</td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}

              {waiting && (
                <div className="p-4 bg-indigo-50/50 dark:bg-indigo-950/30 rounded-xl border border-indigo-200 dark:border-indigo-800/60 flex flex-col md:flex-row md:items-center md:justify-between gap-4">
                  <p className="text-[12px] text-slate-600 dark:text-slate-300">
                    Tick the changes that make sense to you. They change how leads are scored from the next check on, and you can take them back below. Your name is saved with the decision.
                  </p>
                  <div className="flex shrink-0 items-center gap-3">
                    <input
                      type="text"
                      value={operatorName}
                      onChange={(e) => setOperatorName(e.target.value)}
                      placeholder="Your name"
                      aria-label="Your name"
                      className="px-3 py-1.5 text-xs bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded-lg focus:outline-none focus:ring-1 focus:ring-indigo-500"
                    />
                    <button
                      onClick={() => void decide('reject')}
                      disabled={busy !== null}
                      className="px-3 py-1.5 bg-slate-200 dark:bg-slate-800 hover:bg-slate-300 disabled:opacity-50 text-slate-700 dark:text-slate-300 rounded-lg text-xs font-semibold transition"
                    >
                      Use none
                    </button>
                    <button
                      onClick={() => void decide('apply')}
                      disabled={busy !== null || !operatorName.trim() || picked.length === 0}
                      className="px-4 py-1.5 bg-indigo-600 hover:bg-indigo-700 disabled:opacity-50 text-white rounded-lg text-xs font-semibold shadow-sm transition flex items-center gap-1.5"
                    >
                      <CheckCircle2 className="w-3.5 h-3.5" />
                      {busy === 'apply' ? 'Saving…' : picked.length === 0 ? 'Use ticked changes' : `Use ${picked.length} ${picked.length === 1 ? 'change' : 'changes'}`}
                    </button>
                  </div>
                </div>
              )}
            </div>
          )}

          {adjustments.length > 0 && (
            <div className={CARD}>
              <h3 className="text-sm font-bold text-slate-900 dark:text-white">Changes in use</h3>
              <ul className="divide-y divide-slate-100 dark:divide-slate-800">
                {adjustments.map((item) => (
                  <li key={item.signalType} className="flex flex-wrap items-center justify-between gap-3 py-2.5 text-[13px]">
                    <span className="text-slate-700 dark:text-slate-200">
                      <strong>{humanize(item.signalType)}</strong> counts {Math.abs(item.points)} points {item.points > 0 ? 'more' : 'less'}
                      <span className="text-slate-500"> · {item.appliedBy}, {new Date(item.appliedAt).toLocaleDateString()}</span>
                    </span>
                    <button
                      onClick={() => void undo(item.signalType)}
                      disabled={busy !== null}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 dark:border-slate-700 px-2.5 py-1.5 text-xs font-semibold text-slate-700 dark:text-slate-200 disabled:opacity-50"
                    >
                      <Undo2 className="w-3.5 h-3.5" />
                      Take back
                    </button>
                  </li>
                ))}
              </ul>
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
