import { db } from '../../db/database';
import { LLMClient } from '../../../lib/core/llmClient';
import { CONVERSATION_TOOLS, executeConversationTool } from './tools';
import { validateConversationGrounding } from './groundingValidator';
import { validateGrounding } from './groundingValidator';
import { sendMessage } from './outboundSender';
import { assertConversationTransition } from './conversationStateMachine';
import {
  ConversationRecord,
  EngineTurnResult,
  GroundedFact,
  MessageRecord,
  ToolCallRecord,
} from '../../../src/types';
import { logger } from '../../../lib/core/logger';
import { beginAgentTelemetry, finishAgentTelemetry, runInAgentTelemetryContext } from '../../../lib/telemetry/agentTelemetry';

export interface TurnContext {
  inboundMessage: MessageRecord;
  conversation: ConversationRecord;
}

/**
 * Detects the dominant language and script in a message.
 */
export function detectMessageLanguage(text: string): 'urdu' | 'roman_urdu' | 'english' | 'mixed' | 'other' {
  if (!text || text.trim().length === 0) return 'other';

  // Arabic/Nastaliq Unicode range
  const hasUrduScript = /[\u0600-\u06FF]/.test(text);
  const words = text.toLowerCase().split(/\s+/);

  const romanUrduMarkers = new Set([
    'kya', 'hai', 'hain', 'mein', 'ko', 'se', 'bhi', 'karein', 'aap', 'hum',
    'shukriya', 'kitna', 'kitne', 'hoga', 'hogi', 'chahiye', 'pesay', 'waqt',
    'kal', 'aaj', 'rabta', 'karna', 'booking', 'rate', 'price', 'kitnay', 'ka'
  ]);

  let romanUrduMatches = 0;
  for (const w of words) {
    if (romanUrduMarkers.has(w)) romanUrduMatches++;
  }

  if (hasUrduScript && words.length > 3 && romanUrduMatches > 0) return 'mixed';
  if (hasUrduScript) return 'urdu';
  if (romanUrduMatches >= 2 || (words.length <= 3 && romanUrduMatches >= 1)) return 'roman_urdu';
  return 'english';
}

/**
 * Runs a grounded multi-turn conversation turn for an incoming message.
 * Executes tools, gathers factual grounding, enforces zero hallucination tolerance,
 * and drafts or sends the response based on the client's agentMode (assist vs auto).
 */
