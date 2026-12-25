import { db } from '../../db/database';
import { checkSuppression, markDoNotContact, recordOutreachAttempt } from '../outreach/suppressionAndOutcomeStore';
import { logger } from '../../../lib/core/logger';
import { normalizeE164Phone } from '../../../lib/leadEngine/dedupe';
import { sendMessage } from '../conversation/outboundSender';

export const OPT_OUT_PATTERNS = [
  /\bstop\b/i,
  /\bunsubscribe\b/i,
  /no\s*more/i,
  /remove\s*me/i,
  /do\s*not\s*message/i,
  /\b(?:band\s+karo|mat\s+bhejo|rok\s+do)\b/i,
];

function defaultCampaignLanguage(client: { country?: string | null; city?: string | null }): string {
  const market = `${client.country || ''} ${client.city || ''}`.toLowerCase();
  if (/united kingdom|uk|england|scotland|wales|great britain/.test(market)) return 'en_GB';
  return 'en_US';
}

export interface CreateCampaignInput {
  clientId: string;
  name: string;
  kind?: 'reactivation' | 'promo' | 'winback';
  templateName: string;
  templateLanguage?: string;
  templateVariables?: Record<string, unknown>;
  segmentDefinition?: {
    minDaysSinceBooking?: number;
    excludeRecentDays?: number;
    customPhones?: string[];
  };
  dailySendCap?: number;
}

export interface DryRunResult {
  recipientCount: number;
  estimatedCost: number; // In cents
  sampleRendered: string;
  sampleRecipients: Array<{ customerPhone: string; customerName?: string | null }>;
}

/**
 * Creates a reactivation / promotional campaign segment.
 * Invariant: Campaign is created in 'draft' status and requires operator approval.
 */
export async function createCampaignSegment(input: CreateCampaignInput): Promise<any> {
  const {
    clientId,
    name,
    kind = 'reactivation',
    templateName,
    templateLanguage,
    templateVariables = {},
    segmentDefinition = {},
    dailySendCap = 100,
  } = input;

  const client = await db.getClient(clientId);
  if (!client) {
    throw new Error(`Client ${clientId} not found.`);
  }
  const resolvedTemplateLanguage = templateLanguage || defaultCampaignLanguage(client);

  // Find candidate past customer bookings
  let candidateRecipients: Array<{ customerPhone: string; customerName?: string }> = [];

  if (segmentDefinition.customPhones && segmentDefinition.customPhones.length > 0) {
    candidateRecipients = segmentDefinition.customPhones
      .map((p) => ({ customerPhone: normalizeE164Phone(p) || p }))
      .filter((p) => Boolean(normalizeE164Phone(p.customerPhone)));
  } else {
    // Extract unique customer phones from past bookings
    const bookings = Object.values((db as any).memoryFallback.bookings || {}).filter(
      (b: any) => b.clientId === clientId && b.customerPhone
    );

    const seenPhones = new Set<string>();
    for (const b of bookings as any[]) {
      const normalizedPhone = b.customerPhone ? normalizeE164Phone(b.customerPhone) : null;
      if (normalizedPhone && !seenPhones.has(normalizedPhone)) {
        seenPhones.add(normalizedPhone);
        candidateRecipients.push({
          customerPhone: normalizedPhone,
          customerName: b.customerName || undefined,
        });
      }
    }
  }

  // Filter out currently suppressed phones
  const eligibleRecipients: Array<{ customerPhone: string; customerName?: string }> = [];
  for (const r of candidateRecipients) {
    const supp = await checkSuppression({ phone: r.customerPhone, channel: 'whatsapp', cooldownDays: 14 });
    if (!supp.isSuppressed) {
      eligibleRecipients.push(r);
    }
  }

  const requiredVariables = { ...templateVariables, opt_out_instruction: templateVariables.opt_out_instruction || 'Reply STOP to opt out.' };
  if (!String(requiredVariables.opt_out_instruction).trim()) throw new Error('Every campaign template requires an opt-out instruction.');
  const estimatedCost = eligibleRecipients.length * 2; // ~2 cents per WhatsApp template

  const campaign = await db.createCampaign(clientId, {
    name,
    kind,
    status: 'draft',
    templateName,
    templateLanguage: resolvedTemplateLanguage,
    templateVariables: requiredVariables,
    segmentDefinition,
    recipientCount: eligibleRecipients.length,
    estimatedCost,
    dailySendCap,
  });

  if (eligibleRecipients.length > 0) {
    await db.createCampaignRecipients(clientId, campaign.id, eligibleRecipients);
  }

  logger.info({ clientId, campaignId: campaign.id, recipientCount: eligibleRecipients.length }, 'Created campaign segment');
  return campaign;
}

export async function runCampaignDryRun(clientId: string, campaignId: string): Promise<DryRunResult> {
  const campaign = await db.getCampaign(clientId, campaignId);
  if (!campaign) {
    throw new Error(`Campaign ${campaignId} not found.`);
  }

  const client = await db.getClient(clientId);
  const recipients = await db.listCampaignRecipients(clientId, campaignId);

  const sampleName = recipients[0]?.customerName || 'Valued Customer';
  const businessName = client?.businessName || 'Our Business';

  const localeGreeting = /\b(PK|Pakistan|India|Bangladesh|UAE|Saudi|Qatar)\b/i.test(`${client.country || ''} ${client.city || ''}`) ? 'Salam' : 'Hi';
  const sampleRendered = `${localeGreeting} ${sampleName}! We haven't seen you at ${businessName} in a while. As a valued customer, we would love to welcome you back! Reply to this message to book your appointment. Reply STOP to opt out.`;

  return {
    recipientCount: campaign.recipientCount,
    estimatedCost: campaign.estimatedCost || campaign.recipientCount * 15,
    sampleRendered,
    sampleRecipients: recipients.slice(0, 5).map((r) => ({
      customerPhone: r.customerPhone,
      customerName: r.customerName,
    })),
  };
}

