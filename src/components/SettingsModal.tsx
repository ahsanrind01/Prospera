import React, { useEffect, useState } from 'react';
import { X, Bot, Database, Check, AlertCircle, Cpu, Layers, ShieldCheck, MapPin, RefreshCw, Moon, Sun, Activity, Terminal, Coins, TrendingUp, Inbox, Scale } from 'lucide-react';
import { RunRecord } from '../types';
import {
  apiClient,
  outcomeCalibrationSchema,
  providerHealthSchema,
  temporalMonitorStatusSchema,
  benchmarkResultSchema,
} from '../lib/apiClient';
import { useDocumentVisibility } from '../lib/useDocumentVisibility';
import { useEscapeKey } from '../lib/useEscapeKey';
import { humanize } from '../lib/labels';

interface SettingsModalProps {
  isOpen: boolean;
  onClose: () => void;
  configStatus: any;
  onRunTemporalMonitor?: () => Promise<any>;
  onRefresh?: () => Promise<void>;
  theme?: 'light' | 'dark';
  onToggleTheme?: () => void;
  runs?: RunRecord[];
  onOpenConsole?: () => void;
  onOpenActivity?: () => void;
  onOpenLogs?: () => void;
  onOpenBudgets?: () => void;
  onOpenAnalytics?: () => void;
  onOpenReviewQueue?: () => void;
  onOpenScoreChanges?: () => void;
}

