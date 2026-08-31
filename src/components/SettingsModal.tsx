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
    const timer = window.setInterval(() => void loadMonitorState(), 2000);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [isOpen, isVisible, onRefresh]);

  useEffect(() => {
    if (!isOpen) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, onClose]);

  const refreshWorkspace = async () => {
    if (!onRefresh || isRefreshing) return;
    setIsRefreshing(true);
    setFeedback(null);
    try {
      await onRefresh();
      setFeedback('Workspace status refreshed.');
    } catch {
      setFeedback('Could not refresh workspace status.');
    } finally {
      setIsRefreshing(false);
    }
  };

  const runMonitor = async () => {
    if (!onRunTemporalMonitor || isMonitoring) return;
    setIsMonitoring(true);
    setFeedback('Starting evidence refresh…');
    setMonitorState((current: any) => ({ ...(current || {}), running: true }));
    try {
      const response = await onRunTemporalMonitor();
      setFeedback(response?.message || 'Evidence refresh started in the background. You can keep working.');
    } catch (error) {
      setMonitorState((current: any) => ({ ...(current || {}), running: false }));
      setFeedback(error instanceof Error ? error.message : 'Evidence refresh check could not be completed.');
    } finally {
      setIsMonitoring(false);
    }
  };

  const runBenchmark = async () => {
    const names = benchmarkReference.split('\n').map((name) => name.trim()).filter(Boolean);
    if (!benchmarkRunId || names.length === 0 || isBenchmarking) return;
    setIsBenchmarking(true);
    setBenchmarkResult(null);
    setFeedback('Running discovery benchmark…');
    try {
      const body = await apiClient.post<any>('/api/discovery/benchmark', { runId: benchmarkRunId, referenceBusinesses: names.map((name) => ({ name })) }, undefined, benchmarkResultSchema);
      setBenchmarkResult(body);
      setFeedback('Discovery benchmark completed.');
    } catch (error) {
      setFeedback(error instanceof Error ? error.message : 'Discovery benchmark failed.');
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
            className="p-1.5 text-[#8C8478] dark:text-[#8b949e] hover:text-[#2C2924] dark:hover:text-[#f0f6fc] rounded-full hover:bg-[#F4F1EA] dark:hover:bg-[#21262d] transition-colors"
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
                <p className="font-medium">Workspace status</p>
                <p className="text-[11px] text-[#8C8478] dark:text-[#8b949e]">{configStatus?.totalLeads ?? 0} leads · {configStatus?.totalRuns ?? 0} searches</p>
              </div>
            </div>
            <button type="button" onClick={() => void refreshWorkspace()} disabled={!onRefresh || isRefreshing} className="inline-flex items-center gap-1.5 rounded-full border border-[#E6E0D4] dark:border-[#30363d] px-3 py-1.5 text-[11.5px] font-medium text-[#58524A] dark:text-[#c9d1d9] hover:bg-[#F4F1EA] dark:hover:bg-[#21262d] disabled:opacity-50">
              <RefreshCw className={`h-3.5 w-3.5 ${isRefreshing ? 'animate-spin' : ''}`} /> Refresh
            </button>
          </div>
          {onToggleTheme && (
            <div className="flex items-center justify-between gap-3 rounded-2xl border border-[#E6E0D4] dark:border-[#30363d] bg-white dark:bg-[#161b22] px-4 py-3">
              <div className="flex items-center gap-2 text-[#58524A] dark:text-[#c9d1d9]">
                {theme === 'dark' ? <Moon className="h-4 w-4 text-[#79c0ff]" /> : <Sun className="h-4 w-4 text-[#A8763F]" />}
                <div><p className="font-medium">Appearance</p><p className="text-[11px] text-[#8C8478] dark:text-[#8b949e]">Use the {theme === 'dark' ? 'dark' : 'light'} workspace theme</p></div>
              </div>
              <button type="button" onClick={onToggleTheme} className="rounded-full border border-[#E6E0D4] dark:border-[#30363d] px-3 py-1.5 text-[11.5px] font-medium text-[#58524A] dark:text-[#c9d1d9] hover:bg-[#F4F1EA] dark:hover:bg-[#21262d]">Switch to {theme === 'dark' ? 'light' : 'dark'}</button>
            </div>
          )}
          {feedback && <p className="rounded-xl bg-[#E9F0E9] dark:bg-[rgba(46,160,67,0.16)] px-3 py-2 text-[11.5px] text-[#3F5A45] dark:text-[#7ee787]" role="status">{feedback}</p>}
          <div className="rounded-2xl border border-[#E6E0D4] dark:border-[#30363d] bg-white dark:bg-[#161b22] p-4 space-y-3">
            <div><p className="font-medium text-[#58524A] dark:text-[#c9d1d9]">Workspace tools</p><p className="text-[11px] text-[#8C8478] dark:text-[#8b949e]">Open operational views without overcrowding the main navigation.</p></div>
            <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
              <button type="button" onClick={() => { onOpenConsole?.(); onClose(); }} className="inline-flex items-center gap-2 rounded-xl border border-[#E6E0D4] dark:border-[#30363d] px-3 py-2 text-left text-[11px] text-[#58524A] dark:text-[#c9d1d9] hover:bg-[#F4F1EA] dark:hover:bg-[#21262d]"><Activity className="h-3.5 w-3.5 text-[#5C7690]" />Operator console</button>
              <button type="button" onClick={() => { onOpenActivity?.(); onClose(); }} className="inline-flex items-center gap-2 rounded-xl border border-[#E6E0D4] dark:border-[#30363d] px-3 py-2 text-left text-[11px] text-[#58524A] dark:text-[#c9d1d9] hover:bg-[#F4F1EA] dark:hover:bg-[#21262d]"><Activity className="h-3.5 w-3.5 text-[#5C7690]" />Live activity</button>
              <button type="button" onClick={() => { onOpenLogs?.(); onClose(); }} className="inline-flex items-center gap-2 rounded-xl border border-[#E6E0D4] dark:border-[#30363d] px-3 py-2 text-left text-[11px] text-[#58524A] dark:text-[#c9d1d9] hover:bg-[#F4F1EA] dark:hover:bg-[#21262d]"><Terminal className="h-3.5 w-3.5 text-[#5C7690]" />Logs &amp; data flow</button>
              <button type="button" onClick={() => { onOpenBudgets?.(); onClose(); }} className="inline-flex items-center gap-2 rounded-xl border border-[#E6E0D4] dark:border-[#30363d] px-3 py-2 text-left text-[11px] text-[#58524A] dark:text-[#c9d1d9] hover:bg-[#F4F1EA] dark:hover:bg-[#21262d]"><Coins className="h-3.5 w-3.5 text-[#A8763F]" />Provider budgets</button>
              <button type="button" onClick={() => { onOpenAnalytics?.(); onClose(); }} className="inline-flex items-center gap-2 rounded-xl border border-[#E6E0D4] dark:border-[#30363d] px-3 py-2 text-left text-[11px] text-[#58524A] dark:text-[#c9d1d9] hover:bg-[#F4F1EA] dark:hover:bg-[#21262d]"><TrendingUp className="h-3.5 w-3.5 text-[#5B7F63]" />Analytics</button>
              <button type="button" onClick={() => { onOpenReviewQueue?.(); onClose(); }} className="inline-flex items-center gap-2 rounded-xl border border-[#E6E0D4] dark:border-[#30363d] px-3 py-2 text-left text-[11px] text-[#58524A] dark:text-[#c9d1d9] hover:bg-[#F4F1EA] dark:hover:bg-[#21262d]"><Inbox className="h-3.5 w-3.5 text-[#A8763F]" />Review queue</button>
              <button type="button" onClick={() => { onOpenScoreChanges?.(); onClose(); }} className="inline-flex items-center gap-2 rounded-xl border border-[#E6E0D4] dark:border-[#30363d] px-3 py-2 text-left text-[11px] text-[#58524A] dark:text-[#c9d1d9] hover:bg-[#F4F1EA] dark:hover:bg-[#21262d]"><Scale className="h-3.5 w-3.5 text-[#7A6683]" />Score changes</button>
            </div>
          </div>
          {providerHealth && <div className="rounded-2xl border border-[#E6E0D4] dark:border-[#30363d] bg-white dark:bg-[#161b22] p-4 space-y-3"><div><p className="font-medium text-[#58524A] dark:text-[#c9d1d9]">Provider health</p><p className="text-[11px] text-[#8C8478] dark:text-[#8b949e]">Retries, failures, and circuit-breaker state from recent telemetry.</p></div><div className="grid grid-cols-1 sm:grid-cols-3 gap-2">{Object.entries(providerHealth.reliability || {}).map(([provider, health]: [string, any]) => <div key={provider} className="rounded-xl bg-[#FAF8F4] dark:bg-[#21262d] p-2.5 text-[11px]"><div className="flex justify-between"><strong>{provider}</strong><span>{health.successRate ?? '—'}%</span></div><p className="text-[#8C8478] mt-1">{health.attempts} attempts · {health.failures} failures</p></div>)}</div>{(providerHealth.circuits || []).length > 0 && <p className="text-[11px] text-[#8C8478] dark:text-[#8b949e]">Circuits: {providerHealth.circuits.map((c: any) => `${c.provider} ${c.phase}`).join(' · ')}</p>}</div>}
          {configStatus?.qualityPolicy && <div className="rounded-2xl border border-[#E6E0D4] dark:border-[#30363d] bg-white dark:bg-[#161b22] p-4 space-y-3"><div><p className="font-medium text-[#58524A] dark:text-[#c9d1d9]">Quality and safety policy</p><p className="text-[11px] text-[#8C8478] dark:text-[#8b949e]">Active server-side controls used by qualification and outreach gates. These values are intentionally read-only here.</p></div><div className="grid grid-cols-2 sm:grid-cols-3 gap-2 text-[11px]">{[['Cooldown', `${configStatus.qualityPolicy.outreachCooldownDays} days`], ['Route freshness', `${configStatus.qualityPolicy.routeStalenessDays} days`], ['Visual audit', configStatus.qualityPolicy.visualAuditEnabled ? `enabled · max ${configStatus.qualityPolicy.visualAuditMaxPerRun}/run` : 'disabled'], ['Review refresh', configStatus.qualityPolicy.initialReviewEnabled ? 'enabled' : 'disabled'], ['Pilot validation', configStatus.qualityPolicy.pilotValidationMode ? 'enabled · soft floors relaxed' : 'off · conservative floors'], ['Live sending', configStatus.qualityPolicy.productionSendingEnabled ? 'enabled' : 'simulation only']].map(([name, value]) => <div key={String(name)} className="rounded-xl bg-[#FAF8F4] dark:bg-[#21262d] p-2.5"><span className="text-[#8C8478] block">{name}</span><strong className="capitalize">{value}</strong></div>)}</div>{configStatus.qualityPolicy.pilotValidationNote && <p className="text-[10.5px] text-[#8C8478]">{configStatus.qualityPolicy.pilotValidationNote}</p>}<p className="text-[10.5px] text-[#8C8478]">Change these through server configuration so policy changes remain auditable and cannot be altered accidentally from the browser.</p></div>}
          {/* Server-Side Secrets & Security Notice */}
          <div className="bg-[#E9F0E9] border border-[#CDDCC9] p-4 rounded-2xl flex items-start gap-3 text-[#3F5A45]">
            <ShieldCheck className="h-4.5 w-4.5 text-[#5B7F63] shrink-0 mt-0.5" strokeWidth={1.75} />
            <div className="space-y-1">
              <span className="font-medium block">
                Your API keys stay on the server
              </span>
              <p className="text-[12px] leading-relaxed text-[#4B6B53]">
                Keys are read from server environment variables and are never sent to or stored in the browser.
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
                <span className="text-[10.5px] text-[#B3AA9C] block">Language model</span>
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
                <span className="text-[11px] text-[#8C8478] block">
                  {configStatus?.llmProvider || 'Gemini 2.5'}
                </span>
              </div>

              {/* Discovery providers */}
              <div className="p-3.5 bg-[#FAF8F4] rounded-xl border border-[#F0EBE0] space-y-1.5">
                <span className="text-[10.5px] text-[#B3AA9C] block">Places search</span>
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
                <span className="text-[11px] text-[#8C8478] block">
                  {configStatus?.hasApifyKey ? `Apify Google Maps · ${configStatus?.apifyAccountCount || 1} named account${(configStatus?.apifyAccountCount || 1) === 1 ? '' : 's'}` : configStatus?.placesProvider || 'Web Search / Social Discovery'}
                </span>
              </div>

              {/* PostgreSQL Database */}
              <div className="p-3.5 bg-[#FAF8F4] rounded-xl border border-[#F0EBE0] space-y-1.5">
                <span className="text-[10.5px] text-[#B3AA9C] block">Storage</span>
                <div className="flex items-center gap-1.5">
                  <span className={`${configStatus?.persistenceMode === 'postgresql' ? 'text-[#5B7F63]' : 'text-[#A8763F]'} font-medium flex items-center gap-1`}>
                    <Database className="h-3.5 w-3.5" /> {configStatus?.persistenceMode === 'postgresql' ? 'Connected' : 'Memory fallback'}
                  </span>
                </div>
                <span className="text-[11px] text-[#8C8478] block">{configStatus?.persistenceMode === 'postgresql' ? 'PostgreSQL' : 'Not durable — development only'}</span>
              </div>

              {[
                ['Browserless', 'hasBrowserlessKey'],
                ['Firecrawl', 'hasFirecrawlKey'],
                ['Tavily', 'hasTavilyKey'],
                ['SerpAPI', 'hasSerpApiKey'],
              ].map(([label, key]) => (
                <div key={label} className="p-3.5 bg-[#FAF8F4] rounded-xl border border-[#F0EBE0] space-y-1.5">
                  <span className="text-[10.5px] text-[#B3AA9C] block">{label}</span>
                  <span className={`${configStatus?.[key] ? 'text-[#5B7F63]' : 'text-[#A8763F]'} font-medium flex items-center gap-1`}>
                    {configStatus?.[key] ? <><Check className="h-3.5 w-3.5" /> Configured</> : <><AlertCircle className="h-3.5 w-3.5" /> Not set</>}
                  </span>
                  <span className="text-[11px] text-[#8C8478] block">Optional fallback / enrichment</span>
                </div>
              ))}

              <div className="p-3.5 bg-[#FAF8F4] rounded-xl border border-[#F0EBE0] space-y-1.5">
                <span className="text-[10.5px] text-[#B3AA9C] block">Social enrichment</span>
                <span className={`${configStatus?.instaloaderEnabled || configStatus?.apifySocialEnrichmentEnabled ? 'text-[#5B7F63]' : 'text-[#A8763F]'} font-medium flex items-center gap-1`}>
                  {configStatus?.instaloaderEnabled || configStatus?.apifySocialEnrichmentEnabled ? <><Check className="h-3.5 w-3.5" /> Enabled</> : <><AlertCircle className="h-3.5 w-3.5" /> Disabled</>}
                </span>
                <span className="text-[11px] text-[#8C8478] block">Instaloader / Apify social</span>
              </div>
            </div>
          </div>

          {/* Agent Pipeline Breakdown */}
          <div className="bg-white p-5 rounded-2xl border border-[#E6E0D4] space-y-3">
            <span className="font-medium text-[#2C2924] flex items-center gap-1.5">
              <Layers className="h-4 w-4 text-[#5B7F63]" strokeWidth={1.75} />
              <span>How it works</span>
            </span>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-[11.5px]">
              <div className="p-2.5 bg-[#FAF8F4] rounded-xl border border-[#F0EBE0]">
                <strong className="text-[#5C7690] font-medium">Finds leads — </strong>
                <span className="text-[#58524A]">uses Places search and available fallbacks</span>
              </div>
              <div className="p-2.5 bg-[#FAF8F4] rounded-xl border border-[#F0EBE0]">
                <strong className="text-[#5C7690] font-medium">Checks websites — </strong>
                <span className="text-[#58524A]">looks for useful gaps and opportunities</span>
              </div>
              <div className="p-2.5 bg-[#FAF8F4] rounded-xl border border-[#F0EBE0]">
                <strong className="text-[#A8763F] font-medium">Scores leads — </strong>
                <span className="text-[#58524A]">estimates fit, need, and reachability</span>
              </div>
              <div className="p-2.5 bg-[#FAF8F4] rounded-xl border border-[#F0EBE0]">
                <strong className="text-[#7A6683] font-medium">Checks scores — </strong>
                <span className="text-[#58524A]">looks for weak evidence or over-scoring</span>
              </div>
              <div className="p-2.5 bg-[#FAF8F4] rounded-xl border border-[#F0EBE0] sm:col-span-2">
                <strong className="text-[#5B7F63] font-medium">Writes a draft — </strong>
                <span className="text-[#58524A]">prepares a message for your approval</span>
              </div>
            </div>
          </div>

          <div className="bg-white p-5 rounded-2xl border border-[#E6E0D4] flex items-center justify-between gap-4">
            <div>
              <span className="font-medium text-[#2C2924] block">Refresh old evidence</span>
              <p className="text-[11.5px] text-[#8C8478] mt-1">Check whether saved lead information has changed.</p>
            </div>
            {onRunTemporalMonitor && <button type="button" onClick={() => void runMonitor()} disabled={isMonitoring || monitorState?.running} className="shrink-0 px-3 py-1.5 rounded-full bg-[#E9F0E9] text-[#3F5A45] text-[11.5px] font-medium hover:bg-[#DCE9DC] disabled:opacity-50">{isMonitoring || monitorState?.running ? 'Checking…' : 'Check now'}</button>}
          </div>
          <div className="bg-[#FAF8F4] dark:bg-[#161b22] border border-[#F0EBE0] dark:border-[#30363d] rounded-xl px-3 py-2.5 text-[11.5px] text-[#58524A] dark:text-[#c9d1d9]" aria-live="polite">
            {!monitorState ? 'No evidence refresh has been run yet.' : monitorState.running ? 'Evidence refresh is running in the background…' : monitorState.result ? `Last check: ${monitorState.result.checked} eligible leads checked · ${monitorState.result.skipped} skipped · ${monitorState.result.reviews?.refreshed || 0} bounded review sources refreshed · ${monitorState.result.reviews?.newReviews || 0} new reviews · ${monitorState.result.triggers?.length || 0} changes found${monitorState.result.errors?.length ? ` · ${monitorState.result.errors.length} errors` : ''}.` : monitorState.error ? `Last check failed: ${monitorState.error}` : 'No evidence refresh has been run yet.'}
          </div>
          {monitorState?.result?.candidates?.length > 0 && (
            <div className="bg-white dark:bg-[#161b22] border border-[#E6E0D4] dark:border-[#30363d] rounded-xl px-3 py-2.5 text-[11px] text-[#58524A] dark:text-[#c9d1d9]">
              <p className="font-medium mb-1">Leads checked</p>
              <div className="flex flex-wrap gap-1.5">
                {monitorState.result.candidates.map((candidate: { leadId: string; name: string }) => (
                  <span key={candidate.leadId} className="rounded-full bg-[#FAF8F4] dark:bg-[#21262d] border border-[#F0EBE0] dark:border-[#30363d] px-2 py-0.5">{candidate.name}</span>
                ))}
              </div>
            </div>
          )}

          <div className="bg-white p-5 rounded-2xl border border-[#E6E0D4] space-y-2">
            <div className="flex items-center justify-between"><span className="font-medium text-[#2C2924]">Scoring feedback</span><span className="text-[11px] text-[#8C8478]">Manual review only</span></div>
            <p className="text-[11.5px] text-[#58524A]">{calibration ? `${calibration.labeledOutcomes} labeled outcome(s) from ${calibration.sampleSize} lead(s).` : 'Outcome calibration report unavailable.'}</p>
            {calibration?.recommendedThreshold != null && <p className="text-[11px] text-[#5B7F63]">Observed threshold candidate: {calibration.recommendedThreshold}/100 — validate on a holdout before applying.</p>}
            {calibration && calibration.labeledOutcomes < 5 && <p className="text-[11px] text-[#A8763F]">Collect more real replies, meetings, proposals, and wins before changing weights.</p>}
          </div>

          <div className="bg-white dark:bg-[#161b22] p-5 rounded-2xl border border-[#E6E0D4] dark:border-[#30363d] space-y-3">
            <div className="flex items-center justify-between gap-3">
              <div><span className="font-medium text-[#2C2924] dark:text-[#f0f6fc] block">Discovery benchmark</span><p className="text-[11.5px] text-[#8C8478] dark:text-[#8b949e] mt-1">Compare one saved run with an independent reference list. One business name per line.</p></div>
              <span className="text-[10.5px] rounded-full border border-[#E7C98B] bg-[#FFF8E8] px-2 py-1 text-[#8A6427]">Developer tool</span>
            </div>
            <select value={benchmarkRunId} onChange={(e) => setBenchmarkRunId(e.target.value)} className="w-full rounded-xl border border-[#E6E0D4] dark:border-[#30363d] bg-[#FAF8F4] dark:bg-[#21262d] px-3 py-2 text-[12px] text-[#58524A] dark:text-[#c9d1d9]">
              <option value="">Choose a saved run</option>
              {runs.map((run) => <option key={run.id} value={run.id}>{run.category} · {run.city} · {new Date(run.startedAt).toLocaleString()}</option>)}
            </select>
            <textarea value={benchmarkReference} onChange={(e) => setBenchmarkReference(e.target.value)} rows={4} placeholder={'Example Business\nAnother Business'} className="w-full rounded-xl border border-[#E6E0D4] dark:border-[#30363d] bg-[#FAF8F4] dark:bg-[#21262d] px-3 py-2 text-[12px] text-[#2C2924] dark:text-[#f0f6fc] placeholder-[#B3AA9C] outline-none resize-y" />
            <button type="button" onClick={() => void runBenchmark()} disabled={!benchmarkRunId || !benchmarkReference.trim() || isBenchmarking} className="rounded-full bg-[#5C7690] px-3 py-1.5 text-[11.5px] font-medium text-white disabled:opacity-50">{isBenchmarking ? 'Running…' : 'Run benchmark'}</button>
            {benchmarkResult && <div className="grid grid-cols-3 gap-2 rounded-xl bg-[#FAF8F4] dark:bg-[#21262d] p-3 text-[11px]"><div><span className="text-[#8C8478] block">Recall</span><strong>{benchmarkResult.recall == null ? '—' : `${benchmarkResult.recall}%`}</strong></div><div><span className="text-[#8C8478] block">Precision</span><strong>{benchmarkResult.precisionAgainstReference == null ? '—' : `${benchmarkResult.precisionAgainstReference}%`}</strong></div><div><span className="text-[#8C8478] block">Missed</span><strong>{benchmarkResult.missedBusinesses?.length ?? 0}</strong></div></div>}
          </div>
        </div>

        <div className="px-6 py-4 border-t border-[#F0EBE0] dark:border-[#30363d] bg-white dark:bg-[#161b22] flex justify-end gap-2 shrink-0">
          <button
            onClick={onClose}
            className="px-4 py-2 bg-[#F4F1EA] dark:bg-[#21262d] hover:bg-[#ECE7DD] dark:hover:bg-[#30363d] text-[#58524A] dark:text-[#c9d1d9] rounded-full text-[12.5px] font-medium transition-colors"
          >
            Cancel
          </button>
        </div>
      </div>
    </div>
  );
};