export async function approveAndLaunchCampaign(clientId: string, campaignId: string, approvedBy: string): Promise<any> {
  if (!approvedBy || !approvedBy.trim()) throw new Error('Campaign approval requires an operator identity.');
  const existing = await db.getCampaign(clientId, campaignId);
  if (!existing) throw new Error('Campaign not found.');
  if (existing.status !== 'draft' && existing.status !== 'awaiting_approval') {
    throw new Error(`Campaign cannot be approved from status ${existing.status}.`);
  }
  const now = new Date().toISOString();
  const updated = await db.updateCampaign(clientId, campaignId, {
    status: 'running',
    approvedBy,
    approvedAt: now,
    startedAt: now,
  });

  logger.info({ clientId, campaignId, approvedBy }, 'Campaign approved and launched');
  return updated;
}

export async function pauseCampaign(clientId: string, campaignId: string): Promise<any> {
  return await db.updateCampaign(clientId, campaignId, { status: 'paused' });
}

export async function dispatchCampaignBatch(
  clientId: string,
  campaignId: string,
  batchSize = 25
): Promise<{ sent: number; suppressed: number; failed: number }> {
  let sent = 0;
  let suppressed = 0;
  let failed = 0;

  const campaign = await db.getCampaign(clientId, campaignId);
  if (!campaign || campaign.status !== 'running') {
    return { sent: 0, suppressed: 0, failed: 0 };
  }

  const recipients = await db.listCampaignRecipients(clientId, campaignId, 'queued');
  const batch = recipients.slice(0, Math.min(batchSize, campaign.dailySendCap));

  for (const r of batch) {
    try {
      const supp = await checkSuppression({ phone: r.customerPhone, channel: 'whatsapp', cooldownDays: 14 });
      if (supp.isSuppressed) {
        await db.updateCampaignRecipient(clientId, campaignId, r.customerPhone, {
          status: 'suppressed',
          failureReason: supp.reason || 'Cooldown active',
        });
        suppressed++;
        continue;
      }

      const conversations = await db.listConversations(clientId, { limit: 100000 });
      const conversation = conversations.find((item) => item.customerExternalId === r.customerPhone || item.customerPhone === r.customerPhone);
      if (!conversation) throw new Error('No existing customer conversation is available for campaign send.');
      const message = await db.createMessage(clientId, {
        conversationId: conversation.id,
        direction: 'outbound',
        platform: conversation.platform,
        externalMessageId: null,
        role: 'agent',
        contentType: 'template',
        body: JSON.stringify({ name: campaign.templateName, language: { code: campaign.templateLanguage }, components: [] }),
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
      const result = await sendMessage(clientId, message.id, { operatorId: 'campaign_engine' });
      if (!result.ok) throw new Error(result.error || 'Campaign send failed.');
      const now = new Date().toISOString();
      await db.updateCampaignRecipient(clientId, campaignId, r.customerPhone, { status: 'sent', messageId: message.id, sentAt: now });

      await recordOutreachAttempt({
        phone: r.customerPhone,
        channel: 'whatsapp',
        leadId: null,
        businessName: campaign.name,
      });

      sent++;
    } catch (err: any) {
      logger.error({ err: err.message, clientId, campaignId, phone: r.customerPhone }, 'Failed to send campaign message');
      await db.updateCampaignRecipient(clientId, campaignId, r.customerPhone, {
        status: 'failed',
        failureReason: err.message,
      });
      failed++;
    }
  }

  // If no more queued recipients, mark campaign completed
  const remaining = await db.listCampaignRecipients(clientId, campaignId, 'queued');
  if (remaining.length === 0) {
    await db.updateCampaign(clientId, campaignId, {
      status: 'completed',
      completedAt: new Date().toISOString(),
    });
  }

  return { sent, suppressed, failed };
}

export async function handleInboundCampaignMessage(
  phoneOrParams: string | { phone: string; messageText: string; clientId?: string },
  rawText?: string
): Promise<{ isOptOut: boolean; optedOut: boolean; responseText?: string; replyMessage?: string }> {
  const customerPhone = typeof phoneOrParams === 'object' ? phoneOrParams.phone : phoneOrParams;
  const messageText = typeof phoneOrParams === 'object' ? phoneOrParams.messageText : (rawText || '');

  const isOptOut = OPT_OUT_PATTERNS.some((pattern) => pattern.test(messageText));

  if (isOptOut) {
    await markDoNotContact({
      phone: customerPhone,
      reason: `Customer requested opt-out via text: "${messageText}"`,
    });
    const normalizedPhone = normalizeE164Phone(customerPhone) || customerPhone;
    await db.markCampaignRecipientsOptedOut(normalizedPhone);

    logger.info({ customerPhone, messageText }, 'Customer opted out via bilingual keyword');
    const responseText = 'Aapko mazeed koi promotional messages nahi bhejey jayenge. You have been successfully unsubscribed.';

    return {
      isOptOut: true,
      optedOut: true,
      responseText,
      replyMessage: responseText,
    };
  }

  return { isOptOut: false, optedOut: false };
}
