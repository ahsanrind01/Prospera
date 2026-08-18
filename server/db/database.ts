import { drizzle } from 'drizzle-orm/node-postgres';
import { eq, desc } from 'drizzle-orm';
import pg from 'pg';
import dotenv from 'dotenv';
import { runs, leads, traceEvents, leadIdentities } from './schema';
import { LeadRecord, RunRecord, TraceEvent, LeadStatus, LeadIdentity } from '../../src/types';
import { normalizeName, calculateHaversineDistance, isSyntheticPlaceId } from '../../lib/dedupe';
import { logger } from '../../lib/logger';

dotenv.config();

const connectionString =
  process.env.DATABASE_URL || 'postgresql://postgres:postgres@localhost:5432/prospera';

class DatabaseService {
  private pool: pg.Pool | null = null;
  private db: ReturnType<typeof drizzle> | null = null;
  private isInitialized = false;

  // In-memory fallback if Postgres is temporarily unreachable during local dev testing
  private memoryFallback = {
    runs: {} as Record<string, RunRecord>,
    leads: {} as Record<string, LeadRecord>,
    events: [] as TraceEvent[],
    identities: {} as Record<string, LeadIdentity>,
  };
  private useMemoryFallback = false;

  constructor() {
    this.init();
  }

  private async init() {
    if (this.isInitialized) return;

    try {
      this.pool = new pg.Pool({
        connectionString,
        connectionTimeoutMillis: 3000,
      });

      this.db = drizzle(this.pool);

      // Verify connection & ensure tables exist automatically
      const client = await this.pool.connect();
      try {
        await client.query(`
          CREATE TABLE IF NOT EXISTS runs (
            id TEXT PRIMARY KEY,
            category TEXT NOT NULL,
            city TEXT NOT NULL,
            "limit" INTEGER NOT NULL DEFAULT 4,
            status TEXT NOT NULL DEFAULT 'running',
            total_leads_found INTEGER NOT NULL DEFAULT 0,
            leads_processed INTEGER NOT NULL DEFAULT 0,
            disagreements_count INTEGER NOT NULL DEFAULT 0,
            is_demo_mode BOOLEAN NOT NULL DEFAULT FALSE,
            started_at TEXT NOT NULL,
            completed_at TEXT,
            error TEXT
          );

          CREATE TABLE IF NOT EXISTS leads (
            id TEXT PRIMARY KEY,
            run_id TEXT NOT NULL,
            place_id TEXT,
            status TEXT NOT NULL DEFAULT 'found',
            raw JSONB NOT NULL,
            is_synthetic BOOLEAN NOT NULL DEFAULT FALSE,
            possible_duplicate_unresolved BOOLEAN NOT NULL DEFAULT FALSE,
            enrichment JSONB,
            buyer_intelligence JSONB,
            scoring JSONB,
            arbiter JSONB,
            final_score INTEGER,
            tier TEXT,
            draft JSONB,
            approved_at TEXT,
            sent_at TEXT,
            rejected_at TEXT,
            error_message TEXT,
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL
          );

          CREATE TABLE IF NOT EXISTS lead_identities (
            id TEXT PRIMARY KEY,
            normalized_name TEXT NOT NULL,
            city TEXT NOT NULL,
            lat TEXT,
            lon TEXT,
            category TEXT,
            first_seen_place_id TEXT NOT NULL,
            all_known_place_ids JSONB NOT NULL,
            possible_duplicate_unresolved BOOLEAN NOT NULL DEFAULT FALSE,
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL
          );

          CREATE TABLE IF NOT EXISTS trace_events (
            id TEXT PRIMARY KEY,
            run_id TEXT NOT NULL,
            lead_id TEXT,
            lead_name TEXT,
            agent TEXT NOT NULL,
            status TEXT NOT NULL,
            message TEXT NOT NULL,
            data JSONB,
            timestamp TEXT NOT NULL
          );

          ALTER TABLE leads ADD COLUMN IF NOT EXISTS place_id TEXT;
          ALTER TABLE leads ADD COLUMN IF NOT EXISTS tier TEXT;
          ALTER TABLE leads ADD COLUMN IF NOT EXISTS priority TEXT;
          ALTER TABLE leads ADD COLUMN IF NOT EXISTS buyer_intelligence JSONB;
          ALTER TABLE leads ADD COLUMN IF NOT EXISTS sales_outcome JSONB;
          ALTER TABLE leads ADD COLUMN IF NOT EXISTS possible_duplicate_unresolved BOOLEAN DEFAULT FALSE NOT NULL;
          CREATE INDEX IF NOT EXISTS leads_place_id_idx ON leads (place_id);
          CREATE INDEX IF NOT EXISTS leads_run_id_idx ON leads (run_id);
          CREATE INDEX IF NOT EXISTS lead_identities_norm_name_city_idx ON lead_identities (normalized_name, city);
        `);
        logger.info('PostgreSQL connected and schema verified via Drizzle');
        this.useMemoryFallback = false;
      } finally {
        client.release();
      }
      this.isInitialized = true;
    } catch (err: any) {
      if (process.env.NODE_ENV === 'production') {
        logger.fatal(
          { err: err.message },
          'CRITICAL: PostgreSQL connection failed in PRODUCTION mode. In-memory fallback is prohibited in production.'
        );
        throw new Error(`Database connection failed in production: ${err.message}`);
      }
      logger.warn(
        { err: err.message },
        'PostgreSQL connection not ready, using memory fallback (development mode only)'
      );
      this.useMemoryFallback = true;
      this.isInitialized = true;
    }
  }

