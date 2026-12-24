import { randomBytes, randomUUID } from 'node:crypto';
import { logger } from '../../../lib/core/logger';
import { marketOf } from '../../../lib/leadEngine/permission';
import type { DemoAgentRecord, LeadRecord, RawLeadData } from '../../../src/types';
import { db } from '../../db/database';
import type { RawKnowledgeInput } from '../knowledge/chunker';
import { ingestClientKnowledge } from '../knowledge/embedder';

export interface BuildDemoAgentOptions {
  leadId: string;
  expiresInDays?: number;
}

const MAX_SERVICES = 8;

/** The time zone where most people of a state live. Every other state is in the Eastern zone. */
const US_ZONES: Array<[zone: string, states: string]> = [
  ['America/Chicago', 'AL AR IL IA KS LA MN MS MO NE ND OK SD TN TX WI'],
  ['America/Denver', 'CO ID MT NM UT WY'],
  ['America/Phoenix', 'AZ'],
  ['America/Los_Angeles', 'CA NV OR WA'],
  ['America/Anchorage', 'AK'],
  ['Pacific/Honolulu', 'HI'],
];

function placeOf(raw: RawLeadData): { country: string; timezone: string } {
  if (marketOf(raw) === 'GB') return { country: 'United Kingdom', timezone: 'Europe/London' };
  const state = raw.address?.match(/\b([A-Z]{2})\s+\d{5}\b/)?.[1] || '';
  return {
    country: marketOf(raw) === 'US' ? 'United States' : raw.country || '',
    timezone: US_ZONES.find(([, states]) => states.split(' ').includes(state))?.[0] || 'America/New_York',
  };
}

/** What the demo knows: facts from the listing and the website, and nothing else. */
function factsFor(lead: LeadRecord, services: string[]): RawKnowledgeInput[] {
  const { raw } = lead;
  const facts: Array<Pick<RawKnowledgeInput, 'kind' | 'title' | 'body'> | false | undefined> = [
    { kind: 'faq', title: 'About the business', body: `${raw.name} is a ${(raw.category || 'local business').toLowerCase()}${raw.city ? ` in ${raw.city}` : ''}.` },
    services.length > 0 && { kind: 'service', title: 'Services', body: `Services: ${services.join(', ')}.` },
    Boolean(raw.address) && { kind: 'location', title: 'Address', body: `The address is ${raw.address}.` },
    Boolean(raw.openingHours?.length) && { kind: 'hours', title: 'Opening hours', body: raw.openingHours!.map(({ day, hours }) => `${day}: ${hours}`).join('; ') },
    Boolean(raw.phone) && { kind: 'faq', title: 'Phone', body: `The phone number is ${raw.phone}.` },
    { kind: 'policy', title: 'Prices and appointments', body: 'The team confirms prices and appointment times. Customers can leave their name, their phone number and the time that suits them.' },
  ];
  return facts.filter((fact): fact is RawKnowledgeInput => Boolean(fact)).map((fact) => ({ ...fact, language: 'en', sourceType: 'imported' }));
}

/**
 * A chat that answers for one business, so that the owner can try it. It lives
 * in a client of its own (isDemo) and never knows a price, so it cannot name one.
 */
export async function buildDemoAgent({ leadId, expiresInDays = Number(process.env.DEMO_EXPIRY_DAYS || 14) }: BuildDemoAgentOptions): Promise<DemoAgentRecord> {
  const lead = await db.getLead(leadId);
  if (!lead) throw new Error(`Cannot build demo agent: Lead ${leadId} not found.`);
  const known = await db.getDemoAgentByLeadId(leadId);
  if (known?.status === 'published' && known.expiresAt > new Date().toISOString()) return known;

  const { raw } = lead;
  const services = [...new Set([...(lead.enrichment?.serviceOfferings || []), ...(raw.serviceOfferings || [])])].slice(0, MAX_SERVICES);
  const client = await db.createClient({
    businessName: raw.name,
    category: raw.category || 'Local business',
    city: raw.city || '',
    ...placeOf(raw),
    locale: 'en',
    status: 'trial',
    planTier: 'A',
    monthlyFee: null,
    agentMode: 'assist',
    sourceLeadId: leadId,
    escalationPhone: raw.phone || null,
    escalationEmail: raw.email || null,
    // Google's hours are in the facts below. Bookable times are for the owner to set.
    businessHours: null,
    notes: `Demo for lead ${leadId}`,
    isDemo: true,
  });
  await db.createClientChannel(client.id, {
    platform: 'web', externalId: `demo_${randomUUID()}`, displayName: `${raw.name} demo`, credentialsEncrypted: '{}', webhookVerifyToken: null,
    status: 'connected', lastInboundAt: null, lastOutboundAt: null, lastErrorAt: null, lastError: null,
  });
  for (const [index, name] of services.entries()) {
    await db.createClientService(client.id, { name, description: null, durationMinutes: 60, price: null, currency: 'USD', depositRequired: null, isActive: true, sortOrder: index + 1 });
  }
  const { records } = await ingestClientKnowledge(client.id, factsFor(lead, services));

  const demo = await db.createDemoAgent({
    leadId,
    demoClientId: client.id,
    slug: `demo_${randomBytes(16).toString('base64url')}`,
    status: 'published',
    businessNameSnapshot: raw.name,
    serviceCount: services.length,
    knowledgeCount: records.length,
    viewCount: 0,
    visitorSessionCount: 0,
    messageCount: 0,
    reachedBookingIntent: false,
    firstViewedAt: null,
    lastViewedAt: null,
    expiresAt: new Date(Date.now() + expiresInDays * 86_400_000).toISOString(),
  });
  logger.info({ leadId, demoAgentId: demo.id }, 'Built a demo');
  return demo;
}

/** The visitor wants an appointment. */
export const asksToBook = (message: string): boolean => /\b(?:book|booking|appointments?|slots?|schedul(?:e|ing)|reserv(?:e|ation)|come (?:out|over|round|by)|(?:can|could|will) (?:you|someone|somebody|anyone) come)\b/i.test(message);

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
