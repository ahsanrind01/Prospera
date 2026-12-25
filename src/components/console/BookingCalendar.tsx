import React, { useState, useEffect } from 'react';
import {
  Calendar as CalendarIcon,
  Clock,
  CheckCircle,
  XCircle,
  AlertCircle,
  User,
  ChevronLeft,
  ChevronRight,
  Sparkles,
} from 'lucide-react';
import { apiClient } from '../../lib/apiClient';
import { Notice } from './Notice';
import { BookingRecord, ClientServiceRecord } from '../../types';
import { humanize } from '../../lib/labels';
import { useDocumentVisibility } from '../../lib/useDocumentVisibility';

interface BookingCalendarProps {
  clientId: string;
}

export const BookingCalendar: React.FC<BookingCalendarProps> = ({ clientId }) => {
  const [loadError, setLoadError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [bookings, setBookings] = useState<BookingRecord[]>([]);
  const [serviceNames, setServiceNames] = useState<Record<string, string>>({});
  const [loading, setLoading] = useState(true);
  const [selectedDate, setSelectedDate] = useState<string>(new Date().toLocaleDateString('en-CA'));
  const [viewMode, setViewMode] = useState<'day' | 'list'>('day');
  const isVisible = useDocumentVisibility();

  const fetchBookings = async () => {
    try {
      const [list, services] = await Promise.all([
        apiClient.get<BookingRecord[]>(`/api/clients/${clientId}/bookings`),
        apiClient.get<ClientServiceRecord[]>(`/api/clients/${clientId}/services`),
      ]);
      setServiceNames(Object.fromEntries(services.map((service) => [service.id, service.name])));
      setBookings(list);
      setLoadError(null);
    } catch (err) {
      setLoadError(err instanceof Error && err.message ? `Could not load bookings. ${err.message}` : 'Could not load bookings.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (!isVisible) return;
    fetchBookings();
    const interval = setInterval(fetchBookings, 10000);
    return () => clearInterval(interval);
  }, [clientId, isVisible]);

  const handleConfirm = async (id: string) => {
    try {
      await apiClient.post(`/api/clients/${clientId}/bookings/${id}/confirm`, {});
      await fetchBookings();
      setActionError(null);
    } catch (err) {
      setActionError(err instanceof Error && err.message ? `Could not confirm booking. ${err.message}` : 'Could not confirm booking.');
    }
  };

  const handleCancel = async (id: string) => {
    if (!confirm('Cancel this held time? It becomes free for other customers.')) return;
    try {
      await apiClient.post(`/api/clients/${clientId}/bookings/${id}/cancel`, {});
      await fetchBookings();
      setActionError(null);
    } catch (err) {
      setActionError(err instanceof Error && err.message ? `Could not cancel booking. ${err.message}` : 'Could not cancel booking.');
    }
  };

  const getHoldCountdown = (expiresAt: string | null) => {
    if (!expiresAt) return 'No time limit';
    const diffMs = new Date(expiresAt).getTime() - Date.now();
    if (diffMs <= 0) return 'Expired';
    const mins = Math.floor(diffMs / 60000);
    const secs = Math.floor((diffMs % 60000) / 1000);
    return `Held for ${mins} min ${secs} s more`;
  };

  const localDay = (iso: string) => new Date(iso).toLocaleDateString('en-CA');
  const dayBookings = bookings.filter((b) => localDay(b.startAt) === selectedDate);

  return (
    <div className="space-y-4">
      <Notice message={actionError || loadError} onDismiss={actionError ? () => setActionError(null) : undefined} />
      {/* Header Controls */}
      <div className="flex items-center justify-between">
        <div>
          <h3 className="text-lg font-bold text-slate-900 dark:text-white flex items-center gap-2">
            <CalendarIcon className="w-5 h-5 text-indigo-600 dark:text-indigo-400" />
            Bookings
          </h3>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
            Appointments the AI made. A held time is free again if nobody confirms it.
          </p>
        </div>

        <div className="flex items-center gap-2">
          <input
            type="date"
            aria-label="Day"
            value={selectedDate}
            onChange={(e) => setSelectedDate(e.target.value)}
            className="px-3 py-1.5 text-xs bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg focus:outline-none focus:ring-1 focus:ring-indigo-500"
          />

          <div className="flex bg-slate-100 dark:bg-slate-800 p-0.5 rounded-lg text-xs">
            <button
              onClick={() => setViewMode('day')}
              className={`px-3 py-1 rounded-md font-semibold transition ${
                viewMode === 'day'
                  ? 'bg-white dark:bg-slate-900 text-indigo-600 dark:text-indigo-400 shadow-xs'
                  : 'text-slate-500 hover:text-slate-700'
              }`}
            >
              One day
            </button>
            <button
              onClick={() => setViewMode('list')}
              className={`px-3 py-1 rounded-md font-semibold transition ${
                viewMode === 'list'
                  ? 'bg-white dark:bg-slate-900 text-indigo-600 dark:text-indigo-400 shadow-xs'
                  : 'text-slate-500 hover:text-slate-700'
              }`}
            >
              All ({bookings.length})
            </button>
          </div>
        </div>
      </div>

      {/* Bookings Display */}
      {loading ? (
        <div className="p-8 text-center text-xs text-slate-400">Loading…</div>
      ) : (viewMode === 'day' ? dayBookings : bookings).length === 0 ? (
        <div className="p-8 text-center bg-white dark:bg-slate-900 rounded-xl border border-slate-200 dark:border-slate-800 text-xs text-slate-400">
          {viewMode === 'day' ? `No bookings on ${new Date(`${selectedDate}T00:00`).toLocaleDateString()}.` : 'No bookings yet.'}
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          {(viewMode === 'day' ? dayBookings : bookings).map((b) => {
            const isHeld = b.status === 'held';
            const isConfirmed = b.status === 'confirmed';
            const isCancelled = b.status === 'cancelled';

            const startFormatted = new Date(b.startAt).toLocaleTimeString([], {
              hour: '2-digit',
              minute: '2-digit',
            });
            const endFormatted = new Date(b.endAt).toLocaleTimeString([], {
              hour: '2-digit',
              minute: '2-digit',
            });

            return (
              <div
                key={b.id}
                className={`p-4 bg-white dark:bg-slate-900 rounded-xl border transition shadow-sm space-y-3 ${
                  isHeld
                    ? 'border-amber-300 dark:border-amber-800/80 bg-amber-50/20'
                    : isConfirmed
                    ? 'border-emerald-200 dark:border-emerald-800/60 bg-emerald-50/10'
                    : 'border-slate-200 dark:border-slate-800 opacity-60'
                }`}
              >
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-2">
                    <span
                      className={`text-xs px-2 py-0.5 rounded-full font-bold ${
                        isHeld
                          ? 'bg-amber-100 dark:bg-amber-950 text-amber-700 dark:text-amber-400'
                          : isConfirmed
                          ? 'bg-emerald-100 dark:bg-emerald-950 text-emerald-700 dark:text-emerald-400'
                          : 'bg-slate-100 dark:bg-slate-800 text-slate-500'
                      }`}
                    >
                      {isHeld ? 'Held, not confirmed' : humanize(b.status)}
                    </span>

                    <span className="text-xs font-semibold text-slate-700 dark:text-slate-300">
                      {viewMode === 'list' ? `${new Date(b.startAt).toLocaleDateString()} ` : ''}{startFormatted} – {endFormatted}
                    </span>
                  </div>

                  {isHeld && (
                    <span className="text-[12px] font-semibold text-amber-600 dark:text-amber-400 flex items-center gap-1">
                      <Clock className="w-3 h-3" />
                      {getHoldCountdown(b.holdExpiresAt)}
                    </span>
                  )}
                </div>

                <div>
                  <h4 className="font-semibold text-sm text-slate-900 dark:text-white">
                    {serviceNames[b.serviceId] || 'Service no longer offered'}
                  </h4>
                  <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5 flex items-center gap-1">
                    <User className="w-3.5 h-3.5 text-slate-400" />
                    {b.customerName || 'Customer'}{b.customerPhone ? ` · ${b.customerPhone}` : ''}
                  </p>
                </div>

                {isHeld && (
                  <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-100 dark:border-slate-800">
                    <button
                      onClick={() => handleCancel(b.id)}
                      className="px-2.5 py-1 text-xs text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-950 rounded font-semibold transition"
                    >
                      Cancel
                    </button>
                    <button
                      onClick={() => handleConfirm(b.id)}
                      className="px-3 py-1 text-xs bg-emerald-600 hover:bg-emerald-700 text-white rounded font-semibold shadow-xs transition"
                    >
                      Confirm booking
                    </button>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
};