  private async getDrizzle() {
    if (!this.isInitialized) {
      await this.init();
    }
    return this.db;
  }

  // --- Runs ---
  async createRun(run: RunRecord): Promise<RunRecord> {
    await this.init();
    if (this.useMemoryFallback || !this.db) {
      this.memoryFallback.runs[run.id] = { ...run };
      return run;
    }

    try {
      await this.db.insert(runs).values({
        id: run.id,
        category: run.category,
        city: run.city,
        limit: run.limit,
        status: run.status,
        totalLeadsFound: run.totalLeadsFound,
        leadsProcessed: run.leadsProcessed,
        disagreementsCount: run.disagreementsCount,
        isDemoMode: Boolean(run.isDemoMode),
        startedAt: run.startedAt,
        completedAt: run.completedAt || null,
        error: run.error || null,
      });
      return run;
    } catch (err: any) {
      logger.error({ err: err.message, runId: run.id }, 'Error creating run in PostgreSQL');
      this.memoryFallback.runs[run.id] = { ...run };
      return run;
    }
  }

  async getRun(runId: string): Promise<RunRecord | null> {
    await this.init();
    if (this.useMemoryFallback || !this.db) {
      return this.memoryFallback.runs[runId] || null;
    }

    try {
      const results = await this.db.select().from(runs).where(eq(runs.id, runId)).limit(1);
      if (results.length === 0) return null;
      const r = results[0];
      return {
        id: r.id,
        category: r.category,
        city: r.city,
        limit: r.limit,
        status: r.status as any,
        totalLeadsFound: r.totalLeadsFound,
        leadsProcessed: r.leadsProcessed,
        disagreementsCount: r.disagreementsCount,
        isDemoMode: r.isDemoMode,
        startedAt: r.startedAt,
        completedAt: r.completedAt,
        error: r.error,
      };
    } catch (err: any) {
      logger.error({ err: err.message, runId }, 'Error getting run from PostgreSQL');
      return this.memoryFallback.runs[runId] || null;
    }
  }

