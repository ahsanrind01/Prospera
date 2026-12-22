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
import { ClientProductMetrics } from '../../types';

interface ClientRoiReportProps {
  clientId: string;
  clientName: string;
}

export const ClientRoiReport: React.FC<ClientRoiReportProps> = ({ clientId, clientName }) => {
  const [metrics, setMetrics] = useState<ClientProductMetrics | null>(null);
  const [loading, setLoading] = useState(true);
  const [proposingSnippet, setProposingSnippet] = useState(false);
  const [snippetMessage, setSnippetMessage] = useState<string | null>(null);

  const fetchMetrics = async () => {
    setLoading(true);
    try {
      const data = await apiClient.get<ClientProductMetrics>(`/api/clients/${clientId}/metrics`);
      setMetrics(data);
    } catch (err) {
      console.error('Failed to load metrics:', err);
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
      await apiClient.post('/api/case-studies/generate', {});
      setSnippetMessage('Successfully proposed verified case study snippet to library!');
      setTimeout(() => setSnippetMessage(null), 4000);
    } catch (err) {
      console.error('Failed to propose snippet:', err);
    } finally {
      setProposingSnippet(false);
    }
  };

  if (loading) {
    return <div className="p-8 text-center text-xs text-slate-400">Loading ROI & Performance metrics...</div>;
  }

  const convs = metrics?.conversations ?? 0;
  const bookings = metrics?.bookingsConfirmed ?? 0;
  const offHoursPct = convs > 0 ? Math.round((metrics?.afterHoursConversations || 0) / convs * 100) : null;
  const medianRespSec = metrics?.medianFirstResponseSeconds != null ? metrics.medianFirstResponseSeconds.toFixed(1) : null;
  const confirmedRevenue = metrics?.confirmedBookingValue ?? null;

  return (
    <div className="space-y-6 bg-white dark:bg-slate-900 p-6 rounded-2xl border border-slate-200 dark:border-slate-800 shadow-sm">
      {/* Header */}
      <div className="flex items-center justify-between border-b border-slate-100 dark:border-slate-800 pb-4">
        <div>
          <span className="text-xs font-semibold text-indigo-600 dark:text-indigo-400 uppercase tracking-wider">
            Verified Performance & Impact
          </span>
          <h2 className="text-xl font-bold text-slate-900 dark:text-white mt-0.5">
            {clientName} — Monthly ROI Report
          </h2>
        </div>

        <button
          onClick={handleProposeSnippet}
          disabled={proposingSnippet}
          className="px-4 py-2 bg-indigo-600 hover:bg-indigo-700 disabled:opacity-50 text-white text-xs font-semibold rounded-xl flex items-center gap-2 shadow-sm transition"
        >
          <Sparkles className="w-3.5 h-3.5 text-amber-300" />
          {proposingSnippet ? 'Proposing...' : 'Propose Case Study Snippet'}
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
          <div className="text-xs text-slate-500 dark:text-slate-400 font-medium">Customer Inquiries</div>
          <div className="text-2xl font-bold text-slate-900 dark:text-white mt-1">{convs}</div>
          <div className="text-[12px] text-slate-500 mt-1">Measured conversations only</div>
        </div>

        <div className="p-4 bg-slate-50 dark:bg-slate-950 rounded-xl border border-slate-200 dark:border-slate-800">
          <div className="text-xs text-slate-500 dark:text-slate-400 font-medium">Confirmed Bookings</div>
          <div className="text-2xl font-bold text-indigo-600 dark:text-indigo-400 mt-1">{bookings}</div>
          <div className="text-[12px] text-slate-500 mt-1">{convs > 0 ? `${Math.round((bookings / convs) * 100)}% measured conversion` : 'No measured conversion data'}</div>
        </div>

        <div className="p-4 bg-slate-50 dark:bg-slate-950 rounded-xl border border-slate-200 dark:border-slate-800">
          <div className="text-xs text-slate-500 dark:text-slate-400 font-medium">Off-Hours Capture</div>
          <div className="text-2xl font-bold text-amber-600 dark:text-amber-400 mt-1">{offHoursPct == null ? '—' : `${offHoursPct}%`}</div>
          <div className="text-[12px] text-slate-500 mt-1">Measured night & weekend inquiries</div>
        </div>

        <div className="p-4 bg-slate-50 dark:bg-slate-950 rounded-xl border border-slate-200 dark:border-slate-800">
          <div className="text-xs text-slate-500 dark:text-slate-400 font-medium">Median Response Speed</div>
          <div className="text-2xl font-bold text-emerald-600 dark:text-emerald-400 mt-1">{medianRespSec == null ? '—' : `${medianRespSec}s`}</div>
          <div className="text-[12px] text-slate-500 mt-1">Measured first response</div>
        </div>
      </div>

      {/* Revenue Impact Section */}
      <div className="p-5 bg-gradient-to-r from-indigo-500/10 via-purple-500/5 to-transparent rounded-2xl border border-indigo-200 dark:border-indigo-800/60 flex items-center justify-between">
        <div>
          <div className="text-xs font-bold uppercase tracking-wider text-indigo-600 dark:text-indigo-400">
            Confirmed Booking Value
          </div>
          <div className="text-3xl font-extrabold text-slate-900 dark:text-white mt-1">
            {confirmedRevenue == null ? '—' : confirmedRevenue.toLocaleString()}
          </div>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
            Operator-recorded value across {bookings} confirmed appointments. Currency is configured per client service catalog.
          </p>
        </div>

        <div className="text-right">
          <div className="text-xs text-slate-400">Client Subscription Plan</div>
          <div className="text-lg font-bold text-slate-800 dark:text-slate-200 mt-0.5">Tier B Assist Mode</div>
        </div>
      </div>
    </div>
  );
};
