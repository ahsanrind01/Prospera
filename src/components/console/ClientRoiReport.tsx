import React, { useState, useEffect } from 'react';
import {
  TrendingUp,
  Clock,
  CheckCircle2,
  DollarSign,
  Moon,
  Sparkles,
  Share2,
  FileCheck,
} from 'lucide-react';
import { apiClient } from '../../lib/apiClient';
import { Notice } from './Notice';
import { ClientProductMetrics } from '../../types';

interface ClientRoiReportProps {
  clientId: string;
  clientName: string;
}

export const ClientRoiReport: React.FC<ClientRoiReportProps> = ({ clientId, clientName }) => {
  const [loadError, setLoadError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [metrics, setMetrics] = useState<ClientProductMetrics | null>(null);
  const [loading, setLoading] = useState(true);
  const [proposingSnippet, setProposingSnippet] = useState(false);
  const [snippetMessage, setSnippetMessage] = useState<string | null>(null);

  const fetchMetrics = async () => {
    setLoading(true);
    try {
      const data = await apiClient.get<ClientProductMetrics>(`/api/clients/${clientId}/metrics`);
      setMetrics(data);
      setLoadError(null);
    } catch (err) {
      setLoadError(err instanceof Error && err.message ? `Could not load metrics. ${err.message}` : 'Could not load metrics.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchMetrics();
  }, [clientId]);

  const handleProposeSnippet = async () => {
    setProposingSnippet(true);
    try {
      const proposed = await apiClient.post<any[]>('/api/case-studies/generate', { clientId });
      setSnippetMessage(Array.isArray(proposed) && proposed.length > 0 ? 'Added under “Improve scoring”. Turn it on there to use it.' : 'There are not enough results yet to write a success line.');
      setTimeout(() => setSnippetMessage(null), 8000);
      setActionError(null);
    } catch (err) {
      setActionError(err instanceof Error && err.message ? `Could not propose snippet. ${err.message}` : 'Could not propose snippet.');
    } finally {
      setProposingSnippet(false);
    }
  };

  if (loading) {
    return <div className="p-8 text-center text-xs text-slate-400">Loading…</div>;
  }

  const convs = metrics?.conversations ?? 0;
  const bookings = metrics?.bookingsConfirmed ?? 0;
  const offHoursPct = convs > 0 ? Math.round((metrics?.afterHoursConversations || 0) / convs * 100) : null;
  const medianRespSec = metrics?.medianFirstResponseSeconds != null ? metrics.medianFirstResponseSeconds.toFixed(1) : null;
  const confirmedRevenue = metrics?.confirmedBookingValue ?? null;

  return (
    <div className="space-y-6 bg-white dark:bg-slate-900 p-6 rounded-2xl border border-slate-200 dark:border-slate-800 shadow-sm">
      <Notice message={actionError || loadError} onDismiss={actionError ? () => setActionError(null) : undefined} />
      {/* Header */}
      <div className="flex items-center justify-between border-b border-slate-100 dark:border-slate-800 pb-4">
        <div>
          <span className="text-xs font-semibold text-indigo-600 dark:text-indigo-400 ">
            Results for this client
          </span>
          <h2 className="text-xl font-bold text-slate-900 dark:text-white mt-0.5">
            {clientName}: last 30 days
          </h2>
        </div>

        <button
          onClick={handleProposeSnippet}
          disabled={proposingSnippet}
          className="px-4 py-2 bg-indigo-600 hover:bg-indigo-700 disabled:opacity-50 text-white text-xs font-semibold rounded-xl flex items-center gap-2 shadow-sm transition"
        >
          <Sparkles className="w-3.5 h-3.5 text-amber-300" />
          {proposingSnippet ? 'Writing…' : 'Write a success line'}
        </button>
      </div>

      {snippetMessage && (
        <div className="p-3 bg-emerald-50 dark:bg-emerald-950/50 border border-emerald-200 dark:border-emerald-800 rounded-xl text-xs font-semibold text-emerald-700 dark:text-emerald-300 flex items-center gap-2">
          <FileCheck className="w-4 h-4 text-emerald-500" />
          {snippetMessage}
        </div>
      )}

      {/* Metric Cards Grid */}
      <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
        <div className="p-4 bg-slate-50 dark:bg-slate-950 rounded-xl border border-slate-200 dark:border-slate-800">
          <div className="text-xs text-slate-500 dark:text-slate-400 font-medium">Customer conversations</div>
          <div className="text-2xl font-bold text-slate-900 dark:text-white mt-1">{convs}</div>
          <div className="text-[12px] text-slate-500 mt-1">In this period</div>
        </div>

        <div className="p-4 bg-slate-50 dark:bg-slate-950 rounded-xl border border-slate-200 dark:border-slate-800">
          <div className="text-xs text-slate-500 dark:text-slate-400 font-medium">Confirmed bookings</div>
          <div className="text-2xl font-bold text-indigo-600 dark:text-indigo-400 mt-1">{bookings}</div>
          <div className="text-[12px] text-slate-500 mt-1">{convs > 0 ? `${Math.round((bookings / convs) * 100)}% of conversations` : 'No conversations yet'}</div>
        </div>

        <div className="p-4 bg-slate-50 dark:bg-slate-950 rounded-xl border border-slate-200 dark:border-slate-800">
          <div className="text-xs text-slate-500 dark:text-slate-400 font-medium">Outside opening hours</div>
          <div className="text-2xl font-bold text-amber-600 dark:text-amber-400 mt-1">{offHoursPct == null ? '—' : `${offHoursPct}%`}</div>
          <div className="text-[12px] text-slate-500 mt-1">Evenings and weekends</div>
        </div>

        <div className="p-4 bg-slate-50 dark:bg-slate-950 rounded-xl border border-slate-200 dark:border-slate-800">
          <div className="text-xs text-slate-500 dark:text-slate-400 font-medium">Usual time to answer</div>
          <div className="text-2xl font-bold text-emerald-600 dark:text-emerald-400 mt-1">{medianRespSec == null ? '—' : `${medianRespSec}s`}</div>
          <div className="text-[12px] text-slate-500 mt-1">First answer</div>
        </div>
      </div>

      {/* Revenue Impact Section */}
      <div className="p-5 bg-gradient-to-r from-indigo-500/10 via-purple-500/5 to-transparent rounded-2xl border border-indigo-200 dark:border-indigo-800/60 flex items-center justify-between">
        <div>
          <div className="text-xs font-bold text-indigo-600 dark:text-indigo-400">
            Value of confirmed bookings
          </div>
          <div className="text-3xl font-extrabold text-slate-900 dark:text-white mt-1">
            {confirmedRevenue == null ? '—' : confirmedRevenue.toLocaleString()}
          </div>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
            Based on your service prices, for {bookings} confirmed booking{bookings === 1 ? '' : 's'}.
          </p>
        </div>
      </div>
    </div>
  );
};