  async updateRun(runId: string, updates: Partial<RunRecord>): Promise<RunRecord | null> {
    await this.init();
    if (this.useMemoryFallback || !this.db) {
      const existing = this.memoryFallback.runs[runId];
      if (!existing) return null;
      const updated = { ...existing, ...updates };
      this.memoryFallback.runs[runId] = updated;
      return updated;
    }

    try {
      const updateData: Record<string, any> = {};
      if (updates.category !== undefined) updateData.category = updates.category;
      if (updates.city !== undefined) updateData.city = updates.city;
      if (updates.limit !== undefined) updateData.limit = updates.limit;
      if (updates.status !== undefined) updateData.status = updates.status;
      if (updates.totalLeadsFound !== undefined) updateData.totalLeadsFound = updates.totalLeadsFound;
      if (updates.leadsProcessed !== undefined) updateData.leadsProcessed = updates.leadsProcessed;
      if (updates.disagreementsCount !== undefined) updateData.disagreementsCount = updates.disagreementsCount;
      if (updates.isDemoMode !== undefined) updateData.isDemoMode = updates.isDemoMode;
      if (updates.completedAt !== undefined) updateData.completedAt = updates.completedAt;
      if (updates.error !== undefined) updateData.error = updates.error;

      await this.db.update(runs).set(updateData).where(eq(runs.id, runId));
      return await this.getRun(runId);
    } catch (err: any) {
      logger.error({ err: err.message, runId }, 'Error updating run in PostgreSQL');
      const existing = this.memoryFallback.runs[runId];
      if (!existing) return null;
      const updated = { ...existing, ...updates };
      this.memoryFallback.runs[runId] = updated;
      return updated;
    }
  }

  async listRuns(): Promise<RunRecord[]> {
    await this.init();
    if (this.useMemoryFallback || !this.db) {
      return Object.values(this.memoryFallback.runs).sort(
        (a, b) => new Date(b.startedAt).getTime() - new Date(a.startedAt).getTime()
      );
    }

    try {
      const results = await this.db.select().from(runs).orderBy(desc(runs.startedAt));
      return results.map((r) => ({
        id: r.id,
        category: r.category,
        city: r.city,
        limit: r.limit,
        status: r.status as any,
        totalLeadsFound: r.totalLeadsFound,
        leadsProcessed: r.leadsProcessed,
        disagreementsCount: r.disagreementsCount,
        isDemoMode: r.isDemoMode,
        startedAt: r.startedAt,
        completedAt: r.completedAt,
        error: r.error,
      }));
    } catch (err: any) {
      logger.error({ err: err.message }, 'Error listing runs from PostgreSQL');
      return Object.values(this.memoryFallback.runs).sort(
        (a, b) => new Date(b.startedAt).getTime() - new Date(a.startedAt).getTime()
      );
    }
  }

  // --- Leads ---
  async getSeenPlaceIds(): Promise<Set<string>> {
    await this.init();
    if (this.useMemoryFallback || !this.db) {
      const ids = Object.values(this.memoryFallback.leads)
        .map((l) => l.placeId || l.raw?.placeId)
        .filter(Boolean) as string[];
      return new Set(ids);
    }

    try {
      const rows = await this.db.select({ placeId: leads.placeId }).from(leads);
      return new Set(rows.map((r) => r.placeId).filter(Boolean) as string[]);
    } catch (err: any) {
      logger.error({ err: err.message }, 'Error fetching seen place IDs from PostgreSQL');
      const ids = Object.values(this.memoryFallback.leads)
        .map((l) => l.placeId || l.raw?.placeId)
        .filter(Boolean) as string[];
      return new Set(ids);
    }
  }

  async createLead(lead: LeadRecord): Promise<LeadRecord> {
    await this.init();
    const placeId = lead.placeId || lead.raw?.placeId || null;
    const tier = lead.tier || null;

    const possibleDuplicateUnresolved = Boolean(
      lead.possibleDuplicateUnresolved ?? lead.raw?.possibleDuplicateUnresolved
    );

    if (this.useMemoryFallback || !this.db) {
      this.memoryFallback.leads[lead.id] = { ...lead, placeId, tier, possibleDuplicateUnresolved };
      return { ...lead, placeId, tier, possibleDuplicateUnresolved };
    }

    try {
      await this.db.insert(leads).values({
        id: lead.id,
        runId: lead.runId,
        placeId,
        status: lead.status,
        raw: lead.raw,
        isSynthetic: Boolean(lead.isSynthetic ?? lead.raw?.isSynthetic),
        possibleDuplicateUnresolved,
        enrichment: lead.enrichment,
        buyerIntelligence: lead.buyerIntelligence,
        scoring: lead.scoring,
        arbiter: lead.arbiter,
        finalScore: lead.finalScore,
        tier,
        priority: lead.priority || lead.scoring?.priority || null,
        draft: lead.draft,
        salesOutcome: lead.salesOutcome || null,
        approvedAt: lead.approvedAt || null,
        sentAt: lead.sentAt || null,
        rejectedAt: lead.rejectedAt || null,
        errorMessage: lead.errorMessage || null,
        createdAt: lead.createdAt,
        updatedAt: lead.updatedAt,
      });
      return { ...lead, placeId, tier, possibleDuplicateUnresolved, priority: lead.priority || lead.scoring?.priority };
    } catch (err: any) {
      logger.error({ err: err.message, leadId: lead.id }, 'Error creating lead in PostgreSQL');
      throw new Error(`Lead persistence failed: ${err.message}`);
    }
  }

