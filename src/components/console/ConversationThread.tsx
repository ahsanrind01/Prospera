import React, { useState, useEffect, useRef } from 'react';
import { motion } from 'motion/react';
import {
  Send,
  User,
  Bot,
  ShieldAlert,
  Info,
  Clock,
  Sparkles,
  ChevronDown,
  ChevronUp,
  CheckCircle,
  AlertCircle,
  Play,
  Pause,
} from 'lucide-react';
import { apiClient } from '../../lib/apiClient';
import { MessageRecord, ConversationRecord } from '../../types';
import { useDocumentVisibility } from '../../lib/useDocumentVisibility';

interface ConversationThreadProps {
  clientId: string;
  conversationId: string;
  onStatusChange?: () => void;
}

export const ConversationThread: React.FC<ConversationThreadProps> = ({
  clientId,
  conversationId,
  onStatusChange,
}) => {
  const [conversation, setConversation] = useState<ConversationRecord | null>(null);
  const [messages, setMessages] = useState<MessageRecord[]>([]);
  const isVisible = useDocumentVisibility();
  const [loading, setLoading] = useState(true);
  const [inputText, setInputText] = useState('');
  const [sending, setSending] = useState(false);
  const [expandedToolId, setExpandedToolId] = useState<string | null>(null);
  const messagesEndRef = useRef<HTMLDivElement>(null);

  const fetchThread = async () => {
    try {
      const conv = await apiClient.get<ConversationRecord>(`/api/clients/${clientId}/conversations/${conversationId}`);
      const msgs = await apiClient.get<MessageRecord[]>(
        `/api/clients/${clientId}/conversations/${conversationId}/messages`
      );
      setConversation(conv);
      setMessages(msgs);
    } catch (err) {
      console.error('Failed to fetch conversation thread:', err);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (!isVisible) return;
    fetchThread();
    const interval = setInterval(fetchThread, 5000);
    return () => clearInterval(interval);
  }, [clientId, conversationId, isVisible]);

  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages]);

  const handleSendMessage = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!inputText.trim() || sending) return;

    setSending(true);
    try {
      await apiClient.post(`/api/clients/${clientId}/conversations/${conversationId}/messages`, {
        body: inputText.trim(),
        role: 'human',
      });
      setInputText('');
      await fetchThread();
      onStatusChange?.();
    } catch (err) {
      console.error('Failed to send operator message:', err);
    } finally {
      setSending(false);
    }
  };

  const handleTakeoverToggle = async () => {
    if (!conversation) return;
    const newStatus = conversation.state === 'escalated' ? 'active' : 'escalated';
    try {
      await apiClient.put(`/api/clients/${clientId}/conversations/${conversationId}/status`, {
        status: newStatus,
      });
      setConversation({ ...conversation, state: newStatus });
      onStatusChange?.();
    } catch (err) {
      console.error('Failed to toggle takeover:', err);
    }
  };

  if (loading) {
    return (
      <div className="flex-1 flex items-center justify-center p-12 text-slate-400">
        <Clock className="w-6 h-6 animate-spin mr-2 text-indigo-500" />
        Loading conversation...
      </div>
    );
  }

  if (!conversation) {
    return (
      <div className="flex-1 flex items-center justify-center p-12 text-slate-500">
        Conversation not found.
      </div>
    );
  }

  const isEscalated = conversation.state === 'escalated';

  return (
    <div className="flex-1 flex flex-col h-full bg-slate-50/50 dark:bg-slate-950/50 border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden shadow-sm">
      {/* Header */}
      <div className="p-4 bg-white dark:bg-slate-900 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
        <div>
          <div className="flex items-center gap-2">
            <h3 className="font-bold text-slate-900 dark:text-white">
              {conversation.customerName || conversation.customerPhone || 'Direct Inquiry'}
            </h3>
            <span className="text-xs px-2 py-0.5 bg-indigo-50 dark:bg-indigo-950 text-indigo-700 dark:text-indigo-300 font-medium rounded-full border border-indigo-200 dark:border-indigo-800">
              {conversation.channelId.split('_')[0] || 'WhatsApp'}
            </span>
            <span
              className={`text-xs px-2 py-0.5 rounded-full font-semibold border ${
                isEscalated
                  ? 'bg-rose-50 dark:bg-rose-950 text-rose-600 border-rose-200'
                  : 'bg-emerald-50 dark:bg-emerald-950 text-emerald-600 border-emerald-200'
              }`}
            >
              {conversation.state.toUpperCase()}
            </span>
          </div>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
            Phone: {conversation.customerPhone || 'Anonymous Web Visitor'}
          </p>
        </div>

        {/* Human Takeover Toggle */}
        <button
          onClick={handleTakeoverToggle}
          className={`px-3 py-1.5 rounded-lg text-xs font-semibold flex items-center gap-1.5 transition border shadow-sm ${
            isEscalated
              ? 'bg-emerald-600 hover:bg-emerald-700 text-white border-emerald-600'
              : 'bg-amber-500 hover:bg-amber-600 text-white border-amber-500'
          }`}
        >
          {isEscalated ? (
            <>
              <Play className="w-3.5 h-3.5" />
              Release to AI Agent
            </>
          ) : (
            <>
              <Pause className="w-3.5 h-3.5" />
              Human Takeover
            </>
          )}
        </button>
      </div>

      {/* Messages List */}
      <div className="flex-1 p-4 overflow-y-auto space-y-4">
        {messages.map((msg) => {
          const isCustomer = msg.role === 'customer';
          const isAi = msg.role === 'assistant';
          const isHuman = msg.role === 'human';
          const isSystem = msg.role === 'system';

          if (isSystem) {
            return (
              <div key={msg.id} className="flex justify-center my-2">
                <span className="px-3 py-1 bg-slate-200 dark:bg-slate-800 text-slate-600 dark:text-slate-400 text-xs rounded-full border border-slate-300 dark:border-slate-700 flex items-center gap-1">
                  <Info className="w-3 h-3" />
                  {msg.body}
                </span>
              </div>
            );
          }

          return (
            <div
              key={msg.id}
              className={`flex flex-col ${isCustomer ? 'items-start' : 'items-end'}`}
            >
              <div className="flex items-center gap-1.5 mb-1 px-1">
                {isCustomer ? (
                  <>
                    <User className="w-3.5 h-3.5 text-slate-400" />
                    <span className="text-xs text-slate-500 dark:text-slate-400 font-medium">Customer</span>
                  </>
                ) : isAi ? (
                  <>
                    <Bot className="w-3.5 h-3.5 text-indigo-500" />
                    <span className="text-xs text-indigo-600 dark:text-indigo-400 font-medium">AI Assistant</span>
                  </>
                ) : (
                  <>
                    <User className="w-3.5 h-3.5 text-emerald-500" />
                    <span className="text-xs text-emerald-600 dark:text-emerald-400 font-medium">Human Operator</span>
                  </>
                )}
                <span className="text-[10px] text-slate-400">
                  {new Date(msg.createdAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                </span>
              </div>

              <div
                className={`max-w-[80%] p-3.5 rounded-2xl text-sm leading-relaxed shadow-sm font-sans whitespace-pre-wrap ${
                  isCustomer
                    ? 'bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 text-slate-900 dark:text-slate-100 rounded-tl-sm'
                    : isAi
                    ? 'bg-indigo-600 text-white rounded-tr-sm'
                    : 'bg-emerald-600 text-white rounded-tr-sm'
                }`}
              >
                {msg.body}

                {/* Grounded facts badge */}
                {msg.groundedFacts && msg.groundedFacts.length > 0 && (
                  <div className="mt-2 pt-2 border-t border-indigo-400/30 text-[11px] text-indigo-100 flex items-center gap-1">
                    <Sparkles className="w-3 h-3 text-amber-300" />
                    <span>Grounded in {msg.groundedFacts.length} verified knowledge chunk(s)</span>
                  </div>
                )}
              </div>

              {/* Tool Execution Inspector */}
              {msg.toolCalls && msg.toolCalls.length > 0 && (
                <div className="mt-1 w-full max-w-[80%]">
                  {msg.toolCalls.map((tc, idx) => (
                    <div
                      key={idx}
                      className="p-2 bg-slate-100 dark:bg-slate-900 rounded-lg border border-slate-200 dark:border-slate-800 text-xs mt-1"
                    >
                      <button
                        onClick={() => setExpandedToolId(expandedToolId === `${msg.id}_${idx}` ? null : `${msg.id}_${idx}`)}
                        className="w-full flex items-center justify-between text-slate-700 dark:text-slate-300 font-medium"
                      >
                        <span className="flex items-center gap-1 font-mono text-[11px]">
                          ⚡ Tool: {tc.toolName}
                        </span>
                        {expandedToolId === `${msg.id}_${idx}` ? <ChevronUp className="w-3 h-3" /> : <ChevronDown className="w-3 h-3" />}
                      </button>

                      {expandedToolId === `${msg.id}_${idx}` && (
                        <div className="mt-2 pt-2 border-t border-slate-200 dark:border-slate-800 text-[10px] font-mono text-slate-600 dark:text-slate-400 space-y-1">
                          <div>
                            <strong>Args:</strong> {JSON.stringify(tc.args)}
                          </div>
                          <div>
                            <strong>Result:</strong> {JSON.stringify(tc.result)}
                          </div>
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </div>
          );
        })}
        <div ref={messagesEndRef} />
      </div>

      {/* Input / Composer */}
      <form onSubmit={handleSendMessage} className="p-3 bg-white dark:bg-slate-900 border-t border-slate-200 dark:border-slate-800 flex gap-2">
        <input
          type="text"
          value={inputText}
          onChange={(e) => setInputText(e.target.value)}
          placeholder={isEscalated ? 'Reply as Human Operator...' : 'Type to send message (takes over AI automatically)...'}
          className="flex-1 px-4 py-2 text-sm bg-slate-50 dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-xl focus:outline-none focus:ring-2 focus:ring-indigo-500 font-sans"
        />
        <button
          type="submit"
          disabled={!inputText.trim() || sending}
          className="px-4 py-2 bg-indigo-600 hover:bg-indigo-700 disabled:opacity-50 text-white rounded-xl text-xs font-semibold flex items-center gap-1.5 shadow-sm transition"
        >
          <Send className="w-3.5 h-3.5" />
          Send
        </button>
      </form>
    </div>
  );
};
