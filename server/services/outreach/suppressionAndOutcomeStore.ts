import { randomUUID } from 'node:crypto';
import { db } from '../../db/database';
import { logger } from '../../../lib/core/logger';
import { normalizeE164Phone } from '../../../lib/leadEngine/dedupe';

export const DEFAULT_COOLDOWN_DAYS = 30;
export const DEFAULT_STALENESS_DAYS = 90;

export interface SuppressionCheckParams {
  leadId?: string | null;
  phone?: string | null;
  email?: string | null;
  website?: string | null;
  channel?: string | null;
  cooldownDays?: number;
}

export interface SuppressionCheckResult {
  isSuppressed: boolean;
  lookupFailed?: boolean;
  reason?: string;
  inCooldown: boolean;
  doNotContact: boolean;
  lastContactedAt?: string | null;
  daysSinceLastContact?: number | null;
}

export interface SuppressionRecord {
  id: string;
  entityKey: string;
  channel: string;
  lastContactedAt: string | null;
  doNotContact: boolean;
  reason: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface RouteOutcomeRecord {
  id: string;
  leadId: string | null;
  businessName: string | null;
  channel: string;
  destination: string | null;
  outcome: 'replied' | 'no_response' | 'interested' | 'do_not_contact' | 'bounced' | 'sent';
  notes: string | null;
  loggedAt: string;
}

// In-Memory Fallback and Fast Lookup Cache
const MEMORY_SUPPRESSIONS = new Map<string, SuppressionRecord>();
const MEMORY_OUTCOME_LOGS: RouteOutcomeRecord[] = [];

export function clearSuppressionStoreForTesting(): void {
  MEMORY_SUPPRESSIONS.clear();
  MEMORY_OUTCOME_LOGS.length = 0;
}

function normalizeKey(val: string): string {
  return val.trim().toLowerCase().replace(/^(https?:\/\/)?(www\.)?/, '').replace(/\/+$/, '');
}

function extractEntityKeys(params: { leadId?: string | null; phone?: string | null; email?: string | null; website?: string | null }): string[] {
  const keys: string[] = [];
  if (params.leadId?.trim()) keys.push(`id:${normalizeKey(params.leadId)}`);
  if (params.phone?.trim()) {
    const normPhone = normalizeE164Phone(params.phone) || params.phone.replace(/\D/g, '');
    if (normPhone.length >= 7) {
      keys.push(`phone:${normPhone}`);
      keys.push(`whatsapp:${normPhone.replace(/\D/g, '')}`);
    }
  }
  if (params.email?.trim()) keys.push(`email:${normalizeKey(params.email)}`);
  if (params.website?.trim()) {
    const normalized = normalizeKey(params.website);
    keys.push(`web:${normalized.split(/[/?#]/)[0]}`);
    if (normalized.includes('/')) keys.push(`web:${normalized}`);
  }
  return keys;
}

/**
 * Checks whether an entity is suppressed or within a channel cooldown window.
 */
export async function checkSuppression(params: SuppressionCheckParams): Promise<SuppressionCheckResult> {
  const cooldownDays = params.cooldownDays ?? DEFAULT_COOLDOWN_DAYS;
  const targetChannel = params.channel?.trim().toLowerCase() || 'all';
  const keys = extractEntityKeys(params);

  if (keys.length === 0) {
    return { isSuppressed: false, inCooldown: false, doNotContact: false };
  }

  // 1. Check in-memory fast cache
  for (const k of keys) {
    const mem = MEMORY_SUPPRESSIONS.get(k);
    if (mem) {
      if (mem.doNotContact) {
        return {
          isSuppressed: true,
          doNotContact: true,
          inCooldown: false,
          reason: `Lead is marked as do_not_contact (${mem.reason || 'Opted out or manually suppressed'}).`,
        };
      }
      if (mem.lastContactedAt && (mem.channel === 'all' || mem.channel === targetChannel || targetChannel === 'all' || targetChannel === 'avoid')) {
        const contactedTime = new Date(mem.lastContactedAt).getTime();
        if (!isNaN(contactedTime)) {
          const daysSince = (Date.now() - contactedTime) / (1000 * 60 * 60 * 24);
          if (daysSince < cooldownDays) {
            return {
              isSuppressed: true,
              doNotContact: false,
              inCooldown: true,
              lastContactedAt: mem.lastContactedAt,
              daysSinceLastContact: Math.floor(daysSince),
              reason: `Contact cooldown active: reached via ${mem.channel} ${Math.floor(daysSince)} day(s) ago (cooldown is ${cooldownDays} days).`,
            };
          }
        }
      }
    }
  }

  // 2. Check Database service outreach control
  try {
    for (const k of keys) {
      const ctrl = await db.getOutreachControl(k);
      if (ctrl?.suppressed) {
        return {
          isSuppressed: true,
          doNotContact: true,
          inCooldown: false,
          reason: `Lead is marked as do_not_contact (${ctrl.suppressionReason || 'Opted out'}).`,
        };
      }
    }

    const cutoff = new Date(Date.now() - cooldownDays * 24 * 60 * 60 * 1000).toISOString();
    for (const k of keys) {
      const recent = await db.hasRecentOutreach(k, cutoff);
      if (recent) {
        return {
          isSuppressed: true,
          doNotContact: false,
          inCooldown: true,
          reason: `Contact cooldown active: an outreach attempt was made within the last ${cooldownDays} days.`,
        };
      }
    }
  } catch (err: any) {
    // Unknown suppression state must fail closed for anything that could lead
    // to outreach. Callers can surface this as manual review.
    logger.warn({ err: err.message }, '[SuppressionStore] Database lookup failed; blocking outreach until state is verified');
    return {
      isSuppressed: true,
      lookupFailed: true,
      inCooldown: false,
      doNotContact: false,
      reason: 'Suppression state could not be verified; outreach is blocked pending database recovery.',
    };
  }

  return { isSuppressed: false, inCooldown: false, doNotContact: false };
}

/**
 * Marks a lead as "Do Not Contact" (permanent suppression).
 */
export async function markDoNotContact(params: {
  leadId?: string | null;
  phone?: string | null;
  email?: string | null;
  website?: string | null;
  reason: string;
}): Promise<void> {
  const keys = extractEntityKeys(params);
  const now = new Date().toISOString();

  for (const k of keys) {
    const record: SuppressionRecord = {
      id: randomUUID(),
      entityKey: k,
      channel: 'all',
      lastContactedAt: null,
      doNotContact: true,
      reason: params.reason,
      createdAt: now,
      updatedAt: now,
    };
    MEMORY_SUPPRESSIONS.set(k, record);
  }
  if (!keys.length) throw new Error('No contact identity to suppress');
  // Attempt every key even if one write fails. A cache hit is not persistence.
  const results = await Promise.allSettled(keys.map(async key => {
    await db.suppressOutreachContact(key, 'all', params.reason);
    if (!(await db.getOutreachControl(key))?.suppressed) throw new Error('Suppression read-back failed');
  }));
  if (results.some(result => result.status === 'rejected')) throw new Error('Suppression could not be confirmed for every identity');

  logger.info({ keyCount: keys.length, reason: params.reason }, '[SuppressionStore] Flagged entity as do_not_contact');
}

/**
 * Records an outreach contact event to initiate channel cooldown.
 */
export async function recordOutreachAttempt(params: {
  leadId?: string | null;
  phone?: string | null;
  email?: string | null;
  website?: string | null;
  channel: string;
  destination?: string | null;
  businessName?: string | null;
}): Promise<void> {
  const keys = extractEntityKeys(params);
  const now = new Date().toISOString();
  const channel = params.channel.toLowerCase();

  for (const k of keys) {
    const record: SuppressionRecord = {
      id: randomUUID(),
      entityKey: k,
      channel,
      lastContactedAt: now,
      doNotContact: false,
      reason: `Contacted on ${now}`,
      createdAt: now,
      updatedAt: now,
    };
    MEMORY_SUPPRESSIONS.set(k, record);
  }

  // Keep cooldown state durable as well as cached in memory. The send
  // endpoint has its own atomic path; this covers manual/agent-recorded
  // attempts and process restarts.
  if (params.leadId && keys.length > 0) {
    try {
      await db.recordManualOutreachAttempt(
        `outreach:${randomUUID()}`,
        keys[0],
        params.leadId,
        channel
      );
    } catch (err: any) {
      logger.warn({ err: err.message, leadId: params.leadId }, '[SuppressionStore] Could not persist outreach cooldown record');
    }
  }

  // Also append to outcome logs
  await recordRouteOutcome({
    leadId: params.leadId || null,
    businessName: params.businessName || null,
    channel,
    destination: params.destination || null,
    outcome: 'sent',
    notes: 'Outreach attempt initiated',
  });
}

/**
 * Records an outreach outcome (replied, no_response, interested, do_not_contact, bounced).
 */
export async function recordRouteOutcome(params: {
  leadId?: string | null;
  businessName?: string | null;
  channel: string;
  destination?: string | null;
  outcome: 'replied' | 'no_response' | 'interested' | 'do_not_contact' | 'bounced' | 'sent';
  notes?: string | null;
  phone?: string | null;
  email?: string | null;
  website?: string | null;
}): Promise<void> {
  const now = new Date().toISOString();
  const record: RouteOutcomeRecord = {
    id: randomUUID(),
    leadId: params.leadId || null,
    businessName: params.businessName || null,
    channel: params.channel,
    destination: params.destination || null,
    outcome: params.outcome,
    notes: params.notes || null,
    loggedAt: now,
  };

  MEMORY_OUTCOME_LOGS.unshift(record);

  if (params.outcome === 'do_not_contact') {
    await markDoNotContact({
      leadId: params.leadId,
      phone: params.phone,
      email: params.email,
      website: params.website,
      reason: params.notes || 'Contact indicated do-not-contact / opted out.',
    });
  }

  logger.info(
    { leadId: params.leadId, channel: params.channel, outcome: params.outcome },
    '[SuppressionStore] Recorded route outcome'
  );
}

/**
 * Retrieves recent outcome logs for manual review and pattern analysis.
 */
export async function getOutcomeLogs(limit: number = 100): Promise<RouteOutcomeRecord[]> {
  return MEMORY_OUTCOME_LOGS.slice(0, limit);
}

export function checkLeadSuppression(lead: import('../../../src/types').LeadRecord, cooldownDays?: number) {
  return checkSuppression({ leadId: lead.id, website: lead.raw.website, phone: lead.raw.phone,
    email: lead.enrichment?.detectedEmail || lead.raw.email, cooldownDays });
}