export const SettingsModal: React.FC<SettingsModalProps> = ({
  isOpen,
  onClose,
  configStatus,
  onRunTemporalMonitor,
  onRefresh,
  theme = 'light',
  onToggleTheme,
  runs = [],
  onOpenConsole, onOpenActivity, onOpenLogs, onOpenBudgets, onOpenAnalytics, onOpenReviewQueue, onOpenScoreChanges,
}) => {
  const [calibration, setCalibration] = useState<any>(null);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [isMonitoring, setIsMonitoring] = useState(false);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [monitorState, setMonitorState] = useState<any>(null);
  const [benchmarkRunId, setBenchmarkRunId] = useState('');
  const [benchmarkReference, setBenchmarkReference] = useState('');
  const [benchmarkResult, setBenchmarkResult] = useState<any>(null);
  const [isBenchmarking, setIsBenchmarking] = useState(false);
  const [providerHealth, setProviderHealth] = useState<any>(null);
  const isVisible = useDocumentVisibility();

  useEffect(() => {
    if (!isOpen || !isVisible) return;
    apiClient
      .get<any>('/api/evaluation/outcome-calibration', undefined, outcomeCalibrationSchema)
      .then(setCalibration)
      .catch(() => setCalibration(null));
    apiClient
      .get<any>('/api/providers/health', undefined, providerHealthSchema)
      .then(setProviderHealth)
      .catch(() => setProviderHealth(null));
  }, [isOpen, isVisible]);

  useEffect(() => {
    if (!isOpen || !isVisible) return;
    let cancelled = false;
    let wasRunning = false;
    const loadMonitorState = async () => {
      try {
        const nextState = await apiClient.get<any>(
          '/api/monitor/temporal/status',
          undefined,
          temporalMonitorStatusSchema
        );
        if (!cancelled) {
          setMonitorState(nextState);
          if (wasRunning && !nextState.running && nextState.result && onRefresh) await onRefresh();
          wasRunning = Boolean(nextState.running);
        }
      } catch {
        // Status is supplementary; the settings screen remains usable.
      }
    };
    void loadMonitorState();
    const timer = window.setInterval(() => void loadMonitorState(), 5000);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [isOpen, isVisible, onRefresh]);

  useEscapeKey(isOpen, onClose);

  const refreshWorkspace = async () => {
    if (!onRefresh || isRefreshing) return;
    setIsRefreshing(true);
    setFeedback(null);
    try {
      await onRefresh();
      setFeedback('Up to date.');
    } catch {
      setFeedback('Could not refresh. Please try again.');
    } finally {
      setIsRefreshing(false);
    }
  };

  const runMonitor = async () => {
    if (!onRunTemporalMonitor || isMonitoring) return;
    setIsMonitoring(true);
    setFeedback('Starting the check…');
    setMonitorState((current: any) => ({ ...(current || {}), running: true }));
    try {
      const response = await onRunTemporalMonitor();
      setFeedback(response?.message || 'The check is running. You can keep working.');
    } catch (error) {
      setMonitorState((current: any) => ({ ...(current || {}), running: false }));
      setFeedback(error instanceof Error ? error.message : 'The check could not be started.');
    } finally {
      setIsMonitoring(false);
    }
  };

  const runBenchmark = async () => {
    const names = benchmarkReference.split('\n').map((name) => name.trim()).filter(Boolean);
    if (!benchmarkRunId || names.length === 0 || isBenchmarking) return;
    setIsBenchmarking(true);
    setBenchmarkResult(null);
    setFeedback('Comparing…');
    try {
      const body = await apiClient.post<any>('/api/discovery/benchmark', { runId: benchmarkRunId, referenceBusinesses: names.map((name) => ({ name })) }, undefined, benchmarkResultSchema);
      setBenchmarkResult(body);
      setFeedback('Comparison finished.');
    } catch (error) {
      setFeedback(error instanceof Error ? error.message : 'The comparison failed.');
    } finally {
      setIsBenchmarking(false);
    }
  };

  const providerLabels: Record<string, string> = {
    apify: 'Apify discovery + review refresh',
    tavily: 'Tavily web search',
    firecrawl: 'Firecrawl crawl',
    hunter: 'Hunter email finder',
    snov: 'Snov.io email finder',
    zerobounce: 'ZeroBounce email validation',
    twilio: 'Twilio Lookup',
    veriphone: 'Veriphone phone verification',
    lobstr: 'Lobstr.io social research',
  };

  if (!isOpen) return null;

  return (
    <div
      role="presentation"
      className="fixed inset-0 z-50 overflow-y-auto bg-[#2C2924]/45 backdrop-blur-sm flex items-center justify-center p-4"
      id="settings-modal"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div role="dialog" aria-modal="true" aria-labelledby="settings-title" className="bg-white dark:bg-[#161b22] border border-[#E6E0D4] dark:border-[#30363d] rounded-3xl w-full max-w-3xl max-h-[90vh] overflow-hidden shadow-xl flex flex-col">
        <div className="px-6 py-5 border-b border-[#F0EBE0] dark:border-[#30363d] flex items-center justify-between shrink-0">
          <div className="flex items-center gap-2.5">
            <Cpu className="h-4.5 w-4.5 text-[#5B7F63]" strokeWidth={1.75} />
            <h2 id="settings-title" className="text-[15px] font-serif font-medium text-[#2C2924] dark:text-[#f0f6fc]">
              Settings
            </h2>
          </div>
          <button
            onClick={onClose}
            className="p-1.5 text-[#736B60] dark:text-[#8b949e] hover:text-[#2C2924] dark:hover:text-[#f0f6fc] rounded-full hover:bg-[#F4F1EA] dark:hover:bg-[#21262d] transition-colors"
            aria-label="Close settings"
          >
            <X className="h-4.5 w-4.5" />
          </button>
        </div>

        <div className="p-6 space-y-6 text-[12.5px] bg-[#FDFCFA] dark:bg-[#0d1117] overflow-y-auto custom-scrollbar">
          <div className="flex items-center justify-between gap-3 rounded-2xl border border-[#E6E0D4] dark:border-[#30363d] bg-white dark:bg-[#161b22] px-4 py-3">
            <div className="flex items-center gap-2 text-[#58524A] dark:text-[#c9d1d9]">
              <Activity className="h-4 w-4 text-[#5C7690]" />
              <div>
                <p className="font-medium">Saved data</p>
                <p className="text-[12px] text-[#736B60] dark:text-[#8b949e]">{configStatus?.totalLeads ?? 0} leads · {configStatus?.totalRuns ?? 0} searches</p>
              </div>
            </div>
            <button type="button" onClick={() => void refreshWorkspace()} disabled={!onRefresh || isRefreshing} className="inline-flex items-center gap-1.5 rounded-full border border-[#E6E0D4] dark:border-[#30363d] px-3 py-1.5 text-[12px] font-medium text-[#58524A] dark:text-[#c9d1d9] hover:bg-[#F4F1EA] dark:hover:bg-[#21262d] disabled:opacity-50">
              <RefreshCw className={`h-3.5 w-3.5 ${isRefreshing ? 'animate-spin' : ''}`} /> Refresh
            </button>
          </div>
          {onToggleTheme && (
            <div className="flex items-center justify-between gap-3 rounded-2xl border border-[#E6E0D4] dark:border-[#30363d] bg-white dark:bg-[#161b22] px-4 py-3">
              <div className="flex items-center gap-2 text-[#58524A] dark:text-[#c9d1d9]">
                {theme === 'dark' ? <Moon className="h-4 w-4 text-[#79c0ff]" /> : <Sun className="h-4 w-4 text-[#A8763F]" />}
                <div><p className="font-medium">Appearance</p><p className="text-[12px] text-[#736B60] dark:text-[#8b949e]">{theme === 'dark' ? 'Dark' : 'Light'} colours are on</p></div>
              </div>
              <button type="button" onClick={onToggleTheme} className="rounded-full border border-[#E6E0D4] dark:border-[#30363d] px-3 py-1.5 text-[12px] font-medium text-[#58524A] dark:text-[#c9d1d9] hover:bg-[#F4F1EA] dark:hover:bg-[#21262d]">Switch to {theme === 'dark' ? 'light' : 'dark'}</button>
            </div>
          )}
          {feedback && <p className="rounded-xl bg-[#E9F0E9] dark:bg-[rgba(46,160,67,0.16)] px-3 py-2 text-[12px] text-[#3F5A45] dark:text-[#7ee787]" role="status">{feedback}</p>}
          <div className="rounded-2xl border border-[#E6E0D4] dark:border-[#30363d] bg-white dark:bg-[#161b22] p-4 space-y-3">
            <div><p className="font-medium text-[#58524A] dark:text-[#c9d1d9]">Open another screen</p><p className="text-[12px] text-[#736B60] dark:text-[#8b949e]">Reports, costs and logs are here.</p></div>
            <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
              <button type="button" onClick={() => { onOpenConsole?.(); onClose(); }} className="inline-flex items-center gap-2 rounded-xl border border-[#E6E0D4] dark:border-[#30363d] px-3 py-2 text-left text-[12px] text-[#58524A] dark:text-[#c9d1d9] hover:bg-[#F4F1EA] dark:hover:bg-[#21262d]"><Activity className="h-3.5 w-3.5 text-[#5C7690]" />Operations</button>
              <button type="button" onClick={() => { onOpenActivity?.(); onClose(); }} className="inline-flex items-center gap-2 rounded-xl border border-[#E6E0D4] dark:border-[#30363d] px-3 py-2 text-left text-[12px] text-[#58524A] dark:text-[#c9d1d9] hover:bg-[#F4F1EA] dark:hover:bg-[#21262d]"><Activity className="h-3.5 w-3.5 text-[#5C7690]" />Live activity</button>
              <button type="button" onClick={() => { onOpenLogs?.(); onClose(); }} className="inline-flex items-center gap-2 rounded-xl border border-[#E6E0D4] dark:border-[#30363d] px-3 py-2 text-left text-[12px] text-[#58524A] dark:text-[#c9d1d9] hover:bg-[#F4F1EA] dark:hover:bg-[#21262d]"><Terminal className="h-3.5 w-3.5 text-[#5C7690]" />Technical logs</button>
              <button type="button" onClick={() => { onOpenBudgets?.(); onClose(); }} className="inline-flex items-center gap-2 rounded-xl border border-[#E6E0D4] dark:border-[#30363d] px-3 py-2 text-left text-[12px] text-[#58524A] dark:text-[#c9d1d9] hover:bg-[#F4F1EA] dark:hover:bg-[#21262d]"><Coins className="h-3.5 w-3.5 text-[#A8763F]" />Costs and limits</button>
              <button type="button" onClick={() => { onOpenAnalytics?.(); onClose(); }} className="inline-flex items-center gap-2 rounded-xl border border-[#E6E0D4] dark:border-[#30363d] px-3 py-2 text-left text-[12px] text-[#58524A] dark:text-[#c9d1d9] hover:bg-[#F4F1EA] dark:hover:bg-[#21262d]"><TrendingUp className="h-3.5 w-3.5 text-[#5B7F63]" />Results and reports</button>
              <button type="button" onClick={() => { onOpenReviewQueue?.(); onClose(); }} className="inline-flex items-center gap-2 rounded-xl border border-[#E6E0D4] dark:border-[#30363d] px-3 py-2 text-left text-[12px] text-[#58524A] dark:text-[#c9d1d9] hover:bg-[#F4F1EA] dark:hover:bg-[#21262d]"><Inbox className="h-3.5 w-3.5 text-[#A8763F]" />Leads to review</button>
              <button type="button" onClick={() => { onOpenScoreChanges?.(); onClose(); }} className="inline-flex items-center gap-2 rounded-xl border border-[#E6E0D4] dark:border-[#30363d] px-3 py-2 text-left text-[12px] text-[#58524A] dark:text-[#c9d1d9] hover:bg-[#F4F1EA] dark:hover:bg-[#21262d]"><Scale className="h-3.5 w-3.5 text-[#7A6683]" />Re-scored leads</button>
            </div>
          </div>
          {Object.keys(providerHealth?.reliability || {}).length > 0 && <div className="rounded-2xl border border-[#E6E0D4] dark:border-[#30363d] bg-white dark:bg-[#161b22] p-4 space-y-3"><div><p className="font-medium text-[#58524A] dark:text-[#c9d1d9]">How well the services are working</p><p className="text-[12px] text-[#736B60] dark:text-[#8b949e]">Share of recent requests that worked.</p></div><div className="grid grid-cols-1 sm:grid-cols-3 gap-2">{Object.entries(providerHealth.reliability || {}).map(([provider, health]: [string, any]) => <div key={provider} className="rounded-xl bg-[#FAF8F4] dark:bg-[#21262d] p-2.5 text-[12px]"><div className="flex justify-between"><strong>{humanize(provider)}</strong><span>{health.successRate ?? '—'}%</span></div><p className="text-[#736B60] mt-1">{health.failures} of {health.attempts} requests failed</p></div>)}</div>{(providerHealth.circuits || []).some((c: any) => c.phase !== 'closed') && <p className="text-[12px] text-[#736B60] dark:text-[#8b949e]">Paused after repeated failures: {providerHealth.circuits.filter((c: any) => c.phase !== 'closed').map((c: any) => humanize(c.provider)).join(', ') || 'none'}</p>}</div>}
          {configStatus?.qualityPolicy && <div className="rounded-2xl border border-[#E6E0D4] dark:border-[#30363d] bg-white dark:bg-[#161b22] p-4 space-y-3"><div><p className="font-medium text-[#58524A] dark:text-[#c9d1d9]">Safety rules</p><p className="text-[12px] text-[#736B60] dark:text-[#8b949e]">These protect you and the people you contact. They are set on the server and cannot be changed here.</p></div><div className="grid grid-cols-2 sm:grid-cols-3 gap-2 text-[12px]">{[['Wait before contacting again', `${configStatus.qualityPolicy.outreachCooldownDays} days`], ['Re-check contact details after', `${configStatus.qualityPolicy.routeStalenessDays} days`], ['Look at websites', configStatus.qualityPolicy.visualAuditEnabled ? `On, up to ${configStatus.qualityPolicy.visualAuditMaxPerRun} per search` : 'Off'], ['Read customer reviews', configStatus.qualityPolicy.initialReviewEnabled ? 'On' : 'Off'], ['Minimum scores', configStatus.qualityPolicy.pilotValidationMode ? 'Lowered for testing' : 'Normal'], ['Sending messages', configStatus.qualityPolicy.productionSendingEnabled ? 'On' : 'Off, you send them yourself']].map(([name, value]) => <div key={String(name)} className="rounded-xl bg-[#FAF8F4] dark:bg-[#21262d] p-2.5"><span className="text-[#736B60] block">{name}</span><strong>{value}</strong></div>)}</div>{configStatus.qualityPolicy.pilotValidationMode && <p className="text-[12px] text-[#736B60] dark:text-[#8b949e]">Minimum scores are lowered only for leads you review and contact yourself, not by email. The “do not contact” rules still apply.</p>}</div>}
          {/* Server-Side Secrets & Security Notice */}
          <div className="bg-[#E9F0E9] border border-[#CDDCC9] p-4 rounded-2xl flex items-start gap-3 text-[#3F5A45]">
            <ShieldCheck className="h-4.5 w-4.5 text-[#5B7F63] shrink-0 mt-0.5" strokeWidth={1.75} />
            <div className="space-y-1">
              <span className="font-medium block">
                Your API keys stay on the server
              </span>
              <p className="text-[12px] leading-relaxed text-[#4B6B53]">
                They are never sent to this browser.
              </p>
            </div>
          </div>

          {/* Environment Status Breakdown */}
          <div className="bg-white p-5 rounded-2xl border border-[#E6E0D4] space-y-3">
            <span className="font-medium text-[#2C2924] flex items-center gap-1.5">
              <Bot className="h-4 w-4 text-[#5B7F63]" strokeWidth={1.75} />
              <span>Services</span>
            </span>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-[12px]">
              {/* Gemini API Key */}
              <div className="p-3.5 bg-[#FAF8F4] rounded-xl border border-[#F0EBE0] space-y-1.5">
                <span className="text-[11px] text-[#857C70] block">Language model</span>
                <div className="flex items-center gap-1.5">
                  {configStatus?.hasGeminiKey ? (
                    <span className="text-[#5B7F63] font-medium flex items-center gap-1">
                      <Check className="h-3.5 w-3.5" /> Connected
                    </span>
                  ) : (
                    <span className="text-[#A8763F] font-medium flex items-center gap-1">
                      <AlertCircle className="h-3.5 w-3.5" /> Not set
                    </span>
                  )}
                </div>
                <span className="text-[12px] text-[#736B60] block">
                  {configStatus?.llmProvider || 'Not set up'}
                </span>
              </div>

              {/* Discovery providers */}
              <div className="p-3.5 bg-[#FAF8F4] rounded-xl border border-[#F0EBE0] space-y-1.5">
                <span className="text-[11px] text-[#857C70] block">Places search</span>
                <div className="flex items-center gap-1.5">
                  {configStatus?.hasApifyKey || configStatus?.hasPlacesKey ? (
                    <span className="text-[#5B7F63] font-medium flex items-center gap-1">
                      <Check className="h-3.5 w-3.5" /> Connected
                    </span>
                  ) : (
                    <span className="text-[#A8763F] font-medium flex items-center gap-1">
                      <MapPin className="h-3.5 w-3.5" /> Demo data
                    </span>
                  )}
                </div>
                <span className="text-[12px] text-[#736B60] block">
                  {configStatus?.hasApifyKey ? `Apify Google Maps · ${configStatus?.apifyAccountCount || 1} account${(configStatus?.apifyAccountCount || 1) === 1 ? '' : 's'}` : configStatus?.placesProvider || 'Web search'}
                </span>
              </div>

              {/* PostgreSQL Database */}
              <div className="p-3.5 bg-[#FAF8F4] rounded-xl border border-[#F0EBE0] space-y-1.5">
                <span className="text-[11px] text-[#857C70] block">Storage</span>
                <div className="flex items-center gap-1.5">
                  <span className={`${configStatus?.persistenceMode === 'postgresql' ? 'text-[#5B7F63]' : 'text-[#A8763F]'} font-medium flex items-center gap-1`}>
                    <Database className="h-3.5 w-3.5" /> {configStatus?.persistenceMode === 'postgresql' ? 'Connected' : 'Not saved'}
                  </span>
                </div>
                <span className="text-[12px] text-[#736B60] block">{configStatus?.persistenceMode === 'postgresql' ? 'PostgreSQL' : 'Leads are lost when the server restarts'}</span>
              </div>

              <div className="p-3.5 bg-[#FAF8F4] rounded-xl border border-[#F0EBE0] space-y-1.5">
                <span className="text-[11px] text-[#857C70] block">Social pages</span>
                <span className={`${configStatus?.instaloaderEnabled || configStatus?.apifySocialEnrichmentEnabled ? 'text-[#5B7F63]' : 'text-[#A8763F]'} font-medium flex items-center gap-1`}>
                  {configStatus?.instaloaderEnabled || configStatus?.apifySocialEnrichmentEnabled ? <><Check className="h-3.5 w-3.5" /> On</> : <><AlertCircle className="h-3.5 w-3.5" /> Off</>}
                </span>
                <span className="text-[12px] text-[#736B60] block">Optional</span>
              </div>
            </div>

            {(providerHealth?.warnings || []).length > 0 && (
              <ul className="rounded-xl border border-[#EAD9BD] dark:border-[#5a4520] bg-[#FBF5EA] dark:bg-[#2b2111] p-3 space-y-1.5 text-[12px] text-[#7A5527] dark:text-[#e3b341]">
                {providerHealth.warnings.map((warning: string) => <li key={warning} className="break-words">{warning}</li>)}
              </ul>
            )}

            {(providerHealth?.services || []).length > 0 && (
              <div className="space-y-2 text-[12px]">
                <p className="text-[#736B60]">Who does each job. The first one is tried first; the next one is used when it cannot answer.</p>
                <div className="divide-y divide-[#F0EBE0] dark:divide-[#30363d] rounded-xl border border-[#F0EBE0]">
                  {providerHealth.services.map((group: any) => (
                    <div key={group.job} className="p-3 sm:grid sm:grid-cols-[9.5rem_1fr] sm:gap-3">
                      <span className="block font-medium text-[#58524A] mb-1 sm:mb-0">{group.job}</span>
                      <ol className="space-y-1">
                        {group.steps.map((step: any, index: number) => (
                          <li key={step.name} className="flex items-baseline justify-between gap-3">
                            <span className={step.state === 'not_set' ? 'text-[#857C70]' : 'text-[#2C2924]'}>{index + 1}. {step.name}</span>
                            <span className={`shrink-0 text-right ${step.state === 'ready' ? 'text-[#5B7F63]' : step.state === 'not_set' ? 'text-[#857C70]' : 'text-[#A8763F]'}`}>
                              {{ ready: 'Ready', paused: 'Paused', used_up: 'Used up', not_set: 'No key', not_installed: 'Not installed' }[step.state as string]}{step.detail ? ` · ${step.detail}` : ''}
                            </span>
                          </li>
                        ))}
                      </ol>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>

          {/* Agent Pipeline Breakdown */}
          <div className="bg-white p-5 rounded-2xl border border-[#E6E0D4] space-y-3">
            <span className="font-medium text-[#2C2924] flex items-center gap-1.5">
              <Layers className="h-4 w-4 text-[#5B7F63]" strokeWidth={1.75} />
              <span>How it works</span>
            </span>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-[12px]">
              <div className="p-2.5 bg-[#FAF8F4] rounded-xl border border-[#F0EBE0]">
                <strong className="text-[#5C7690] font-medium">Finds leads — </strong>
                <span className="text-[#58524A]">searches Google Maps and the web</span>
              </div>
              <div className="p-2.5 bg-[#FAF8F4] rounded-xl border border-[#F0EBE0]">
                <strong className="text-[#5C7690] font-medium">Checks websites — </strong>
                <span className="text-[#58524A]">looks for problems you could solve</span>
              </div>
              <div className="p-2.5 bg-[#FAF8F4] rounded-xl border border-[#F0EBE0]">
                <strong className="text-[#A8763F] font-medium">Scores leads — </strong>
                <span className="text-[#58524A]">checks fit, need and how to reach them</span>
              </div>
              <div className="p-2.5 bg-[#FAF8F4] rounded-xl border border-[#F0EBE0]">
                <strong className="text-[#7A6683] font-medium">Checks scores — </strong>
                <span className="text-[#58524A]">a second check catches scores that are too high</span>
              </div>
              <div className="p-2.5 bg-[#FAF8F4] rounded-xl border border-[#F0EBE0] sm:col-span-2">
                <strong className="text-[#5B7F63] font-medium">Writes a draft — </strong>
                <span className="text-[#58524A]">you read and approve it</span>
              </div>
            </div>
          </div>

          <div className="bg-white p-5 rounded-2xl border border-[#E6E0D4] flex items-center justify-between gap-4">
            <div>
              <span className="font-medium text-[#2C2924] block">Check for changes</span>
              <p className="text-[12px] text-[#736B60] mt-1">Looks at your saved leads again for new reviews, websites or contact details.</p>
            </div>
            {onRunTemporalMonitor && <button type="button" onClick={() => void runMonitor()} disabled={isMonitoring || monitorState?.running} className="shrink-0 px-3 py-1.5 rounded-full bg-[#E9F0E9] text-[#3F5A45] text-[12px] font-medium hover:bg-[#DCE9DC] disabled:opacity-50">{isMonitoring || monitorState?.running ? 'Checking…' : 'Check now'}</button>}
          </div>
          <div className="bg-[#FAF8F4] dark:bg-[#161b22] border border-[#F0EBE0] dark:border-[#30363d] rounded-xl px-3 py-2.5 text-[12px] text-[#58524A] dark:text-[#c9d1d9]" aria-live="polite">
            {!monitorState ? 'Not run yet.' : monitorState.running ? 'Checking now. You can keep working.' : monitorState.result ? `Last check: ${monitorState.result.checked} leads checked · ${monitorState.result.skipped} skipped · ${monitorState.result.reviews?.refreshed || 0} review pages read · ${monitorState.result.reviews?.newReviews || 0} new reviews · ${monitorState.result.triggers?.length || 0} changes found${monitorState.result.errors?.length ? ` · ${monitorState.result.errors.length} errors` : ''}.` : monitorState.error ? `Last check failed: ${monitorState.error}` : 'Not run yet.'}
          </div>
          {monitorState?.result?.candidates?.length > 0 && (
            <div className="bg-white dark:bg-[#161b22] border border-[#E6E0D4] dark:border-[#30363d] rounded-xl px-3 py-2.5 text-[12px] text-[#58524A] dark:text-[#c9d1d9]">
              <p className="font-medium mb-1">Leads checked</p>
              <div className="flex flex-wrap gap-1.5">
                {monitorState.result.candidates.map((candidate: { leadId: string; name: string }) => (
                  <span key={candidate.leadId} className="rounded-full bg-[#FAF8F4] dark:bg-[#21262d] border border-[#F0EBE0] dark:border-[#30363d] px-2 py-0.5">{candidate.name}</span>
                ))}
              </div>
            </div>
          )}

          <div className="bg-white p-5 rounded-2xl border border-[#E6E0D4] space-y-2">
            <div className="flex items-center justify-between"><span className="font-medium text-[#2C2924]">Is the score reliable?</span></div>
            <p className="text-[12px] text-[#58524A]">{calibration ? `You recorded a result for ${calibration.labeledOutcomes} of ${calibration.sampleSize} leads.` : 'This could not be loaded.'}</p>
            {calibration?.recommendedThreshold != null && <p className="text-[12px] text-[#5B7F63]">So far, leads scoring {calibration.recommendedThreshold} or more did better. Treat this as a hint, not a rule.</p>}
            {calibration && calibration.labeledOutcomes < 5 && <p className="text-[12px] text-[#A8763F]">Record more replies, meetings and sales to see whether high scores really lead to customers.</p>}
          </div>

          <div className="bg-white dark:bg-[#161b22] p-5 rounded-2xl border border-[#E6E0D4] dark:border-[#30363d] space-y-3">
            <div className="flex items-center justify-between gap-3">
              <div><span className="font-medium text-[#2C2924] dark:text-[#f0f6fc] block">Did a search miss businesses?</span><p className="text-[12px] text-[#736B60] dark:text-[#8b949e] mt-1">Paste businesses you know, one per line, and compare them with a saved search.</p></div>
            </div>
            <select aria-label="Saved search" value={benchmarkRunId} onChange={(e) => setBenchmarkRunId(e.target.value)} className="w-full rounded-xl border border-[#E6E0D4] dark:border-[#30363d] bg-[#FAF8F4] dark:bg-[#21262d] px-3 py-2 text-[12px] text-[#58524A] dark:text-[#c9d1d9]">
              <option value="">Choose a saved search</option>
              {runs.map((run) => <option key={run.id} value={run.id}>{run.category} · {run.city} · {new Date(run.startedAt).toLocaleString()}</option>)}
            </select>
            <textarea aria-label="Business names, one per line" value={benchmarkReference} onChange={(e) => setBenchmarkReference(e.target.value)} rows={4} placeholder={'Example Business\nAnother Business'} className="w-full rounded-xl border border-[#E6E0D4] dark:border-[#30363d] bg-[#FAF8F4] dark:bg-[#21262d] px-3 py-2 text-[12px] text-[#2C2924] dark:text-[#f0f6fc] placeholder-[#857C70] outline-none resize-y" />
            <button type="button" onClick={() => void runBenchmark()} disabled={!benchmarkRunId || !benchmarkReference.trim() || isBenchmarking} className="rounded-full bg-[#5C7690] px-3 py-1.5 text-[12px] font-medium text-white disabled:opacity-50">{isBenchmarking ? 'Comparing…' : 'Compare'}</button>
            {benchmarkResult && <div className="grid grid-cols-3 gap-2 rounded-xl bg-[#FAF8F4] dark:bg-[#21262d] p-3 text-[12px]"><div><span className="text-[#736B60] block">Found from your list</span><strong>{benchmarkResult.recall == null ? '—' : `${benchmarkResult.recall}%`}</strong></div><div><span className="text-[#736B60] block">Also on your list</span><strong>{benchmarkResult.precisionAgainstReference == null ? '—' : `${benchmarkResult.precisionAgainstReference}%`}</strong></div><div><span className="text-[#736B60] block">Missed</span><strong>{benchmarkResult.missedBusinesses?.length ?? 0}</strong></div></div>}
          </div>
        </div>

        <div className="px-6 py-4 border-t border-[#F0EBE0] dark:border-[#30363d] bg-white dark:bg-[#161b22] flex justify-end gap-2 shrink-0">
          <button
            onClick={onClose}
            className="px-4 py-2 bg-[#F4F1EA] dark:bg-[#21262d] hover:bg-[#ECE7DD] dark:hover:bg-[#30363d] text-[#58524A] dark:text-[#c9d1d9] rounded-full text-[12.5px] font-medium transition-colors"
          >
            Close
          </button>
        </div>
      </div>
    </div>
  );
};