  // --- Lead Identity Resolution ---
  async findExistingLeadIdentity(
    name: string,
    city: string,
    lat?: number | null,
    lon?: number | null,
    placeId?: string | null
  ): Promise<{ identity: LeadIdentity; matchType: 'confident_place_id' | 'confident_geo' | 'uncertain_name_city' } | null> {
    await this.init();
    const normName = normalizeName(name);
    const normCity = (city || '').trim().toLowerCase();

    const checkMatch = (
      ident: LeadIdentity
    ): { identity: LeadIdentity; matchType: 'confident_place_id' | 'confident_geo' | 'uncertain_name_city' } | null => {
      // 1. Stable, non-synthetic placeId match
      if (placeId && !isSyntheticPlaceId(placeId)) {
        if (ident.firstSeenPlaceId === placeId || (Array.isArray(ident.allKnownPlaceIds) && ident.allKnownPlaceIds.includes(placeId))) {
          return { identity: ident, matchType: 'confident_place_id' };
        }
      }

      // Check name match
      if (ident.normalizedName !== normName) {
        return null;
      }

      // 2. Lat/Lon proximity within 150 meters
      const identLat = typeof ident.lat === 'number' ? ident.lat : ident.lat ? parseFloat(ident.lat as any) : null;
      const identLon = typeof ident.lon === 'number' ? ident.lon : ident.lon ? parseFloat(ident.lon as any) : null;

      if (typeof lat === 'number' && typeof lon === 'number' && typeof identLat === 'number' && typeof identLon === 'number') {
        const distance = calculateHaversineDistance(lat, lon, identLat, identLon);
        if (distance < 150) {
          return { identity: ident, matchType: 'confident_geo' };
        }
        return null; // Different GPS locations with same name -> separate physical branches
      }

      // 3. City fallback (when GPS missing for either or both)
      if (normCity && ident.city.trim().toLowerCase() === normCity) {
        return { identity: ident, matchType: 'uncertain_name_city' };
      }

      return null;
    };

    if (this.useMemoryFallback || !this.db) {
      for (const ident of Object.values(this.memoryFallback.identities)) {
        const match = checkMatch(ident);
        if (match) return match;
      }
      return null;
    }

    try {
      const rows = await this.db.select().from(leadIdentities).where(eq(leadIdentities.normalizedName, normName));
      for (const r of rows) {
        const ident: LeadIdentity = {
          id: r.id,
          normalizedName: r.normalizedName,
          city: r.city,
          lat: r.lat ? parseFloat(r.lat) : null,
          lon: r.lon ? parseFloat(r.lon) : null,
          category: r.category,
          firstSeenPlaceId: r.firstSeenPlaceId,
          allKnownPlaceIds: (r.allKnownPlaceIds as string[]) || [r.firstSeenPlaceId],
          possibleDuplicateUnresolved: r.possibleDuplicateUnresolved,
          createdAt: r.createdAt,
          updatedAt: r.updatedAt,
        };
        const match = checkMatch(ident);
        if (match) return match;
      }
      return null;
    } catch (err: any) {
      logger.error({ err: err.message, name, city }, 'Error finding lead identity in PostgreSQL');
      for (const ident of Object.values(this.memoryFallback.identities)) {
        const match = checkMatch(ident);
        if (match) return match;
      }
      return null;
    }
  }

