import React, { useEffect, useState } from 'react';
import { X, Cpu, RefreshCw, Terminal, Coins, TrendingUp } from 'lucide-react';
import {
  apiClient,
  providerHealthSchema,
  temporalMonitorStatusSchema,
} from '../lib/apiClient';
import { useDocumentVisibility } from '../lib/useDocumentVisibility';
import { useEscapeKey } from '../lib/useEscapeKey';
import { humanize } from '../lib/labels';

interface SettingsModalProps {
  isOpen: boolean;
  onClose: () => void;
  configStatus: any;
  onRunTemporalMonitor?: () => Promise<any>;
  onRefresh?: () => Promise<void> | void;
  onOpenLogs: () => void;
  onOpenBudgets: () => void;
  onOpenAnalytics: () => void;
}

const STATES: Record<string, string> = { ready: 'Ready', paused: 'Paused', used_up: 'Used up', not_set: 'No key', not_installed: 'Not installed' };
const muted = 'text-[#736B60] dark:text-[#8b949e]';
const strong = 'text-[#2C2924] dark:text-[#f0f6fc]';
const button = 'shrink-0 inline-flex items-center gap-1.5 rounded-full border border-[#E6E0D4] dark:border-[#30363d] px-3 py-1.5 text-[12px] font-medium text-[#58524A] dark:text-[#c9d1d9] hover:bg-[#F4F1EA] dark:hover:bg-[#21262d] disabled:opacity-50';

const Box: React.FC<{ title: string; note?: React.ReactNode; action?: React.ReactNode; children?: React.ReactNode }> = ({ title, note, action, children }) => (
  <section className="rounded-2xl border border-[#E6E0D4] dark:border-[#30363d] bg-white dark:bg-[#161b22] p-4 space-y-3">
    <div className="flex items-start justify-between gap-4">
      <div>
        <h3 className={`text-[13px] font-medium ${strong}`}>{title}</h3>
        {note && <p className={`mt-0.5 text-[12px] ${muted}`}>{note}</p>}
      </div>
      {action}
    </div>
    {children}
  </section>
);

