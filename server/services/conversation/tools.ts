import { ToolDeclaration } from '../../../lib/core/llmClient';
import { db } from '../../db/database';
import { retrieveRelevantKnowledge } from '../knowledge/retriever';
import { getAvailableSlots } from '../booking/availability';
import { confirmHold, createHold } from '../booking/holds';
import { GroundedFact, KnowledgeKind } from '../../../src/types';
import { logger } from '../../../lib/core/logger';

export const CONVERSATION_TOOLS: ToolDeclaration[] = [
  {
    name: 'search_knowledge_base',
    description:
      'Search the verified client knowledge base for accurate FAQs, policies, location, address, working hours, and operational details.',
    parameters: {
      type: 'OBJECT',
      properties: {
        query: {
          type: 'STRING',
          description: 'The search query to look up in the business knowledge base.',
        },
        kinds: {
          type: 'ARRAY',
          description: 'Optional filter for specific knowledge kinds (e.g. faq, policy, hours, location, pricing).',
        },
      },
      required: ['query'],
    },
  },
  {
    name: 'list_services',
    description:
      'Retrieve the official list of active services offered by the business along with authorized pricing and duration.',
    parameters: {
      type: 'OBJECT',
      properties: {},
    },
  },
  {
    name: 'check_availability',
    description:
      'Check available appointment time slots for a specific service on a specific date (YYYY-MM-DD).',
    parameters: {
      type: 'OBJECT',
      properties: {
        serviceId: {
          type: 'STRING',
          description: 'The ID of the service to check availability for.',
        },
        date: {
          type: 'STRING',
          description: 'The target date in ISO format YYYY-MM-DD (e.g. 2026-08-25).',
        },
        resourceId: {
          type: 'STRING',
          description: 'Optional staff or room resource ID.',
        },
      },
      required: ['serviceId', 'date'],
    },
  },
  {
    name: 'hold_booking_slot',
    description:
      'Temporarily hold an appointment time slot for 10 minutes while confirming customer details.',
    parameters: {
      type: 'OBJECT',
      properties: {
        serviceId: {
          type: 'STRING',
          description: 'The ID of the service to book.',
        },
        startAt: {
          type: 'STRING',
          description: 'The start timestamp in ISO format (e.g. 2026-08-25T14:00:00.000Z).',
        },
        customerName: {
          type: 'STRING',
          description: 'Customer full name.',
        },
        customerPhone: {
          type: 'STRING',
          description: 'Customer contact phone number.',
        },
      },
      required: ['serviceId', 'startAt'],
    },
  },
  {
    name: 'confirm_booking',
    description:
      'Confirm a previously held appointment slot once the customer confirms their booking.',
    parameters: {
      type: 'OBJECT',
      properties: {
        bookingId: {
          type: 'STRING',
          description: 'The ID of the held booking to confirm.',
        },
        customerName: {
          type: 'STRING',
          description: 'Customer full name.',
        },
        customerPhone: {
          type: 'STRING',
          description: 'Customer contact phone number.',
        },
      },
      required: ['bookingId'],
    },
  },
  {
    name: 'escalate_to_human',
    description:
      'Escalate this conversation to a human manager when a customer requests a human or an inquiry cannot be answered with verified facts.',
    parameters: {
      type: 'OBJECT',
      properties: {
        reason: {
          type: 'STRING',
          description: 'Specific reason for the escalation to a human operator.',
        },
      },
      required: ['reason'],
    },
  },
];

