import { db } from '../../server/db/database';
import { ClientProductMetrics } from '../../src/types';

export async function getClientProductMetrics(input: { clientId: string; from: string; to: string }): Promise<ClientProductMetrics> {
  const conversations = (await db.listConversations(input.clientId, { limit: 100000 })).filter((c) => c.createdAt >= input.from && c.createdAt <= input.to && c.state !== 'spam');
  const messages = (await Promise.all(conversations.map((c) => db.listMessages(input.clientId, c.id, 100000)))).flat();
  const bookings = await db.listBookings(input.clientId, { fromDate: input.from, toDate: input.to });
  const humanConversationIds = new Set(messages.filter((m) => m.role === 'human').map((m) => m.conversationId));
  const contained = conversations.filter((c) => (c.state === 'booked' || c.state === 'lead_captured') && !humanConversationIds.has(c.id)).length;
  const responseTimes = conversations.flatMap((c) => c.firstInboundAt && c.firstResponseAt ? [((new Date(c.firstResponseAt).getTime() - new Date(c.firstInboundAt).getTime()) / 1000)] : []);
  responseTimes.sort((a, b) => a - b);
  const median = responseTimes.length ? responseTimes[Math.floor(responseTimes.length / 2)] : null;
  const confirmed = bookings.filter((b) => b.status === 'confirmed');
  return {
    clientId: input.clientId, windowStart: input.from, windowEnd: input.to,
    conversations: conversations.length, inboundMessages: messages.filter((m) => m.direction === 'inbound').length,
    medianFirstResponseSeconds: median, containmentRate: conversations.length ? contained / conversations.length : null,
    escalations: conversations.filter((c) => c.state === 'awaiting_human').length,
    bookingsHeld: bookings.filter((b) => b.status === 'held').length, bookingsConfirmed: confirmed.length,
    confirmedBookingValue: confirmed.reduce((sum, b) => sum + (b.priceQuoted || 0), 0),
    afterHoursConversations: 0, leadsCaptured: conversations.filter((c) => c.state === 'lead_captured').length,
  };
}
