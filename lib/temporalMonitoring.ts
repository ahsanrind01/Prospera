import { randomUUID } from 'node:crypto';
import { db } from '../server/db/database';
import { inspectWebsite } from '../agents/enrichment';
import { enrichLeadWithApifySocial } from '../agents/socialEnrichment';
import { LeadRecord, TemporalSnapshot, TemporalTrigger } from '../src/types';
import { logger } from './logger';

export interface TemporalMonitoringResult {
  checked: number;
  skipped: number;
  triggers: TemporalTrigger[];
  errors: string[];
  candidates: Array<{ leadId: string; name: string; status: string; priority: string | null }>;
}

function websiteFacts(lead: LeadRecord, inspected: Awaited<ReturnType<typeof inspectWebsite>>) {
  return {
    website: lead.raw.website || null,
    websiteExistenceStatus: inspected.websiteExistenceStatus,
    hasWebsite: inspected.hasWebsite,
    sslStatus: inspected.sslStatus,
    statusCode: inspected.statusCode || null,
    fetchSucceeded: inspected.fetchSucceeded,
    websiteQuality: lead.enrichment?.websiteQuality || null,
    hiringSignal: inspected.hiringSignal,
    detectedSocials: inspected.detectedSocials,
    reviewCount: lead.raw.userRatingsTotal || null,
    rating: lead.raw.rating || null,
  };
}

function detectTriggers(leadId: string, previous: Record<string, unknown> | null, current: Record<string, unknown>, now: string): TemporalTrigger[] {
  if (!previous) return [];
  const triggers: TemporalTrigger[] = [];
  const expiresAt = new Date(Date.now() + 30 * 86400000).toISOString();
  const add = (type: string, before: unknown, after: unknown, confidence: number, evidence: string[]) => triggers.push({ id: `trigger_${randomUUID()}`, leadId, type, previousValue: before, currentValue: after, confidence, detectedAt: now, expiresAt, evidence, status: 'active' });

  if (previous.websiteExistenceStatus === 'exists' && ['inaccessible', 'none'].includes(String(current.websiteExistenceStatus))) {
    add('website_recently_disappeared', previous.websiteExistenceStatus, current.websiteExistenceStatus, 0.9, ['Previous trusted snapshot showed a reachable website', 'Current website monitor could not confirm a reachable website']);
  }
  if (previous.websiteExistenceStatus === 'none' && current.websiteExistenceStatus === 'exists') {
    add('website_recently_launched', previous.websiteExistenceStatus, current.websiteExistenceStatus, 0.84, ['Current website monitor confirms a website where the previous snapshot found none']);
  } else if (previous.websiteExistenceStatus === 'inaccessible' && current.websiteExistenceStatus === 'exists') {
    add('website_recently_reappeared', previous.websiteExistenceStatus, current.websiteExistenceStatus, 0.88, ['Current website monitor confirms a reachable website after a previous failure']);
  }
  if (previous.websiteQuality && current.websiteQuality && previous.websiteQuality !== current.websiteQuality) {
    const downgrade = ['excellent', 'good', 'fair', 'poor', 'none'].indexOf(String(current.websiteQuality)) > ['excellent', 'good', 'fair', 'poor', 'none'].indexOf(String(previous.websiteQuality));
    add(downgrade ? 'website_quality_declined' : 'website_quality_changed', previous.websiteQuality, current.websiteQuality, 0.72, ['Website quality differs from the previous stored snapshot']);
  }
  const beforeReviews = Number(previous.reviewCount || 0);
  const afterReviews = Number(current.reviewCount || 0);
  if (afterReviews > beforeReviews && afterReviews - beforeReviews >= 5) {
    add('review_volume_increased', beforeReviews, afterReviews, 0.8, [`Review count increased by ${afterReviews - beforeReviews} since the previous snapshot`]);
  }
  if (previous.hiringSignal === false && current.hiringSignal === true) {
    add('new_hiring_signal', false, true, 0.82, ['Hiring or careers language is newly detected on the website']);
  }
  return triggers;
}

export async function runTemporalMonitoring(limit = 25): Promise<TemporalMonitoringResult> {
  const leads = await db.listLeadsDueForTemporalMonitoring(limit);
  const result: TemporalMonitoringResult = {
    checked: 0,
    skipped: 0,
    triggers: [],
    errors: [],
    candidates: leads.map((lead) => ({ leadId: lead.id, name: lead.raw.name, status: lead.status, priority: lead.priority || null })),
  };
  for (const lead of leads) {
    try {
      const previous = await db.getLatestTemporalSnapshot(lead.id);
      const inspected = await inspectWebsite(lead.raw.website);
      let monitoredLead = lead.raw;
      const highPriority = lead.priority === 'P1' || (lead.finalScore || 0) >= 80;
      if (highPriority && (lead.raw.socialProfile || lead.raw.socialDiscovery?.instagramHandle)) {
        monitoredLead = await enrichLeadWithApifySocial({ ...lead.raw, prequalificationScore: Math.max(lead.raw.prequalificationScore || 0, lead.finalScore || 0) }, { allowApifyForHighPriority: true });
      }
      const facts = { ...websiteFacts(lead, inspected), socialLastPostDate: monitoredLead.socialProfile?.lastPostDate || null, socialDataSource: monitoredLead.socialProfile?.dataSource || null };
      const snapshot: TemporalSnapshot = { id: `snapshot_${randomUUID()}`, leadId: lead.id, capturedAt: new Date().toISOString(), source: 'combined_monitor', facts };
      await db.saveTemporalSnapshot(snapshot);
      const triggers = detectTriggers(lead.id, (previous?.facts as Record<string, unknown>) || null, facts, snapshot.capturedAt);
      for (const trigger of triggers) {
        await db.createTemporalTrigger(trigger);
        result.triggers.push(trigger);
      }
      result.checked++;
    } catch (error: any) {
      result.errors.push(`${lead.id}: ${error.message || String(error)}`);
      logger.warn({ leadId: lead.id, err: error.message }, '[TemporalMonitoring] Lead check failed; continuing');
    }
  }
  result.skipped = Math.max(0, leads.length - result.checked);
  return result;
}
