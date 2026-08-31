import { db } from '../../db/database';
import { ReviewRequestStatus } from '../../../src/types';
import { checkSuppression, recordOutreachAttempt } from '../outreach/suppressionAndOutcomeStore';
import { logger } from '../../../lib/core/logger';
import { sendMessage } from '../conversation/outboundSender';

export const REVIEW_TEMPLATE_INCENTIVE_KEYWORDS = [
  'discount', 'coupon', 'free', 'reward', 'gift', 'incentive', 'cashback', 'voucher',
  'ڈسکاؤنٹ', 'انعام',
];

export function assertCompliantReviewTemplate(template: string): void {
  const lower = template.toLowerCase();
  const match = REVIEW_TEMPLATE_INCENTIVE_KEYWORDS.find((keyword) => lower.includes(keyword.toLowerCase()));
  if (match) throw new Error(`Review request template contains prohibited incentive language: ${match}`);
}

export interface QueueReviewRequestOptions {
  clientId: string;
  bookingId?: string;
  conversationId?: string;
  customerPhone: string;
  customerName?: string;
}

/**
 * Reviews Engine: Schedules and dispatches post-booking review requests.
 *
 * NON-NEGOTIABLE COMPLIANCE:
 * 1. Anti-Gating: The review request ALWAYS includes both the public review link
 *    and the private owner feedback link. We never selectively route based on sentiment.
 * 2. No Incentives: Never offer discounts, coupons, or gifts for reviews.
 * 3. No Double-Asking: Check suppression before sending to prevent customer fatigue.
 */
export async function queueReviewRequest(options: QueueReviewRequestOptions): Promise<any> {
  const { clientId, bookingId, conversationId, customerPhone } = options;

  const client = await db.getClient(clientId);
  if (!client) {
    throw new Error(`Client ${clientId} not found.`);
  }

  if (bookingId) {
    const booking = (await db.listBookings(clientId)).find((item) => item.id === bookingId);
    if (booking && booking.status !== 'completed') {
      throw new Error('Review requests are only allowed after a booking is completed.');
    }
  }

  // 1. Check suppression and duplicates (no double-asking)
  if (bookingId) {
    const existing = await db.listReviewRequests(clientId);
    const alreadyQueued = existing.find((r) => r.bookingId === bookingId);
    if (alreadyQueued) {
      logger.info({ clientId, bookingId }, 'Review request already queued for booking; skipping duplicate');
      return null;
    }
  }

  const suppression = await checkSuppression({ phone: customerPhone, channel: 'whatsapp', cooldownDays: 30 });
  if (suppression.isSuppressed) {
    logger.info({ clientId, customerPhone, reason: suppression.reason }, 'Review request suppressed');
    return null;
  }

  // 2. Build anti-gated URLs
  const publicReviewUrl = `https://search.google.com/local/writereview?business=${encodeURIComponent(client.businessName)}`;
  const privateFeedbackUrl = `/feedback/${clientId}?phone=${encodeURIComponent(customerPhone)}`;

  // 3. Create review request record in DB
  const record = await db.createReviewRequest(clientId, {
    bookingId,
    conversationId,
    customerPhone,
    status: 'queued',
    channel: 'whatsapp',
    publicReviewUrl,
    privateFeedbackUrl,
  });

  logger.info({ clientId, reviewRequestId: record.id, customerPhone }, 'Queued post-booking review request');
  return record;
}

export async function dispatchPendingReviewRequests(): Promise<{ sent: number; suppressed: number; failed: number }> {
  let sent = 0;
  let suppressed = 0;
  let failed = 0;

  const clients = await db.listClients({ status: 'active' });
  for (const client of clients) {
    const queued = await db.listReviewRequests(client.id, 'queued');
    for (const req of queued) {
      try {
        const delayHours = Math.max(0, Number(process.env.REVIEW_REQUEST_DELAY_HOURS || 3));
        if (Date.now() - Date.parse(req.createdAt) < delayHours * 60 * 60 * 1000) continue;
        const supp = await checkSuppression({ phone: req.customerPhone, channel: 'whatsapp', cooldownDays: 30 });
        if (supp.isSuppressed) {
          await db.updateReviewRequest(client.id, req.id, {
            status: 'suppressed',
            failureReason: supp.reason || 'Cooldown suppression active',
          });
          suppressed++;
          continue;
        }

        // Generate compliant message copy
        const messageBody = `Salam from ${client.businessName}! Thank you for visiting us. We hope you had a wonderful experience.

If you have a moment, please share your public review on Google:
${req.publicReviewUrl}

Or if you have private feedback for our management team, please tell us here:
${req.privateFeedbackUrl}

Thank you!`;
        assertCompliantReviewTemplate(messageBody);

        let messageId: string | null = null;
        if (req.conversationId) {
          const conversation = await db.getConversation(client.id, req.conversationId);
          const channel = conversation ? await db.getClientChannel(client.id, conversation.channelId) : null;
          if (conversation && channel) {
            const message = await db.createMessage(client.id, {
              conversationId: conversation.id,
              direction: 'outbound',
              platform: channel.platform,
              externalMessageId: null,
              role: 'agent',
              contentType: 'template',
              body: messageBody,
              mediaUrl: null,
              toolCalls: null,
              groundedFacts: [],
              status: 'pending_approval',
              approvedBy: null,
              approvedAt: null,
              sentAt: null,
              failureReason: null,
              latencyMs: null,
            });
            const result = await sendMessage(client.id, message.id, { operatorId: 'review_engine' });
            if (!result.ok) throw new Error(result.error || 'Review request outbound send failed.');
            messageId = message.id;
          }
        }

        if (!messageId) throw new Error('No customer conversation/channel is available for the single outbound send path.');

        const now = new Date().toISOString();
        await db.updateReviewRequest(client.id, req.id, { status: 'sent', sentAt: now, messageId });

        await recordOutreachAttempt({
          phone: req.customerPhone,
          channel: 'whatsapp',
          leadId: null,
          businessName: client.businessName,
        });

        sent++;
      } catch (err: any) {
        logger.error({ err: err.message, clientId: client.id, reviewRequestId: req.id }, 'Failed to dispatch review request');
        await db.updateReviewRequest(client.id, req.id, {
          status: 'failed',
          failureReason: err.message,
        });
        failed++;
      }
    }
  }

  return { sent, suppressed, failed };
}

export async function recordReviewClick(clientId: string, reviewRequestId: string): Promise<void> {
  const now = new Date().toISOString();
  await db.updateReviewRequest(clientId, reviewRequestId, {
    status: 'clicked',
    clickedAt: now,
  });
}

export async function recordReviewCompleted(clientId: string, reviewRequestId: string): Promise<void> {
  const now = new Date().toISOString();
  await db.updateReviewRequest(clientId, reviewRequestId, {
    status: 'completed',
    completedAt: now,
  });
}
