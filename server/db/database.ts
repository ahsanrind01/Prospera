import { drizzle } from 'drizzle-orm/node-postgres';
import { eq, desc, and, sql } from 'drizzle-orm';
import pg from 'pg';
import dotenv from 'dotenv';
import { runs, leads, traceEvents, leadIdentities, leadStatusTransitions, leadTruthClaims, outreachAttempts } from './schema';
import { AgentTelemetryRecord, CostLedgerEntry, HumanReviewRecord, LeadRecord, RunRecord, TraceEvent, LeadStatus, LeadIdentity, LeadTruthClaim, TemporalSnapshot, TemporalTrigger } from '../../src/types';
import { normalizeName, calculateHaversineDistance, isSyntheticPlaceId, normalizePhone, normalizeWebsiteHost, normalizeAddress } from '../../lib/dedupe';
import { logger } from '../../lib/logger';
import { assertLeadTransition } from '../../lib/leadStateMachine';
import { z } from 'zod';

dotenv.config();

const persistedLeadEnvelope = z.object({
  id: z.string(),
  runId: z.string(),
  status: z.string(),
  raw: z.record(z.string(), z.any()),
}).passthrough();

function validatePersistedLead(row: any): any {
  const result = persistedLeadEnvelope.safeParse({ id: row.id, runId: row.runId, status: row.status, raw: row.raw });
  if (result.success) return row;
  logger.warn({ leadId: row.id, issues: result.error.issues.slice(0, 5) }, '[Database] Legacy or malformed lead envelope detected; applying safe defaults');
  return { ...row, raw: row.raw && typeof row.raw === 'object' ? row.raw : { placeId: row.placeId || '', name: 'Unknown business', address: '', phone: '', website: null } };
}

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
    outreachControls: {} as Record<string, {
      contactKey: string;
      channel: string;
      consentStatus: 'unknown' | 'opted_in' | 'opted_out';
      consentSource?: string | null;
      consentCapturedAt?: string | null;
      suppressed: boolean;
      suppressionReason?: string | null;
      updatedAt: string;
    }>,
    outreachAttempts: [] as Array<{
      idempotencyKey: string;
      contactKey: string;
      leadId: string;
      channel: string;
      status: string;
      createdAt: string;
    }>,
    agentTelemetry: [] as AgentTelemetryRecord[],
    costLedger: [] as CostLedgerEntry[],
    statusTransitions: [] as Array<{
      id: string;
      leadId: string;
      fromStatus: LeadStatus;
      toStatus: LeadStatus;
      source: string;
      metadata?: Record<string, unknown>;
      changedAt: string;
    }>,
    runRequests: {} as Record<string, string>,
    runLeases: {} as Record<string, { owner: string; expiresAt: number }>,
    leadStageClaims: {} as Record<string, { owner: string; expiresAt: number }>,
    humanReviews: [] as HumanReviewRecord[],
    truthClaims: {} as Record<string, LeadTruthClaim>,
    temporalSnapshots: [] as TemporalSnapshot[],
    temporalTriggers: [] as TemporalTrigger[],
  };
  private useMemoryFallback = false;

  /** Exposes persistence health to the operator UI without exposing the pool. */
  getPersistenceMode(): 'postgresql' | 'memory_fallback' {
    return this.useMemoryFallback || !this.db ? 'memory_fallback' : 'postgresql';
  }

  private throwOnProductionPersistenceFailure(operation: string, err: any): never {
    const message = err?.message || String(err);
    logger.error({ operation, err: message }, 'Durable database write failed');
    throw new Error(`${operation} failed because durable PostgreSQL persistence is unavailable: ${message}`);
  }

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
            country TEXT NOT NULL DEFAULT '',
            "limit" INTEGER NOT NULL DEFAULT 4,
            status TEXT NOT NULL DEFAULT 'running',
            total_leads_found INTEGER NOT NULL DEFAULT 0,
            leads_processed INTEGER NOT NULL DEFAULT 0,
            disagreements_count INTEGER NOT NULL DEFAULT 0,
            raw_candidates_discovered INTEGER NOT NULL DEFAULT 0,
            duplicates_skipped INTEGER NOT NULL DEFAULT 0,
            uncertain_duplicates INTEGER NOT NULL DEFAULT 0,
            contact_ready_count INTEGER NOT NULL DEFAULT 0,
            manual_ready_count INTEGER NOT NULL DEFAULT 0,
            research_only_count INTEGER NOT NULL DEFAULT 0,
            held_count INTEGER NOT NULL DEFAULT 0,
            avoided_count INTEGER NOT NULL DEFAULT 0,
            failed_count INTEGER NOT NULL DEFAULT 0,
            provider_failure_count INTEGER NOT NULL DEFAULT 0,
            is_demo_mode BOOLEAN NOT NULL DEFAULT FALSE,
            started_at TEXT NOT NULL,
            completed_at TEXT,
            error TEXT
          );
          ALTER TABLE runs ADD COLUMN IF NOT EXISTS country TEXT NOT NULL DEFAULT '';
          ALTER TABLE runs ADD COLUMN IF NOT EXISTS contact_ready_count INTEGER NOT NULL DEFAULT 0;
          ALTER TABLE runs ADD COLUMN IF NOT EXISTS manual_ready_count INTEGER NOT NULL DEFAULT 0;
          ALTER TABLE runs ADD COLUMN IF NOT EXISTS research_only_count INTEGER NOT NULL DEFAULT 0;
          ALTER TABLE runs ADD COLUMN IF NOT EXISTS held_count INTEGER NOT NULL DEFAULT 0;
          ALTER TABLE runs ADD COLUMN IF NOT EXISTS avoided_count INTEGER NOT NULL DEFAULT 0;
          ALTER TABLE runs ADD COLUMN IF NOT EXISTS failed_count INTEGER NOT NULL DEFAULT 0;
          ALTER TABLE runs ADD COLUMN IF NOT EXISTS provider_failure_count INTEGER NOT NULL DEFAULT 0;

          CREATE TABLE IF NOT EXISTS run_requests (
            idempotency_key TEXT PRIMARY KEY,
            run_id TEXT NOT NULL REFERENCES runs(id),
            created_at TEXT NOT NULL
          );
          CREATE TABLE IF NOT EXISTS run_leases (
            run_id TEXT PRIMARY KEY REFERENCES runs(id),
            owner TEXT NOT NULL,
            expires_at TEXT NOT NULL
          );
          CREATE TABLE IF NOT EXISTS leads (
            id TEXT PRIMARY KEY,
            run_id TEXT NOT NULL REFERENCES runs(id),
            place_id TEXT,
            status TEXT NOT NULL DEFAULT 'found' CHECK (status IN ('found','enriching','enriched','intelligence_gathered','scoring','scored','arbitrating','arbitrated','drafting','drafted','awaiting_approval','qualified_no_contact','verification_required','approved','sent','contacted','replied','interested','not_interested','meeting_booked','proposal_sent','won','lost','nurture','rejected','failed')),
            raw JSONB NOT NULL,
            is_synthetic BOOLEAN NOT NULL DEFAULT FALSE,
            possible_duplicate_unresolved BOOLEAN NOT NULL DEFAULT FALSE,
            enrichment JSONB,
            visual_audit JSONB,
            buyer_intelligence JSONB,
            scoring JSONB,
            arbiter JSONB,
            final_score INTEGER,
            tier TEXT,
            draft JSONB,
            manual_outreach_asset JSONB,
            outreach_bundle JSONB,
            approved_at TEXT,
            sent_at TEXT,
            delivery_status TEXT DEFAULT 'not_sent',
            delivery_attempt_key TEXT,
            rejected_at TEXT,
            error_message TEXT,
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL
          );
          ALTER TABLE leads ADD COLUMN IF NOT EXISTS manual_outreach_asset JSONB;
          ALTER TABLE leads ADD COLUMN IF NOT EXISTS outreach_bundle JSONB;
          ALTER TABLE leads ADD COLUMN IF NOT EXISTS visual_audit JSONB;
          ALTER TABLE leads ADD COLUMN IF NOT EXISTS yield_score INTEGER;
          ALTER TABLE leads ADD COLUMN IF NOT EXISTS yield_band TEXT;

          CREATE TABLE IF NOT EXISTS lead_stage_claims (
            -- Candidate key is used here because a claim is acquired before
            -- the canonical LeadRecord exists during discovery processing.
            lead_id TEXT NOT NULL,
            stage TEXT NOT NULL,
            owner TEXT NOT NULL,
            expires_at TEXT NOT NULL,
            PRIMARY KEY (lead_id, stage)
          );
          CREATE INDEX IF NOT EXISTS lead_stage_claims_expiry_idx ON lead_stage_claims (expires_at);

          CREATE TABLE IF NOT EXISTS human_reviews (
            id TEXT PRIMARY KEY,
            lead_id TEXT NOT NULL REFERENCES leads(id),
            run_id TEXT NOT NULL REFERENCES runs(id),
            reviewer_id TEXT NOT NULL,
            started_at TEXT NOT NULL,
            completed_at TEXT,
            duration_ms INTEGER,
            action TEXT,
            reason TEXT,
            before_state JSONB,
            after_state JSONB
          );
          CREATE INDEX IF NOT EXISTS human_reviews_lead_time_idx ON human_reviews (lead_id, started_at DESC);

          CREATE TABLE IF NOT EXISTS lead_identities (
            id TEXT PRIMARY KEY,
            normalized_name TEXT NOT NULL,
            city TEXT NOT NULL,
            lat TEXT,
            lon TEXT,
            category TEXT,
            first_seen_place_id TEXT NOT NULL,
            all_known_place_ids JSONB NOT NULL,
            known_websites JSONB NOT NULL DEFAULT '[]'::jsonb,
            known_phones JSONB NOT NULL DEFAULT '[]'::jsonb,
            known_social_handles JSONB NOT NULL DEFAULT '[]'::jsonb,
            known_addresses JSONB NOT NULL DEFAULT '[]'::jsonb,
            possible_duplicate_unresolved BOOLEAN NOT NULL DEFAULT FALSE,
            duplicate_resolution TEXT DEFAULT 'unresolved',
            duplicate_resolution_reason TEXT,
            duplicate_resolved_at TEXT,
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL
          );

          CREATE TABLE IF NOT EXISTS trace_events (
            id TEXT PRIMARY KEY,
            run_id TEXT NOT NULL REFERENCES runs(id),
            lead_id TEXT REFERENCES leads(id),
            lead_name TEXT,
            agent TEXT NOT NULL,
            status TEXT NOT NULL,
            message TEXT NOT NULL,
            data JSONB,
            execution_id TEXT,
            latency_ms INTEGER,
            input_tokens INTEGER,
            output_tokens INTEGER,
            cost_usd DOUBLE PRECISION,
            provider TEXT,
            model TEXT,
            timestamp TEXT NOT NULL
          );

          CREATE TABLE IF NOT EXISTS outreach_contact_controls (
            contact_key TEXT PRIMARY KEY,
            channel TEXT NOT NULL,
            consent_status TEXT NOT NULL DEFAULT 'unknown',
            consent_source TEXT,
            consent_captured_at TEXT,
            suppressed BOOLEAN NOT NULL DEFAULT FALSE,
            suppression_reason TEXT,
            updated_at TEXT NOT NULL
          );

          CREATE TABLE IF NOT EXISTS outreach_attempts (
            idempotency_key TEXT PRIMARY KEY,
            contact_key TEXT NOT NULL,
            lead_id TEXT NOT NULL REFERENCES leads(id),
            channel TEXT NOT NULL,
            status TEXT NOT NULL,
            provider_message_id TEXT,
            created_at TEXT NOT NULL
          );
          CREATE INDEX IF NOT EXISTS outreach_attempts_contact_idx ON outreach_attempts (contact_key, created_at);

          CREATE TABLE IF NOT EXISTS agent_telemetry (
            id TEXT PRIMARY KEY,
            execution_id TEXT NOT NULL,
            agent TEXT NOT NULL,
            run_id TEXT,
            lead_id TEXT,
            attempt INTEGER NOT NULL,
            max_attempts INTEGER NOT NULL,
            outcome TEXT NOT NULL,
            failure_type TEXT,
            duration_ms INTEGER NOT NULL,
            cost_usd DOUBLE PRECISION,
            input_tokens INTEGER,
            output_tokens INTEGER,
            provider TEXT,
            model TEXT,
            started_at TEXT NOT NULL,
            completed_at TEXT NOT NULL,
            error_message TEXT
          );
          CREATE INDEX IF NOT EXISTS agent_telemetry_agent_idx ON agent_telemetry (agent, completed_at);

          CREATE TABLE IF NOT EXISTS cost_ledger (
            id TEXT PRIMARY KEY,
            run_id TEXT REFERENCES runs(id),
            lead_id TEXT REFERENCES leads(id),
            stage TEXT NOT NULL,
            provider TEXT NOT NULL,
            amount_usd DOUBLE PRECISION NOT NULL,
            units DOUBLE PRECISION,
            metadata JSONB,
            created_at TEXT NOT NULL
          );
          CREATE INDEX IF NOT EXISTS cost_ledger_run_idx ON cost_ledger (run_id, created_at);
          CREATE INDEX IF NOT EXISTS cost_ledger_lead_idx ON cost_ledger (lead_id, created_at);

          CREATE TABLE IF NOT EXISTS lead_status_transitions (
            id TEXT PRIMARY KEY,
            lead_id TEXT NOT NULL REFERENCES leads(id),
            from_status TEXT NOT NULL,
            to_status TEXT NOT NULL,
            source TEXT NOT NULL,
            metadata JSONB,
            changed_at TEXT NOT NULL
          );
          CREATE INDEX IF NOT EXISTS lead_status_transitions_lead_time_idx ON lead_status_transitions (lead_id, changed_at DESC);

          CREATE TABLE IF NOT EXISTS lead_truth_claims (
            id TEXT PRIMARY KEY,
            lead_id TEXT NOT NULL REFERENCES leads(id),
            domain TEXT NOT NULL,
            predicate TEXT NOT NULL,
            value JSONB,
            value_type TEXT NOT NULL,
            polarity TEXT NOT NULL,
            source_kind TEXT NOT NULL,
            source_url TEXT,
            locator TEXT,
            observed_at TEXT NOT NULL,
            retrieved_at TEXT NOT NULL,
            observation TEXT NOT NULL,
            confidence_level TEXT NOT NULL,
            confidence_score DOUBLE PRECISION,
            detector TEXT,
            content_trust TEXT NOT NULL,
            expires_at TEXT,
            status TEXT NOT NULL DEFAULT 'active'
          );
          CREATE INDEX IF NOT EXISTS lead_truth_claims_lead_idx ON lead_truth_claims (lead_id, observed_at DESC);
          CREATE INDEX IF NOT EXISTS lead_truth_claims_predicate_idx ON lead_truth_claims (predicate, status);

          CREATE TABLE IF NOT EXISTS temporal_snapshots (
            id TEXT PRIMARY KEY,
            lead_id TEXT NOT NULL REFERENCES leads(id),
            captured_at TEXT NOT NULL,
            source TEXT NOT NULL,
            facts JSONB NOT NULL
          );
          CREATE INDEX IF NOT EXISTS temporal_snapshots_lead_time_idx ON temporal_snapshots (lead_id, captured_at DESC);

          CREATE TABLE IF NOT EXISTS temporal_triggers (
            id TEXT PRIMARY KEY,
            lead_id TEXT NOT NULL REFERENCES leads(id),
            type TEXT NOT NULL,
            previous_value JSONB,
            current_value JSONB,
            confidence DOUBLE PRECISION NOT NULL,
            detected_at TEXT NOT NULL,
            expires_at TEXT NOT NULL,
            evidence JSONB NOT NULL,
            status TEXT NOT NULL DEFAULT 'active'
          );
          CREATE INDEX IF NOT EXISTS temporal_triggers_lead_status_idx ON temporal_triggers (lead_id, status, detected_at DESC);

          ALTER TABLE leads ADD COLUMN IF NOT EXISTS place_id TEXT;
          ALTER TABLE trace_events ADD COLUMN IF NOT EXISTS execution_id TEXT;
          ALTER TABLE trace_events ADD COLUMN IF NOT EXISTS latency_ms INTEGER;
          ALTER TABLE trace_events ADD COLUMN IF NOT EXISTS input_tokens INTEGER;
          ALTER TABLE trace_events ADD COLUMN IF NOT EXISTS output_tokens INTEGER;
          ALTER TABLE trace_events ADD COLUMN IF NOT EXISTS cost_usd DOUBLE PRECISION;
          ALTER TABLE trace_events ADD COLUMN IF NOT EXISTS provider TEXT;
          ALTER TABLE trace_events ADD COLUMN IF NOT EXISTS model TEXT;
          ALTER TABLE leads ADD COLUMN IF NOT EXISTS tier TEXT;
          ALTER TABLE leads ADD COLUMN IF NOT EXISTS priority TEXT;
          ALTER TABLE leads ADD COLUMN IF NOT EXISTS buyer_intelligence JSONB;
          ALTER TABLE leads ADD COLUMN IF NOT EXISTS sales_outcome JSONB;
          ALTER TABLE leads ADD COLUMN IF NOT EXISTS possible_duplicate_unresolved BOOLEAN DEFAULT FALSE NOT NULL;
          ALTER TABLE leads ADD COLUMN IF NOT EXISTS delivery_status TEXT DEFAULT 'not_sent';
          ALTER TABLE leads ADD COLUMN IF NOT EXISTS delivery_attempt_key TEXT;
          ALTER TABLE agent_telemetry ADD COLUMN IF NOT EXISTS execution_id TEXT;
          ALTER TABLE runs ADD COLUMN IF NOT EXISTS raw_candidates_discovered INTEGER DEFAULT 0 NOT NULL;
          ALTER TABLE runs ADD COLUMN IF NOT EXISTS duplicates_skipped INTEGER DEFAULT 0 NOT NULL;
          ALTER TABLE runs ADD COLUMN IF NOT EXISTS uncertain_duplicates INTEGER DEFAULT 0 NOT NULL;
          ALTER TABLE lead_identities ADD COLUMN IF NOT EXISTS known_websites JSONB NOT NULL DEFAULT '[]'::jsonb;
          ALTER TABLE lead_identities ADD COLUMN IF NOT EXISTS known_phones JSONB NOT NULL DEFAULT '[]'::jsonb;
          ALTER TABLE lead_identities ADD COLUMN IF NOT EXISTS known_social_handles JSONB NOT NULL DEFAULT '[]'::jsonb;
          ALTER TABLE lead_identities ADD COLUMN IF NOT EXISTS known_addresses JSONB NOT NULL DEFAULT '[]'::jsonb;
          ALTER TABLE lead_identities ADD COLUMN IF NOT EXISTS duplicate_resolution TEXT DEFAULT 'unresolved';
          ALTER TABLE lead_identities ADD COLUMN IF NOT EXISTS duplicate_resolution_reason TEXT;
          ALTER TABLE lead_identities ADD COLUMN IF NOT EXISTS duplicate_resolved_at TEXT;
          CREATE INDEX IF NOT EXISTS leads_place_id_idx ON leads (place_id);
          CREATE INDEX IF NOT EXISTS leads_run_id_idx ON leads (run_id);
          CREATE INDEX IF NOT EXISTS leads_status_idx ON leads (status);
          CREATE INDEX IF NOT EXISTS leads_priority_score_idx ON leads (priority, final_score DESC);
          CREATE INDEX IF NOT EXISTS leads_created_at_idx ON leads (created_at DESC);
          CREATE INDEX IF NOT EXISTS leads_run_status_idx ON leads (run_id, status);
          CREATE INDEX IF NOT EXISTS lead_identities_norm_name_city_idx ON lead_identities (normalized_name, city);
          CREATE INDEX IF NOT EXISTS lead_identities_duplicate_idx ON lead_identities (possible_duplicate_unresolved, duplicate_resolution);
          CREATE INDEX IF NOT EXISTS trace_events_run_time_idx ON trace_events (run_id, timestamp DESC);
          CREATE INDEX IF NOT EXISTS runs_status_started_idx ON runs (status, started_at DESC);
          CREATE INDEX IF NOT EXISTS agent_telemetry_run_time_idx ON agent_telemetry (run_id, completed_at DESC);
          CREATE INDEX IF NOT EXISTS cost_ledger_provider_idx ON cost_ledger (provider, created_at DESC);

          CREATE TABLE IF NOT EXISTS schema_migrations (
            version TEXT PRIMARY KEY,
            applied_at TEXT NOT NULL
          );
          INSERT INTO schema_migrations (version, applied_at)
          VALUES
            ('2026-08-18-db-hardening-v1', NOW()::TEXT),
            ('2026-08-18-lead-state-machine-v1', NOW()::TEXT)
          ON CONFLICT (version) DO NOTHING;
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
        { err: err?.message || String(err) || 'Unknown PostgreSQL connection error', code: err?.code },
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
        country: run.country,
        limit: run.limit,
        status: run.status,
        totalLeadsFound: run.totalLeadsFound,
        leadsProcessed: run.leadsProcessed,
        disagreementsCount: run.disagreementsCount,
        rawCandidatesDiscovered: run.rawCandidatesDiscovered || 0,
        duplicatesSkipped: run.duplicatesSkipped || 0,
        uncertainDuplicates: run.uncertainDuplicates || 0,
        contactReadyCount: run.contactReadyCount || 0,
        manualReadyCount: run.manualReadyCount || 0,
        researchOnlyCount: run.researchOnlyCount || 0,
        heldCount: run.heldCount || 0,
        avoidedCount: run.avoidedCount || 0,
        failedCount: run.failedCount || 0,
        providerFailureCount: run.providerFailureCount || 0,
        isDemoMode: Boolean(run.isDemoMode),
        startedAt: run.startedAt,
        completedAt: run.completedAt || null,
        error: run.error || null,
      });
      return run;
    } catch (err: any) {
      logger.error({ err: err.message, runId: run.id }, 'Error creating run in PostgreSQL');
      if (process.env.NODE_ENV === 'production') this.throwOnProductionPersistenceFailure('Run creation', err);
      this.memoryFallback.runs[run.id] = { ...run };
      return run;
    }
  }

  async claimRunRequest(key: string, runId: string): Promise<{ claimed: boolean; runId: string }> {
    await this.init();
    if (this.useMemoryFallback || !this.db || !this.pool) {
      const existing = this.memoryFallback.runRequests[key];
      if (existing) return { claimed: false, runId: existing };
      this.memoryFallback.runRequests[key] = runId;
      return { claimed: true, runId };
    }
    const result = await this.pool.query(
      `INSERT INTO run_requests (idempotency_key, run_id, created_at)
       VALUES ($1, $2, $3) ON CONFLICT (idempotency_key) DO NOTHING RETURNING run_id`,
      [key, runId, new Date().toISOString()]
    );
    if (result.rowCount) return { claimed: true, runId };
    const existing = await this.pool.query('SELECT run_id FROM run_requests WHERE idempotency_key = $1 LIMIT 1', [key]);
    return { claimed: false, runId: existing.rows[0]?.run_id || runId };
  }

  async claimRunLease(runId: string, owner: string, ttlMs: number): Promise<boolean> {
    await this.init();
    const expiresAt = new Date(Date.now() + ttlMs).toISOString();
    if (this.useMemoryFallback || !this.db || !this.pool) {
      const existing = this.memoryFallback.runLeases[runId];
      if (existing && existing.expiresAt > Date.now() && existing.owner !== owner) return false;
      this.memoryFallback.runLeases[runId] = { owner, expiresAt: Date.parse(expiresAt) };
      return true;
    }
    const result = await this.pool.query(
      `INSERT INTO run_leases (run_id, owner, expires_at) VALUES ($1, $2, $3)
       ON CONFLICT (run_id) DO UPDATE SET owner = EXCLUDED.owner, expires_at = EXCLUDED.expires_at
       WHERE run_leases.expires_at < $4 OR run_leases.owner = $2
       RETURNING run_id`,
      [runId, owner, expiresAt, new Date().toISOString()]
    );
    return Boolean(result.rowCount);
  }

  async releaseRunLease(runId: string, owner: string): Promise<void> {
    await this.init();
    if (this.useMemoryFallback || !this.db || !this.pool) {
      if (this.memoryFallback.runLeases[runId]?.owner === owner) delete this.memoryFallback.runLeases[runId];
      return;
    }
    await this.pool.query('DELETE FROM run_leases WHERE run_id = $1 AND owner = $2', [runId, owner]);
  }

  async renewRunLease(runId: string, owner: string, ttlMs: number): Promise<boolean> {
    await this.init();
    const expiresAt = new Date(Date.now() + ttlMs).toISOString();
    if (this.useMemoryFallback || !this.db || !this.pool) {
      const lease = this.memoryFallback.runLeases[runId];
      if (!lease || lease.owner !== owner || lease.expiresAt <= Date.now()) return false;
      lease.expiresAt = Date.parse(expiresAt);
      return true;
    }
    const result = await this.pool.query(
      `UPDATE run_leases SET expires_at = $3 WHERE run_id = $1 AND owner = $2 AND expires_at > $4 RETURNING run_id`,
      [runId, owner, expiresAt, new Date().toISOString()]
    );
    return Boolean(result.rowCount);
  }

  async isRunLeaseExpired(runId: string): Promise<boolean> {
    await this.init();
    if (this.useMemoryFallback || !this.db || !this.pool) {
      const lease = this.memoryFallback.runLeases[runId];
      return !lease || lease.expiresAt <= Date.now();
    }
    const result = await this.pool.query('SELECT expires_at FROM run_leases WHERE run_id = $1 LIMIT 1', [runId]);
    if (!result.rowCount) return true;
    return Date.parse(result.rows[0].expires_at) <= Date.now();
  }

  /** Claims one lead/stage so recovery or a second worker cannot duplicate it. */
  async claimLeadStage(leadId: string, stage: string, owner: string, ttlMs: number): Promise<boolean> {
    await this.init();
    const expiresAt = new Date(Date.now() + ttlMs).toISOString();
    const key = `${leadId}:${stage}`;
    if (this.useMemoryFallback || !this.db || !this.pool) {
      const existing = this.memoryFallback.leadStageClaims[key];
      if (existing && existing.expiresAt > Date.now() && existing.owner !== owner) return false;
      this.memoryFallback.leadStageClaims[key] = { owner, expiresAt: Date.parse(expiresAt) };
      return true;
    }
    const result = await this.pool.query(
      `INSERT INTO lead_stage_claims (lead_id, stage, owner, expires_at)
       VALUES ($1, $2, $3, $4)
       ON CONFLICT (lead_id, stage) DO UPDATE SET owner = EXCLUDED.owner, expires_at = EXCLUDED.expires_at
       WHERE lead_stage_claims.expires_at < $5 OR lead_stage_claims.owner = $3
       RETURNING lead_id`,
      [leadId, stage, owner, expiresAt, new Date().toISOString()]
    );
    return Boolean(result.rowCount);
  }

  async releaseLeadStage(leadId: string, stage: string, owner: string): Promise<void> {
    await this.init();
    const key = `${leadId}:${stage}`;
    if (this.useMemoryFallback || !this.db || !this.pool) {
      if (this.memoryFallback.leadStageClaims[key]?.owner === owner) delete this.memoryFallback.leadStageClaims[key];
      return;
    }
    await this.pool.query('DELETE FROM lead_stage_claims WHERE lead_id = $1 AND stage = $2 AND owner = $3', [leadId, stage, owner]);
  }

  async cancelRun(runId: string): Promise<RunRecord | null> {
    await this.init();
    if (this.useMemoryFallback || !this.db || !this.pool) {
      const run = this.memoryFallback.runs[runId];
      if (!run || ['completed', 'failed', 'cancelled'].includes(run.status)) return run || null;
      return this.updateRun(runId, { status: 'cancelled', completedAt: new Date().toISOString(), error: 'Cancelled by operator' });
    }
    await this.pool.query(
      `UPDATE runs SET status = 'cancelled', completed_at = $2, error = $3
       WHERE id = $1 AND status = 'running'`,
      [runId, new Date().toISOString(), 'Cancelled by operator']
    );
    return this.getRun(runId);
  }

  async isRunCancelled(runId: string): Promise<boolean> {
    const run = await this.getRun(runId);
    return run?.status === 'cancelled';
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
        country: r.country || '',
        limit: r.limit,
        status: r.status as any,
        totalLeadsFound: r.totalLeadsFound,
        leadsProcessed: r.leadsProcessed,
        disagreementsCount: r.disagreementsCount,
        rawCandidatesDiscovered: r.rawCandidatesDiscovered,
        duplicatesSkipped: r.duplicatesSkipped,
        uncertainDuplicates: r.uncertainDuplicates,
        contactReadyCount: r.contactReadyCount,
        manualReadyCount: r.manualReadyCount,
        researchOnlyCount: r.researchOnlyCount,
        heldCount: r.heldCount,
        avoidedCount: r.avoidedCount,
        failedCount: r.failedCount,
        providerFailureCount: r.providerFailureCount,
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
      if (updates.rawCandidatesDiscovered !== undefined) updateData.rawCandidatesDiscovered = updates.rawCandidatesDiscovered;
      if (updates.duplicatesSkipped !== undefined) updateData.duplicatesSkipped = updates.duplicatesSkipped;
      if (updates.uncertainDuplicates !== undefined) updateData.uncertainDuplicates = updates.uncertainDuplicates;
      if (updates.contactReadyCount !== undefined) updateData.contactReadyCount = updates.contactReadyCount;
      if (updates.manualReadyCount !== undefined) updateData.manualReadyCount = updates.manualReadyCount;
      if (updates.researchOnlyCount !== undefined) updateData.researchOnlyCount = updates.researchOnlyCount;
      if (updates.heldCount !== undefined) updateData.heldCount = updates.heldCount;
      if (updates.avoidedCount !== undefined) updateData.avoidedCount = updates.avoidedCount;
      if (updates.failedCount !== undefined) updateData.failedCount = updates.failedCount;
      if (updates.providerFailureCount !== undefined) updateData.providerFailureCount = updates.providerFailureCount;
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
        country: r.country || '',
        limit: r.limit,
        status: r.status as any,
        totalLeadsFound: r.totalLeadsFound,
        leadsProcessed: r.leadsProcessed,
        disagreementsCount: r.disagreementsCount,
        rawCandidatesDiscovered: r.rawCandidatesDiscovered,
        duplicatesSkipped: r.duplicatesSkipped,
        uncertainDuplicates: r.uncertainDuplicates,
        contactReadyCount: r.contactReadyCount,
        manualReadyCount: r.manualReadyCount,
        researchOnlyCount: r.researchOnlyCount,
        heldCount: r.heldCount,
        avoidedCount: r.avoidedCount,
        failedCount: r.failedCount,
        providerFailureCount: r.providerFailureCount,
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

  async getRecentLeadActivity(name: string, city: string, since: string): Promise<{ status: LeadStatus; createdAt: string } | null> {
    await this.init();
    const normalizedName = normalizeName(name);
    const normalizedCity = city.trim().toLowerCase();
    const isRelevant = (lead: LeadRecord) => {
      const leadName = normalizeName(lead.raw?.name || '');
      const leadCity = String(lead.raw?.city || lead.raw?.address || '').toLowerCase();
      return leadName === normalizedName && leadCity.includes(normalizedCity.split(',')[0].trim()) && new Date(lead.createdAt).getTime() >= new Date(since).getTime();
    };
    const suppressStatuses = new Set<LeadStatus>(['approved', 'sent', 'contacted', 'replied', 'interested', 'meeting_booked', 'proposal_sent', 'won', 'rejected', 'not_interested']);

    if (this.useMemoryFallback || !this.db) {
      const match = Object.values(this.memoryFallback.leads)
        .filter(isRelevant)
        .filter((lead) => suppressStatuses.has(lead.status))
        .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime())[0];
      return match ? { status: match.status, createdAt: match.createdAt } : null;
    }

    try {
      const rows = await this.pool!.query(
        `SELECT status, created_at AS "createdAt" FROM leads
         WHERE LOWER(COALESCE(raw->>'name', '')) = $1
           AND LOWER(COALESCE(raw->>'city', raw->>'address', '')) LIKE $2
           AND created_at >= $3
           AND status = ANY($4::text[])
         ORDER BY created_at DESC LIMIT 1`,
        [normalizedName, `%${normalizedCity.split(',')[0].trim()}%`, since, Array.from(suppressStatuses)]
      );
      return rows.rows[0] ? { status: rows.rows[0].status as LeadStatus, createdAt: rows.rows[0].createdAt } : null;
    } catch (err: any) {
      logger.warn({ err: err.message, name, city }, 'Recent lead activity check failed; continuing with identity safeguards');
      return null;
    }
  }

  async countRecentMarketOutreach(city: string, since: string): Promise<number | null> {
    await this.init();
    const cityToken = city.trim().toLowerCase().split(',')[0].trim();
    const statuses = ['sent', 'contacted', 'replied', 'interested', 'meeting_booked', 'proposal_sent', 'won'];
    if (this.useMemoryFallback || !this.db) {
      return Object.values(this.memoryFallback.leads).filter((lead) => {
        const location = String(lead.raw?.city || '').toLowerCase();
        return location.includes(cityToken) && new Date(lead.updatedAt).getTime() >= new Date(since).getTime() && statuses.includes(lead.status);
      }).length;
    }
    try {
      const result = await this.pool!.query(
        `SELECT COUNT(*)::int AS count FROM leads
         WHERE LOWER(COALESCE(raw->>'city', '')) LIKE $1
           AND updated_at >= $2
           AND status = ANY($3::text[])`,
        [`%${cityToken}%`, since, statuses]
      );
      return Number(result.rows[0]?.count || 0);
    } catch (err: any) {
      logger.warn({ err: err.message, city }, 'Market outreach count failed; continuing without saturation block');
      return null;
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
        visualAudit: lead.visualAudit,
        buyerIntelligence: lead.buyerIntelligence,
        scoring: lead.scoring,
        arbiter: lead.arbiter,
        yieldScore: lead.yieldScore || lead.raw?.yieldAssessment?.yieldScore || null,
        yieldBand: lead.yieldBand || lead.raw?.yieldAssessment?.yieldBand || null,
        finalScore: lead.finalScore,
        tier,
        priority: lead.priority || lead.scoring?.priority || null,
        draft: lead.draft,
        salesOutcome: lead.salesOutcome || null,
        approvedAt: lead.approvedAt || null,
        sentAt: lead.sentAt || null,
        deliveryStatus: lead.deliveryStatus || 'not_sent',
        deliveryAttemptKey: lead.deliveryAttemptKey || null,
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

  async appendTruthClaims(claims: LeadTruthClaim[]): Promise<LeadTruthClaim[]> {
    if (!claims.length) return [];
    await this.init();
    if (this.useMemoryFallback || !this.db || !this.pool) {
      for (const claim of claims) this.memoryFallback.truthClaims[claim.id] ||= { ...claim };
      return claims.map((claim) => this.memoryFallback.truthClaims[claim.id]);
    }
    try {
      for (const claim of claims) {
        await this.pool.query(
          `INSERT INTO lead_truth_claims
            (id, lead_id, domain, predicate, value, value_type, polarity, source_kind, source_url, locator, observed_at, retrieved_at, observation, confidence_level, confidence_score, detector, content_trust, expires_at, status)
           VALUES ($1,$2,$3,$4,$5::jsonb,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19)
           ON CONFLICT (id) DO NOTHING`,
          [claim.id, claim.leadId, claim.domain, claim.predicate, JSON.stringify(claim.value), claim.valueType, claim.polarity, claim.source.kind, claim.source.url || null, claim.source.locator || null, claim.source.observedAt, claim.source.retrievedAt, claim.observation, claim.confidence.level, claim.confidence.score ?? null, claim.detector || null, claim.contentTrust, claim.expiresAt || null, claim.status]
        );
      }
      return claims;
    } catch (err: any) {
      logger.error({ err: err.message, leadId: claims[0]?.leadId }, 'Error persisting lead truth claims');
      throw new Error(`Truth claim persistence failed: ${err.message}`);
    }
  }

  async listTruthClaims(leadId: string): Promise<LeadTruthClaim[]> {
    await this.init();
    if (this.useMemoryFallback || !this.db) {
      return Object.values(this.memoryFallback.truthClaims).filter((claim) => claim.leadId === leadId).sort((a, b) => a.source.observedAt.localeCompare(b.source.observedAt));
    }
    try {
      const rows = await this.db.select().from(leadTruthClaims).where(eq(leadTruthClaims.leadId, leadId)).orderBy(desc(leadTruthClaims.observedAt));
      return rows.map((row) => ({
        id: row.id,
        leadId: row.leadId,
        domain: row.domain as LeadTruthClaim['domain'],
        predicate: row.predicate,
        value: row.value,
        valueType: row.valueType as LeadTruthClaim['valueType'],
        polarity: row.polarity as LeadTruthClaim['polarity'],
        source: { kind: row.sourceKind as LeadTruthClaim['source']['kind'], url: row.sourceUrl, locator: row.locator, observedAt: row.observedAt, retrievedAt: row.retrievedAt },
        observation: row.observation,
        confidence: { level: row.confidenceLevel as LeadTruthClaim['confidence']['level'], score: row.confidenceScore },
        detector: row.detector,
        contentTrust: row.contentTrust as LeadTruthClaim['contentTrust'],
        expiresAt: row.expiresAt,
        status: row.status as LeadTruthClaim['status'],
      }));
    } catch (err: any) {
      logger.error({ err: err.message, leadId }, 'Error listing lead truth claims');
      return Object.values(this.memoryFallback.truthClaims).filter((claim) => claim.leadId === leadId);
    }
  }

  // --- Lead Identity Resolution ---
  async findExistingLeadIdentity(
    name: string,
    city: string,
    lat?: number | null,
    lon?: number | null,
    placeId?: string | null,
    phone: string = '',
    website: string | null = null,
    socialHandles: string[] = [],
    address: string = ''
  ): Promise<{ identity: LeadIdentity; matchType: 'confident_place_id' | 'confident_geo' | 'confident_identity' | 'uncertain_name_city' } | null> {
    await this.init();
    const normName = normalizeName(name);
    const normCity = (city || '').trim().toLowerCase();
    const normalizedPhone = normalizePhone(phone);
    const normalizedWebsite = normalizeWebsiteHost(website);
    const normalizedAddress = normalizeAddress(address);
    const normalizedSocials = socialHandles.map((handle) => handle.toLowerCase().replace(/\s/g, '')).filter(Boolean);

    const checkMatch = (
      ident: LeadIdentity
    ): { identity: LeadIdentity; matchType: 'confident_place_id' | 'confident_geo' | 'confident_identity' | 'uncertain_name_city' } | null => {
      // 1. Stable, non-synthetic placeId match
      if (placeId && !isSyntheticPlaceId(placeId)) {
        if (ident.firstSeenPlaceId === placeId || (Array.isArray(ident.allKnownPlaceIds) && ident.allKnownPlaceIds.includes(placeId))) {
          return { identity: ident, matchType: 'confident_place_id' };
        }
      }

      const sharedPhone = Boolean(normalizedPhone && (ident.knownPhones || []).includes(normalizedPhone));
      const sharedWebsite = Boolean(normalizedWebsite && (ident.knownWebsites || []).includes(normalizedWebsite));
      const sharedSocial = normalizedSocials.some((handle) => (ident.knownSocialHandles || []).includes(handle));
      const conflictingPhone = Boolean(normalizedPhone && (ident.knownPhones || []).length > 0 && !(ident.knownPhones || []).includes(normalizedPhone));
      const conflictingAddress = Boolean(normalizedAddress && (ident.knownAddresses || []).length > 0 && !(ident.knownAddresses || []).includes(normalizedAddress));
      const nameMatches = ident.normalizedName === normName;
      if (!nameMatches && !sharedPhone && !sharedWebsite && !sharedSocial) {
        return null;
      }

      // A shared handle/name is not enough to merge records when the new
      // source disagrees with both phone and address. Keep it reviewable.
      if (conflictingPhone && conflictingAddress) {
        return { identity: ident, matchType: 'uncertain_name_city' };
      }

      // 2. Lat/Lon proximity within 150 meters
      const identLat = typeof ident.lat === 'number' ? ident.lat : ident.lat ? parseFloat(ident.lat as any) : null;
      const identLon = typeof ident.lon === 'number' ? ident.lon : ident.lon ? parseFloat(ident.lon as any) : null;

      if (typeof lat === 'number' && typeof lon === 'number' && typeof identLat === 'number' && typeof identLon === 'number') {
        const distance = calculateHaversineDistance(lat, lon, identLat, identLon);
        if (distance < 150) {
          return { identity: ident, matchType: 'confident_geo' };
        }
        // A same-name business in another city is not a duplicate candidate;
        // it is a separate entity. Only same-city distant matches need review
        // for a branch, relocation, or bad coordinates.
        if (!normCity || ident.city.trim().toLowerCase() !== normCity) return null;
        return { identity: ident, matchType: 'uncertain_name_city' }; // Branch, moved business, or false identity: human review required
      }

      if (nameMatches && normalizedAddress && (ident.knownAddresses || []).includes(normalizedAddress)) {
        return { identity: ident, matchType: 'confident_identity' };
      }
      if (nameMatches && (sharedPhone || sharedSocial || (sharedWebsite && normalizedAddress && (ident.knownAddresses || []).includes(normalizedAddress)))) {
        return { identity: ident, matchType: 'confident_identity' };
      }

      // Same name and city without corroborating identity remains uncertain.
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
      const rows = await this.db.select().from(leadIdentities);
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
          knownWebsites: (r.knownWebsites as string[]) || [],
          knownPhones: (r.knownPhones as string[]) || [],
          knownSocialHandles: (r.knownSocialHandles as string[]) || [],
          knownAddresses: (r.knownAddresses as string[]) || [],
          possibleDuplicateUnresolved: r.possibleDuplicateUnresolved,
          duplicateResolution: (r.duplicateResolution as LeadIdentity['duplicateResolution']) || 'unresolved',
          duplicateResolutionReason: r.duplicateResolutionReason,
          duplicateResolvedAt: r.duplicateResolvedAt,
          createdAt: r.createdAt,
          updatedAt: r.updatedAt,
        };
        const match = checkMatch(ident);
        if (match) return match;
      }
      return null;
    } catch (err: any) {
      logger.error({ err: err.message, name, city }, 'Error finding lead identity in PostgreSQL');
      if (process.env.NODE_ENV === 'production') this.throwOnProductionPersistenceFailure('Lead identity lookup', err);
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
    isUncertainDuplicate: boolean = false,
    phone: string = '',
    website: string | null = null,
    socialHandles: string[] = [],
    address: string = ''
  ): Promise<LeadIdentity> {
    await this.init();
    const existing = await this.findExistingLeadIdentity(name, city, lat, lon, placeId, phone, website, socialHandles, address);
    const now = new Date().toISOString();
    const normName = normalizeName(name);
    const normalizedPhone = normalizePhone(phone);
    const normalizedWebsite = normalizeWebsiteHost(website);
    const normalizedAddress = normalizeAddress(address);
    const normalizedSocials = socialHandles.map((handle) => handle.toLowerCase().replace(/\s/g, '')).filter(Boolean);

    if (existing && existing.matchType !== 'uncertain_name_city') {
      const ident = existing.identity;
      const allKnown = Array.from(new Set([...(ident.allKnownPlaceIds || []), placeId]));
      const knownPhones = Array.from(new Set([...(ident.knownPhones || []), normalizedPhone].filter(Boolean)));
      const knownWebsites = Array.from(new Set([...(ident.knownWebsites || []), normalizedWebsite].filter(Boolean)));
      const knownSocialHandles = Array.from(new Set([...(ident.knownSocialHandles || []), ...normalizedSocials]));
      const knownAddresses = Array.from(new Set([...(ident.knownAddresses || []), normalizedAddress].filter(Boolean)));
      const updatedLat = ident.lat ?? lat ?? null;
      const updatedLon = ident.lon ?? lon ?? null;
      const updatedUncertain = isUncertainDuplicate ? true : ident.possibleDuplicateUnresolved;

      const updated: LeadIdentity = {
        ...ident,
        allKnownPlaceIds: allKnown,
        knownPhones,
        knownWebsites,
        knownSocialHandles,
        knownAddresses,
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
            knownPhones,
            knownWebsites,
            knownSocialHandles,
            knownAddresses,
            lat: updatedLat != null ? String(updatedLat) : null,
            lon: updatedLon != null ? String(updatedLon) : null,
            possibleDuplicateUnresolved: updatedUncertain,
            updatedAt: now,
          })
          .where(eq(leadIdentities.id, ident.id));
        return updated;
      } catch (err: any) {
        logger.error({ err: err.message, id: ident.id }, 'Error updating lead identity in PostgreSQL');
        if (process.env.NODE_ENV === 'production') this.throwOnProductionPersistenceFailure('Lead identity update', err);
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
      knownPhones: normalizedPhone ? [normalizedPhone] : [],
      knownWebsites: normalizedWebsite ? [normalizedWebsite] : [],
      knownSocialHandles: normalizedSocials,
      knownAddresses: normalizedAddress ? [normalizedAddress] : [],
      possibleDuplicateUnresolved: isUncertainDuplicate,
      duplicateResolution: isUncertainDuplicate ? 'unresolved' : 'unresolved',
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
        knownPhones: normalizedPhone ? [normalizedPhone] : [],
        knownWebsites: normalizedWebsite ? [normalizedWebsite] : [],
        knownSocialHandles: normalizedSocials,
        knownAddresses: normalizedAddress ? [normalizedAddress] : [],
        possibleDuplicateUnresolved: isUncertainDuplicate,
        duplicateResolution: 'unresolved',
        createdAt: now,
        updatedAt: now,
      });
      return newIdentity;
    } catch (err: any) {
      logger.error({ err: err.message, name, city }, 'Error creating lead identity in PostgreSQL');
      if (process.env.NODE_ENV === 'production') this.throwOnProductionPersistenceFailure('Lead identity creation', err);
      this.memoryFallback.identities[newId] = newIdentity;
      return newIdentity;
    }
  }

  async resolveLeadIdentity(
    identityId: string,
    resolution: 'confirmed_duplicate' | 'confirmed_distinct',
    reason?: string
  ): Promise<LeadIdentity | null> {
    await this.init();
    const now = new Date().toISOString();
    if (this.useMemoryFallback || !this.db) {
      const identity = this.memoryFallback.identities[identityId];
      if (!identity) return null;
      const updated = { ...identity, duplicateResolution: resolution, duplicateResolutionReason: reason || null, duplicateResolvedAt: now, possibleDuplicateUnresolved: false };
      this.memoryFallback.identities[identityId] = updated;
      return updated;
    }
    try {
      await this.db.update(leadIdentities).set({
        duplicateResolution: resolution,
        duplicateResolutionReason: reason || null,
        duplicateResolvedAt: now,
        possibleDuplicateUnresolved: false,
      }).where(eq(leadIdentities.id, identityId));
      const rows = await this.db.select().from(leadIdentities).where(eq(leadIdentities.id, identityId)).limit(1);
      const row = rows[0];
      return row ? {
        id: row.id,
        normalizedName: row.normalizedName,
        city: row.city,
        lat: row.lat ? parseFloat(row.lat) : null,
        lon: row.lon ? parseFloat(row.lon) : null,
        category: row.category,
        firstSeenPlaceId: row.firstSeenPlaceId,
        allKnownPlaceIds: (row.allKnownPlaceIds as string[]) || [],
        knownPhones: (row.knownPhones as string[]) || [],
        knownWebsites: (row.knownWebsites as string[]) || [],
        knownSocialHandles: (row.knownSocialHandles as string[]) || [],
        knownAddresses: (row.knownAddresses as string[]) || [],
        possibleDuplicateUnresolved: false,
        duplicateResolution: resolution,
        duplicateResolutionReason: reason || null,
        duplicateResolvedAt: now,
        createdAt: row.createdAt,
        updatedAt: row.updatedAt,
      } : null;
    } catch (err: any) {
      logger.error({ err: err.message, identityId }, 'Error resolving lead identity');
      return null;
    }
  }

  async listLeadIdentities(): Promise<LeadIdentity[]> {
    await this.init();
    if (this.useMemoryFallback || !this.db) return Object.values(this.memoryFallback.identities);
    try {
      const rows = await this.db.select().from(leadIdentities);
      return rows.map((row) => ({
        id: row.id,
        normalizedName: row.normalizedName,
        city: row.city,
        lat: row.lat ? parseFloat(row.lat) : null,
        lon: row.lon ? parseFloat(row.lon) : null,
        category: row.category,
        firstSeenPlaceId: row.firstSeenPlaceId,
        allKnownPlaceIds: (row.allKnownPlaceIds as string[]) || [],
        knownPhones: (row.knownPhones as string[]) || [],
        knownWebsites: (row.knownWebsites as string[]) || [],
        knownSocialHandles: (row.knownSocialHandles as string[]) || [],
        knownAddresses: (row.knownAddresses as string[]) || [],
        possibleDuplicateUnresolved: row.possibleDuplicateUnresolved,
        duplicateResolution: (row.duplicateResolution as LeadIdentity['duplicateResolution']) || 'unresolved',
        duplicateResolutionReason: row.duplicateResolutionReason,
        duplicateResolvedAt: row.duplicateResolvedAt,
        createdAt: row.createdAt,
        updatedAt: row.updatedAt,
      }));
    } catch (err: any) {
      logger.error({ err: err.message }, 'Error listing lead identities');
      return Object.values(this.memoryFallback.identities);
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
      const l = validatePersistedLead(results[0]);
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
        visualAudit: l.visualAudit || l.raw?.visualAudit || undefined,
        buyerIntelligence: l.buyerIntelligence || undefined,
        scoring: l.scoring || undefined,
        arbiter: l.arbiter || undefined,
        finalScore: l.finalScore !== null ? l.finalScore : undefined,
        tier: (l.tier as any) || undefined,
        priority: (l.priority as any) || l.scoring?.priority || undefined,
        draft: l.draft || undefined,
        manualOutreachAsset: l.manualOutreachAsset || undefined,
        outreachBundle: l.outreachBundle || undefined,
        salesOutcome: l.salesOutcome || undefined,
        approvedAt: l.approvedAt,
        sentAt: l.sentAt,
        deliveryStatus: (l as any).deliveryStatus || 'not_sent',
        deliveryAttemptKey: (l as any).deliveryAttemptKey || null,
        rejectedAt: l.rejectedAt,
        errorMessage: l.errorMessage,
        createdAt: l.createdAt,
        updatedAt: l.updatedAt,
      };
    } catch (err: any) {
      logger.error({ err: err.message, leadId }, 'Error getting lead from PostgreSQL');
      if (process.env.NODE_ENV === 'production') this.throwOnProductionPersistenceFailure('Lead lookup', err);
      return this.memoryFallback.leads[leadId] || null;
    }
  }

  async updateLead(leadId: string, updates: Partial<LeadRecord>): Promise<LeadRecord | null> {
    await this.init();
    if (updates.status !== undefined) {
      const { status, ...extra } = updates;
      const existing = await this.getLead(leadId);
      if (!existing) return null;
      const transition = await this.transitionLeadStatus(leadId, existing.status, status, extra, 'direct_update');
      return transition.updated;
    }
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
      if (updates.placeId !== undefined) updateData.placeId = updates.placeId;
      if (updates.raw !== undefined) {
        updateData.raw = updates.raw;
        if (!updates.placeId && updates.raw.placeId) {
          updateData.placeId = updates.raw.placeId;
        }
      }
      if (updates.isSynthetic !== undefined) updateData.isSynthetic = updates.isSynthetic;
      if (updates.enrichment !== undefined) updateData.enrichment = updates.enrichment;
      if (updates.visualAudit !== undefined) updateData.visualAudit = updates.visualAudit;
      if (updates.buyerIntelligence !== undefined) updateData.buyerIntelligence = updates.buyerIntelligence;
      if (updates.scoring !== undefined) updateData.scoring = updates.scoring;
      if (updates.arbiter !== undefined) updateData.arbiter = updates.arbiter;
      if (updates.finalScore !== undefined) updateData.finalScore = updates.finalScore;
      if (updates.tier !== undefined) updateData.tier = updates.tier;
      if (updates.priority !== undefined) updateData.priority = updates.priority;
      if (updates.draft !== undefined) updateData.draft = updates.draft;
      if (updates.manualOutreachAsset !== undefined) updateData.manual_outreach_asset = updates.manualOutreachAsset;
      if (updates.outreachBundle !== undefined) updateData.outreach_bundle = updates.outreachBundle;
      if (updates.salesOutcome !== undefined) updateData.salesOutcome = updates.salesOutcome;
      if (updates.approvedAt !== undefined) updateData.approvedAt = updates.approvedAt;
      if (updates.sentAt !== undefined) updateData.sentAt = updates.sentAt;
      if (updates.deliveryStatus !== undefined) updateData.deliveryStatus = updates.deliveryStatus;
      if (updates.deliveryAttemptKey !== undefined) updateData.deliveryAttemptKey = updates.deliveryAttemptKey;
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
    extra?: Partial<LeadRecord>,
    source = 'system'
  ): Promise<LeadRecord | null> {
    const existing = await this.getLead(leadId);
    if (!existing) return null;
    const transition = await this.transitionLeadStatus(leadId, existing.status, status, extra, source);
    return transition.updated;
  }

  /** Atomic state transition and audit write. The row status is part of the
   * UPDATE predicate, so a concurrent actor can win only one transition. */
  async transitionLeadStatus(leadId: string, expected: LeadStatus | undefined, next: LeadStatus, extra?: Partial<LeadRecord>, source = 'system'): Promise<{ updated: LeadRecord | null; transitioned: boolean }> {
    await this.init();
    if (this.useMemoryFallback || !this.db || !this.pool) {
      const existing = this.memoryFallback.leads[leadId];
      if (!existing || (expected !== undefined && existing.status !== expected)) return { updated: existing || null, transitioned: false };
      assertLeadTransition(existing.status, next);
      const updated = { ...existing, ...extra, status: next, updatedAt: new Date().toISOString() };
      this.memoryFallback.leads[leadId] = updated;
      if (existing.status !== next) {
        this.memoryFallback.statusTransitions.push({
          id: `transition_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
          leadId,
          fromStatus: existing.status,
          toStatus: next,
          source,
          metadata: { ...(extra || {}) as Record<string, unknown> },
          changedAt: updated.updatedAt,
        });
      }
      return { updated, transitioned: true };
    }
    const transitioned = await this.db.transaction(async (tx) => {
      const rows = await tx.select().from(leads).where(eq(leads.id, leadId)).limit(1);
      const existing = rows[0];
      if (!existing || (expected !== undefined && existing.status !== expected)) return false;
      const fromStatus = existing.status as LeadStatus;
      assertLeadTransition(fromStatus, next);
      const changedAt = new Date().toISOString();
      const result = await tx.update(leads)
        .set({ status: next, updatedAt: changedAt, ...(extra || {}) as any })
        .where(and(eq(leads.id, leadId), eq(leads.status, fromStatus)))
        .returning({ id: leads.id });
      if (!result.length) return false;
      if (fromStatus !== next) {
        await tx.insert(leadStatusTransitions).values({
          id: `transition_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
          leadId,
          fromStatus,
          toStatus: next,
          source,
          metadata: { ...(extra || {}) as Record<string, unknown> },
          changedAt,
        });
      }
      return true;
    });
    return { updated: await this.getLead(leadId), transitioned };
  }

  async recordAgentTelemetry(record: AgentTelemetryRecord): Promise<void> {
    await this.init();
    if (this.useMemoryFallback || !this.db || !this.pool) {
      this.memoryFallback.agentTelemetry.push(record);
      if (typeof record.costUsd === 'number' && record.costUsd > 0) {
        this.memoryFallback.costLedger.push({
          id: `cost_${record.id}`,
          runId: record.runId,
          leadId: record.leadId,
          stage: record.agent,
          provider: record.provider || 'llm',
          amountUsd: record.costUsd,
          units: (record.inputTokens || 0) + (record.outputTokens || 0),
          metadata: { telemetryId: record.id, model: record.model, inputTokens: record.inputTokens, outputTokens: record.outputTokens },
          createdAt: record.completedAt,
        });
      }
      return;
    }
    await this.pool.query(
          `INSERT INTO agent_telemetry (id, execution_id, agent, run_id, lead_id, attempt, max_attempts, outcome, failure_type, duration_ms, cost_usd, input_tokens, output_tokens, provider, model, started_at, completed_at, error_message)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18)
       ON CONFLICT (id) DO NOTHING`,
      [record.id, record.executionId, record.agent, record.runId || null, record.leadId || null, record.attempt, record.maxAttempts, record.outcome, record.failureType || null, record.durationMs, record.costUsd ?? null, record.inputTokens ?? null, record.outputTokens ?? null, record.provider || null, record.model || null, record.startedAt, record.completedAt, record.errorMessage || null]
    );
    if (typeof record.costUsd === 'number' && record.costUsd > 0) {
      await this.recordCost({
        id: `cost_${record.id}`,
        runId: record.runId,
        leadId: record.leadId,
        stage: record.agent,
        provider: record.provider || 'llm',
        amountUsd: record.costUsd,
        units: (record.inputTokens || 0) + (record.outputTokens || 0),
        metadata: { telemetryId: record.id, model: record.model, inputTokens: record.inputTokens, outputTokens: record.outputTokens },
        createdAt: record.completedAt,
      });
    }
  }

  async recordCost(entry: CostLedgerEntry): Promise<void> {
    await this.init();
    if (!Number.isFinite(entry.amountUsd) || entry.amountUsd < 0) return;
    if (this.useMemoryFallback || !this.db || !this.pool) {
      this.memoryFallback.costLedger.push(entry);
      return;
    }
    await this.pool.query(
      `INSERT INTO cost_ledger (id, run_id, lead_id, stage, provider, amount_usd, units, metadata, created_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) ON CONFLICT (id) DO NOTHING`,
      [entry.id, entry.runId || null, entry.leadId || null, entry.stage, entry.provider, entry.amountUsd, entry.units ?? null, entry.metadata || null, entry.createdAt]
    );
  }

  async listCosts(runId?: string): Promise<CostLedgerEntry[]> {
    await this.init();
    if (this.useMemoryFallback || !this.db || !this.pool) return this.memoryFallback.costLedger.filter((entry) => !runId || entry.runId === runId);
    const result = runId
      ? await this.pool.query('SELECT id, run_id AS "runId", lead_id AS "leadId", stage, provider, amount_usd AS "amountUsd", units, metadata, created_at AS "createdAt" FROM cost_ledger WHERE run_id = $1 ORDER BY created_at ASC', [runId])
      : await this.pool.query('SELECT id, run_id AS "runId", lead_id AS "leadId", stage, provider, amount_usd AS "amountUsd", units, metadata, created_at AS "createdAt" FROM cost_ledger ORDER BY created_at ASC');
    return result.rows as CostLedgerEntry[];
  }

  async listAgentTelemetry(agent?: string): Promise<AgentTelemetryRecord[]> {
    await this.init();
    if (this.useMemoryFallback || !this.db || !this.pool) {
      return this.memoryFallback.agentTelemetry.filter((record) => !agent || record.agent === agent);
    }
    const result = agent
      ? await this.pool.query('SELECT id, execution_id AS "executionId", agent, run_id AS "runId", lead_id AS "leadId", attempt, max_attempts AS "maxAttempts", outcome, failure_type AS "failureType", duration_ms AS "durationMs", cost_usd AS "costUsd", input_tokens AS "inputTokens", output_tokens AS "outputTokens", provider, model, started_at AS "startedAt", completed_at AS "completedAt", error_message AS "errorMessage" FROM agent_telemetry WHERE agent = $1 ORDER BY completed_at ASC', [agent])
      : await this.pool.query('SELECT id, execution_id AS "executionId", agent, run_id AS "runId", lead_id AS "leadId", attempt, max_attempts AS "maxAttempts", outcome, failure_type AS "failureType", duration_ms AS "durationMs", cost_usd AS "costUsd", input_tokens AS "inputTokens", output_tokens AS "outputTokens", provider, model, started_at AS "startedAt", completed_at AS "completedAt", error_message AS "errorMessage" FROM agent_telemetry ORDER BY completed_at ASC');
    return result.rows as AgentTelemetryRecord[];
  }

  async listStatusTransitions(): Promise<Array<{ leadId: string; fromStatus: string; toStatus: string; source: string; changedAt: string }>> {
    await this.init();
    if (this.useMemoryFallback || !this.db || !this.pool) {
      return this.memoryFallback.statusTransitions.map(({ leadId, fromStatus, toStatus, source, changedAt }) => ({ leadId, fromStatus, toStatus, source, changedAt }));
    }
    const result = await this.pool.query(
      'SELECT lead_id AS "leadId", from_status AS "fromStatus", to_status AS "toStatus", source, changed_at AS "changedAt" FROM lead_status_transitions ORDER BY changed_at ASC'
    );
    return result.rows;
  }

  async startHumanReview(leadId: string, runId: string, reviewerId = 'operator'): Promise<HumanReviewRecord> {
    await this.init();
    const existingOpenReview = this.useMemoryFallback || !this.pool
      ? this.memoryFallback.humanReviews.find((item) => item.leadId === leadId && !item.completedAt && item.reviewerId === reviewerId)
      : (await this.pool.query(
          `SELECT id, lead_id AS "leadId", run_id AS "runId", reviewer_id AS "reviewerId", started_at AS "startedAt", completed_at AS "completedAt", duration_ms AS "durationMs", action, reason, before_state AS "beforeState", after_state AS "afterState"
           FROM human_reviews WHERE lead_id = $1 AND reviewer_id = $2 AND completed_at IS NULL ORDER BY started_at DESC LIMIT 1`,
          [leadId, reviewerId]
        )).rows[0];
    if (existingOpenReview) return existingOpenReview;
    const review: HumanReviewRecord = { id: `review_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`, leadId, runId, reviewerId, startedAt: new Date().toISOString() };
    if (this.useMemoryFallback || !this.db || !this.pool) {
      this.memoryFallback.humanReviews.push(review);
      return review;
    }
    await this.pool.query(
      `INSERT INTO human_reviews (id, lead_id, run_id, reviewer_id, started_at) VALUES ($1,$2,$3,$4,$5)`,
      [review.id, review.leadId, review.runId, review.reviewerId, review.startedAt]
    );
    return review;
  }

  async finishHumanReview(reviewId: string | undefined, action: HumanReviewRecord['action'], reason?: string, beforeState?: Record<string, unknown> | null, afterState?: Record<string, unknown> | null): Promise<HumanReviewRecord | null> {
    if (!reviewId) return null;
    await this.init();
    const completedAt = new Date().toISOString();
    if (this.useMemoryFallback || !this.db || !this.pool) {
      const review = this.memoryFallback.humanReviews.find((item) => item.id === reviewId);
      if (!review || review.completedAt) return review || null;
      review.completedAt = completedAt;
      review.durationMs = Math.max(0, Date.parse(completedAt) - Date.parse(review.startedAt));
      review.action = action;
      review.reason = reason || null;
      review.beforeState = beforeState || null;
      review.afterState = afterState || null;
      return review;
    }
    const result = await this.pool.query(
      `UPDATE human_reviews SET completed_at=$2, duration_ms=GREATEST(0, EXTRACT(EPOCH FROM ($2::timestamptz - started_at::timestamptz))*1000)::INT, action=$3, reason=$4, before_state=$5, after_state=$6 WHERE id=$1 AND completed_at IS NULL RETURNING id, lead_id AS "leadId", run_id AS "runId", reviewer_id AS "reviewerId", started_at AS "startedAt", completed_at AS "completedAt", duration_ms AS "durationMs", action, reason, before_state AS "beforeState", after_state AS "afterState"`,
      [reviewId, completedAt, action || null, reason || null, beforeState || null, afterState || null]
    );
    return result.rows[0] || null;
  }

  async listHumanReviews(): Promise<HumanReviewRecord[]> {
    await this.init();
    if (this.useMemoryFallback || !this.db || !this.pool) return this.memoryFallback.humanReviews;
    const result = await this.pool.query('SELECT id, lead_id AS "leadId", run_id AS "runId", reviewer_id AS "reviewerId", started_at AS "startedAt", completed_at AS "completedAt", duration_ms AS "durationMs", action, reason, before_state AS "beforeState", after_state AS "afterState" FROM human_reviews ORDER BY started_at ASC');
    return result.rows;
  }

  async listEventsForLead(leadId: string, limit = 200): Promise<TraceEvent[]> {
    await this.init();
    if (this.useMemoryFallback || !this.db) {
      return this.memoryFallback.events.filter((event) => event.leadId === leadId).slice(-limit);
    }
    const rows = await this.db.select().from(traceEvents).where(eq(traceEvents.leadId, leadId)).orderBy(desc(traceEvents.timestamp)).limit(limit);
    return rows.map((event) => ({
      id: event.id, runId: event.runId, leadId: event.leadId || undefined, leadName: event.leadName || undefined,
      agent: event.agent as any, status: event.status as any, message: event.message, data: event.data || undefined,
      executionId: event.executionId || undefined, latencyMs: event.latencyMs ?? undefined, inputTokens: event.inputTokens ?? undefined,
      outputTokens: event.outputTokens ?? undefined, costUsd: event.costUsd ?? undefined, provider: event.provider || undefined,
      model: event.model || undefined, timestamp: event.timestamp,
    })).reverse();
  }

  async listOutreachAttemptsForLead(leadId: string): Promise<Array<Record<string, unknown>>> {
    await this.init();
    if (this.useMemoryFallback || !this.pool) return this.memoryFallback.outreachAttempts.filter((attempt) => attempt.leadId === leadId);
    const result = await this.pool.query(
      `SELECT idempotency_key AS "idempotencyKey", contact_key AS "contactKey", lead_id AS "leadId", channel, status, created_at AS "createdAt"
       FROM outreach_attempts WHERE lead_id = $1 ORDER BY created_at DESC`, [leadId]
    );
    return result.rows;
  }

  async listOutreachAttempts(): Promise<Array<Record<string, unknown>>> {
    await this.init();
    if (this.useMemoryFallback || !this.pool) return [...this.memoryFallback.outreachAttempts];
    const result = await this.pool.query(
      `SELECT idempotency_key AS "idempotencyKey", contact_key AS "contactKey", lead_id AS "leadId", channel, status, created_at AS "createdAt"
       FROM outreach_attempts ORDER BY created_at DESC`
    );
    return result.rows;
  }

  async recordManualOutreachAttempt(idempotencyKey: string, contactKey: string, leadId: string, channel: string): Promise<{ claimed: boolean; existing?: Record<string, unknown> }> {
    await this.init();
    const now = new Date().toISOString();
    if (this.useMemoryFallback || !this.pool) {
      const existing = this.memoryFallback.outreachAttempts.find((attempt) => attempt.idempotencyKey === idempotencyKey);
      if (existing) return { claimed: false, existing };
      const attempt = { idempotencyKey, contactKey, leadId, channel, status: 'manual_recorded', createdAt: now };
      this.memoryFallback.outreachAttempts.push(attempt);
      return { claimed: true, existing: attempt };
    }
    const result = await this.pool.query(
      `INSERT INTO outreach_attempts (idempotency_key, contact_key, lead_id, channel, status, created_at)
       VALUES ($1, $2, $3, $4, 'manual_recorded', $5)
       ON CONFLICT (idempotency_key) DO NOTHING
       RETURNING idempotency_key AS "idempotencyKey", contact_key AS "contactKey", lead_id AS "leadId", channel, status, created_at AS "createdAt"`,
      [idempotencyKey, contactKey, leadId, channel, now]
    );
    if (result.rowCount) return { claimed: true, existing: result.rows[0] };
    const existing = await this.pool.query('SELECT idempotency_key AS "idempotencyKey", contact_key AS "contactKey", lead_id AS "leadId", channel, status, created_at AS "createdAt" FROM outreach_attempts WHERE idempotency_key = $1 LIMIT 1', [idempotencyKey]);
    return { claimed: false, existing: existing.rows[0] };
  }

  /**
   * Prune only operational history. Lead records and identity records are
   * retained because they are the business system of record. This is opt-in
   * so local development and audits are not surprising.
   */
  async pruneOperationalData(): Promise<{ traceEvents: number; telemetry: number; costs: number }> {
    if (process.env.DATA_RETENTION_ENABLED !== 'true') {
      return { traceEvents: 0, telemetry: 0, costs: 0 };
    }
    const configuredDays = Number.parseInt(process.env.DATA_RETENTION_DAYS || '90', 10);
    const retentionDays = Number.isFinite(configuredDays) ? Math.max(7, Math.min(configuredDays, 3650)) : 90;
    const cutoff = new Date(Date.now() - retentionDays * 24 * 60 * 60 * 1000).toISOString();

    await this.init();
    if (this.useMemoryFallback || !this.db || !this.pool) {
      const beforeEvents = this.memoryFallback.events.length;
      const beforeTelemetry = this.memoryFallback.agentTelemetry.length;
      const beforeCosts = this.memoryFallback.costLedger.length;
      this.memoryFallback.events = this.memoryFallback.events.filter((event) => event.timestamp >= cutoff);
      this.memoryFallback.agentTelemetry = this.memoryFallback.agentTelemetry.filter((record) => record.completedAt >= cutoff);
      this.memoryFallback.costLedger = this.memoryFallback.costLedger.filter((entry) => entry.createdAt >= cutoff);
      return {
        traceEvents: beforeEvents - this.memoryFallback.events.length,
        telemetry: beforeTelemetry - this.memoryFallback.agentTelemetry.length,
        costs: beforeCosts - this.memoryFallback.costLedger.length,
      };
    }

    // Do not prune history belonging to a currently running run. This keeps
    // an in-flight run diagnosable even when retention runs during startup.
    const result = await this.pool.query(
      `WITH deleted_events AS (
         DELETE FROM trace_events
         WHERE timestamp < $1
           AND run_id NOT IN (SELECT id FROM runs WHERE status = 'running')
         RETURNING 1
       ), deleted_telemetry AS (
         DELETE FROM agent_telemetry
         WHERE completed_at < $1
           AND (run_id IS NULL OR run_id NOT IN (SELECT id FROM runs WHERE status = 'running'))
         RETURNING 1
       ), deleted_costs AS (
         DELETE FROM cost_ledger
         WHERE created_at < $1
           AND (run_id IS NULL OR run_id NOT IN (SELECT id FROM runs WHERE status = 'running'))
         RETURNING 1
       )
       SELECT
         (SELECT COUNT(*) FROM deleted_events)::INT AS "traceEvents",
         (SELECT COUNT(*) FROM deleted_telemetry)::INT AS telemetry,
         (SELECT COUNT(*) FROM deleted_costs)::INT AS costs`,
      [cutoff]
    );
    const counts = result.rows[0] || { traceEvents: 0, telemetry: 0, costs: 0 };
    logger.info({ retentionDays, cutoff, ...counts }, 'Operational database retention completed');
    return counts;
  }

  async getOutreachControl(contactKey: string): Promise<any | null> {
    await this.init();
    if (this.useMemoryFallback || !this.db || !this.pool) {
      return this.memoryFallback.outreachControls[contactKey] || null;
    }
    const result = await this.pool.query(
      'SELECT contact_key AS "contactKey", channel, consent_status AS "consentStatus", consent_source AS "consentSource", consent_captured_at AS "consentCapturedAt", suppressed, suppression_reason AS "suppressionReason", updated_at AS "updatedAt" FROM outreach_contact_controls WHERE contact_key = $1 LIMIT 1',
      [contactKey]
    );
    return result.rows[0] || null;
  }

  async recordOutreachConsent(contactKey: string, channel: string, source: string, capturedAt?: string): Promise<any> {
    await this.init();
    const now = capturedAt || new Date().toISOString();
    const record = {
      contactKey,
      channel,
      consentStatus: 'opted_in' as const,
      consentSource: source,
      consentCapturedAt: now,
      suppressed: false,
      suppressionReason: null,
      updatedAt: now,
    };
    if (this.useMemoryFallback || !this.db || !this.pool) {
      const existing = this.memoryFallback.outreachControls[contactKey];
      if (existing?.suppressed) return existing;
      this.memoryFallback.outreachControls[contactKey] = record;
      return record;
    }
    const existing = await this.getOutreachControl(contactKey);
    if (existing?.suppressed) return existing;
    await this.pool.query(
      `INSERT INTO outreach_contact_controls (contact_key, channel, consent_status, consent_source, consent_captured_at, suppressed, suppression_reason, updated_at)
       VALUES ($1, $2, 'opted_in', $3, $4, FALSE, NULL, $5)
       ON CONFLICT (contact_key) DO UPDATE SET channel = EXCLUDED.channel, consent_status = CASE WHEN outreach_contact_controls.suppressed THEN 'opted_out' ELSE 'opted_in' END, consent_source = CASE WHEN outreach_contact_controls.suppressed THEN outreach_contact_controls.consent_source ELSE EXCLUDED.consent_source END, consent_captured_at = CASE WHEN outreach_contact_controls.suppressed THEN outreach_contact_controls.consent_captured_at ELSE EXCLUDED.consent_captured_at END, suppressed = outreach_contact_controls.suppressed, suppression_reason = outreach_contact_controls.suppression_reason, updated_at = EXCLUDED.updated_at`,
      [contactKey, channel, source, now, now]
    );
    return record;
  }

  async suppressOutreachContact(contactKey: string, channel: string, reason: string): Promise<any> {
    await this.init();
    const now = new Date().toISOString();
    const record = {
      contactKey,
      channel,
      consentStatus: 'opted_out' as const,
      consentSource: 'recipient_request',
      consentCapturedAt: now,
      suppressed: true,
      suppressionReason: reason,
      updatedAt: now,
    };
    if (this.useMemoryFallback || !this.db || !this.pool) {
      this.memoryFallback.outreachControls[contactKey] = record;
      return record;
    }
    await this.pool.query(
      `INSERT INTO outreach_contact_controls (contact_key, channel, consent_status, consent_source, consent_captured_at, suppressed, suppression_reason, updated_at)
       VALUES ($1, $2, 'opted_out', 'recipient_request', $3, TRUE, $4, $3)
       ON CONFLICT (contact_key) DO UPDATE SET channel = EXCLUDED.channel, consent_status = 'opted_out', consent_source = 'recipient_request', consent_captured_at = EXCLUDED.consent_captured_at, suppressed = TRUE, suppression_reason = EXCLUDED.suppression_reason, updated_at = EXCLUDED.updated_at`,
      [contactKey, channel, now, reason]
    );
    return record;
  }

  async hasRecentOutreach(contactKey: string, since: string): Promise<boolean> {
    await this.init();
    if (this.useMemoryFallback || !this.db || !this.pool) {
      return this.memoryFallback.outreachAttempts.some((attempt) => attempt.contactKey === contactKey && attempt.createdAt >= since && attempt.status !== 'failed');
    }
    const result = await this.pool.query(
      'SELECT 1 FROM outreach_attempts WHERE contact_key = $1 AND created_at >= $2 AND status <> \'failed\' LIMIT 1',
      [contactKey, since]
    );
    return result.rowCount > 0;
  }

  async claimOutreachAttempt(idempotencyKey: string, contactKey: string, leadId: string, channel: string): Promise<{ claimed: boolean; existing?: any }> {
    await this.init();
    const now = new Date().toISOString();
    if (this.useMemoryFallback || !this.db || !this.pool) {
      const existing = this.memoryFallback.outreachAttempts.find((attempt) => attempt.idempotencyKey === idempotencyKey);
      if (existing) return { claimed: false, existing };
      const attempt = { idempotencyKey, contactKey, leadId, channel, status: 'simulated', createdAt: now };
      this.memoryFallback.outreachAttempts.push(attempt);
      return { claimed: true, existing: attempt };
    }
    const result = await this.pool.query(
      `INSERT INTO outreach_attempts (idempotency_key, contact_key, lead_id, channel, status, created_at)
       VALUES ($1, $2, $3, $4, 'simulated', $5)
       ON CONFLICT (idempotency_key) DO NOTHING
       RETURNING idempotency_key AS "idempotencyKey", contact_key AS "contactKey", lead_id AS "leadId", channel, status, created_at AS "createdAt"`,
      [idempotencyKey, contactKey, leadId, channel, now]
    );
    if (result.rowCount) return { claimed: true, existing: result.rows[0] };
    const existing = await this.pool.query('SELECT idempotency_key AS "idempotencyKey", contact_key AS "contactKey", lead_id AS "leadId", channel, status, created_at AS "createdAt" FROM outreach_attempts WHERE idempotency_key = $1 LIMIT 1', [idempotencyKey]);
    return { claimed: false, existing: existing.rows[0] };
  }

  /** Claims an outreach idempotency key and moves the lead to sent atomically. */
  async claimAndMarkOutreachSent(idempotencyKey: string, contactKey: string, leadId: string, channel: string, extra: Partial<LeadRecord>): Promise<{ claimed: boolean; transitioned: boolean; blocked?: 'suppressed' | 'cooldown'; existing?: any; updated?: LeadRecord | null }> {
    await this.init();
    const now = new Date().toISOString();
    if (this.useMemoryFallback || !this.db || !this.pool) {
      const existing = this.memoryFallback.outreachAttempts.find((attempt) => attempt.idempotencyKey === idempotencyKey);
      if (existing) return { claimed: false, transitioned: false, existing };
      const control = this.memoryFallback.outreachControls[contactKey];
      if (control?.suppressed) return { claimed: false, transitioned: false, blocked: 'suppressed' };
      const cutoff = Date.now() - 30 * 24 * 60 * 60 * 1000;
      if (this.memoryFallback.outreachAttempts.some((attempt) => attempt.contactKey === contactKey && attempt.status !== 'failed' && new Date(attempt.createdAt).getTime() >= cutoff)) {
        return { claimed: false, transitioned: false, blocked: 'cooldown' };
      }
      const lead = this.memoryFallback.leads[leadId];
      if (!lead || lead.status !== 'approved') return { claimed: false, transitioned: false };
      const attempt = { idempotencyKey, contactKey, leadId, channel, status: 'simulated', createdAt: now };
      this.memoryFallback.outreachAttempts.push(attempt);
      const updated = { ...lead, ...extra, status: 'sent' as LeadStatus, updatedAt: now };
      this.memoryFallback.leads[leadId] = updated;
      this.memoryFallback.statusTransitions.push({ id: `transition_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`, leadId, fromStatus: 'approved', toStatus: 'sent', source: 'outreach_send', metadata: extra as Record<string, unknown>, changedAt: now });
      return { claimed: true, transitioned: true, existing: attempt, updated };
    }

    const result = await this.db.transaction(async (tx) => {
      // Re-check inside the transaction. The preflight check in the HTTP
      // handler is advisory; this is the send-time safety boundary.
      const controlRows = await tx.execute(sql`
        SELECT suppressed
        FROM outreach_contact_controls
        WHERE contact_key = ${contactKey}
        FOR UPDATE
      `);
      if ((controlRows as any).rows?.[0]?.suppressed === true) {
        return { claimed: false, transitioned: false, blocked: 'suppressed' as const };
      }
      const cutoff = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString();
      const recentRows = await tx.execute(sql`
        SELECT 1
        FROM outreach_attempts
        WHERE contact_key = ${contactKey}
          AND created_at >= ${cutoff}
          AND status <> 'failed'
        LIMIT 1
      `);
      if ((recentRows as any).rows?.length) {
        return { claimed: false, transitioned: false, blocked: 'cooldown' as const };
      }
      const claim = await tx.insert(outreachAttempts).values({
        idempotencyKey,
        contactKey,
        leadId,
        channel,
        status: 'simulated',
        createdAt: now,
      }).onConflictDoNothing().returning();
      if (!claim.length) {
        const existing = await tx.select().from(outreachAttempts).where(eq(outreachAttempts.idempotencyKey, idempotencyKey)).limit(1);
        return { claimed: false, transitioned: false, existing: existing[0] };
      }
      const leadRows = await tx.select().from(leads).where(and(eq(leads.id, leadId), eq(leads.status, 'approved'))).limit(1);
      if (!leadRows.length) {
        await tx.delete(outreachAttempts).where(eq(outreachAttempts.idempotencyKey, idempotencyKey));
        return { claimed: false, transitioned: false };
      }
      const changed = await tx.update(leads).set({ status: 'sent', updatedAt: now, ...(extra || {}) as any }).where(and(eq(leads.id, leadId), eq(leads.status, 'approved'))).returning({ id: leads.id });
      if (!changed.length) {
        await tx.delete(outreachAttempts).where(eq(outreachAttempts.idempotencyKey, idempotencyKey));
        return { claimed: false, transitioned: false };
      }
      await tx.insert(leadStatusTransitions).values({
        id: `transition_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
        leadId,
        fromStatus: 'approved',
        toStatus: 'sent',
        source: 'outreach_send',
        metadata: extra as Record<string, unknown>,
        changedAt: now,
      });
      return { claimed: true, transitioned: true, existing: claim[0] };
    });
    return { ...result, updated: result.transitioned ? await this.getLead(leadId) : undefined };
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
      return results.map((row) => { const l = validatePersistedLead(row); return ({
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
        manualOutreachAsset: l.manualOutreachAsset || undefined,
        outreachBundle: l.outreachBundle || undefined,
        salesOutcome: l.salesOutcome || undefined,
        approvedAt: l.approvedAt,
        sentAt: l.sentAt,
        deliveryStatus: (l as any).deliveryStatus || 'not_sent',
        deliveryAttemptKey: (l as any).deliveryAttemptKey || null,
        rejectedAt: l.rejectedAt,
        errorMessage: l.errorMessage,
        createdAt: l.createdAt,
        updatedAt: l.updatedAt,
      }); });
    } catch (err: any) {
      logger.error({ err: err.message }, 'Error listing leads from PostgreSQL');
      throw new Error(`Lead listing failed: ${err.message}`);
    }
  }

  async saveTemporalSnapshot(snapshot: TemporalSnapshot): Promise<TemporalSnapshot> {
    await this.init();
    if (this.useMemoryFallback || !this.pool) {
      this.memoryFallback.temporalSnapshots.push(snapshot);
      return snapshot;
    }
    await this.pool.query(
      `INSERT INTO temporal_snapshots (id, lead_id, captured_at, source, facts)
       VALUES ($1,$2,$3,$4,$5)
       ON CONFLICT (id) DO NOTHING`,
      [snapshot.id, snapshot.leadId, snapshot.capturedAt, snapshot.source, snapshot.facts]
    );
    return snapshot;
  }

  async getLatestTemporalSnapshot(leadId: string): Promise<TemporalSnapshot | null> {
    await this.init();
    if (this.useMemoryFallback || !this.pool) {
      return this.memoryFallback.temporalSnapshots
        .filter((snapshot) => snapshot.leadId === leadId)
        .sort((a, b) => Date.parse(b.capturedAt) - Date.parse(a.capturedAt))[0] || null;
    }
    const result = await this.pool.query(
      `SELECT id, lead_id AS "leadId", captured_at AS "capturedAt", source, facts
       FROM temporal_snapshots WHERE lead_id = $1 ORDER BY captured_at DESC LIMIT 1`,
      [leadId]
    );
    return result.rows[0] || null;
  }

  async createTemporalTrigger(trigger: TemporalTrigger): Promise<TemporalTrigger> {
    await this.init();
    if (this.useMemoryFallback || !this.pool) {
      this.memoryFallback.temporalTriggers.push(trigger);
      return trigger;
    }
    await this.pool.query(
      `INSERT INTO temporal_triggers (id, lead_id, type, previous_value, current_value, confidence, detected_at, expires_at, evidence, status)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
      [trigger.id, trigger.leadId, trigger.type, trigger.previousValue, trigger.currentValue, trigger.confidence, trigger.detectedAt, trigger.expiresAt, trigger.evidence, trigger.status]
    );
    return trigger;
  }

  async listTemporalTriggers(leadId?: string): Promise<TemporalTrigger[]> {
    await this.init();
    if (this.useMemoryFallback || !this.pool) {
      return this.memoryFallback.temporalTriggers.filter((trigger) => !leadId || trigger.leadId === leadId);
    }
    const result = leadId
      ? await this.pool.query(`SELECT id, lead_id AS "leadId", type, previous_value AS "previousValue", current_value AS "currentValue", confidence, detected_at AS "detectedAt", expires_at AS "expiresAt", evidence, status FROM temporal_triggers WHERE lead_id = $1 ORDER BY detected_at DESC`, [leadId])
      : await this.pool.query(`SELECT id, lead_id AS "leadId", type, previous_value AS "previousValue", current_value AS "currentValue", confidence, detected_at AS "detectedAt", expires_at AS "expiresAt", evidence, status FROM temporal_triggers ORDER BY detected_at DESC`);
    return result.rows as TemporalTrigger[];
  }

  async listLeadsDueForTemporalMonitoring(limit = 25): Promise<LeadRecord[]> {
    const leads = await this.listLeads();
    const now = Date.now();
    const due: LeadRecord[] = [];
    const excludedStatuses = new Set<LeadStatus>(['found', 'enriching', 'failed', 'rejected']);
    for (const lead of leads) {
      // Monitoring is for real, sufficiently processed prospects. A synthetic
      // fixture, an incomplete lead, or a lead with no refreshable web/social
      // source would only create a misleading snapshot without checking
      // anything new.
      // Google review refresh is deliberately limited to P1/P2. P3/P4 leads
      // retain their discovery-time review evidence but do not consume Apify
      // credits during monitoring.
      if (lead.priority !== 'P1' && lead.priority !== 'P2') continue;
      const hasRefreshableSource = Boolean(lead.raw.googleMapsUrl);
      if (lead.isSynthetic || excludedStatuses.has(lead.status) || !hasRefreshableSource) continue;
      const latest = await this.getLatestTemporalSnapshot(lead.id);
      const p1Days = Math.max(1, Number(process.env.TEMPORAL_MONITOR_P1_INTERVAL_DAYS || 7));
      const p2Days = Math.max(p1Days, Number(process.env.TEMPORAL_MONITOR_P2_INTERVAL_DAYS || 30));
      const days = lead.priority === 'P1' || (lead.finalScore || lead.raw.salesValueScore || 0) >= 80
        ? p1Days
        : p2Days;
      if (!latest || now - Date.parse(latest.capturedAt) >= days * 86400000) due.push(lead);
      if (due.length >= Math.max(1, Math.min(limit, 100))) break;
    }
    return due;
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
        executionId: event.executionId || null,
        latencyMs: event.latencyMs ?? null,
        inputTokens: event.inputTokens ?? null,
        outputTokens: event.outputTokens ?? null,
        costUsd: event.costUsd ?? null,
        provider: event.provider || null,
        model: event.model || null,
        timestamp: event.timestamp,
      });
      return event;
    } catch (err: any) {
      logger.error({ err: err.message, eventId: event.id }, 'Error adding trace event to PostgreSQL');
      if (process.env.NODE_ENV === 'production') this.throwOnProductionPersistenceFailure('Trace event persistence', err);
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
          executionId: e.executionId || undefined,
          latencyMs: e.latencyMs ?? undefined,
          inputTokens: e.inputTokens ?? undefined,
          outputTokens: e.outputTokens ?? undefined,
          costUsd: e.costUsd ?? undefined,
          provider: e.provider || undefined,
          model: e.model || undefined,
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
    this.memoryFallback = { runs: {}, leads: {}, events: [], identities: {}, outreachControls: {}, outreachAttempts: [], agentTelemetry: [], costLedger: [], statusTransitions: [], runRequests: {}, runLeases: {}, leadStageClaims: {}, humanReviews: [], truthClaims: {}, temporalSnapshots: [], temporalTriggers: [] };
    if (this.db) {
      try {
        await this.pool?.query('DELETE FROM outreach_attempts');
        await this.pool?.query('DELETE FROM outreach_contact_controls');
        await this.pool?.query('DELETE FROM agent_telemetry');
        await this.pool?.query('DELETE FROM cost_ledger');
        await this.pool?.query('DELETE FROM lead_status_transitions');
        await this.pool?.query('DELETE FROM run_leases');
        await this.pool?.query('DELETE FROM lead_stage_claims');
        await this.pool?.query('DELETE FROM run_requests');
        await this.pool?.query('DELETE FROM human_reviews');
        await this.pool?.query('DELETE FROM lead_truth_claims');
        await this.pool?.query('DELETE FROM temporal_triggers');
        await this.pool?.query('DELETE FROM temporal_snapshots');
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
