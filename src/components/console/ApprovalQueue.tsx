import React, { useState, useEffect } from 'react';
import { motion, AnimatePresence } from 'motion/react';
import { CheckCircle2, XCircle, Clock, AlertTriangle, MessageSquare, ShieldCheck, Sparkles, Send, Edit3 } from 'lucide-react';
import { apiClient } from '../../lib/apiClient';
import { MessageRecord } from '../../types';
import { useDocumentVisibility } from '../../lib/useDocumentVisibility';

interface PendingApprovalItem {
  clientId: string;
  clientName: string;
  conversationId: string;
  customerPhone?: string;
  message: MessageRecord;
  inboundContext?: string;
  receivedAt: string;
}

interface ApprovalQueueProps {
  clientId?: string;
  onActionComplete?: () => void;
}

export const ApprovalQueue: React.FC<ApprovalQueueProps> = ({ clientId, onActionComplete }) => {
  const [items, setItems] = useState<PendingApprovalItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editedText, setEditedText] = useState<string>('');
  const [actionInProgress, setActionInProgress] = useState<string | null>(null);
  const isVisible = useDocumentVisibility();

  const fetchPending = async () => {
    setLoading(true);
    try {
      if (clientId) {
        const messages = await apiClient.get<MessageRecord[]>(`/api/clients/${clientId}/messages/pending`);
        const client = await apiClient.get<any>(`/api/clients/${clientId}`);
        setItems(
          messages.map((m) => ({
            clientId,
            clientName: client?.businessName || 'Client',
            conversationId: m.conversationId,
            message: m,
            receivedAt: m.createdAt,
          }))
        );
      } else {
        const clients = await apiClient.get<any[]>('/api/clients');
        const allPending: PendingApprovalItem[] = [];
        for (const c of clients) {
          try {
            const msgs = await apiClient.get<MessageRecord[]>(`/api/clients/${c.id}/messages/pending`);
            for (const m of msgs) {
              allPending.push({
                clientId: c.id,
                clientName: c.businessName,
                conversationId: m.conversationId,
                message: m,
                receivedAt: m.createdAt,
              });
            }
          } catch {
            // ignore individual client error
          }
        }
        setItems(allPending);
      }
    } catch (err) {
      console.error('Failed to fetch approval queue:', err);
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

  const handleApprove = async (item: PendingApprovalItem, customText?: string) => {
    setActionInProgress(item.message.id);
    try {
      await apiClient.post(`/api/clients/${item.clientId}/messages/${item.message.id}/approve`, {
        operatorId: 'operator',
        overrideBody: customText || (editingId === item.message.id ? editedText : undefined),
      });
      setItems((prev) => prev.filter((i) => i.message.id !== item.message.id));
      setEditingId(null);
      onActionComplete?.();
    } catch (err) {
      console.error('Failed to approve message:', err);
    } finally {
      setActionInProgress(null);
    }
  };

  const handleReject = async (item: PendingApprovalItem) => {
    setActionInProgress(item.message.id);
    try {
      await apiClient.post(`/api/clients/${item.clientId}/messages/${item.message.id}/reject`, {
        operatorId: 'operator',
      });
      setItems((prev) => prev.filter((i) => i.message.id !== item.message.id));
      onActionComplete?.();
    } catch (err) {
      console.error('Failed to reject message:', err);
    } finally {
      setActionInProgress(null);
    }
  };

  const getElapsedSeconds = (iso: string) => {
    return Math.floor((Date.now() - new Date(iso).getTime()) / 1000);
  };

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <div>
          <h2 className="text-xl font-bold text-slate-900 dark:text-white flex items-center gap-2">
            <ShieldCheck className="w-6 h-6 text-indigo-600 dark:text-indigo-400" />
            Human-in-the-Loop Approval Queue
          </h2>
          <p className="text-sm text-slate-500 dark:text-slate-400 mt-1">
            Review and authorize AI-generated client responses before outbound dispatch.
          </p>
        </div>
        <span className="px-3 py-1 bg-indigo-50 dark:bg-indigo-900/30 text-indigo-700 dark:text-indigo-300 font-semibold rounded-full text-xs border border-indigo-200 dark:border-indigo-800">
          {items.length} Pending
        </span>
      </div>

      {loading && items.length === 0 ? (
        <div className="p-8 text-center bg-white dark:bg-slate-900 rounded-xl border border-slate-200 dark:border-slate-800 text-slate-400">
          <Clock className="w-8 h-8 mx-auto mb-2 animate-spin text-indigo-500" />
          Loading pending approvals...
        </div>
      ) : items.length === 0 ? (
        <div className="p-8 text-center bg-white dark:bg-slate-900 rounded-xl border border-slate-200 dark:border-slate-800">
          <CheckCircle2 className="w-10 h-10 mx-auto mb-2 text-emerald-500" />
          <h3 className="font-semibold text-slate-800 dark:text-slate-200">Queue is Clear!</h3>
          <p className="text-sm text-slate-500 dark:text-slate-400 mt-1">All AI customer messages have been approved or dispatched.</p>
        </div>
      ) : (
        <div className="space-y-4">
          <AnimatePresence>
            {items.map((item) => {
              const elapsedSec = getElapsedSeconds(item.receivedAt);
              const isUrgent = elapsedSec > 60;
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
                        Thread #{item.conversationId.slice(0, 8)}
                      </span>
                    </div>

                    <div className="flex items-center gap-2">
                      {isUrgent && (
                        <span className="flex items-center gap-1 text-xs font-semibold px-2 py-0.5 bg-amber-50 dark:bg-amber-950/50 text-amber-600 dark:text-amber-400 border border-amber-300 dark:border-amber-800 rounded">
                          <AlertTriangle className="w-3 h-3" />
                          Wait time: {elapsedSec}s
                        </span>
                      )}
                      <span className="text-xs px-2 py-0.5 bg-emerald-50 dark:bg-emerald-950/40 text-emerald-600 dark:text-emerald-400 border border-emerald-200 dark:border-emerald-800 rounded font-medium">
                        Service Window: Active
                      </span>
                    </div>
                  </div>

                  {/* Proposed Draft */}
                  <div className="mb-4">
                    <div className="text-xs font-semibold uppercase tracking-wider text-slate-400 mb-1 flex items-center gap-1">
                      <Sparkles className="w-3.5 h-3.5 text-indigo-500" />
                      AI Proposed Response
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
                        Grounded Knowledge Facts:
                      </div>
                      <ul className="text-xs text-slate-600 dark:text-slate-300 list-disc list-inside space-y-0.5">
                        {item.message.groundedFacts.map((fact, idx) => (
                          <li key={idx}>{fact}</li>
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
                            disabled={actionInProgress === item.message.id}
                            className="px-3.5 py-1.5 bg-indigo-600 hover:bg-indigo-700 text-white rounded-lg text-xs font-semibold flex items-center gap-1.5 shadow-sm transition"
                          >
                            <Send className="w-3.5 h-3.5" />
                            Save & Send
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
                            setEditedText(item.message.body);
                          }}
                          className="px-3 py-1.5 bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-300 rounded-lg text-xs font-semibold flex items-center gap-1.5 transition"
                        >
                          <Edit3 className="w-3.5 h-3.5" />
                          Edit Copy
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
                          Approve & Send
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
