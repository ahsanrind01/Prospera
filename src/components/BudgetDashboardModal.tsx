import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Coins,
  RefreshCw,
  X,
  Layers,
  Server,
  ShieldCheck,
  CheckCircle2,
  AlertTriangle,
  Zap,
  TrendingUp,
  Activity,
  DollarSign,
  Radio,
  Lock,
} from 'lucide-react';
import { apiClient, providerBudgetsSchema } from '../lib/apiClient';
import { useDocumentVisibility } from '../lib/useDocumentVisibility';
import { useEscapeKey } from '../lib/useEscapeKey';
import { humanize } from '../lib/labels';

interface AccountBudget {
  provider: string;
  account: string;
  used: number;
  cap: number;
  remaining: number;
  reserved: number;
}

interface InactiveAccountBudget {
  account: string;
  used: number;
  reserved: number;
}

interface BucketBudget {
  bucket: string;
  used: number;
  cap: number;
  remaining: number;
  reserved: number;
}

interface ExternalProviderBudget {
  provider: string;
  used: number;
  cap: number;
  remaining: number;
  reserved: number;
  configured?: boolean;
}

interface BudgetDashboardModalProps {
  isOpen: boolean;
  onClose: () => void;
}

const PROVIDER_LABELS: Record<string, { label: string; description: string }> = {
  tavily: { label: 'Tavily', description: 'Web search' },
  pagespeed: { label: 'Google PageSpeed', description: 'Tests how fast websites load' },
  firecrawl: { label: 'Firecrawl', description: 'Reads website pages' },
  serpapi: { label: 'SerpAPI', description: 'Google search results' },
  hunter: { label: 'Hunter.io', description: 'Finds email addresses' },
  snov: { label: 'Snov.io', description: 'Finds email addresses' },
  zerobounce: { label: 'ZeroBounce', description: 'Checks if an email address works' },
  twilio: { label: 'Twilio', description: 'Checks phone numbers' },
  veriphone: { label: 'Veriphone', description: 'Checks phone numbers' },
  lobstr: { label: 'Lobstr', description: 'Reads social pages' },
  places: { label: 'Google Places', description: 'Google Maps details' },
  whoisxml: { label: 'WhoisXML', description: 'Checks who owns a website' },
  browserless: { label: 'Browserless', description: 'Takes pictures of websites' },
};

const BUCKET_DESCRIPTIONS: Record<string, string> = {
  maps_discovery: 'Finding businesses on Google Maps',
  meta_ads: 'Checking Facebook and Instagram ads',
  review_monitoring: 'Reading customer reviews',
  experiment_sampling: 'Test searches',
};