export async function runConversationTurn(
  clientId: string,
  conversationId: string,
  inboundMessage: MessageRecord
): Promise<EngineTurnResult> {
  const startMs = Date.now();

  // 1. Fetch client and conversation records
  const [client, conversation] = await Promise.all([
    db.getClient(clientId),
    db.getConversation(clientId, conversationId),
  ]);

  if (!client || !conversation) {
    throw new Error(`Client (${clientId}) or Conversation (${conversationId}) not found`);
  }

  const detectedLanguage = detectMessageLanguage(inboundMessage.body || '');

  // 2. Load recent message history
  const history = await db.listMessages(clientId, conversationId, 12);

  // 3. Build system instruction with strict commercial guardrails
  const systemInstruction = `You are the AI Concierge for "${client.businessName}", a local ${client.category} business in ${client.city}, ${client.country || 'Pakistan'}.
Client Timezone: ${client.timezone}
Client Preferred Language / Tone: ${client.locale || 'Urdu / English friendly'}

COMMERCIAL GUARDRAILS & ANTI-HALLUCINATION RULES:
1. You MUST NEVER invent or guess any prices, service durations, operating hours, business address, or available appointment slots.
2. Prices and services MUST come exclusively from calling the "list_services" or "search_knowledge_base" tools. If not in the database, quote is provided upon consultation.
3. Appointments MUST be checked via "check_availability" and temporarily reserved via "hold_booking_slot".
4. If you cannot answer a question accurately from the knowledge base, use the "escalate_to_human" tool or offer to connect with management.
5. Keep your tone polite, natural, helpful, and concise. Respond in the customer's language (Urdu in Latin/Nastaliq or English).`;

  // 4. Construct message contents array for multi-turn tool calling
  const contents: Array<{
    role: 'user' | 'model';
    parts: Array<{
      text?: string;
      functionCall?: { name: string; args: Record<string, any> };
      functionResponse?: { name: string; response: Record<string, any> };
    }>;
  }> = [];

  // Add history (excluding the current inbound message which we add at the end)
  for (const m of history) {
    if (m.id === inboundMessage.id) continue;
    if (m.direction === 'inbound') {
      contents.push({
        role: 'user',
        parts: [{ text: m.body || '' }],
      });
    } else if (m.direction === 'outbound' && m.body) {
      contents.push({
        role: 'model',
        parts: [{ text: m.body }],
      });
    }
  }

  // Add current inbound message
  contents.push({
    role: 'user',
    parts: [{ text: inboundMessage.body || '' }],
  });

  const accumulatedGroundedFacts: GroundedFact[] = [];
  const recordedToolCalls: ToolCallRecord[] = [];
  let candidateResponseText: string | undefined;

  // 5. Multi-turn Tool Loop (up to 3 turns)
  const MAX_TOOL_TURNS = 3;
  for (let turn = 0; turn < MAX_TOOL_TURNS; turn++) {
    const result = await LLMClient.generateWithTools('conversation_agent', {
      systemInstruction,
      contents,
      tools: [{ functionDeclarations: CONVERSATION_TOOLS }],
      temperature: 0.2,
    });

    if (result.functionCalls && result.functionCalls.length > 0) {
      // Add model's function call intent to history
      contents.push({
        role: 'model',
        parts: result.functionCalls.map((fc) => ({ functionCall: fc })),
      });

      // Execute each tool call
      for (const fc of result.functionCalls) {
        const toolStart = Date.now();
        const output = await executeConversationTool(clientId, conversationId, fc.name, fc.args);
        const toolDuration = Date.now() - toolStart;

        accumulatedGroundedFacts.push(...output.groundedFacts);
        recordedToolCalls.push({
          name: fc.name,
          args: fc.args,
          result: output.result,
          ok: output.ok,
          ms: toolDuration,
        });

        // Add function response to contents
        contents.push({
          role: 'user',
          parts: [{ functionResponse: { name: fc.name, response: output.result as Record<string, any> } }],
        });
      }
    } else {
      // Model returned final text response
      candidateResponseText = result.text;
      break;
    }
  }

  // Fallback text if LLM didn't return text
  let responseText = candidateResponseText || 'Shukriya! Aap ki inquiry receive ho gayi hai. Hum jald aap se rabta karein ge.';

  // 6. Anti-Hallucination Grounding Validation
  const groundingValidation = await validateConversationGrounding(clientId, responseText, accumulatedGroundedFacts);
  const strictGrounding = validateGrounding(responseText, accumulatedGroundedFacts);
  if (!strictGrounding.ok) groundingValidation.violations.push(...strictGrounding.violations);
  if (!groundingValidation.grounded) {
    logger.warn({ clientId, violations: groundingValidation.violations }, 'Grounding failure in conversation engine; escalating without send');
    await db.updateConversation(clientId, conversationId, { state: 'awaiting_human', humanTakeoverAt: new Date().toISOString() });
    return { reply: null, state: 'awaiting_human', toolCalls: recordedToolCalls, groundedFacts: accumulatedGroundedFacts, escalate: true, escalationReason: 'grounding_failure', groundingViolations: groundingValidation.violations, requiresApproval: false, latencyMs: Date.now() - startMs, detectedLanguage };
  }

  // 7. Update Conversation State
  let nextState = conversation.state;
  const hasHold = recordedToolCalls.some((t) => t.name === 'hold_booking_slot' && t.ok);
  const hasConfirm = recordedToolCalls.some((t) => t.name === 'confirm_booking' && t.ok);
  const hasEscalate = recordedToolCalls.some((t) => t.name === 'escalate_to_human' && t.ok);
  const escalationTool = recordedToolCalls.find((t) => t.name === 'escalate_to_human');

  if (hasEscalate) {
    nextState = 'awaiting_human';
  } else if (hasConfirm) {
    nextState = 'booked';
  } else if (hasHold) {
    nextState = 'booking';
  } else if (conversation.state === 'new') {
    nextState = 'qualifying';
  }

  if (nextState !== conversation.state) {
    try {
      assertConversationTransition(conversation.state, nextState);
      await db.updateConversation(clientId, conversationId, { state: nextState });
    } catch (err: any) {
      logger.warn({ err: err.message, from: conversation.state, to: nextState }, 'Could not transition conversation state');
    }
  }

  // 8. Create draft/pending MessageRecord
  const initialStatus = client.agentMode === 'auto' ? 'approved' : 'pending_approval';
  const outboundMessage = await db.createMessage(clientId, {
    conversationId,
    direction: 'outbound',
    platform: conversation.platform,
    externalMessageId: null,
    role: 'agent',
    contentType: 'text',
    body: responseText,
    mediaUrl: null,
    toolCalls: recordedToolCalls,
    groundedFacts: accumulatedGroundedFacts,
    status: initialStatus,
    approvedBy: client.agentMode === 'auto' ? 'auto_pilot' : null,
    approvedAt: client.agentMode === 'auto' ? new Date().toISOString() : null,
    sentAt: null,
    failureReason: null,
    latencyMs: Date.now() - startMs,
  });

  // 9. Auto-Dispatch if client is in Auto mode
  if (client.agentMode === 'auto') {
    await sendMessage(clientId, outboundMessage.id, { forceApprove: true });
  }

  return {
    reply: responseText,
    state: nextState,
    toolCalls: recordedToolCalls,
    groundedFacts: accumulatedGroundedFacts,
    escalate: hasEscalate,
    escalationReason: hasEscalate ? (escalationTool?.args?.reason as string) || 'Customer request' : null,
    groundingViolations: groundingValidation.violations,
    requiresApproval: client.agentMode !== 'auto',
    latencyMs: Date.now() - startMs,
    detectedLanguage,
  };
}

