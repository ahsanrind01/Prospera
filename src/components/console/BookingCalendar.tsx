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
import { BookingRecord } from '../../types';
import { useDocumentVisibility } from '../../lib/useDocumentVisibility';

interface BookingCalendarProps {
  clientId: string;
}

export const BookingCalendar: React.FC<BookingCalendarProps> = ({ clientId }) => {
  const [bookings, setBookings] = useState<BookingRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [selectedDate, setSelectedDate] = useState<string>(new Date().toISOString().split('T')[0]);
  const [viewMode, setViewMode] = useState<'day' | 'list'>('day');
  const isVisible = useDocumentVisibility();

  const fetchBookings = async () => {
    setLoading(true);
    try {
      const list = await apiClient.get<BookingRecord[]>(`/api/clients/${clientId}/bookings`);
      setBookings(list);
    } catch (err) {
      console.error('Failed to fetch bookings:', err);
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
    } catch (err) {
      console.error('Failed to confirm booking:', err);
    }
  };

  const handleCancel = async (id: string) => {
    if (!confirm('Are you sure you want to cancel this booking/hold?')) return;
    try {
      await apiClient.post(`/api/clients/${clientId}/bookings/${id}/cancel`, {});
      await fetchBookings();
    } catch (err) {
      console.error('Failed to cancel booking:', err);
    }
  };

  const getHoldCountdown = (expiresAt: string | null) => {
    if (!expiresAt) return 'No expiry';
    const diffMs = new Date(expiresAt).getTime() - Date.now();
    if (diffMs <= 0) return 'Expired';
    const mins = Math.floor(diffMs / 60000);
    const secs = Math.floor((diffMs % 60000) / 1000);
    return `${mins}m ${secs}s left`;
  };

  const dayBookings = bookings.filter((b) => b.startAt.startsWith(selectedDate));

  return (
    <div className="space-y-4">
      {/* Header Controls */}
      <div className="flex items-center justify-between">
        <div>
          <h3 className="text-lg font-bold text-slate-900 dark:text-white flex items-center gap-2">
            <CalendarIcon className="w-5 h-5 text-indigo-600 dark:text-indigo-400" />
            Bookings & Slot Holds
          </h3>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
            Real-time appointment schedule, temporary holds, and confirmed customer bookings.
          </p>
        </div>

        <div className="flex items-center gap-2">
          <input
            type="date"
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
              Day View
            </button>
            <button
              onClick={() => setViewMode('list')}
              className={`px-3 py-1 rounded-md font-semibold transition ${
                viewMode === 'list'
                  ? 'bg-white dark:bg-slate-900 text-indigo-600 dark:text-indigo-400 shadow-xs'
                  : 'text-slate-500 hover:text-slate-700'
              }`}
            >
              All List ({bookings.length})
            </button>
          </div>
        </div>
      </div>

      {/* Bookings Display */}
      {loading ? (
        <div className="p-8 text-center text-xs text-slate-400">Loading bookings...</div>
      ) : (viewMode === 'day' ? dayBookings : bookings).length === 0 ? (
        <div className="p-8 text-center bg-white dark:bg-slate-900 rounded-xl border border-slate-200 dark:border-slate-800 text-xs text-slate-400">
          No bookings or holds found for {viewMode === 'day' ? selectedDate : 'this client'}.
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
                      className={`text-xs px-2 py-0.5 rounded-full font-bold uppercase tracking-wider ${
                        isHeld
                          ? 'bg-amber-100 dark:bg-amber-950 text-amber-700 dark:text-amber-400'
                          : isConfirmed
                          ? 'bg-emerald-100 dark:bg-emerald-950 text-emerald-700 dark:text-emerald-400'
                          : 'bg-slate-100 dark:bg-slate-800 text-slate-500'
                      }`}
                    >
                      {b.status}
                    </span>

                    <span className="text-xs font-semibold text-slate-700 dark:text-slate-300">
                      {startFormatted} – {endFormatted}
                    </span>
                  </div>

                  {isHeld && (
                    <span className="text-[11px] font-semibold text-amber-600 dark:text-amber-400 flex items-center gap-1">
                      <Clock className="w-3 h-3" />
                      {getHoldCountdown(b.holdExpiresAt)}
                    </span>
                  )}
                </div>

                <div>
                  <h4 className="font-semibold text-sm text-slate-900 dark:text-white">
                    Service #{b.serviceId.slice(0, 8)}
                  </h4>
                  <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5 flex items-center gap-1">
                    <User className="w-3.5 h-3.5 text-slate-400" />
                    {b.customerName || 'Customer'} • {b.customerPhone}
                  </p>
                </div>

                {isHeld && (
                  <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-100 dark:border-slate-800">
                    <button
                      onClick={() => handleCancel(b.id)}
                      className="px-2.5 py-1 text-xs text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-950 rounded font-semibold transition"
                    >
                      Cancel Hold
                    </button>
                    <button
                      onClick={() => handleConfirm(b.id)}
                      className="px-3 py-1 text-xs bg-emerald-600 hover:bg-emerald-700 text-white rounded font-semibold shadow-xs transition"
                    >
                      Confirm Booking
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
