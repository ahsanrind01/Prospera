import React, { useState, useEffect } from 'react';
import { motion, AnimatePresence } from 'motion/react';
import { CheckCircle2, XCircle, Clock, AlertTriangle, MessageSquare, ShieldCheck, Sparkles, Send, Edit3 } from 'lucide-react';
import { Notice } from './Notice';
import { PendingApproval, conversationApi } from '../../lib/conversationApi';
import { humanize } from '../../lib/labels';
import { useDocumentVisibility } from '../../lib/useDocumentVisibility';

interface ApprovalQueueProps {
  clientId?: string;
  onActionComplete?: () => void;
}

export const ApprovalQueue: React.FC<ApprovalQueueProps> = ({ clientId, onActionComplete }) => {
  const [loadError, setLoadError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [items, setItems] = useState<PendingApproval[]>([]);
  const [loading, setLoading] = useState(true);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editedText, setEditedText] = useState<string>('');
  const [actionInProgress, setActionInProgress] = useState<string | null>(null);
  const isVisible = useDocumentVisibility();

  const fetchPending = async () => {
    try {
      setItems(await conversationApi.pendingApprovals(clientId));
      setLoadError(null);
    } catch (err) {
      setLoadError(err instanceof Error && err.message ? `Could not load approval queue. ${err.message}` : 'Could not load approval queue.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (!isVisible) return;
    fetchPending();
    const interval = setInterval(fetchPending, 10000);
    return () => clearInterval(interval);
  }, [clientId, isVisible]);

  const handleApprove = async (item: PendingApproval, customText?: string) => {
    setActionInProgress(item.message.id);
    try {
      await conversationApi.approve(item.clientId, item.conversationId, item.message.id, customText);
      setItems((prev) => prev.filter((i) => i.message.id !== item.message.id));
      setEditingId(null);
      onActionComplete?.();
      setActionError(null);
    } catch (err) {
      setActionError(err instanceof Error && err.message ? `Could not approve message. ${err.message}` : 'Could not approve message.');
    } finally {
      setActionInProgress(null);
    }
  };

  const handleReject = async (item: PendingApproval) => {
    setActionInProgress(item.message.id);
    try {
      await conversationApi.reject(item.clientId, item.conversationId, item.message.id);
      setItems((prev) => prev.filter((i) => i.message.id !== item.message.id));
      onActionComplete?.();
      setActionError(null);
    } catch (err) {
      setActionError(err instanceof Error && err.message ? `Could not reject message. ${err.message}` : 'Could not reject message.');
    } finally {
      setActionInProgress(null);
    }
  };

  const waitedFor = (iso: string) => {
    const minutes = Math.floor((Date.now() - new Date(iso).getTime()) / 60000);
    if (minutes < 1) return 'less than a minute';
    if (minutes < 60) return `${minutes} min`;
    const hours = Math.floor(minutes / 60);
    return hours < 48 ? `${hours} h` : `${Math.floor(hours / 24)} days`;
  };

  return (
    <div className="space-y-4">
      <Notice message={actionError || loadError} onDismiss={actionError ? () => setActionError(null) : undefined} />
      <div className="flex items-center justify-between">
        <div>
          <h2 className="text-xl font-bold text-slate-900 dark:text-white flex items-center gap-2">
            <ShieldCheck className="w-6 h-6 text-indigo-600 dark:text-indigo-400" />
            AI replies to approve
          </h2>
          <p className="text-sm text-slate-500 dark:text-slate-400 mt-1">
            The AI wrote these answers to your clients’ customers. Nothing is sent until you approve it.
          </p>
        </div>
        <span className="px-3 py-1 bg-indigo-50 dark:bg-indigo-900/30 text-indigo-700 dark:text-indigo-300 font-semibold rounded-full text-xs border border-indigo-200 dark:border-indigo-800">
          {items.length} waiting
        </span>
      </div>

      {loading && items.length === 0 ? (
        <div className="p-8 text-center bg-white dark:bg-slate-900 rounded-xl border border-slate-200 dark:border-slate-800 text-slate-400">
          <Clock className="w-8 h-8 mx-auto mb-2 animate-spin text-indigo-500" />
          Loading…
        </div>
      ) : items.length === 0 ? loadError ? null : (
        <div className="p-8 text-center bg-white dark:bg-slate-900 rounded-xl border border-slate-200 dark:border-slate-800">
          <CheckCircle2 className="w-10 h-10 mx-auto mb-2 text-emerald-500" />
          <h3 className="font-semibold text-slate-800 dark:text-slate-200">Nothing to approve</h3>
          <p className="text-sm text-slate-500 dark:text-slate-400 mt-1">New AI answers will show up here.</p>
        </div>
      ) : (
        <div className="space-y-4">
          <AnimatePresence>
            {items.map((item) => {
              const isUrgent = Date.now() - new Date(item.message.createdAt).getTime() > 10 * 60000;
              const windowClosed = Boolean(item.serviceWindowExpiresAt) && new Date(item.serviceWindowExpiresAt!).getTime() < Date.now();
              const isEditing = editingId === item.message.id;

              return (
                <motion.div
                  key={item.message.id}
                  initial={{ opacity: 0, y: 10 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0, scale: 0.95 }}
                  className={`p-5 bg-white dark:bg-slate-900 rounded-xl border transition-all ${
                    isUrgent
                      ? 'border-amber-400 dark:border-amber-500/50 shadow-md shadow-amber-500/5'
                      : 'border-slate-200 dark:border-slate-800 hover:border-slate-300 dark:hover:border-slate-700'
                  }`}
                >
                  <div className="flex items-center justify-between mb-3">
                    <div className="flex items-center gap-2">
                      <span className="font-bold text-sm text-slate-900 dark:text-white px-2.5 py-0.5 bg-slate-100 dark:bg-slate-800 rounded-md border border-slate-200 dark:border-slate-700">
                        {item.clientName}
                      </span>
                      <span className="text-xs text-slate-500 dark:text-slate-400 flex items-center gap-1">
                        <MessageSquare className="w-3.5 h-3.5" />
                        to {item.customerName || 'a website visitor'}
                      </span>
                    </div>

                    <div className="flex items-center gap-2">
                      {isUrgent && (
                        <span className="flex items-center gap-1 text-xs font-semibold px-2 py-0.5 bg-amber-50 dark:bg-amber-950/50 text-amber-600 dark:text-amber-400 border border-amber-300 dark:border-amber-800 rounded">
                          <AlertTriangle className="w-3 h-3" />
                          Waiting {waitedFor(item.message.createdAt)}
                        </span>
                      )}
                      {windowClosed && (
                        <span className="text-xs font-medium text-rose-700 dark:text-rose-300">Too late to send: the customer wrote over 24 hours ago</span>
                      )}
                    </div>
                  </div>

                  {/* Proposed Draft */}
                  <div className="mb-4">
                    <div className="text-xs font-semibold text-slate-500 mb-1 flex items-center gap-1">
                      <Sparkles className="w-3.5 h-3.5 text-indigo-500" />
                      AI answer
                    </div>
                    {isEditing ? (
                      <textarea
                        value={editedText}
                        onChange={(e) => setEditedText(e.target.value)}
                        className="w-full p-3 text-sm bg-slate-50 dark:bg-slate-950 border border-indigo-400 dark:border-indigo-600 rounded-lg focus:outline-none focus:ring-2 focus:ring-indigo-500 font-sans"
                        rows={3}
                        autoFocus
                      />
                    ) : (
                      <div className="p-3.5 bg-slate-50 dark:bg-slate-800/60 rounded-lg border border-slate-100 dark:border-slate-800 text-sm text-slate-800 dark:text-slate-200 whitespace-pre-wrap leading-relaxed font-sans">
                        {item.message.body}
                      </div>
                    )}
                  </div>

                  {/* Grounded Facts & Tools */}
                  {item.message.groundedFacts && item.message.groundedFacts.length > 0 && (
                    <div className="mb-4 p-2.5 bg-indigo-50/50 dark:bg-indigo-950/20 rounded-lg border border-indigo-100 dark:border-indigo-900/40">
                      <div className="text-xs font-semibold text-indigo-700 dark:text-indigo-300 mb-1">
                        Based on these saved facts
                      </div>
                      <ul className="text-xs text-slate-600 dark:text-slate-300 list-disc list-inside space-y-0.5">
                        {item.message.groundedFacts.map((fact, idx) => (
                          <li key={idx}>{humanize(fact.kind)}: {fact.value}</li>
                        ))}
                      </ul>
                    </div>
                  )}

                  {/* Actions */}
                  <div className="flex items-center justify-between pt-2 border-t border-slate-100 dark:border-slate-800">
                    <div className="flex items-center gap-2">
                      {isEditing ? (
                        <>
                          <button
                            onClick={() => handleApprove(item, editedText)}
                            disabled={actionInProgress === item.message.id || !editedText.trim()}
                            className="px-3.5 py-1.5 bg-indigo-600 hover:bg-indigo-700 text-white rounded-lg text-xs font-semibold flex items-center gap-1.5 shadow-sm transition"
                          >
                            <Send className="w-3.5 h-3.5" />
                            Save and send
                          </button>
                          <button
                            onClick={() => setEditingId(null)}
                            className="px-3 py-1.5 text-xs text-slate-500 hover:text-slate-700 dark:hover:text-slate-300 font-medium"
                          >
                            Cancel
                          </button>
                        </>
                      ) : (
                        <button
                          onClick={() => {
                            setEditingId(item.message.id);
                            setEditedText(item.message.body || '');
                          }}
                          className="px-3 py-1.5 bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-300 rounded-lg text-xs font-semibold flex items-center gap-1.5 transition"
                        >
                          <Edit3 className="w-3.5 h-3.5" />
                          Edit
                        </button>
                      )}
                    </div>

                    <div className="flex items-center gap-2">
                      <button
                        onClick={() => handleReject(item)}
                        disabled={actionInProgress === item.message.id}
                        className="px-3 py-1.5 bg-rose-50 dark:bg-rose-950/40 hover:bg-rose-100 dark:hover:bg-rose-900/60 text-rose-600 dark:text-rose-400 border border-rose-200 dark:border-rose-800/60 rounded-lg text-xs font-semibold flex items-center gap-1.5 transition"
                      >
                        <XCircle className="w-3.5 h-3.5" />
                        Reject
                      </button>

                      {!isEditing && (
                        <button
                          onClick={() => handleApprove(item)}
                          disabled={actionInProgress === item.message.id}
                          className="px-4 py-1.5 bg-emerald-600 hover:bg-emerald-700 text-white rounded-lg text-xs font-semibold flex items-center gap-1.5 shadow-sm transition"
                        >
                          <CheckCircle2 className="w-3.5 h-3.5" />
                          Approve and send
                        </button>
                      )}
                    </div>
                  </div>
                </motion.div>
              );
            })}
          </AnimatePresence>
        </div>
      )}
    </div>
  );
};