  async upsertLeadIdentity(
    name: string,
    city: string,
    placeId: string,
    category?: string | null,
    lat?: number | null,
    lon?: number | null,
    isUncertainDuplicate: boolean = false
  ): Promise<LeadIdentity> {
    await this.init();
    const existing = await this.findExistingLeadIdentity(name, city, lat, lon, placeId);
    const now = new Date().toISOString();
    const normName = normalizeName(name);

    if (existing) {
      const ident = existing.identity;
      const allKnown = Array.from(new Set([...(ident.allKnownPlaceIds || []), placeId]));
      const updatedLat = ident.lat ?? lat ?? null;
      const updatedLon = ident.lon ?? lon ?? null;
      const updatedUncertain = isUncertainDuplicate ? true : ident.possibleDuplicateUnresolved;

      const updated: LeadIdentity = {
        ...ident,
        allKnownPlaceIds: allKnown,
        lat: updatedLat,
        lon: updatedLon,
        possibleDuplicateUnresolved: updatedUncertain,
        updatedAt: now,
      };

      if (this.useMemoryFallback || !this.db) {
        this.memoryFallback.identities[ident.id] = updated;
        return updated;
      }

      try {
        await this.db
          .update(leadIdentities)
          .set({
            allKnownPlaceIds: allKnown,
            lat: updatedLat != null ? String(updatedLat) : null,
            lon: updatedLon != null ? String(updatedLon) : null,
            possibleDuplicateUnresolved: updatedUncertain,
            updatedAt: now,
          })
          .where(eq(leadIdentities.id, ident.id));
        return updated;
      } catch (err: any) {
        logger.error({ err: err.message, id: ident.id }, 'Error updating lead identity in PostgreSQL');
        this.memoryFallback.identities[ident.id] = updated;
        return updated;
      }
    }

    const newId = `ident_${Math.random().toString(36).substring(2, 9)}_${Date.now()}`;
    const newIdentity: LeadIdentity = {
      id: newId,
      normalizedName: normName,
      city,
      lat: lat ?? null,
      lon: lon ?? null,
      category: category ?? null,
      firstSeenPlaceId: placeId,
      allKnownPlaceIds: [placeId],
      possibleDuplicateUnresolved: isUncertainDuplicate,
      createdAt: now,
      updatedAt: now,
    };

    if (this.useMemoryFallback || !this.db) {
      this.memoryFallback.identities[newId] = newIdentity;
      return newIdentity;
    }

    try {
      await this.db.insert(leadIdentities).values({
        id: newId,
        normalizedName: normName,
        city,
        lat: lat != null ? String(lat) : null,
        lon: lon != null ? String(lon) : null,
        category: category ?? null,
        firstSeenPlaceId: placeId,
        allKnownPlaceIds: [placeId],
        possibleDuplicateUnresolved: isUncertainDuplicate,
        createdAt: now,
        updatedAt: now,
      });
      return newIdentity;
    } catch (err: any) {
      logger.error({ err: err.message, name, city }, 'Error creating lead identity in PostgreSQL');
      this.memoryFallback.identities[newId] = newIdentity;
      return newIdentity;
    }
  }

  async getLead(leadId: string): Promise<LeadRecord | null> {
    await this.init();
    if (this.useMemoryFallback || !this.db) {
      return this.memoryFallback.leads[leadId] || null;
    }

    try {
      const results = await this.db.select().from(leads).where(eq(leads.id, leadId)).limit(1);
      if (results.length === 0) return null;
      const l = results[0];
      return {
        id: l.id,
        runId: l.runId,
        placeId: l.placeId || l.raw?.placeId || undefined,
        status: l.status as LeadStatus,
        raw: l.raw,
        isSynthetic: l.isSynthetic,
        categoryUnverified: Boolean(l.raw?.categoryUnverified),
        verificationStatus: l.raw?.verificationStatus,
        verificationReasons: l.raw?.verificationReasons,
        entityType: l.raw?.entityType,
        commercialEligibility: l.raw?.commercialEligibility,
        eligibilityConfidence: l.raw?.eligibilityConfidence,
        eligibilityReasons: l.raw?.eligibilityReasons,
        eligibilityEvidence: l.raw?.eligibilityEvidence,
        enrichment: l.enrichment || undefined,
        buyerIntelligence: l.buyerIntelligence || undefined,
        scoring: l.scoring || undefined,
        arbiter: l.arbiter || undefined,
        finalScore: l.finalScore !== null ? l.finalScore : undefined,
        tier: (l.tier as any) || undefined,
        priority: (l.priority as any) || l.scoring?.priority || undefined,
        draft: l.draft || undefined,
        salesOutcome: l.salesOutcome || undefined,
        approvedAt: l.approvedAt,
        sentAt: l.sentAt,
        rejectedAt: l.rejectedAt,
        errorMessage: l.errorMessage,
        createdAt: l.createdAt,
        updatedAt: l.updatedAt,
      };
    } catch (err: any) {
      logger.error({ err: err.message, leadId }, 'Error getting lead from PostgreSQL');
      return this.memoryFallback.leads[leadId] || null;
    }
  }

