import { useEffect, useState, useCallback, useRef } from 'react';
import { MessageRecord, ConversationRecord } from '../types';

export interface StreamEvent {
  type: 'message_created' | 'message_updated' | 'conversation_updated' | 'booking_created' | 'approval_required' | 'connected';
  clientId?: string;
  conversationId?: string;
  data?: any;
}

export function useConversationStream(clientId?: string, onEvent?: (event: StreamEvent) => void) {
  const [isConnected, setIsConnected] = useState(false);
  const [lastEvent, setLastEvent] = useState<StreamEvent | null>(null);
  const eventHandlerRef = useRef(onEvent);
  eventHandlerRef.current = onEvent;

  useEffect(() => {
    let eventSource: EventSource | null = null;
    let reconnectTimeout: any = null;
    let cancelled = false;

    const connect = () => {
      const url = `/api/conversations/stream${clientId ? `?clientId=${encodeURIComponent(clientId)}` : ''}`;
      eventSource = new EventSource(url);

      eventSource.onopen = () => {
        if (!cancelled) setIsConnected(true);
      };

      eventSource.onmessage = (e) => {
        try {
          const parsed: StreamEvent = JSON.parse(e.data);
          if (parsed.type === 'connected') return;

          if (!cancelled) {
            setLastEvent(parsed);
            if (eventHandlerRef.current) {
              eventHandlerRef.current(parsed);
            }
          }
        } catch {
          // ignore heartbeat / invalid json
        }
      };

      eventSource.onerror = () => {
        if (!cancelled) {
          setIsConnected(false);
          if (eventSource) {
            eventSource.close();
            eventSource = null;
          }
          reconnectTimeout = setTimeout(connect, 3000);
        }
      };
    };

    connect();

    return () => {
      cancelled = true;
      if (reconnectTimeout) clearTimeout(reconnectTimeout);
      if (eventSource) eventSource.close();
    };
  }, [clientId]);

  return { isConnected, lastEvent };
}
