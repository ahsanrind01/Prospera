import { db } from '../server/db/database';
import { encryptSecret } from './crypto/secretBox';
import { ingestClientKnowledge } from './knowledge/embedder';
import { RawKnowledgeInput } from './knowledge/chunker';
import {
  AgentMode,
  BusinessHours,
  ChannelPlatform,
  ClientChannelRecord,
  ClientRecord,
  ClientServiceRecord,
  LeadRecord,
} from '../src/types';
import { logger } from './logger';

export interface OnboardClientInput {
  businessName: string;
  category: string;
  city: string;
  country?: string;
  timezone?: string;
  locale?: 'ur-PK' | 'en-PK' | 'en' | 'ar';
  planTier?: 'A' | 'B' | 'C';
  monthlyFee?: number;
  agentMode?: AgentMode;
  sourceLeadId?: string;
  escalationPhone?: string;
  escalationEmail?: string;
  businessHours?: BusinessHours;
  notes?: string;
  initialServices?: Array<{
    name: string;
    description?: string;
    durationMinutes: number;
    price?: number;
    currency?: string;
    depositRequired?: number;
  }>;
  initialChannels?: Array<{
    platform: ChannelPlatform;
    externalId: string;
    displayName?: string;
    credentialsPlaintext: Record<string, any>;
    webhookVerifyToken?: string;
  }>;
  initialKnowledge?: RawKnowledgeInput[];
}

export interface OnboardClientResult {
  client: ClientRecord;
  services: ClientServiceRecord[];
  channels: ClientChannelRecord[];
  knowledgeCount: number;
}

/**
 * Provisions a new multi-tenant client with structured services, encrypted channel credentials,
 * and indexed knowledge base entries.
 */
export async function onboardClient(input: OnboardClientInput): Promise<OnboardClientResult> {
  const timezone = input.timezone || 'Asia/Karachi';
  const locale = input.locale || 'ur-PK';
  const agentMode = input.agentMode || 'assist';

  // 1. Create client record
  const client = await db.createClient({
    businessName: input.businessName,
    category: input.category,
    city: input.city,
    country: input.country || 'Pakistan',
    timezone,
    locale,
    status: 'active',
    planTier: input.planTier || 'A',
    monthlyFee: input.monthlyFee ?? 5000,
    agentMode,
    sourceLeadId: input.sourceLeadId,
    escalationPhone: input.escalationPhone,
    escalationEmail: input.escalationEmail,
    businessHours: input.businessHours || {
      days: {
        1: { open: '09:00', close: '18:00' },
        2: { open: '09:00', close: '18:00' },
        3: { open: '09:00', close: '18:00' },
        4: { open: '09:00', close: '18:00' },
        5: { open: '09:00', close: '18:00' },
        6: { open: '10:00', close: '16:00' },
      },
      timezone,
    },
    notes: input.notes,
  });

  // 2. Create services (Single source of truth for commercial pricing)
  const createdServices: ClientServiceRecord[] = [];
  if (input.initialServices && input.initialServices.length > 0) {
    let idx = 0;
    for (const svc of input.initialServices) {
      idx++;
      const created = await db.createClientService(client.id, {
        name: svc.name,
        description: svc.description || null,
        durationMinutes: svc.durationMinutes || 30,
        price: svc.price ?? null,
        currency: svc.currency || 'USD',
        depositRequired: svc.depositRequired ?? null,
        isActive: true,
        sortOrder: idx,
      });
      createdServices.push(created);
    }
  }

  // 3. Create encrypted channels
  const createdChannels: ClientChannelRecord[] = [];
  if (input.initialChannels && input.initialChannels.length > 0) {
    for (const ch of input.initialChannels) {
      const credentialsEncrypted = encryptSecret(JSON.stringify(ch.credentialsPlaintext));
      const created = await db.createClientChannel(client.id, {
        platform: ch.platform,
        externalId: ch.externalId,
        displayName: ch.displayName,
        credentialsEncrypted,
        webhookVerifyToken: ch.webhookVerifyToken,
        status: 'connected',
        lastInboundAt: null,
        lastOutboundAt: null,
        lastErrorAt: null,
        lastError: null,
      });
      createdChannels.push(created);
    }
  }

  // 4. Ingest and embed initial knowledge
  const knowledgeItems: RawKnowledgeInput[] = input.initialKnowledge ? [...input.initialKnowledge] : [];

  // Seed default location knowledge
  knowledgeItems.push({
    kind: 'location',
    title: 'Business Location',
    body: `${input.businessName} is located in ${input.city}, ${input.country || 'Pakistan'}.`,
    structured: { city: input.city, country: input.country || 'Pakistan' },
    language: 'ur',
    sourceType: 'operator',
  });

  // Seed default hours knowledge
  if (client.businessHours) {
    const renderedHours = Object.entries(client.businessHours.days || {})
      .map(([day, hours]) => `${day}: ${hours?.open || 'closed'}${hours?.close ? ` - ${hours.close}` : ''}`)
      .join('; ');
    knowledgeItems.push({
      kind: 'hours',
      title: 'Business Working Hours',
      body: `Operating hours for ${input.businessName}: ${renderedHours || 'not specified'} (${timezone}).`,
      structured: { businessHours: client.businessHours },
      language: 'ur',
      sourceType: 'operator',
    });
  }

  // Seed service pricing knowledge
  if (createdServices.length > 0) {
    for (const svc of createdServices) {
      knowledgeItems.push({
        kind: 'pricing',
        title: `Service Pricing: ${svc.name}`,
        body: `${svc.name}: ${svc.durationMinutes} mins. Price: ${svc.price ? `${svc.price} ${svc.currency}` : 'Quote upon consultation'}.${svc.description ? ` Description: ${svc.description}` : ''}`,
        structured: { serviceId: svc.id, name: svc.name, price: svc.price, durationMinutes: svc.durationMinutes },
        language: 'ur',
        sourceType: 'operator',
      });
    }
  }

  const { records } = await ingestClientKnowledge(client.id, knowledgeItems, 'onboarding_engine');

  logger.info(
    {
      clientId: client.id,
      servicesCount: createdServices.length,
      channelsCount: createdChannels.length,
      knowledgeCount: records.length,
    },
    'Client successfully onboarded and provisioned'
  );

  return {
    client,
    services: createdServices,
    channels: createdChannels,
    knowledgeCount: records.length,
  };
}