// Canonical Prompt 2 names are retained alongside the legacy names used by the
// first shipped engine so existing conversations remain replayable.
CONVERSATION_TOOLS.push(
  { name: 'getServices', description: 'Get active services and structured prices.', parameters: { type: 'OBJECT', properties: {} } },
  { name: 'getServiceDetails', description: 'Get one active service by id.', parameters: { type: 'OBJECT', properties: { serviceId: { type: 'STRING' } }, required: ['serviceId'] } },
  { name: 'checkAvailability', description: 'Check verified availability.', parameters: { type: 'OBJECT', properties: { serviceId: { type: 'STRING' }, fromDate: { type: 'STRING' }, toDate: { type: 'STRING' } }, required: ['serviceId', 'fromDate', 'toDate'] } },
  { name: 'holdSlot', description: 'Hold a verified slot.', parameters: { type: 'OBJECT', properties: { serviceId: { type: 'STRING' }, startAt: { type: 'STRING' } }, required: ['serviceId', 'startAt'] } },
  { name: 'confirmBooking', description: 'Confirm a held booking.', parameters: { type: 'OBJECT', properties: { bookingId: { type: 'STRING' } }, required: ['bookingId'] } },
  { name: 'captureLead', description: 'Capture a lead for human follow-up.', parameters: { type: 'OBJECT', properties: { name: { type: 'STRING' }, phone: { type: 'STRING' }, intent: { type: 'STRING' }, notes: { type: 'STRING' } } } },
  { name: 'getBusinessInfo', description: 'Get verified business information.', parameters: { type: 'OBJECT', properties: { topic: { type: 'STRING' } }, required: ['topic'] } },
  { name: 'searchKnowledge', description: 'Search approved knowledge.', parameters: { type: 'OBJECT', properties: { query: { type: 'STRING' } }, required: ['query'] } },
  { name: 'escalateToHuman', description: 'Escalate to a human.', parameters: { type: 'OBJECT', properties: { reason: { type: 'STRING' } }, required: ['reason'] } },
  { name: 'sendCatalog', description: 'Send the verified service catalogue.', parameters: { type: 'OBJECT', properties: { serviceIds: { type: 'ARRAY' } }, required: ['serviceIds'] } },
);

export interface ToolExecutionOutput {
  ok: boolean;
  result: unknown;
  groundedFacts: GroundedFact[];
}

/**
 * Safely executes a conversation tool strictly isolated to the authenticated tenant clientId.
 * Gathers grounded facts to verify downstream outputs.
 */