export async function handleInboundMessage(input: { inbound: import('../../../src/types').NormalizedInbound; client: import('../../../src/types').ClientRecord; channel: import('../../../src/types').ClientChannelRecord }): Promise<EngineTurnResult> {
  const { inbound, client, channel } = input;
  const existing = (await db.listConversations(client.id, { limit: 100000 })).find((item) => item.channelId === channel.id && item.customerExternalId === inbound.customerExternalId);
  const conversation = existing || await db.createConversation(client.id, { channelId: channel.id, platform: inbound.platform, customerExternalId: inbound.customerExternalId, customerName: inbound.customerName || null, customerPhone: null, locale: client.locale, state: 'new', detectedIntent: null, assignedTo: null, firstInboundAt: inbound.timestamp, firstResponseAt: null, lastInboundAt: inbound.timestamp, lastOutboundAt: null, humanTakeoverAt: null, serviceWindowExpiresAt: new Date(new Date(inbound.timestamp).getTime() + 24 * 60 * 60 * 1000).toISOString(), closedAt: null });
  const previous = await db.listMessages(client.id, conversation.id, 100000);
  if (previous.some((message) => message.externalMessageId === inbound.externalMessageId)) return { reply: null, state: conversation.state, toolCalls: [], groundedFacts: [], escalate: false, escalationReason: null, groundingViolations: [], requiresApproval: client.agentMode === 'assist', latencyMs: 0, detectedLanguage: detectMessageLanguage(inbound.text || '') };
  const message = await db.createMessage(client.id, { conversationId: conversation.id, direction: 'inbound', platform: inbound.platform, externalMessageId: inbound.externalMessageId, role: 'customer', contentType: inbound.contentType, body: inbound.text, mediaUrl: inbound.mediaUrl || null, toolCalls: null, groundedFacts: null, status: 'received', approvedBy: null, approvedAt: null, sentAt: inbound.timestamp, failureReason: null, latencyMs: null });
  if (process.env.AI_AGENT_GLOBAL_ENABLED === 'false' || !['trial', 'active'].includes(client.status) || conversation.humanTakeoverAt || conversation.state === 'awaiting_human') return { reply: null, state: conversation.state, toolCalls: [], groundedFacts: [], escalate: false, escalationReason: null, groundingViolations: [], requiresApproval: false, latencyMs: 0, detectedLanguage: detectMessageLanguage(inbound.text || '') };
  const telemetry = beginAgentTelemetry('conversation_engine', 1, 1);
  return runInAgentTelemetryContext(telemetry, async () => {
    try { const result = await runConversationTurn(client.id, conversation.id, message); finishAgentTelemetry(telemetry, 'success'); return result; }
    catch (error) { finishAgentTelemetry(telemetry, 'failure', error); throw error; }
  });
}
