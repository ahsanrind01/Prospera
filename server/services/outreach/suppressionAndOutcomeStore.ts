import { randomUUID } from 'node:crypto';
import { db } from '../../db/database';
import { logger } from '../../../lib/core/logger';
import { normalizeE164Phone } from '../../../lib/leadEngine/phone';
import { isOwnedBusinessWebsite, websiteHost } from '../../../agents/enrichment/lib/websiteUrl';
import type { LeadRecord } from '../../../src/types';

export const DEFAULT_COOLDOWN_DAYS = 30;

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

// In-Memory Fallback and Fast Lookup Cache
const MEMORY_SUPPRESSIONS = new Map<string, SuppressionRecord>();

export function clearSuppressionStoreForTesting(): void {
  MEMORY_SUPPRESSIONS.clear();
}

function normalizeKey(val: string): string {
  return val.trim().toLowerCase().replace(/^(https?:\/\/)?(www\.)?/, '').replace(/[?#].*$/, '').replace(/\/+$/, '');
}

/**
 * A no holds for the whole website of a business, whatever page we know. On a
 * platform such as Facebook it holds for that one page, because the address in
 * front of it belongs to thousands of businesses.
 */
function websiteKeys(website: string): string[] {
  const page = normalizeKey(website);
  if (isOwnedBusinessWebsite(website)) return [...new Set([websiteHost(website), page])];
  // Facebook pages without a name differ only in this number.
  const id = /[?&]id=(\d+)/.exec(website)?.[1];
  return [id ? `${page}?id=${id}` : page];
}

function extractEntityKeys(params: { leadId?: string | null; phone?: string | null; email?: string | null; website?: string | null }): string[] {
  const keys: string[] = [];
  if (params.leadId?.trim()) keys.push(`id:${normalizeKey(params.leadId)}`);
  if (params.phone?.trim()) {
    const normPhone = normalizeE164Phone(params.phone) || params.phone.replace(/\D/g, '');
    if (normPhone.length >= 7) keys.push(`phone:${normPhone}`);
  }
  if (params.email?.trim()) keys.push(`email:${normalizeKey(params.email)}`);
  if (params.website?.trim()) keys.push(...websiteKeys(params.website).map((key) => `web:${key}`));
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

    const cutoff = Date.now() - cooldownDays * 24 * 60 * 60 * 1000;
    // The pause holds for the business. An email, a call and a contact form have different keys, so the lead is asked for all of them.
    const ofThisLead = params.leadId ? await db.listOutreachAttemptsForLead(params.leadId) : [];
    let recent = ofThisLead.some((attempt) => attempt.status !== 'failed' && Date.parse(String(attempt.createdAt)) >= cutoff);
    for (const k of keys) {
      recent ||= await db.hasRecentOutreach(k, new Date(cutoff).toISOString());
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

/** The block works until the next restart only. Whoever asked for it must hear that, because we promised never to write again. */
export class BlockNotSaved extends Error {
  readonly code = 'BLOCK_NOT_SAVED';
  readonly statusCode = 503;
  constructor() {
    super('The do-not-contact entry could not be saved, because the database did not answer. Try again in a minute.');
  }
}

/** Marks a business as "do not contact" for good. Throws when that is not safely in the database. */
export async function markDoNotContact(params: {
  leadId?: string | null;
  phone?: string | null;
  email?: string | null;
  website?: string | null;
  reason: string;
}): Promise<void> {
  const keys = extractEntityKeys(params);
  const now = new Date().toISOString();
  const unsaved: string[] = [];

  for (const k of keys) {
    MEMORY_SUPPRESSIONS.set(k, {
      id: randomUUID(), entityKey: k, channel: 'all', lastContactedAt: null, doNotContact: true, reason: params.reason, createdAt: now, updatedAt: now,
    });
    // One key that fails does not keep the others out.
    try {
      await db.suppressOutreachContact(k, 'all', params.reason);
      if (!(await db.getOutreachControl(k))?.suppressed) unsaved.push(k);
    } catch (error: any) {
      logger.error({ err: error?.message }, '[SuppressionStore] A do-not-contact entry could not be saved');
      unsaved.push(k);
    }
  }
  if (unsaved.length) throw new BlockNotSaved();
  logger.info({ entries: keys.length, reason: params.reason }, '[SuppressionStore] Added to the do-not-contact list');
}

/** The business said no. Blocks its email address, phone and website, so a later search cannot bring it back either. */
export async function suppressLead(lead: Pick<LeadRecord, 'id' | 'raw' | 'enrichment'>, reason: string): Promise<void> {
  await markDoNotContact({
    leadId: lead.id, phone: lead.raw.phone, email: lead.enrichment?.detectedEmail || lead.raw.email, website: lead.raw.website, reason,
  });
}

/** The entries that a no of this lead made. What belongs to another business that also said no is left out. */
export async function blockKeysOf(lead: Pick<LeadRecord, 'id' | 'raw' | 'enrichment'>, emails: string[]): Promise<string[]> {
  const keysOf = (item: Pick<LeadRecord, 'id' | 'raw' | 'enrichment'>) =>
    extractEntityKeys({ leadId: item.id, phone: item.raw.phone, email: item.enrichment?.detectedEmail || item.raw.email, website: item.raw.website });
  const keys = new Set([...keysOf(lead), ...emails.map((email) => `email:${normalizeKey(email)}`)]);
  for (const other of await db.listLeads()) {
    const shared = other.id === lead.id ? [] : keysOf(other).filter((key) => keys.has(key));
    if (shared.length && (await db.getOutreachControl(`id:${normalizeKey(other.id)}`))?.suppressed) shared.forEach((key) => keys.delete(key));
  }
  return [...keys];
}

/** The database forgot these entries, so the fast copy does too. */
export function forgetBlocks(keys: string[], reason: string | null): void {
  for (const key of keys) if (MEMORY_SUPPRESSIONS.get(key)?.reason === reason) MEMORY_SUPPRESSIONS.delete(key);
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
}
