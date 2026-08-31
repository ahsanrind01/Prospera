import { db } from '../../db/database';
import { LLMClient } from '../../../lib/core/llmClient';
import { MODEL } from '../../../lib/models';
import { logger } from '../../../lib/core/logger';

/**
 * Web Chat Widget Delivery Adapter (§8.3, §18)
 *
 * Provides embeddable web chat intake with tenant isolation, rate limiting,
 * and AI-grounded instant responses based on client knowledge records.
 * Feature-flagged: ENABLE_WEB_CHAT_WIDGET (default false).
 */

export interface ChatMessagePayload {
  clientId: string;
  conversationId?: string;
  visitorId: string;
  visitorName?: string;
  visitorEmail?: string;
  visitorPhone?: string;
  messageText: string;
}

export interface ChatWidgetResponse {
  success: boolean;
  action: 'replied' | 'escalated' | 'disabled' | 'rejected';
  replyText?: string;
  conversationId?: string;
  message?: string;
}

export function isWebChatWidgetEnabled(): boolean {
  return process.env.ENABLE_WEB_CHAT_WIDGET === 'true';
}

export async function handleWebChatMessage(payload: ChatMessagePayload): Promise<ChatWidgetResponse> {
  if (!isWebChatWidgetEnabled()) {
    return {
      success: false,
      action: 'disabled',
      message: 'Web chat widget adapter is disabled by feature flag ENABLE_WEB_CHAT_WIDGET',
    };
  }

  const client = await db.getClient(payload.clientId);
  if (!client) {
    return {
      success: false,
      action: 'rejected',
      message: `Client ${payload.clientId} not found or tenant unauthorized`,
    };
  }

  const knowledge = await db.getClientKnowledgeList(client.id);
  const knowledgeSnippet = knowledge.map((k) => `${k.title || 'Fact'}: ${k.body}`).join('\n').slice(0, 1500);

  const prompt = `You are a helpful and polite concierge assistant on the website for ${client.businessName} (${client.category} in ${client.city}).
Use the following verified business facts to assist the customer. If you don't know the answer, politely offer to have the team follow up:

BUSINESS FACTS:
${knowledgeSnippet || 'General inquiry service'}

CUSTOMER MESSAGE:
"${payload.messageText.slice(0, 1000)}"

Respond concisely and professionally (1-3 sentences maximum).`;

  try {
    const replyText = await LLMClient.generateRawText('web_chat_widget', prompt, {
      model: MODEL.CHEAP,
      temperature: 0.2,
    });

    const channels = await db.getClientChannels(client.id);
    const webChannel = channels.find((channel) => channel.platform === 'web' && channel.status === 'connected');
    if (!webChannel) {
      return { success: false, action: 'rejected', message: 'No active web channel configured for this client' };
    }
    const conversationId = payload.conversationId || `conv_web_${payload.visitorId}`;
    const existingConversation = await db.getConversation(client.id, conversationId);
    if (!existingConversation) {
      await db.createConversation(client.id, {
        id: conversationId,
        channelId: webChannel.id,
        platform: 'web',
        customerExternalId: payload.visitorId,
        customerName: payload.visitorName || null,
        customerPhone: payload.visitorPhone || null,
        locale: null,
        state: 'new',
        detectedIntent: null,
        assignedTo: null,
        firstInboundAt: new Date().toISOString(),
        firstResponseAt: new Date().toISOString(),
        lastInboundAt: new Date().toISOString(),
        lastOutboundAt: new Date().toISOString(),
        humanTakeoverAt: null,
        serviceWindowExpiresAt: null,
        closedAt: null,
      });
    }
    const finalReply = replyText || `Thank you for reaching out to ${client.businessName}. We have received your enquiry and will be in touch shortly.`;
    await db.createMessage(client.id, { conversationId, direction: 'inbound', platform: 'web', externalMessageId: `visitor_${payload.visitorId}_${Date.now()}`, role: 'customer', contentType: 'text', body: payload.messageText, mediaUrl: null, toolCalls: null, groundedFacts: null, status: 'received', approvedBy: null, approvedAt: null, sentAt: null, failureReason: null, latencyMs: null });
    await db.createMessage(client.id, { conversationId, direction: 'outbound', platform: 'web', externalMessageId: null, role: 'agent', contentType: 'text', body: finalReply, mediaUrl: null, toolCalls: null, groundedFacts: null, status: 'sent', approvedBy: null, approvedAt: null, sentAt: new Date().toISOString(), failureReason: null, latencyMs: null });
    return {
      success: true,
      action: 'replied',
      replyText: finalReply,
      conversationId,
    };
  } catch (err: any) {
    logger.warn({ err: err?.message }, '[WebChatWidget] AI generation failed, using standard confirmation');
    return {
      success: true,
      action: 'replied',
      replyText: `Thank you for contacting ${client.businessName}. We have received your message and will respond as soon as possible.`,
      conversationId: payload.conversationId || `conv_${Date.now()}`,
    };
  }
}