  async updateLead(leadId: string, updates: Partial<LeadRecord>): Promise<LeadRecord | null> {
    await this.init();
    if (this.useMemoryFallback || !this.db) {
      const existing = this.memoryFallback.leads[leadId];
      if (!existing) return null;
      const updated = { ...existing, ...updates, updatedAt: new Date().toISOString() };
      this.memoryFallback.leads[leadId] = updated;
      return updated;
    }

    try {
      const updateData: Record<string, any> = {
        updatedAt: new Date().toISOString(),
      };
      if (updates.status !== undefined) updateData.status = updates.status;
      if (updates.placeId !== undefined) updateData.placeId = updates.placeId;
      if (updates.raw !== undefined) {
        updateData.raw = updates.raw;
        if (!updates.placeId && updates.raw.placeId) {
          updateData.placeId = updates.raw.placeId;
        }
      }
      if (updates.isSynthetic !== undefined) updateData.isSynthetic = updates.isSynthetic;
      if (updates.enrichment !== undefined) updateData.enrichment = updates.enrichment;
      if (updates.buyerIntelligence !== undefined) updateData.buyerIntelligence = updates.buyerIntelligence;
      if (updates.scoring !== undefined) updateData.scoring = updates.scoring;
      if (updates.arbiter !== undefined) updateData.arbiter = updates.arbiter;
      if (updates.finalScore !== undefined) updateData.finalScore = updates.finalScore;
      if (updates.tier !== undefined) updateData.tier = updates.tier;
      if (updates.priority !== undefined) updateData.priority = updates.priority;
      if (updates.draft !== undefined) updateData.draft = updates.draft;
      if (updates.salesOutcome !== undefined) updateData.salesOutcome = updates.salesOutcome;
      if (updates.approvedAt !== undefined) updateData.approvedAt = updates.approvedAt;
      if (updates.sentAt !== undefined) updateData.sentAt = updates.sentAt;
      if (updates.rejectedAt !== undefined) updateData.rejectedAt = updates.rejectedAt;
      if (updates.errorMessage !== undefined) updateData.errorMessage = updates.errorMessage;

      await this.db.update(leads).set(updateData).where(eq(leads.id, leadId));
      return await this.getLead(leadId);
    } catch (err: any) {
      logger.error({ err: err.message, leadId }, 'Error updating lead in PostgreSQL');
      throw new Error(`Lead update failed: ${err.message}`);
    }
  }

  async updateLeadStatus(
    leadId: string,
    status: LeadStatus,
    extra?: Partial<LeadRecord>
  ): Promise<LeadRecord | null> {
    return this.updateLead(leadId, { status, ...extra });
  }

