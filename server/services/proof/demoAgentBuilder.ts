import { randomUUID } from 'node:crypto';
import { db } from '../../db/database';
import { DemoAgentRecord, LeadRecord } from '../../../src/types';
import { ingestClientKnowledge } from '../knowledge/embedder';
import { RawKnowledgeInput } from '../knowledge/chunker';
import { draftKnowledgeFromWebsite } from '../knowledge/clientOnboarding';
import { logger } from '../../../lib/core/logger';

export interface BuildDemoAgentOptions {
  leadId: string;
  expiresInDays?: number;
}

/**
 * Builds an isolated trial demo agent for a prospect lead.
 * Invariant: The generated client has isDemo: true, and ALL client services have price = null.
 * The demo agent strictly answers questions and books interest without quoting arbitrary prices.
 */
export async function buildDemoAgent(options: BuildDemoAgentOptions): Promise<DemoAgentRecord> {
  const { leadId, expiresInDays = Number(process.env.DEMO_EXPIRY_DAYS || 14) } = options;

  const lead = await db.getLead(leadId);
  if (!lead) {
    throw new Error(`Cannot build demo agent: Lead ${leadId} not found.`);
  }

  // Check if an active demo agent already exists for this lead
  const existingAgent = await db.getDemoAgentByLeadId(leadId);
  if (existingAgent && existingAgent.status === 'published') {
    return existingAgent;
  }

  const businessName = lead.raw.name || 'Local Business';
  const category = lead.raw.category || 'General';
  const city = lead.raw.city || 'Lahore';
  const leadMetadata = lead.raw as LeadRecord['raw'] & { timezone?: string; locale?: 'ur-PK' | 'en-PK' | 'en' | 'ar' };
  const timezone = leadMetadata.timezone || 'Asia/Karachi';
  const locale = leadMetadata.locale || 'ur-PK';

  // 1. Provision trial demo client with isDemo: true
  const demoClient = await db.createClient({
    businessName,
    category,
    city,
    country: 'Pakistan',
    timezone,
    locale,
    status: 'trial',
    planTier: 'A',
    monthlyFee: null,
    agentMode: 'assist',
    sourceLeadId: leadId,
    escalationPhone: lead.raw.phone || undefined,
    escalationEmail: lead.raw.email || undefined,
    businessHours: {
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
    notes: `Automated trial demo agent generated for lead ${leadId}`,
    isDemo: true,
  });

  await db.createClientChannel(demoClient.id, {
    platform: 'web',
    externalId: `demo_${randomUUID()}`,
    displayName: `${businessName} demo`,
    credentialsEncrypted: '{}',
    webhookVerifyToken: null,
    status: 'connected',
    lastInboundAt: null,
    lastOutboundAt: null,
    lastErrorAt: null,
    lastError: null,
  });

  // 2. Provision services with PRICE = NULL (never quote prices without live operator)
  const defaultServices = [
    { name: 'Initial Consultation', durationMinutes: 30, description: 'Comprehensive inquiry and initial assessment' },
    { name: 'Standard Service / Appointment', durationMinutes: 45, description: 'Standard booking slot' },
    { name: 'Specialist Follow-up', durationMinutes: 30, description: 'Dedicated consultation and follow-up' },
  ];

  let serviceCount = 0;
  for (const svc of defaultServices) {
    await db.createClientService(demoClient.id, {
      name: svc.name,
      description: svc.description,
      durationMinutes: svc.durationMinutes,
      price: null, // STRICT RULE: Must be null
      currency: 'USD',
      depositRequired: null,
      isActive: true,
      sortOrder: serviceCount + 1,
    });
    serviceCount++;
  }

  // 3. Ingest knowledge base from lead enrichment and profile
  const rawKb: RawKnowledgeInput[] = [
    {
      kind: 'faq',
      title: 'About Us & Services',
      body: `${businessName} is a premier ${category} operating in ${city}. We provide high quality services, professional customer assistance, and easy appointment bookings.`,
      language: 'mixed',
    },
    {
      kind: 'policy',
      title: 'Appointments & Contact',
      body: `Customers can request appointments, check available time slots, and leave inquiries. For specific custom pricing, our team contacts you directly with a personalized quote.`,
      language: 'mixed',
    },
  ];

  try {
    await draftKnowledgeFromWebsite({ clientId: demoClient.id, websiteUrl: lead.raw.website || undefined, sourceLeadId: leadId, isDemo: true });
  } catch (error: any) {
    // The active demo knowledge below remains authoritative. A temporary
    // draft-index persistence failure must not make an otherwise isolated demo
    // unusable.
    logger.warn({ clientId: demoClient.id, err: error.message }, 'Website draft could not be created for demo');
  }

  const enrichment = lead.enrichment;
  if (enrichment?.websiteCrawl) {
    rawKb.push({
      kind: 'faq',
      title: 'Captured website pages',
      body: `Captured pages: ${enrichment.websiteCrawl.sourceUrls.join(', ')}. Pages inspected: ${enrichment.websiteCrawl.pagesInspected}.`,
      language: 'en',
      sourceType: 'website_crawl',
    });
  }

  if (lead.raw.serviceOfferings && lead.raw.serviceOfferings.length > 0) {
    rawKb.push({
      kind: 'faq',
      title: 'Offered Services',
      body: `Services offered include: ${lead.raw.serviceOfferings.join(', ')}.`,
      language: 'en',
    });
  }

  if (enrichment?.serviceOfferings && enrichment.serviceOfferings.length > 0) {
    rawKb.push({ kind: 'service', title: 'Captured service offerings', body: `Captured services include: ${enrichment.serviceOfferings.join(', ')}.`, language: 'en', sourceType: 'website_crawl' });
  }
  if (enrichment?.reviewIntelligence?.themes?.length) {
    rawKb.push({ kind: 'faq', title: 'Review themes', body: `Customers commonly mention: ${enrichment.reviewIntelligence.themes.join(', ')}.`, language: 'mixed', sourceType: 'imported' });
  }
  if (lead.raw.openingHours?.length) {
    rawKb.push({ kind: 'hours', title: 'Captured Maps hours', body: lead.raw.openingHours.map((hour) => `${hour.day}: ${hour.hours}`).join('; '), language: 'en', sourceType: 'imported' });
  }

  if (lead.raw.address) {
    rawKb.push({
      kind: 'faq',
      title: 'Location and Address',
      body: `We are located at ${lead.raw.address}, ${city}.`,
      language: 'en',
    });
  }

  const ingestRes = await ingestClientKnowledge(demoClient.id, rawKb);
  const knowledgeCount = ingestRes.records.length;

  // 4. Create DemoAgentRecord
  const slug = `demo_${Buffer.from(randomUUID().replace(/-/g, ''), 'hex').toString('base64url')}`;
  const now = new Date();
  const expiresAt = new Date(now.getTime() + expiresInDays * 24 * 60 * 60 * 1000).toISOString();

  const demoAgent = await db.createDemoAgent({
    leadId,
    demoClientId: demoClient.id,
    slug,
    status: 'published',
    businessNameSnapshot: businessName,
    serviceCount,
    knowledgeCount,
    viewCount: 0,
    visitorSessionCount: 0,
    messageCount: 0,
    reachedBookingIntent: false,
    firstViewedAt: null,
    lastViewedAt: null,
    expiresAt,
  });

  logger.info({ leadId, demoAgentId: demoAgent.id, slug }, 'Built trial demo agent');
  return demoAgent;
}

/**
 * Sweeper to expire stale demo agents past their expiration date.
 */
export async function expireDemoAgents(): Promise<number> {
  const expiredCount = await db.expireStaleDemoAgents();
  if (expiredCount > 0) {
    logger.info({ expiredCount }, 'Expired stale demo agents');
  }
  return expiredCount;
}
