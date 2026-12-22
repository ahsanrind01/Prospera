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
import { ConversationRecord, ConversationState } from '../../types';
import { ConversationThread } from './ConversationThread';
import { useDocumentVisibility } from '../../lib/useDocumentVisibility';

interface ConversationInboxProps {
  initialClientId?: string;
}

export const ConversationInbox: React.FC<ConversationInboxProps> = ({ initialClientId }) => {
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
          try {
            const list = await apiClient.get<ConversationRecord[]>(`/api/clients/${c.id}/conversations`);
            allConvs.push(...list);
          } catch {
            // ignore
          }
        }
      } else {
        allConvs = await apiClient.get<ConversationRecord[]>(`/api/clients/${selectedClientId}/conversations`);
      }

      setConversations(allConvs);
      if (allConvs.length > 0 && !selectedConvId) {
        setSelectedConvId(allConvs[0].id);
        setSelectedConvClientId(allConvs[0].clientId);
      }
    } catch (err) {
      console.error('Failed to load conversations:', err);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (!isVisible) return;
    fetchClientsAndThreads();
    const interval = setInterval(fetchClientsAndThreads, 8000);
    return () => clearInterval(interval);
  }, [selectedClientId, isVisible]);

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
    <div className="h-[750px] flex gap-4">
      {/* Left List */}
      <div className="w-80 flex flex-col bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden shadow-sm">
        {/* Filters */}
        <div className="p-3 border-b border-slate-200 dark:border-slate-800 space-y-2">
          <select
            value={selectedClientId}
            onChange={(e) => setSelectedClientId(e.target.value)}
            className="w-full text-xs font-semibold px-3 py-2 bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-lg focus:outline-none focus:ring-1 focus:ring-indigo-500"
          >
            <option value="all">All Clients ({clients.length})</option>
            {clients.map((c) => (
              <option key={c.id} value={c.id}>
                {c.businessName}
              </option>
            ))}
          </select>

          <div className="relative">
            <Search className="w-3.5 h-3.5 absolute left-3 top-2.5 text-slate-400" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search phone or name..."
              className="w-full pl-8 pr-3 py-1.5 text-xs bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-lg focus:outline-none focus:ring-1 focus:ring-indigo-500 font-sans"
            />
          </div>

          <div className="flex gap-1 overflow-x-auto pb-1 text-[12px] font-medium text-slate-500">
            {['all', 'active', 'escalated', 'waiting_client', 'closed'].map((st) => (
              <button
                key={st}
                onClick={() => setStatusFilter(st)}
                className={`px-2 py-1 rounded-md transition ${
                  statusFilter === st
                    ? 'bg-indigo-50 dark:bg-indigo-950 text-indigo-700 dark:text-indigo-300 font-semibold'
                    : 'hover:bg-slate-100 dark:hover:bg-slate-800'
                }`}
              >
                {st === 'waiting_client' ? 'Waiting' : st.charAt(0).toUpperCase() + st.slice(1)}
              </button>
            ))}
          </div>
        </div>

        {/* List Items */}
        <div className="flex-1 overflow-y-auto divide-y divide-slate-100 dark:divide-slate-800/60">
          {loading && conversations.length === 0 ? (
            <div className="p-8 text-center text-xs text-slate-400">Loading threads...</div>
          ) : filteredConversations.length === 0 ? (
            <div className="p-8 text-center text-xs text-slate-400">No conversations match filter.</div>
          ) : (
            filteredConversations.map((c) => {
              const isSelected = selectedConvId === c.id;
              const isEscalated = c.state === 'escalated';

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
                        {c.customerName || c.customerPhone || 'Anonymous'}
                      </span>
                      {isEscalated && (
                        <span className="px-1.5 py-0.2 bg-rose-100 dark:bg-rose-950 text-rose-600 text-[11px] font-bold rounded">
                          ESCALATED
                        </span>
                      )}
                    </div>
                    <p className="text-[12px] text-slate-500 dark:text-slate-400 truncate">
                      {c.channelId.split('_')[0]} • {c.state}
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
          Select a conversation from the left to inspect.
        </div>
      )}
    </div>
  );
};