  async listLeads(runId?: string): Promise<LeadRecord[]> {
    await this.init();
    if (this.useMemoryFallback || !this.db) {
      const all = Object.values(this.memoryFallback.leads);
      const filtered = runId ? all.filter((l) => l.runId === runId) : all;
      return filtered.sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
    }

    try {
      const query = runId
        ? this.db.select().from(leads).where(eq(leads.runId, runId)).orderBy(desc(leads.createdAt))
        : this.db.select().from(leads).orderBy(desc(leads.createdAt));

      const results = await query;
      return results.map((l) => ({
        id: l.id,
        runId: l.runId,
        placeId: l.placeId || l.raw?.placeId || undefined,
        status: l.status as LeadStatus,
        raw: l.raw,
        isSynthetic: l.isSynthetic,
        categoryUnverified: Boolean(l.raw?.categoryUnverified),
        verificationStatus: l.raw?.verificationStatus,
        verificationReasons: l.raw?.verificationReasons,
        entityType: l.raw?.entityType,
        commercialEligibility: l.raw?.commercialEligibility,
        eligibilityConfidence: l.raw?.eligibilityConfidence,
        eligibilityReasons: l.raw?.eligibilityReasons,
        eligibilityEvidence: l.raw?.eligibilityEvidence,
        enrichment: l.enrichment || undefined,
        buyerIntelligence: l.buyerIntelligence || undefined,
        scoring: l.scoring || undefined,
        arbiter: l.arbiter || undefined,
        finalScore: l.finalScore !== null ? l.finalScore : undefined,
        tier: (l.tier as any) || undefined,
        priority: (l.priority as any) || l.scoring?.priority || undefined,
        draft: l.draft || undefined,
        salesOutcome: l.salesOutcome || undefined,
        approvedAt: l.approvedAt,
        sentAt: l.sentAt,
        rejectedAt: l.rejectedAt,
        errorMessage: l.errorMessage,
        createdAt: l.createdAt,
        updatedAt: l.updatedAt,
      }));
    } catch (err: any) {
      logger.error({ err: err.message }, 'Error listing leads from PostgreSQL');
      throw new Error(`Lead listing failed: ${err.message}`);
    }
  }

  // --- Trace Events ---
  async addTraceEvent(event: TraceEvent): Promise<TraceEvent> {
    await this.init();
    if (this.useMemoryFallback || !this.db) {
      this.memoryFallback.events.push(event);
      if (this.memoryFallback.events.length > 3000) {
        this.memoryFallback.events = this.memoryFallback.events.slice(-3000);
      }
      return event;
    }

    try {
      await this.db.insert(traceEvents).values({
        id: event.id,
        runId: event.runId,
        leadId: event.leadId || null,
        leadName: event.leadName || null,
        agent: event.agent,
        status: event.status,
        message: event.message,
        data: event.data || null,
        timestamp: event.timestamp,
      });
      return event;
    } catch (err: any) {
      logger.error({ err: err.message, eventId: event.id }, 'Error adding trace event to PostgreSQL');
      this.memoryFallback.events.push(event);
      return event;
    }
  }

  async listEvents(runId?: string, limit = 200): Promise<TraceEvent[]> {
    await this.init();
    if (this.useMemoryFallback || !this.db) {
      if (runId) {
        return this.memoryFallback.events.filter((e) => e.runId === runId).slice(-limit);
      }
      return this.memoryFallback.events.slice(-limit);
    }

    try {
      const query = runId
        ? this.db
            .select()
            .from(traceEvents)
            .where(eq(traceEvents.runId, runId))
            .orderBy(desc(traceEvents.timestamp))
            .limit(limit)
        : this.db
            .select()
            .from(traceEvents)
            .orderBy(desc(traceEvents.timestamp))
            .limit(limit);

      const results = await query;
      return results
        .map((e) => ({
          id: e.id,
          runId: e.runId,
          leadId: e.leadId || undefined,
          leadName: e.leadName || undefined,
          agent: e.agent as any,
          status: e.status as any,
          message: e.message,
          data: e.data || undefined,
          timestamp: e.timestamp,
        }))
        .reverse();
    } catch (err: any) {
      logger.error({ err: err.message, runId }, 'Error listing events from PostgreSQL');
      if (runId) {
        return this.memoryFallback.events.filter((e) => e.runId === runId).slice(-limit);
      }
      return this.memoryFallback.events.slice(-limit);
    }
  }

  async clearAllData(): Promise<void> {
    await this.init();
    this.memoryFallback = { runs: {}, leads: {}, events: [], identities: {} };
    if (this.db) {
      try {
        await this.db.delete(traceEvents);
        await this.db.delete(leads);
        await this.db.delete(leadIdentities);
        await this.db.delete(runs);
      } catch (err: any) {
        logger.error({ err: err.message }, 'Error clearing data in PostgreSQL');
      }
    }
  }
}

export { DatabaseService };
export const db = new DatabaseService();
