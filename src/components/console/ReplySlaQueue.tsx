import React, { useEffect, useState } from 'react';
import {
  Clock,
  CheckCircle2,
  AlertTriangle,
  Send,
  MessageSquare,
  Sparkles,
  ShieldAlert,
  UserCheck,
  Calendar,
  X,
  Loader2,
  Filter,
} from 'lucide-react';
import { apiClient } from '../../lib/apiClient';
import { channelLabel, humanize } from '../../lib/labels';
import { useEscapeKey } from '../../lib/useEscapeKey';
import { InboundReply, ReplyCategory } from '../../types';
import { useDocumentVisibility } from '../../lib/useDocumentVisibility';

interface ReplyQueueResponse {
  success: boolean;
  count: number;
  queue: InboundReply[];
}

export const ReplySlaQueue: React.FC<{ onCountChange?: (count: number) => void; onOpenLead?: (leadId: string) => void }> = ({ onCountChange, onOpenLead }) => {
  const [replies, setReplies] = useState<InboundReply[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [selectedReply, setSelectedReply] = useState<InboundReply | null>(null);
  const [resolvingBusy, setResolvingBusy] = useState(false);
  const [resolutionAction, setResolutionAction] = useState('');
  const [operatorName, setOperatorName] = useState('');
  const [operatorNotes, setOperatorNotes] = useState('');
  const [resolveError, setResolveError] = useState<string | null>(null);
  const [filterCategory, setFilterCategory] = useState<string>('all');
  const isVisible = useDocumentVisibility();

  const loadQueue = async () => {
    try {
      const res = await apiClient.get<ReplyQueueResponse>('/api/replies/queue?status=pending&requiresHuman=true');
      const queueData = res?.queue || (Array.isArray(res) ? res : []);
      setReplies(queueData);
      setError(null);
      if (onCountChange) onCountChange(queueData.length);
    } catch (err: any) {
      setError(err?.message || 'The replies could not be loaded.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (!isVisible) return;
    let active = true;
    void loadQueue();
    const timer = setInterval(() => {
      if (active) void loadQueue();
    }, 12000);
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, [isVisible]);

  const handleResolve = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedReply) return;
    setResolvingBusy(true);
    setResolveError(null);

    try {
      await apiClient.post(`/api/replies/${selectedReply.id}/resolve`, {
        handledBy: operatorName.trim() || 'Operator',
        actionTaken: resolutionAction,
        notes: operatorNotes.trim() || undefined,
      });

      setSelectedReply(null);
      setResolutionAction('');
      setOperatorNotes('');
      await loadQueue();
    } catch (err: any) {
      setResolveError(err?.message || 'This could not be saved.');
    } finally {
      setResolvingBusy(false);
    }
  };

  const formatSlaCountdown = (slaTargetAt?: string | null) => {
    if (!slaTargetAt) return { label: 'No deadline', overdue: false };
    const diffMs = Date.parse(slaTargetAt) - Date.now();
    const diffMins = Math.round(diffMs / 60000);

    const amount = (minutes: number) =>
      minutes < 60 ? `${minutes} min` : minutes < 48 * 60 ? `${Math.round(minutes / 60)} h` : `${Math.round(minutes / 1440)} days`;
    if (diffMins < 0) return { label: `Late by ${amount(-diffMins)}`, overdue: true };
    return { label: `Answer within ${amount(diffMins)}`, overdue: false, urgent: diffMins < 20 };
  };

  const categoryLabel = (category: string) =>
    ({ not_now: 'Not now', referral: 'Named somebody else', wrong_person: 'Wrong person', not_interested: 'Not interested', unsubscribe: 'Asked to stop' } as Record<string, string>)[category] || humanize(category);

  const getCategoryBadge = (category: ReplyCategory) => {
    switch (category) {
      case 'interested':
        return 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300 border-emerald-300';
      case 'question':
        return 'bg-blue-100 text-blue-800 dark:bg-blue-950 dark:text-blue-300 border-blue-300';
      case 'referral':
        return 'bg-purple-100 text-purple-800 dark:bg-purple-950 dark:text-purple-300 border-purple-300';
      case 'not_now':
        return 'bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-300 border-amber-300';
      case 'wrong_person':
        return 'bg-slate-100 text-slate-800 dark:bg-slate-800 dark:text-slate-300 border-slate-300';
      case 'not_interested':
      case 'unsubscribe':
      case 'hostile':
        return 'bg-rose-100 text-rose-800 dark:bg-rose-950 dark:text-rose-300 border-rose-300';
      default:
        return 'bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-300 border-slate-300';
    }
  };

  const filteredReplies = replies.filter((r) => {
    if (filterCategory !== 'all' && r.category !== filterCategory) return false;
    return true;
  });

  useEscapeKey(Boolean(selectedReply), () => setSelectedReply(null));

  return (
    <section className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 space-y-4 shadow-sm">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-4 pb-4 border-b border-slate-100 dark:border-slate-800">
        <div>
          <div className="flex items-center gap-2.5">
            <h2 className="text-base font-bold text-slate-900 dark:text-white">Replies to answer</h2>
            <span className="rounded-full bg-indigo-100 dark:bg-indigo-950 px-2.5 py-0.5 text-xs font-bold text-indigo-700 dark:text-indigo-300 border border-indigo-200 dark:border-indigo-800">
              {replies.length} waiting
            </span>
          </div>
          <p className="text-xs text-slate-500 mt-0.5">
            Businesses that wrote back. Answer them yourself, then mark each one as done.
          </p>
        </div>

        {/* Filter */}
        <div className="flex items-center gap-2">
          <Filter className="w-3.5 h-3.5 text-slate-400" />
          <select
            value={filterCategory}
            onChange={(e) => setFilterCategory(e.target.value)}
            className="text-xs font-semibold px-2.5 py-1.5 bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-lg focus:outline-none focus:ring-1 focus:ring-indigo-500 text-slate-700 dark:text-slate-300"
          >
            <option value="all">All replies ({replies.length})</option>
            <option value="interested">Interested</option>
            <option value="question">Question</option>
            <option value="referral">Named somebody else</option>
            <option value="not_now">Not now</option>
            <option value="wrong_person">Wrong person</option>
            <option value="not_interested">Not interested</option>
            <option value="unsubscribe">Asked to stop</option>
          </select>
        </div>
      </div>

      {error && (
        <div className="p-3 rounded-xl bg-rose-50 dark:bg-rose-950/50 border border-rose-200 dark:border-rose-900 text-xs text-rose-700 dark:text-rose-300 flex items-center gap-2">
          <AlertTriangle className="w-4 h-4 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {loading && replies.length === 0 ? (
        <div className="py-12 text-center text-slate-400 flex items-center justify-center gap-2">
          <Loader2 className="w-4 h-4 animate-spin" />
          <span className="text-xs">Loading…</span>
        </div>
      ) : filteredReplies.length === 0 ? error ? null : (
        <div className="py-12 text-center text-slate-400 space-y-1">
          <CheckCircle2 className="w-8 h-8 mx-auto text-emerald-500/80 mb-2" />
          <p className="text-sm font-semibold text-slate-700 dark:text-slate-300">No replies are waiting</p>
          <p className="text-xs text-slate-500">Answers that you write down above wait here until you have answered them.</p>
        </div>
      ) : (
        <div className="space-y-3">
          {filteredReplies.map((reply) => {
            const sla = formatSlaCountdown(reply.slaTargetAt);
            return (
              <article
                key={reply.id}
                className="rounded-xl border border-slate-200 dark:border-slate-800 p-4 hover:border-indigo-300 dark:hover:border-indigo-700 transition bg-slate-50/50 dark:bg-slate-950/40 space-y-2.5"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2">
                    {reply.leadId && reply.leadName && (
                      <button type="button" onClick={() => onOpenLead?.(reply.leadId!)} className="text-left text-sm font-semibold text-indigo-700 hover:underline dark:text-indigo-300">
                        {reply.leadName}
                      </button>
                    )}
                    <span
                      className={`text-[12px] font-semibold px-2.5 py-0.5 rounded-full border ${getCategoryBadge(
                        reply.category
                      )}`}
                    >
                      {categoryLabel(reply.category)}
                    </span>
                    <span
                      className={`text-[11px] font-semibold px-2 py-0.5 rounded-full ${
                        reply.sentiment === 'positive'
                          ? 'bg-emerald-50 text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-400'
                          : reply.sentiment === 'negative'
                          ? 'bg-rose-50 text-rose-700 dark:bg-rose-950/60 dark:text-rose-400'
                          : 'bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-400'
                      }`}
                    >
                      {reply.sentiment === 'positive' ? 'Friendly' : reply.sentiment === 'negative' ? 'Unhappy' : 'Neutral'}
                    </span>
                  </div>

                  <div className="flex items-center gap-2">
                    <span
                      className={`text-xs font-bold px-2 py-0.5 rounded-lg flex items-center gap-1 ${
                        sla.overdue
                          ? 'bg-rose-100 text-rose-800 dark:bg-rose-950 dark:text-rose-300'
                          : (sla as any).urgent
                          ? 'bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-300'
                          : 'bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-300'
                      }`}
                    >
                      <Clock className="w-3 h-3" />
                      {sla.label}
                    </span>

                    <button
                      onClick={() => setSelectedReply(reply)}
                      className="px-3 py-1 bg-indigo-600 hover:bg-indigo-700 text-white rounded-lg text-xs font-semibold transition flex items-center gap-1.5 shadow-sm"
                    >
                      <UserCheck className="w-3.5 h-3.5" />
                      Mark as done
                    </button>
                  </div>
                </div>

                {reply.messageText && (
                  <div className="p-3 bg-white dark:bg-slate-900 rounded-lg border border-slate-100 dark:border-slate-800/80">
                    <p className="text-xs font-medium text-slate-800 dark:text-slate-200 whitespace-pre-wrap">
                      "{reply.messageText}"
                    </p>
                  </div>
                )}

                <div className="flex flex-wrap items-center justify-between text-[12px] text-slate-500 gap-2">
                  <div className="flex items-center gap-3">
                    {reply.senderContact && (
                      <span className="font-semibold text-slate-700 dark:text-slate-300">
                        From: {reply.senderContact}
                      </span>
                    )}
                    {reply.channel && <span>{channelLabel(reply.channel)}</span>}
                  </div>
                  {reply.extractedIntent && (
                    <span className="italic text-indigo-600 dark:text-indigo-400">
                      {reply.extractedIntent}
                    </span>
                  )}
                </div>
              </article>
            );
          })}
        </div>
      )}

      {/* Interactive Resolution Modal */}
      {selectedReply && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/60 backdrop-blur-sm animate-in fade-in duration-150">
          <div className="bg-white dark:bg-slate-900 w-full max-w-lg rounded-2xl border border-slate-200 dark:border-slate-800 shadow-2xl p-6 space-y-4">
            <div className="flex items-center justify-between pb-3 border-b border-slate-100 dark:border-slate-800">
              <div className="flex items-center gap-2">
                <Sparkles className="w-5 h-5 text-indigo-600" />
                <h3 className="font-bold text-slate-900 dark:text-white text-sm">
                  {selectedReply.leadName || 'Mark as done'} · {categoryLabel(selectedReply.category)}
                </h3>
              </div>
              <button
                onClick={() => setSelectedReply(null)}
                className="p-1 text-slate-400 hover:text-slate-600 rounded-lg"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {selectedReply.messageText && (
              <div className="p-3 bg-slate-50 dark:bg-slate-950 rounded-xl border border-slate-200 dark:border-slate-800 text-xs text-slate-700 dark:text-slate-300">
                <p className="font-semibold text-slate-900 dark:text-white mb-1">They wrote</p>
                <p className="italic">"{selectedReply.messageText}"</p>
              </div>
            )}

            {resolveError && <p role="alert" className="text-[13px] text-rose-700 dark:text-rose-300">{resolveError}</p>}
            <form onSubmit={handleResolve} className="space-y-3">
              <div>
                <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1">
                  What did you do?
                </label>
                <select
                  value={resolutionAction}
                  onChange={(e) => setResolutionAction(e.target.value)}
                  required
                  className="w-full text-xs font-semibold px-3 py-2 bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-xl focus:outline-none focus:ring-2 focus:ring-indigo-500 text-slate-800 dark:text-slate-200"
                >
                  <option value="" disabled>Choose one</option>
                  <option value="booked_meeting">Booked a meeting</option>
                  <option value="sent_information">Sent information</option>
                  <option value="referred_to_colleague">Contacted the right person</option>
                  <option value="delayed_followup">Will write again later</option>
                  <option value="suppressed_lead">Will not contact them again</option>
                  <option value="other_resolution">Something else</option>
                </select>
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1">
                  Your name
                </label>
                <input
                  type="text"
                  value={operatorName}
                  onChange={(e) => setOperatorName(e.target.value)}
                  required
                  className="w-full text-xs px-3 py-2 bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-xl focus:outline-none focus:ring-2 focus:ring-indigo-500 text-slate-800 dark:text-slate-200"
                />
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1">
                  Notes (optional)
                </label>
                <textarea
                  value={operatorNotes}
                  onChange={(e) => setOperatorNotes(e.target.value)}
                  placeholder="For example: meeting on Tuesday at 2 pm"
                  rows={2}
                  className="w-full text-xs px-3 py-2 bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-xl focus:outline-none focus:ring-2 focus:ring-indigo-500 text-slate-800 dark:text-slate-200"
                />
              </div>

              <div className="flex items-center justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setSelectedReply(null)}
                  className="px-3 py-2 text-xs font-semibold text-slate-600 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800 rounded-xl transition"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={resolvingBusy}
                  className="px-4 py-2 bg-indigo-600 hover:bg-indigo-700 text-white rounded-xl text-xs font-bold transition flex items-center gap-1.5 shadow-sm disabled:opacity-50"
                >
                  {resolvingBusy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <CheckCircle2 className="w-3.5 h-3.5" />}
                  Mark as done
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </section>
  );
};