export async function executeConversationTool(
  clientId: string,
  conversationId: string,
  toolName: string,
  args: Record<string, any>
): Promise<ToolExecutionOutput> {
  const canonicalAliases: Record<string, string> = { getServices: 'list_services', getServiceDetails: 'list_services', checkAvailability: 'check_availability', holdSlot: 'hold_booking_slot', confirmBooking: 'confirm_booking', searchKnowledge: 'search_knowledge_base', escalateToHuman: 'escalate_to_human' };
  toolName = canonicalAliases[toolName] || toolName;
  const groundedFacts: GroundedFact[] = [];
  const startMs = Date.now();

  try {
    switch (toolName) {
      case 'search_knowledge_base': {
        const query = String(args.query || '');
        const kinds = Array.isArray(args.kinds) ? (args.kinds as KnowledgeKind[]) : undefined;
        const snippets = await retrieveRelevantKnowledge(clientId, query, { kinds, topK: 4 });

        for (const s of snippets) {
          if (s.kind === 'location') {
            groundedFacts.push({
              kind: 'address',
              value: s.body,
              sourceTool: 'search_knowledge_base',
            });
          } else if (s.kind === 'hours') {
            groundedFacts.push({
              kind: 'policy',
              value: s.body,
              sourceTool: 'search_knowledge_base',
            });
          }
        }

        return {
          ok: true,
          result: { snippets: snippets.map((s) => ({ title: s.title, body: s.body, kind: s.kind })) },
          groundedFacts,
        };
      }

      case 'list_services': {
        const services = await db.getClientServices(clientId, true);
        for (const svc of services) {
          groundedFacts.push({
            kind: 'service_name',
            value: svc.name,
            sourceTool: 'list_services',
          });
          if (svc.price !== null) {
            groundedFacts.push({
              kind: 'price',
              value: `${svc.price} ${svc.currency}`,
              sourceTool: 'list_services',
            });
          }
          groundedFacts.push({
            kind: 'duration',
            value: `${svc.durationMinutes} mins`,
            sourceTool: 'list_services',
          });
        }

        return {
          ok: true,
          result: {
            services: services.map((s) => ({
              id: s.id,
              name: s.name,
              description: s.description,
              durationMinutes: s.durationMinutes,
              price: s.price ? `${s.price} ${s.currency}` : 'Quote required',
            })),
          },
          groundedFacts,
        };
      }

      case 'check_availability': {
        const serviceId = String(args.serviceId || '');
        const dateIso = String(args.date || '');
        const resourceId = args.resourceId ? String(args.resourceId) : undefined;

        const slots = await getAvailableSlots(clientId, { serviceId, dateIso, resourceId });
        const availableSlots = slots.filter((s) => s.available);

        for (const slot of availableSlots) {
          groundedFacts.push({
            kind: 'time_slot',
            value: slot.startAt,
            sourceTool: 'check_availability',
          });
        }

        return {
          ok: true,
          result: {
            date: dateIso,
            serviceId,
            availableSlotsCount: availableSlots.length,
            slots: availableSlots.slice(0, 10).map((s) => ({ startAt: s.startAt, endAt: s.endAt })),
          },
          groundedFacts,
        };
      }

      case 'hold_booking_slot': {
        const serviceId = String(args.serviceId || '');
        const startAt = String(args.startAt || '');
        const customerName = args.customerName ? String(args.customerName) : undefined;
        const customerPhone = args.customerPhone ? String(args.customerPhone) : undefined;

        const holdRes = await createHold(clientId, conversationId, {
          serviceId,
          startAt,
          customerName,
          customerPhone,
        });

        if (holdRes.ok && holdRes.booking) {
          groundedFacts.push({
            kind: 'time_slot',
            value: holdRes.booking.startAt,
            sourceTool: 'hold_booking_slot',
          });

          return {
            ok: true,
            result: {
              bookingId: holdRes.booking.id,
              status: 'held',
              startAt: holdRes.booking.startAt,
              endAt: holdRes.booking.endAt,
              holdExpiresAt: holdRes.holdExpiresAt,
              priceQuoted: holdRes.booking.priceQuoted,
            },
            groundedFacts,
          };
        }

        return {
          ok: false,
          result: { error: holdRes.reason || 'slot_unavailable' },
          groundedFacts,
        };
      }

      case 'confirm_booking': {
        const bookingId = String(args.bookingId || '');
        const customerName = args.customerName ? String(args.customerName) : undefined;
        const customerPhone = args.customerPhone ? String(args.customerPhone) : undefined;

        const confirmRes = await confirmHold(clientId, bookingId, customerName, customerPhone);
        if (confirmRes.ok && confirmRes.booking) {
          return {
            ok: true,
            result: {
              bookingId: confirmRes.booking.id,
              status: 'confirmed',
              startAt: confirmRes.booking.startAt,
              endAt: confirmRes.booking.endAt,
              customerName: confirmRes.booking.customerName,
            },
            groundedFacts,
          };
        }

        return {
          ok: false,
          result: { error: confirmRes.reason || 'confirmation_failed' },
          groundedFacts,
        };
      }

      case 'escalate_to_human': {
        const reason = String(args.reason || 'Customer request');
        const escalation = await db.createEscalation(clientId, {
          conversationId,
          reason,
          triggeredBy: 'customer_request',
        });

        await db.updateConversation(clientId, conversationId, {
          state: 'awaiting_human',
          humanTakeoverAt: new Date().toISOString(),
        });

        return {
          ok: true,
          result: { escalationId: escalation.id, status: 'escalated' },
          groundedFacts,
        };
      }

      default:
        return {
          ok: false,
          result: { error: `Unknown tool: ${toolName}` },
          groundedFacts,
        };
    }
  } catch (err: any) {
    logger.error({ err: err.message, toolName, clientId, conversationId, ms: Date.now() - startMs }, 'Error executing conversation tool');
    return {
      ok: false,
      result: { error: err.message || 'Tool execution error' },
      groundedFacts,
    };
  }
}