export const SettingsModal: React.FC<SettingsModalProps> = ({
  isOpen, onClose, configStatus, onRunTemporalMonitor, onRefresh, onOpenLogs, onOpenBudgets, onOpenAnalytics,
}) => {
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [isMonitoring, setIsMonitoring] = useState(false);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [isTesting, setIsTesting] = useState(false);
  const [testResult, setTestResult] = useState<{ text: string; ok: boolean } | null>(null);
  const [monitorState, setMonitorState] = useState<any>(null);
  const [providerHealth, setProviderHealth] = useState<any>(null);
  const isVisible = useDocumentVisibility();

  useEffect(() => {
    if (!isOpen || !isVisible) return;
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

  const sendTest = async () => {
    setIsTesting(true);
    setTestResult(null);
    try {
      setTestResult({ text: (await apiClient.post<{ message: string }>('/api/outreach/test-email', undefined, { timeoutMs: 60_000 })).message, ok: true });
    } catch (error) {
      setTestResult({ text: error instanceof Error ? error.message : 'The test email could not be sent.', ok: false });
    } finally {
      setIsTesting(false);
    }
  };

  if (!isOpen) return null;

  const isSaved = configStatus?.persistenceMode === 'postgresql';
  const cooldownDays = configStatus?.qualityPolicy?.outreachCooldownDays;
  const failing = Object.entries(providerHealth?.reliability || {}).filter(([, health]: [string, any]) => health.failures > 0) as [string, any][];
  const paused = (providerHealth?.circuits || []).filter((circuit: any) => circuit.phase !== 'closed').map((circuit: any) => humanize(circuit.provider));
  const lastCheck = monitorState?.result;
  const isChecking = isMonitoring || Boolean(monitorState?.running);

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

        <div className="p-6 space-y-4 text-[12.5px] bg-[#FDFCFA] dark:bg-[#0d1117] overflow-y-auto custom-scrollbar">
          {feedback && <p className="rounded-xl bg-[#E9F0E9] dark:bg-[rgba(46,160,67,0.16)] px-3 py-2 text-[12px] text-[#3F5A45] dark:text-[#7ee787]" role="status">{feedback}</p>}

          <Box title="Reports">
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
              {([
                [TrendingUp, 'Results and reports', onOpenAnalytics],
                [Coins, 'Costs and limits', onOpenBudgets],
                [Terminal, 'Technical logs', onOpenLogs],
              ] as [React.ElementType, string, () => void][]).map(([Icon, label, open]) => (
                <button key={label} type="button" onClick={() => { open(); onClose(); }} className="inline-flex items-center gap-2 rounded-xl border border-[#E6E0D4] dark:border-[#30363d] px-3 py-2 text-left text-[12px] text-[#58524A] dark:text-[#c9d1d9] hover:bg-[#F4F1EA] dark:hover:bg-[#21262d]">
                  <Icon className="h-3.5 w-3.5 text-[#5B7F63]" /> {label}
                </button>
              ))}
            </div>
          </Box>

          <Box
            title="Saved data"
            note={<>
              {configStatus?.totalLeads ?? 0} leads · {configStatus?.totalRuns ?? 0} searches
              {configStatus && !isSaved && <strong className="block font-medium text-[#A8763F]">There is no database, so all leads are lost when the server restarts. Set DATABASE_URL.</strong>}
            </>}
            action={<button type="button" onClick={() => void refreshWorkspace()} disabled={!onRefresh || isRefreshing} className={button}>
              <RefreshCw className={`h-3.5 w-3.5 ${isRefreshing ? 'animate-spin' : ''}`} /> Refresh
            </button>}
          />

          <Box
            title="Check saved leads for changes"
            note="Looks again for new reviews, a new website or new contact details. The app also does this by itself."
            action={onRunTemporalMonitor && <button type="button" onClick={() => void runMonitor()} disabled={isChecking} className={button}>{isChecking ? 'Checking…' : 'Check now'}</button>}
          >
            {monitorState && (
              <p className={`text-[12px] ${muted}`} aria-live="polite">
                {monitorState.running ? 'Checking now. You can keep working.' : lastCheck ? `Last check: ${lastCheck.checked} leads checked · ${lastCheck.newReviews} new reviews · ${lastCheck.changes} changes found${lastCheck.stillDue ? ` · ${lastCheck.stillDue} more wait for the next check` : ''}${lastCheck.errors.length ? ` · ${lastCheck.errors.length} errors: ${lastCheck.errors[0]}` : ''}.` : monitorState.error ? `Last check failed: ${monitorState.error}` : 'Not run yet.'}
              </p>
            )}
            {lastCheck?.leads?.length > 0 && <p className={`text-[12px] ${muted}`}>Checked: {lastCheck.leads.map((checked: { name: string }) => checked.name).join(', ')}</p>}
          </Box>

          {configStatus?.appSendsEmail && (
            <Box
              title="See your own email first"
              note="Sends a test to the mailbox in SENDCOREX_REPLY_TO, so that you see how your emails arrive."
              action={<button type="button" onClick={() => void sendTest()} disabled={isTesting} className={button}>{isTesting ? 'Sending…' : 'Send me a test'}</button>}
            >
              {testResult && <p role="status" className={`text-[12px] ${testResult.ok ? 'text-[#3F5A45] dark:text-[#7ee787]' : 'text-[#A85F4F] dark:text-[#ff7b72]'}`}>{testResult.text}</p>}
            </Box>
          )}

          <Box title="Services" note="Who does each job. The first one is tried first; the next one is used when it cannot answer. Your keys stay on the server.">
            {(providerHealth?.warnings || []).length > 0 && (
              <ul className="rounded-xl border border-[#EAD9BD] dark:border-[#5a4520] bg-[#FBF5EA] dark:bg-[#2b2111] p-3 space-y-1.5 text-[12px] text-[#7A5527] dark:text-[#e3b341]">
                {providerHealth.warnings.map((warning: string) => <li key={warning} className="break-words">{warning}</li>)}
              </ul>
            )}
            {!providerHealth && <p className={`text-[12px] ${muted}`}>The state of the services could not be loaded.</p>}
            {(providerHealth?.services || []).length > 0 && (
              <div className="divide-y divide-[#F0EBE0] dark:divide-[#30363d] rounded-xl border border-[#F0EBE0] dark:border-[#30363d] text-[12px]">
                {providerHealth.services.map((group: any) => (
                  <div key={group.job} className="p-3 sm:grid sm:grid-cols-[9.5rem_1fr] sm:gap-3">
                    <span className={`block font-medium mb-1 sm:mb-0 ${strong}`}>{group.job}</span>
                    <ol className="space-y-1">
                      {group.steps.map((step: any, index: number) => (
                        <li key={step.name} className="flex items-baseline justify-between gap-3">
                          <span className={step.state === 'not_set' ? muted : strong}>{index + 1}. {step.name}</span>
                          <span className={`shrink-0 text-right ${step.state === 'ready' ? 'text-[#5B7F63] dark:text-[#7ee787]' : step.state === 'not_set' ? muted : 'text-[#A8763F]'}`}>
                            {STATES[step.state]}{step.detail ? ` · ${step.detail}` : ''}
                          </span>
                        </li>
                      ))}
                    </ol>
                  </div>
                ))}
              </div>
            )}
            {failing.length > 0 && (
              <p className={`text-[12px] ${muted}`}>
                Failed requests: {failing.map(([provider, health]) => `${humanize(provider)} ${health.failures} of ${health.attempts}`).join(', ')}
                {paused.length > 0 && `. Paused for a while after repeated failures: ${paused.join(', ')}`}
              </p>
            )}
          </Box>

          <p className={`px-1 text-[12px] ${muted}`}>
            The app sends nothing by itself. {cooldownDays ? `It waits ${cooldownDays} days before you can contact the same business again, and` : 'It'} never lets you contact a business that said no.
          </p>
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