export const BudgetDashboardModal: React.FC<BudgetDashboardModalProps> = ({ isOpen, onClose }) => {
  const [apifySnapshot, setApifySnapshot] = useState<any>(null);
  const [externalProviders, setExternalProviders] = useState<ExternalProviderBudget[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [updatedAt, setUpdatedAt] = useState<string | null>(null);
  const [activeTab, setActiveTab] = useState<'all' | 'apify' | 'external'>('all');
  const isVisible = useDocumentVisibility();

  const loadBudgets = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const payload = await apiClient.get<any>('/api/provider-budgets', undefined, providerBudgetsSchema);
      setApifySnapshot(payload?.legacy?.apify || null);

      const ext = (payload?.legacy?.providers || payload?.providers || [])
        .filter((row: any) => !String(row.provider).startsWith('apify:') && row.provider !== 'apify')
        .map((row: any) => ({
          provider: row.provider,
          used: Number(row.used || 0),
          cap: Number(row.cap || 0),
          remaining: Number(row.remaining || 0),
          reserved: Number(row.reserved || 0),
          configured: row.configured ?? true,
        }));
      setExternalProviders(ext);
      setUpdatedAt(new Date().toISOString());
    } catch (err: any) {
      setError(err?.message || 'The costs could not be loaded.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (isOpen && isVisible) void loadBudgets();
  }, [isOpen, isVisible, loadBudgets]);

  // Periodic live refresh while open
  useEffect(() => {
    if (!isOpen || !isVisible) return;
    const timer = window.setInterval(() => void loadBudgets(), 20000);
    return () => window.clearInterval(timer);
  }, [isOpen, isVisible, loadBudgets]);

  // Derived Apify totals
  const apifyTotals = useMemo(() => {
    if (!apifySnapshot) return { used: 0, cap: 0, remaining: 0, reserved: 0, accounts: [], buckets: [], inactiveAccounts: [] as InactiveAccountBudget[] };
    const used = Number(apifySnapshot.used || 0);
    const cap = Number(apifySnapshot.cap || 0);
    const remaining = Number(apifySnapshot.remaining || 0);
    const reserved = Number(apifySnapshot.reserved || 0);
    const accounts = (apifySnapshot.accounts || []) as AccountBudget[];
    const buckets = (apifySnapshot.buckets || []) as BucketBudget[];
    const unattributed = Number(apifySnapshot.unattributed || 0);
    const inactiveAccountSpend = Number(apifySnapshot.inactiveAccountSpend || 0);
    const inactiveAccounts = (apifySnapshot.inactiveAccounts || []) as InactiveAccountBudget[];
    return { used, cap, remaining, reserved, accounts, buckets, unattributed, inactiveAccountSpend, inactiveAccounts };
  }, [apifySnapshot]);

  useEscapeKey(isOpen, onClose);

  if (!isOpen) return null;

  const renderProgressBar = (used: number, cap: number) => {
    const safeCap = Math.max(cap, used, 1);
    const pct = Math.min(100, (used / safeCap) * 100);
    let colorClass = 'bg-emerald-500';
    if (pct >= 90) colorClass = 'bg-rose-500';
    else if (pct >= 70) colorClass = 'bg-amber-500';

    return (
      <div className="w-full h-2 rounded-full bg-slate-100 dark:bg-slate-800 overflow-hidden mt-2">
        <div
          className={`h-full rounded-full transition-all duration-500 ${colorClass}`}
          style={{ width: `${pct}%` }}
        />
      </div>
    );
  };

  return (
    <div
      className="fixed inset-0 z-[70] flex items-center justify-center p-4 sm:p-6 bg-black/40 backdrop-blur-xs animate-fade-in"
      role="dialog"
      aria-modal="true"
      aria-labelledby="budget-modal-title"
      onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}
    >
      <div className="w-full max-w-5xl max-h-[90vh] flex flex-col rounded-3xl bg-white dark:bg-[#161b22] border border-[#E6E0D4] dark:border-[#30363d] shadow-2xl overflow-hidden animate-scale-in">
        {/* Modal Header */}
        <div className="flex items-center justify-between px-6 py-5 bg-[#FAF8F4] dark:bg-[#0d1117] border-b border-[#E6E0D4] dark:border-[#30363d]">
          <div className="flex items-center gap-3">
            <div className="h-10 w-10 rounded-2xl bg-amber-100 dark:bg-amber-950/60 border border-amber-300 dark:border-amber-700/60 flex items-center justify-center text-amber-700 dark:text-amber-300 shadow-xs">
              <Coins className="h-5 w-5" />
            </div>
            <div>
              <div className="flex items-center gap-2">
                <h2 id="budget-modal-title" className="text-lg font-serif font-semibold text-slate-900 dark:text-white">
                  Costs and limits
                </h2>
              </div>
              <p className="text-xs text-[#736B60] dark:text-[#8b949e] mt-0.5">
                What each service has used this month, and where it stops.
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => void loadBudgets()}
              disabled={loading}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-semibold bg-white dark:bg-slate-800 border border-[#E6E0D4] dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-[#F4F1EA] dark:hover:bg-slate-700 transition shadow-xs disabled:opacity-50"
              title="Refresh live usage"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
              <span>Refresh</span>
            </button>

            <button
              type="button"
              onClick={onClose}
              className="h-8 w-8 rounded-full border border-[#E6E0D4] dark:border-slate-800 flex items-center justify-center text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition"
              title="Close"
              aria-label="Close costs and limits"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        {/* Top Summary Metric Cards */}
        <div className="p-6 pb-2 border-b border-[#F0EBE0] dark:border-[#30363d] bg-slate-50/50 dark:bg-slate-900/20">
          {error && (
            <div className="mb-4 rounded-2xl bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800 p-3 text-xs text-rose-700 dark:text-rose-300 flex items-center gap-2">
              <AlertTriangle className="h-4 w-4 shrink-0" />
              <span>{error}</span>
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3.5">
            {/* Total Apify Spend */}
            <div className="bg-white dark:bg-[#161b22] border border-slate-200 dark:border-slate-800 rounded-2xl p-4 shadow-xs">
              <div className="flex items-center justify-between text-xs text-slate-500 dark:text-slate-400 font-medium">
                <span>Apify, estimated spend</span>
                <DollarSign className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400" />
              </div>
              <div className="mt-1.5 flex items-baseline gap-1.5">
                <span className="text-xl font-bold font-mono text-slate-900 dark:text-white">
                  ${apifyTotals.used.toFixed(2)}
                </span>
                <span className="text-xs text-slate-500 font-mono">
                  / ${apifyTotals.cap.toFixed(2)} USD
                </span>
              </div>
              {renderProgressBar(apifyTotals.used, apifyTotals.cap)}
              <div className="mt-2 flex justify-between text-[12px] text-slate-500">
                <span>{((apifyTotals.used / Math.max(1, apifyTotals.cap)) * 100).toFixed(1)}% used</span>
                <span className="text-emerald-600 dark:text-emerald-400 font-semibold">
                  ${apifyTotals.remaining.toFixed(2)} left
                </span>
              </div>
              {(apifyTotals.unattributed > 0 || apifyTotals.inactiveAccountSpend > 0) && (
                <p className="mt-2 text-[11px] leading-tight text-amber-700 dark:text-amber-300">
                  Includes ${(
                    apifyTotals.unattributed + apifyTotals.inactiveAccountSpend
                  ).toFixed(2)} from older or removed accounts.
                </p>
              )}
            </div>

            {/* Apify In-Flight Reserved */}
            <div className="bg-white dark:bg-[#161b22] border border-slate-200 dark:border-slate-800 rounded-2xl p-4 shadow-xs">
              <div className="flex items-center justify-between text-xs text-slate-500 dark:text-slate-400 font-medium">
                <span>Set aside right now</span>
                <Radio className="h-3.5 w-3.5 text-indigo-600 dark:text-indigo-400" />
              </div>
              <div className="mt-1.5 flex items-baseline gap-1.5">
                <span className="text-xl font-bold font-mono text-slate-900 dark:text-white">
                  ${apifyTotals.reserved.toFixed(2)}
                </span>
                <span className="text-xs text-slate-500">for running searches</span>
              </div>
              <p className="mt-2 text-[12px] text-slate-500 leading-tight">
                Goes back to zero when the searches finish.
              </p>
            </div>

            {/* Active Accounts Count */}
            <div className="bg-white dark:bg-[#161b22] border border-slate-200 dark:border-slate-800 rounded-2xl p-4 shadow-xs">
              <div className="flex items-center justify-between text-xs text-slate-500 dark:text-slate-400 font-medium">
                <span>Apify accounts</span>
                <Server className="h-3.5 w-3.5 text-blue-600 dark:text-blue-400" />
              </div>
              <div className="mt-1.5 flex items-baseline gap-1.5">
                <span className="text-xl font-bold font-mono text-slate-900 dark:text-white">
                  {apifyTotals.accounts.length}
                </span>
                <span className="text-xs text-slate-500">in use</span>
              </div>
              <p className="mt-2 text-[12px] text-slate-500 leading-tight">
                When one reaches its limit, the next takes over. Limits are set here, not by Apify.
              </p>
            </div>

            {/* Configured External APIs */}
            <div className="bg-white dark:bg-[#161b22] border border-slate-200 dark:border-slate-800 rounded-2xl p-4 shadow-xs">
              <div className="flex items-center justify-between text-xs text-slate-500 dark:text-slate-400 font-medium">
                <span>Other services</span>
                <Zap className="h-3.5 w-3.5 text-amber-600 dark:text-amber-400" />
              </div>
              <div className="mt-1.5 flex items-baseline gap-1.5">
                <span className="text-xl font-bold font-mono text-slate-900 dark:text-white">
                  {externalProviders.length}
                </span>
                <span className="text-xs text-slate-500">connected</span>
              </div>
              <p className="mt-2 text-[12px] text-slate-500 leading-tight">
                Only services with a key are listed.
              </p>
            </div>
          </div>

          {/* Section Filter Pills */}
          <div className="flex items-center gap-2 mt-4 pt-3 border-t border-slate-200/60 dark:border-slate-800">
            <button
              onClick={() => setActiveTab('all')}
              className={`px-3 py-1.5 rounded-xl text-xs font-bold transition ${
                activeTab === 'all'
                  ? 'bg-emerald-600 text-white shadow-xs'
                  : 'bg-white dark:bg-slate-800 text-slate-600 dark:text-slate-300 hover:bg-slate-100'
              }`}
            >
              All
            </button>
            <button
              onClick={() => setActiveTab('apify')}
              className={`px-3 py-1.5 rounded-xl text-xs font-bold transition flex items-center gap-1.5 ${
                activeTab === 'apify'
                  ? 'bg-emerald-600 text-white shadow-xs'
                  : 'bg-white dark:bg-slate-800 text-slate-600 dark:text-slate-300 hover:bg-slate-100'
              }`}
            >
              <Server className="w-3 h-3" />
              Apify ({apifyTotals.accounts.length})
            </button>
            <button
              onClick={() => setActiveTab('external')}
              className={`px-3 py-1.5 rounded-xl text-xs font-bold transition flex items-center gap-1.5 ${
                activeTab === 'external'
                  ? 'bg-emerald-600 text-white shadow-xs'
                  : 'bg-white dark:bg-slate-800 text-slate-600 dark:text-slate-300 hover:bg-slate-100'
              }`}
            >
              <Zap className="w-3 h-3" />
              Other services ({externalProviders.length})
            </button>
          </div>
        </div>

        {/* Scrollable Main Content */}
        <div className="flex-1 overflow-y-auto p-6 space-y-6 custom-scrollbar">
          {/* 1. Apify Named Accounts Section */}
          {(activeTab === 'all' || activeTab === 'apify') && (
            <section className="space-y-3">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <Server className="h-4 w-4 text-indigo-600 dark:text-indigo-400" />
                  <h3 className="font-bold text-sm text-slate-900 dark:text-white">
                    Apify accounts, in the order they are used
                  </h3>
                </div>
                <span className="text-xs text-slate-500">
                  Total limit: <strong>${apifyTotals.cap.toFixed(2)} USD</strong>
                </span>
              </div>

              {apifyTotals.accounts.length === 0 ? (
                <div className="p-4 rounded-2xl bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800 text-xs text-amber-800 dark:text-amber-300">
                  No Apify account is connected. An administrator can add one in <code className="font-mono">.env</code> as <code className="font-mono">APIFY_NAME1_API_TOKEN</code>. It is needed to search Google Maps.
                </div>
              ) : (
                <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
                  {apifyTotals.accounts.map((acc, index) => {
                    const pct = Math.min(100, (acc.used / Math.max(1, acc.cap)) * 100);
                    return (
                      <div
                        key={acc.account}
                        className="bg-white dark:bg-[#161b22] border border-slate-200 dark:border-slate-800 rounded-2xl p-4 shadow-xs space-y-2"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <div className="flex items-center gap-2">
                            <span className="h-2 w-2 rounded-full bg-emerald-500" />
                            <span className="font-bold text-xs capitalize text-slate-900 dark:text-white">
                              Account {acc.account}
                            </span>
                          </div>
                          <span className="text-[12px] font-mono font-semibold text-slate-700 dark:text-slate-300">
                            ${acc.used.toFixed(2)} / ${acc.cap.toFixed(2)} USD
                          </span>
                        </div>

                        {renderProgressBar(acc.used, acc.cap)}

                        <div className="flex items-center justify-between text-[12px] text-slate-500 pt-1">
                          <span>${acc.remaining.toFixed(2)} remaining</span>
                          {acc.reserved > 0 && (
                            <span className="text-amber-600 font-mono">${acc.reserved.toFixed(2)} reserved</span>
                          )}
                          <span className="text-[11px] text-slate-400">No. {index + 1}</span>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}

              {/* Unattributed Spend Notice if exists */}
              {apifyTotals.unattributed > 0 && (
                <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-900/60 border border-slate-200 dark:border-slate-800 flex items-center justify-between text-xs text-slate-600 dark:text-slate-400">
                  <span>Older spend with no account saved:</span>
                  <strong className="font-mono text-slate-900 dark:text-white">
                    ${apifyTotals.unattributed.toFixed(2)} USD
                  </strong>
                </div>
              )}
              {apifyTotals.inactiveAccountSpend > 0 && (
                <div className="p-3 rounded-xl bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800 flex items-center justify-between text-xs text-amber-800 dark:text-amber-300">
                  <span>
                    Spent by accounts no longer used (included in the total):{' '}
                    {apifyTotals.inactiveAccounts.map((account) => account.account).join(', ')}
                  </span>
                  <strong className="font-mono">${apifyTotals.inactiveAccountSpend.toFixed(2)} USD</strong>
                </div>
              )}
            </section>
          )}

          {/* 2. Apify Operation Governance Buckets */}
          {(activeTab === 'all' || activeTab === 'apify') && apifyTotals.buckets.length > 0 && (
            <section className="space-y-3 pt-2">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <Layers className="h-4 w-4 text-emerald-600 dark:text-emerald-400" />
                  <h3 className="font-bold text-sm text-slate-900 dark:text-white">
                    Apify limits by task
                  </h3>
                </div>
                <span className="text-xs text-slate-500">
                  Each task has its own limit
                </span>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
                {apifyTotals.buckets.map((b) => {
                  const label = humanize(b.bucket);
                  const desc = BUCKET_DESCRIPTIONS[b.bucket] || '';
                  return (
                    <div
                      key={b.bucket}
                      className="bg-white dark:bg-[#161b22] border border-slate-200 dark:border-slate-800 rounded-2xl p-4 shadow-xs space-y-2"
                    >
                      <div className="flex items-center justify-between gap-1">
                        <span className="font-bold text-xs capitalize text-slate-900 dark:text-white truncate">
                          {label}
                        </span>
                        <span className="text-[11px] font-mono text-slate-600 dark:text-slate-400 shrink-0">
                          ${b.used.toFixed(2)} / ${b.cap.toFixed(2)}
                        </span>
                      </div>

                      <p className="text-[11px] text-slate-500 leading-tight">
                        {desc}
                      </p>

                      {renderProgressBar(b.used, b.cap)}

                      <div className="flex items-center justify-between text-[11px] text-slate-500 pt-0.5">
                        <span className="text-emerald-600 dark:text-emerald-400 font-semibold">
                          ${b.remaining.toFixed(2)} left
                        </span>
                        {b.reserved > 0 && (
                          <span className="text-amber-600 font-mono">${b.reserved.toFixed(2)} set aside</span>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            </section>
          )}

          {/* 3. Configured External Search & AI APIs */}
          {(activeTab === 'all' || activeTab === 'external') && (
            <section className="space-y-3 pt-2">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <Zap className="h-4 w-4 text-amber-600 dark:text-amber-400" />
                  <h3 className="font-bold text-sm text-slate-900 dark:text-white">
                    Other services
                  </h3>
                </div>
                <span className="text-xs text-slate-500">
                  {externalProviders.length} service{externalProviders.length === 1 ? '' : 's'}
                </span>
              </div>

              {externalProviders.length === 0 ? (
                <div className="p-4 rounded-2xl bg-slate-50 dark:bg-slate-900/60 border border-slate-200 dark:border-slate-800 text-xs text-slate-500">
                  No other services are connected. Searches still work without them.
                </div>
              ) : (
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
                  {externalProviders.map((p) => {
                    const info = PROVIDER_LABELS[p.provider] || {
                      label: humanize(p.provider),
                      description: '',
                    };
                    return (
                      <div
                        key={p.provider}
                        className="bg-white dark:bg-[#161b22] border border-slate-200 dark:border-slate-800 rounded-2xl p-4 shadow-xs space-y-2"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <div className="flex items-center gap-1.5 truncate">
                            <span className="h-2 w-2 rounded-full bg-emerald-500 shrink-0" />
                            <span className="font-bold text-xs text-slate-900 dark:text-white truncate">
                              {info.label}
                            </span>
                          </div>
                          <span className="text-[12px] font-mono font-semibold text-slate-700 dark:text-slate-300 shrink-0">
                            {p.used} / {p.cap} credits
                          </span>
                        </div>

                        <p className="text-[11px] text-slate-500 leading-tight">
                          {info.description}
                        </p>

                        {renderProgressBar(p.used, p.cap)}

                        <div className="flex items-center justify-between text-[12px] text-slate-500 pt-0.5">
                          <span className="text-emerald-600 dark:text-emerald-400 font-semibold">
                            {p.remaining} remaining
                          </span>
                          {p.reserved > 0 && (
                            <span className="text-amber-600 font-mono">{p.reserved} reserved</span>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </section>
          )}

          {/* Footer note */}
          <div className="pt-3 border-t border-slate-100 dark:border-slate-800 flex flex-wrap items-center justify-between gap-2 text-[12px] text-slate-400">
            <span>
              Last updated: {updatedAt ? new Date(updatedAt).toLocaleTimeString() : 'not yet'} · Limits reset on the first day of each month.
            </span>
          </div>
        </div>
      </div>
    </div>
  );
};
