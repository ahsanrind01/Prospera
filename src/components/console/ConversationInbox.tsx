import React, { useState, useEffect } from 'react';
import {
  MessageSquare,
  Search,
  Filter,
  User,
  Clock,
  AlertTriangle,
  ChevronRight,
  ShieldCheck,
} from 'lucide-react';
import { apiClient } from '../../lib/apiClient';
import { Notice } from './Notice';
import { ConversationRecord, ConversationState } from '../../types';
import { ConversationThread } from './ConversationThread';
import { CONVERSATION_STATES, conversationApi } from '../../lib/conversationApi';
import { channelLabel } from '../../lib/labels';
import { useDocumentVisibility } from '../../lib/useDocumentVisibility';

interface ConversationInboxProps {
  initialClientId?: string;
}

export const ConversationInbox: React.FC<ConversationInboxProps> = ({ initialClientId }) => {
  const [loadError, setLoadError] = useState<string | null>(null);
  const [clients, setClients] = useState<any[]>([]);
  const [selectedClientId, setSelectedClientId] = useState<string>(initialClientId || 'all');
  const [conversations, setConversations] = useState<ConversationRecord[]>([]);
  const [selectedConvId, setSelectedConvId] = useState<string | null>(null);
  const [selectedConvClientId, setSelectedConvClientId] = useState<string | null>(null);
  const [statusFilter, setStatusFilter] = useState<string>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [loading, setLoading] = useState(true);
  const isVisible = useDocumentVisibility();

  const fetchClientsAndThreads = async () => {
    try {
      const cls = await apiClient.get<any[]>('/api/clients');
      setClients(cls);

      let allConvs: ConversationRecord[] = [];
      if (selectedClientId === 'all') {
        for (const c of cls) {
          allConvs.push(...(await conversationApi.list(c.id)));
        }
      } else {
        allConvs = await conversationApi.list(selectedClientId);
      }

      setConversations(allConvs);
      setLoadError(null);
    } catch (err) {
      setLoadError(err instanceof Error && err.message ? `Could not load conversations. ${err.message}` : 'Could not load conversations.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (!isVisible) return;
    fetchClientsAndThreads();
    // "All clients" needs one request per client, so it refreshes less often to stay under the API limit.
    const interval = setInterval(fetchClientsAndThreads, selectedClientId === 'all' ? 20000 : 8000);
    return () => clearInterval(interval);
  }, [selectedClientId, isVisible]);

  // Keep an open conversation on screen; open the first one only when none of the list is selected.
  useEffect(() => {
    if (conversations.some((c) => c.id === selectedConvId)) return;
    setSelectedConvId(conversations[0]?.id ?? null);
    setSelectedConvClientId(conversations[0]?.clientId ?? null);
  }, [conversations, selectedConvId]);

  const filteredConversations = conversations.filter((c) => {
    if (statusFilter !== 'all' && c.state !== statusFilter) return false;
    if (searchQuery.trim()) {
      const q = searchQuery.toLowerCase();
      const matchPhone = c.customerPhone?.toLowerCase().includes(q);
      const matchName = c.customerName?.toLowerCase().includes(q);
      if (!matchPhone && !matchName) return false;
    }
    return true;
  });

  return (
    <div className="space-y-3">
      <Notice message={loadError} />
      <div className="flex flex-col gap-4 md:h-[min(750px,calc(100vh-14rem))] md:flex-row">
      {/* Left List */}
      <div className="w-full md:w-80 md:shrink-0 max-h-96 md:max-h-none flex flex-col bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden shadow-sm">
        {/* Filters */}
        <div className="p-3 border-b border-slate-200 dark:border-slate-800 space-y-2">
          {!initialClientId && <select aria-label="Client"
            value={selectedClientId}
            onChange={(e) => setSelectedClientId(e.target.value)}
            className="w-full text-xs font-semibold px-3 py-2 bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-lg focus:outline-none focus:ring-1 focus:ring-indigo-500"
          >
            <option value="all">All clients ({clients.length})</option>
            {clients.map((c) => (
              <option key={c.id} value={c.id}>
                {c.businessName}
              </option>
            ))}
          </select>}

          <div className="relative">
            <Search className="w-3.5 h-3.5 absolute left-3 top-2.5 text-slate-400" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search name or phone"
              className="w-full pl-8 pr-3 py-1.5 text-xs bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-lg focus:outline-none focus:ring-1 focus:ring-indigo-500 font-sans"
            />
          </div>

          <div className="flex flex-wrap gap-1 pb-1 text-[12px] font-medium text-slate-500">
            {['all', 'awaiting_human', 'qualifying', 'booked', 'closed'].map((st) => (
              <button
                key={st}
                onClick={() => setStatusFilter(st)}
                aria-pressed={statusFilter === st}
                className={`whitespace-nowrap px-2 py-1 rounded-md transition ${
                  statusFilter === st
                    ? 'bg-indigo-50 dark:bg-indigo-950 text-indigo-700 dark:text-indigo-300 font-semibold'
                    : 'hover:bg-slate-100 dark:hover:bg-slate-800'
                }`}
              >
                {st === 'all' ? 'All' : CONVERSATION_STATES[st]}
              </button>
            ))}
          </div>
        </div>

        {/* List Items */}
        <div className="flex-1 overflow-y-auto divide-y divide-slate-100 dark:divide-slate-800/60">
          {loading && conversations.length === 0 ? (
            <div className="p-8 text-center text-xs text-slate-400">Loading…</div>
          ) : filteredConversations.length === 0 ? (
            <div className="p-8 text-center text-xs text-slate-400">{conversations.length === 0 ? 'No conversations yet.' : 'No conversation matches these filters.'}</div>
          ) : (
            filteredConversations.map((c) => {
              const isSelected = selectedConvId === c.id;
              const isEscalated = c.state === 'awaiting_human';

              return (
                <button
                  key={c.id}
                  onClick={() => {
                    setSelectedConvId(c.id);
                    setSelectedConvClientId(c.clientId);
                  }}
                  className={`w-full p-3 text-left transition flex items-center justify-between ${
                    isSelected
                      ? 'bg-indigo-50/60 dark:bg-indigo-950/40 border-l-4 border-indigo-600'
                      : 'hover:bg-slate-50 dark:hover:bg-slate-800/40'
                  }`}
                >
                  <div className="flex-1 min-w-0 pr-2">
                    <div className="flex items-center gap-1.5 mb-1">
                      <span className="font-semibold text-xs text-slate-900 dark:text-white truncate">
                        {c.customerName || c.customerPhone || 'Website visitor'}
                      </span>
                      {isEscalated && (
                        <span className="px-1.5 py-0.2 bg-rose-100 dark:bg-rose-950 text-rose-600 text-[11px] font-bold rounded">
                          Waiting for you
                        </span>
                      )}
                    </div>
                    <p className="text-[12px] text-slate-500 dark:text-slate-400 truncate">
                      {channelLabel(c.platform)}{isEscalated ? '' : ` · ${CONVERSATION_STATES[c.state] || c.state}`}
                    </p>
                  </div>
                  <ChevronRight className="w-4 h-4 text-slate-400" />
                </button>
              );
            })
          )}
        </div>
      </div>

      {/* Right Thread View */}
      {selectedConvId && selectedConvClientId ? (
        <ConversationThread
          clientId={selectedConvClientId}
          conversationId={selectedConvId}
          onStatusChange={fetchClientsAndThreads}
        />
      ) : (
        <div className="flex-1 flex items-center justify-center bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl text-slate-400 text-sm">
          Choose a conversation to read it.
        </div>
      )}
      </div>
    </div>
  );
};
