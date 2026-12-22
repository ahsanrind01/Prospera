import { ConversationRecord, MessageRecord } from '../types';
import { apiClient } from './apiClient';

/** Conversation routes live under /api/conversations and take the client as a query parameter. */
const path = (clientId: string, rest = '', params = '') =>
  `/api/conversations${rest}?clientId=${encodeURIComponent(clientId)}${params}`;

export interface PendingApproval {
  clientId: string;
  clientName: string;
  conversationId: string;
  customerName: string | null;
  serviceWindowExpiresAt: string | null;
  message: MessageRecord;
}

interface SendResult {
  ok: boolean;
  error?: string;
}

export const conversationApi = {
  list: (clientId: string) => apiClient.get<ConversationRecord[]>(path(clientId, '', '&limit=200')),
  get: (clientId: string, id: string) => apiClient.get<ConversationRecord>(path(clientId, `/${id}`)),
  messages: (clientId: string, id: string) => apiClient.get<MessageRecord[]>(path(clientId, `/${id}/messages`)),
  pendingApprovals: (clientId?: string) =>
    apiClient.get<PendingApproval[]>(`/api/conversations/pending-approvals${clientId ? `?clientId=${encodeURIComponent(clientId)}` : ''}`),
  approve: (clientId: string, id: string, messageId: string, editedBody?: string) =>
    apiClient.post(path(clientId, `/${id}/messages/${messageId}/approve`), { operatorId: 'operator', editedBody }),
  reject: (clientId: string, id: string, messageId: string) =>
    apiClient.post(path(clientId, `/${id}/messages/${messageId}/reject`), {}),
  takeOver: (clientId: string, id: string) => apiClient.post<ConversationRecord>(path(clientId, `/${id}/takeover`), {}),
  release: (clientId: string, id: string) => apiClient.post<ConversationRecord>(path(clientId, `/${id}/release`), {}),
  /** Sends as a person and pauses the AI. The server answers 200 even when delivery failed. */
  reply: async (clientId: string, id: string, body: string) => {
    const response = await apiClient.post<{ sendResult?: SendResult }>(path(clientId, `/${id}/reply`), { body });
    if (response?.sendResult && !response.sendResult.ok) throw new Error(response.sendResult.error || 'The message was not sent.');
  },
};

export const CONVERSATION_STATES: Record<string, string> = {
  new: 'New',
  qualifying: 'AI is answering',
  booking: 'Booking',
  booked: 'Booked',
  lead_captured: 'Details saved',
  awaiting_human: 'Waiting for you',
  closed: 'Closed',
  spam: 'Spam',
};