/**
 * Onboards a converted lead record directly from the sales CRM pipeline.
 */
export async function onboardFromLead(
  lead: LeadRecord,
  overrides?: Partial<OnboardClientInput>
): Promise<OnboardClientResult> {
  const businessName = lead.raw?.name || 'Business Client';
  const category = lead.raw?.category || 'Services';
  const city = lead.raw?.city || 'Karachi';
  const phone = lead.raw?.phone || undefined;
  const website = lead.raw?.website || undefined;

  const initialKnowledge: RawKnowledgeInput[] = [];
  if (website) {
    initialKnowledge.push({
      kind: 'faq',
      title: 'Website Overview',
      body: `Official website: ${website}. Business name: ${businessName}. Category: ${category}.`,
      language: 'en',
      sourceType: 'website_crawl',
    });
  }

  return await onboardClient({
    businessName,
    category,
    city,
    sourceLeadId: lead.id,
    escalationPhone: phone,
    planTier: 'A',
    monthlyFee: 5000,
    agentMode: 'assist',
    initialKnowledge,
    ...overrides,
  });
}

export async function draftKnowledgeFromWebsite(input: { clientId: string; websiteUrl?: string; sourceLeadId?: string; isDemo?: boolean }) {
  const client = await db.getClient(input.clientId);
  if (!client) throw new Error('Client not found');
  const body = input.websiteUrl ? `Website supplied for human review: ${input.websiteUrl}` : 'No website content was supplied; operator review is required.';
  const knowledge = await db.createClientKnowledge(input.clientId, { kind: 'faq', title: 'Website draft', body, structured: { sourceLeadId: input.sourceLeadId || null, proposedPrice: null }, language: 'mixed', isActive: Boolean(input.isDemo), embedding: null, embeddingModel: null, sourceType: 'website_crawl', updatedBy: 'client_onboarding', });
  return { knowledge: [knowledge], services: [] };
}
