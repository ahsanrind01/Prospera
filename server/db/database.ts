import { drizzle } from 'drizzle-orm/node-postgres';
import { eq, desc, and, sql, inArray } from 'drizzle-orm';
import pg from 'pg';
import dotenv from 'dotenv';
import { randomUUID } from 'node:crypto';
import {
  runs,
  leads,
  traceEvents,
  leadIdentities,
  leadStatusTransitions,
  leadTruthClaims,
  outreachAttempts,
  leadSignals,
  offerAssessments,
  clients,
  clientChannels,
  clientServices,
  clientResources,
  clientKnowledge,
  conversations,
  messages,
  bookings,
  inboundEvents,
  escalations,
  demoAgents,
  proofAssets,
  reviewRequests,
  reviewResponses,
  campaigns,
  campaignRecipients,
  calibrationReports,
  signalWeightOverrides,
  caseStudySnippets,
  inboundReplies,
  discoveryCells,
  reviewCache,
} from './schema';
import {
  AgentTelemetryRecord,
  CostLedgerEntry,
  HumanReviewRecord,
  LeadRecord,
  RunRecord,
  TraceEvent,
  LeadStatus,
  LeadIdentity,
  LeadTruthClaim,
  TemporalSnapshot,
  TemporalTrigger,
  ReviewCacheRecord,
  LeadGenMode,
  SignalHarvestOutput,
  OfferAssessment,
  HarvestedSignal,
  RawLeadData,
  ClientRecord,
  ClientChannelRecord,
  ClientServiceRecord,
  ClientResourceRecord,
  ClientKnowledgeRecord,
  ConversationRecord,
  MessageRecord,
  BookingRecord,
  InboundEventRecord,
  EscalationRecord,
  ClientStatus,
  AgentMode,
  ChannelPlatform,
  ChannelStatus,
  ConversationState,
  MessageDirection,
  MessageRole,
  MessageStatus,
  BookingStatus,
  KnowledgeKind,
  BusinessHours,
  ProofAssetRecord,
  DemoAgentRecord,
  DemoAgentStatus,
  ReviewRequestStatus,
  CampaignStatus,
  CalibrationReport,
  CaseStudySnippet,
  ProofFact,
  WeightProposal,
  CalibrationStat,
  MoneySignalType,
  PainSignalType,
  InboundReply,
  DiscoveryCell,
} from '../../src/types';
import { normalizeName, calculateHaversineDistance, isSyntheticPlaceId, normalizePhone, normalizeWebsiteHost, normalizeAddress } from '../../lib/leadEngine/dedupe';
import { logger } from '../../lib/core/logger';
import { assertLeadTransition } from '../../lib/leadEngine/leadStateMachine';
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

function cosineSimilarityHelper(a: number[], b: number[]): number {
  if (!a || !b || a.length !== b.length || a.length === 0) return 0;
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    normA += a[i] * a[i];
    normB += b[i] * b[i];
  }
  if (normA === 0 || normB === 0) return 0;
  return dot / (Math.sqrt(normA) * Math.sqrt(normB));
}

const connectionString =
  process.env.DATABASE_URL || 'postgresql://postgres:postgres@localhost:5432/prospera';

class DatabaseService {
  private pool: pg.Pool | null = null;
  private db: ReturnType<typeof drizzle> | null = null;
  private isInitialized = false;
  private initializationPromise: Promise<void> | null = null;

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
    reviewCache: {} as Record<string, ReviewCacheRecord>,
    leadSignals: {} as Record<string, HarvestedSignal[]>,
    offerAssessments: {} as Record<string, OfferAssessment>,
    inboundReplies: [] as InboundReply[],
    discoveryCells: {} as Record<string, DiscoveryCell>,
    // Multi-tenant client & conversation in-memory storage
    clients: {} as Record<string, ClientRecord>,
    clientChannels: {} as Record<string, ClientChannelRecord>,
    clientServices: {} as Record<string, ClientServiceRecord>,
    clientResources: {} as Record<string, ClientResourceRecord>,
    clientKnowledge: {} as Record<string, ClientKnowledgeRecord>,
    conversations: {} as Record<string, ConversationRecord>,
    messages: {} as Record<string, MessageRecord>,
    bookings: {} as Record<string, BookingRecord>,
    inboundEvents: [] as InboundEventRecord[],
    escalations: {} as Record<string, EscalationRecord>,
    demoAgents: {} as Record<string, DemoAgentRecord>,
    proofAssets: {} as Record<string, ProofAssetRecord>,
    reviewRequests: {} as Record<string, any>,
    reviewResponses: {} as Record<string, any>,
    campaigns: {} as Record<string, any>,
    campaignRecipients: {} as Record<string, any>,
    calibrationReports: {} as Record<string, CalibrationReport>,
    signalWeightOverrides: {} as Record<string, any>,
    caseStudySnippets: {} as Record<string, CaseStudySnippet>,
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
    // Initialization is lazy and awaited by every public method. Starting it
    // in the constructor created a race where the first write could fall
    // back while the first read still queried an empty PostgreSQL connection.
  }

  private async init() {
    if (this.isInitialized) return;
    if (this.initializationPromise) return this.initializationPromise;

    this.initializationPromise = this.initializePersistence();
    try {
      await this.initializationPromise;
    } finally {
      this.initializationPromise = null;
    }
  }

  private async initializePersistence() {
    if (this.isInitialized) return;

    if (process.env.USE_MEMORY_DB === 'true') {
      this.useMemoryFallback = true;
      this.isInitialized = true;
      return;
    }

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
          CREATE EXTENSION IF NOT EXISTS vector;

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

          CREATE TABLE IF NOT EXISTS review_cache (
            cache_key TEXT PRIMARY KEY,
            place_id TEXT,
            place_url TEXT NOT NULL,
            reviews JSONB NOT NULL DEFAULT '[]'::jsonb,
            rating DOUBLE PRECISION,
            review_count INTEGER,
            latest_review_at TEXT,
            fetched_at TEXT NOT NULL,
            expires_at TEXT NOT NULL,
            last_run_id TEXT,
            provider TEXT NOT NULL DEFAULT 'apify_google_maps'
          );
          CREATE INDEX IF NOT EXISTS review_cache_place_id_idx ON review_cache (place_id);
          CREATE INDEX IF NOT EXISTS review_cache_expiry_idx ON review_cache (expires_at);

          -- Lead-gen modes, money/pain signal harvest, and the offer decider.
          -- Additive only; defaults preserve the current website mode behaviour.
          ALTER TABLE runs ADD COLUMN IF NOT EXISTS mode TEXT NOT NULL DEFAULT 'reviews';
          ALTER TABLE runs ALTER COLUMN mode SET DEFAULT 'reviews';
          ALTER TABLE leads ADD COLUMN IF NOT EXISTS mode TEXT;
          ALTER TABLE leads ADD COLUMN IF NOT EXISTS money_score INTEGER;
          ALTER TABLE leads ADD COLUMN IF NOT EXISTS pain_score INTEGER;
          ALTER TABLE leads ADD COLUMN IF NOT EXISTS signal_harvest JSONB;
          ALTER TABLE leads ADD COLUMN IF NOT EXISTS offer_assessment JSONB;

          CREATE TABLE IF NOT EXISTS lead_signals (
            id TEXT PRIMARY KEY,
            lead_id TEXT NOT NULL REFERENCES leads(id),
            run_id TEXT NOT NULL REFERENCES runs(id),
            mode TEXT NOT NULL,
            kind TEXT NOT NULL,
            signal_type TEXT NOT NULL,
            strength TEXT NOT NULL,
            weight INTEGER NOT NULL,
            detail TEXT NOT NULL,
            value JSONB,
            source TEXT NOT NULL,
            source_url TEXT,
            observed_at TEXT NOT NULL,
            corroborated BOOLEAN NOT NULL DEFAULT FALSE,
            truth_claim_ids JSONB
          );
          CREATE INDEX IF NOT EXISTS lead_signals_lead_idx ON lead_signals (lead_id);
          CREATE INDEX IF NOT EXISTS lead_signals_run_type_idx ON lead_signals (run_id, signal_type);
          CREATE INDEX IF NOT EXISTS lead_signals_mode_kind_idx ON lead_signals (mode, kind);
          ALTER TABLE lead_signals ADD COLUMN IF NOT EXISTS trigger_id TEXT;
          ALTER TABLE lead_signals ADD COLUMN IF NOT EXISTS previous_value JSONB;
          ALTER TABLE lead_signals ADD COLUMN IF NOT EXISTS current_value JSONB;
          ALTER TABLE lead_signals ADD COLUMN IF NOT EXISTS expires_at TEXT;
          ALTER TABLE lead_signals ADD COLUMN IF NOT EXISTS freshness DOUBLE PRECISION;

          CREATE TABLE IF NOT EXISTS offer_assessments (
            id TEXT PRIMARY KEY,
            lead_id TEXT NOT NULL REFERENCES leads(id),
            run_id TEXT NOT NULL REFERENCES runs(id),
            mode TEXT NOT NULL,
            verdict TEXT NOT NULL,
            offer_tier TEXT,
            primary_offer TEXT NOT NULL,
            pitch_angle TEXT NOT NULL,
            proof_asset_spec JSONB,
            estimated_deal_value INTEGER,
            monthly_fee_target INTEGER,
            money_score INTEGER,
            pain_score INTEGER,
            confidence INTEGER,
            gate_results JSONB,
            reasoning TEXT,
            created_at TEXT NOT NULL
          );
          CREATE INDEX IF NOT EXISTS offer_assessments_lead_idx ON offer_assessments (lead_id);
          CREATE INDEX IF NOT EXISTS offer_assessments_run_verdict_idx ON offer_assessments (run_id, verdict);
          CREATE INDEX IF NOT EXISTS offer_assessments_mode_tier_idx ON offer_assessments (mode, offer_tier);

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
          ALTER TABLE leads ADD COLUMN IF NOT EXISTS disposition TEXT;
          ALTER TABLE leads ADD COLUMN IF NOT EXISTS contactability_grade TEXT;
          ALTER TABLE leads ADD COLUMN IF NOT EXISTS contact_routes JSONB;
          ALTER TABLE leads ADD COLUMN IF NOT EXISTS next_review_at TEXT;
          ALTER TABLE leads ADD COLUMN IF NOT EXISTS current_trigger TEXT;
          CREATE TABLE IF NOT EXISTS lead_change_events (
            id TEXT PRIMARY KEY,
            lead_id TEXT NOT NULL REFERENCES leads(id),
            run_id TEXT NOT NULL REFERENCES runs(id),
            change_type TEXT NOT NULL,
            previous_value JSONB,
            current_value JSONB,
            observed_at TEXT NOT NULL,
            source TEXT NOT NULL,
            created_at TEXT NOT NULL
          );
          CREATE INDEX IF NOT EXISTS lead_change_events_lead_time_idx ON lead_change_events (lead_id, observed_at DESC);
          CREATE INDEX IF NOT EXISTS lead_change_events_run_type_idx ON lead_change_events (run_id, change_type);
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

          ALTER TABLE temporal_snapshots ADD COLUMN IF NOT EXISTS identity_id TEXT REFERENCES lead_identities(id);
          CREATE INDEX IF NOT EXISTS temporal_snapshots_identity_time_idx ON temporal_snapshots (identity_id, captured_at DESC);
          ALTER TABLE temporal_triggers ADD COLUMN IF NOT EXISTS identity_id TEXT REFERENCES lead_identities(id);
          CREATE INDEX IF NOT EXISTS temporal_triggers_identity_status_idx ON temporal_triggers (identity_id, status, detected_at DESC);

          ALTER TABLE leads ADD COLUMN IF NOT EXISTS identity_confidence INTEGER;
          ALTER TABLE leads ADD COLUMN IF NOT EXISTS commercial_fit INTEGER;
          ALTER TABLE leads ADD COLUMN IF NOT EXISTS pain_evidence INTEGER;
          ALTER TABLE leads ADD COLUMN IF NOT EXISTS contactability TEXT;
          ALTER TABLE leads ADD COLUMN IF NOT EXISTS nurture_reason TEXT;
          ALTER TABLE leads ADD COLUMN IF NOT EXISTS recheck_after TEXT;
          CREATE INDEX IF NOT EXISTS leads_disposition_idx ON leads (disposition, pain_evidence);
          CREATE INDEX IF NOT EXISTS leads_recheck_idx ON leads (disposition, recheck_after);
          UPDATE leads
          SET identity_confidence = CASE WHEN scoring->>'identityConfidence' ~ '^[0-9]+$' THEN (scoring->>'identityConfidence')::integer ELSE identity_confidence END,
              commercial_fit = CASE WHEN scoring->>'commercialFit' ~ '^[0-9]+$' THEN (scoring->>'commercialFit')::integer ELSE commercial_fit END,
              pain_evidence = CASE WHEN scoring->>'painEvidence' ~ '^[0-9]+$' THEN (scoring->>'painEvidence')::integer ELSE pain_evidence END,
              contactability = COALESCE(contactability, NULLIF(scoring->>'contactability', '')),
              nurture_reason = COALESCE(nurture_reason, scoring->>'nurtureReason'),
              recheck_after = COALESCE(recheck_after, scoring->>'recheckAfter')
          WHERE scoring IS NOT NULL;

          CREATE TABLE IF NOT EXISTS inbound_replies (
            id TEXT PRIMARY KEY,
            lead_id TEXT REFERENCES leads(id),
            run_id TEXT,
            message_text TEXT NOT NULL,
            channel TEXT NOT NULL DEFAULT 'email',
            sender_contact TEXT,
            category TEXT NOT NULL,
            confidence DOUBLE PRECISION NOT NULL DEFAULT 0.9,
            sentiment TEXT NOT NULL DEFAULT 'neutral',
            extracted_intent TEXT,
            requires_human_review BOOLEAN NOT NULL DEFAULT FALSE,
            sla_target_at TEXT,
            status TEXT NOT NULL DEFAULT 'pending',
            handled_by TEXT,
            handled_at TEXT,
            action_taken TEXT,
            notes TEXT,
            created_at TEXT NOT NULL
          );
          CREATE INDEX IF NOT EXISTS inbound_replies_status_sla_idx ON inbound_replies (status, sla_target_at);
          CREATE INDEX IF NOT EXISTS inbound_replies_lead_idx ON inbound_replies (lead_id);
          CREATE INDEX IF NOT EXISTS inbound_replies_category_idx ON inbound_replies (category);
          ALTER TABLE inbound_replies ADD COLUMN IF NOT EXISTS urgency TEXT;
          ALTER TABLE inbound_replies ADD COLUMN IF NOT EXISTS extracted_facts JSONB;
          ALTER TABLE inbound_replies ADD COLUMN IF NOT EXISTS received_at TEXT;
          ALTER TABLE inbound_replies ADD COLUMN IF NOT EXISTS responded_at TEXT;

          CREATE TABLE IF NOT EXISTS discovery_cells (
            id TEXT PRIMARY KEY,
            category TEXT NOT NULL,
            city TEXT NOT NULL,
            country TEXT NOT NULL DEFAULT '',
            estimated_supply INTEGER NOT NULL DEFAULT 250,
            exhausted BOOLEAN NOT NULL DEFAULT FALSE,
            last_run_at TEXT,
            next_eligible_at TEXT,
            total_leads_discovered INTEGER NOT NULL DEFAULT 0,
            total_contacted INTEGER NOT NULL DEFAULT 0,
            cooldown_days INTEGER NOT NULL DEFAULT 14,
            market_cap_90d INTEGER NOT NULL DEFAULT 250,
            walk_count INTEGER NOT NULL DEFAULT 0,
            outreach_90d INTEGER NOT NULL DEFAULT 0,
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL
          );
          CREATE UNIQUE INDEX IF NOT EXISTS discovery_cells_cat_city_country_idx ON discovery_cells (category, city, country);
          CREATE INDEX IF NOT EXISTS discovery_cells_next_eligible_idx ON discovery_cells (next_eligible_at);

          CREATE TABLE IF NOT EXISTS schema_migrations (
            version TEXT PRIMARY KEY,
            applied_at TEXT NOT NULL
          );
          INSERT INTO schema_migrations (version, applied_at)
          VALUES
            ('2026-08-18-db-hardening-v1', NOW()::TEXT),
            ('2026-08-18-lead-state-machine-v1', NOW()::TEXT),
            ('2026-08-26-temporal-identity-continuity-v1', NOW()::TEXT),
            ('2026-08-26-inbound-replies-sla-v1', NOW()::TEXT),
            ('2026-08-26-discovery-cells-v1', NOW()::TEXT)
          ON CONFLICT (version) DO NOTHING;

          -- Multi-tenant client layer & conversation engine tables
          CREATE TABLE IF NOT EXISTS clients (
            id TEXT PRIMARY KEY,
            business_name TEXT NOT NULL,
            category TEXT NOT NULL,
            city TEXT NOT NULL,
            country TEXT NOT NULL DEFAULT '',
            timezone TEXT NOT NULL,
            locale TEXT NOT NULL DEFAULT 'ur-PK',
            status TEXT NOT NULL DEFAULT 'trial',
            plan_tier TEXT,
            monthly_fee INTEGER,
            agent_mode TEXT NOT NULL DEFAULT 'assist',
            source_lead_id TEXT REFERENCES leads(id),
            escalation_phone TEXT,
            escalation_email TEXT,
            business_hours JSONB,
            notes TEXT,
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL
          );
          CREATE INDEX IF NOT EXISTS clients_status_idx ON clients (status);
          CREATE INDEX IF NOT EXISTS clients_source_lead_id_idx ON clients (source_lead_id);

          CREATE TABLE IF NOT EXISTS client_channels (
            id TEXT PRIMARY KEY,
            client_id TEXT NOT NULL REFERENCES clients(id),
            platform TEXT NOT NULL,
            external_id TEXT NOT NULL,
            display_name TEXT,
            credentials_encrypted TEXT NOT NULL,
            webhook_verify_token TEXT,
            status TEXT NOT NULL DEFAULT 'pending',
            last_inbound_at TEXT,
            last_outbound_at TEXT,
            last_error_at TEXT,
            last_error TEXT,
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL
          );
          CREATE UNIQUE INDEX IF NOT EXISTS client_channels_platform_external_id_unique_idx ON client_channels (platform, external_id);
          CREATE INDEX IF NOT EXISTS client_channels_client_id_idx ON client_channels (client_id);

          CREATE TABLE IF NOT EXISTS client_services (
            id TEXT PRIMARY KEY,
            client_id TEXT NOT NULL REFERENCES clients(id),
            name TEXT NOT NULL,
            description TEXT,
            duration_minutes INTEGER NOT NULL,
            price INTEGER,
            currency TEXT NOT NULL DEFAULT 'USD',
            deposit_required INTEGER,
            is_active BOOLEAN NOT NULL DEFAULT TRUE,
            sort_order INTEGER,
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL
          );
          CREATE INDEX IF NOT EXISTS client_services_client_id_is_active_idx ON client_services (client_id, is_active);
          ALTER TABLE client_services ALTER COLUMN currency SET DEFAULT 'USD';

          CREATE TABLE IF NOT EXISTS client_resources (
            id TEXT PRIMARY KEY,
            client_id TEXT NOT NULL REFERENCES clients(id),
            name TEXT NOT NULL,
            type TEXT NOT NULL,
            working_hours JSONB,
            is_active BOOLEAN NOT NULL DEFAULT TRUE,
            created_at TEXT NOT NULL
          );
          CREATE INDEX IF NOT EXISTS client_resources_client_id_is_active_idx ON client_resources (client_id, is_active);

          CREATE TABLE IF NOT EXISTS client_knowledge (
            id TEXT PRIMARY KEY,
            client_id TEXT NOT NULL REFERENCES clients(id),
            kind TEXT NOT NULL,
            title TEXT,
            body TEXT NOT NULL,
            structured JSONB,
            language TEXT NOT NULL DEFAULT 'ur',
            is_active BOOLEAN NOT NULL DEFAULT TRUE,
            version INTEGER NOT NULL DEFAULT 1,
            embedding VECTOR(768),
            embedding_model TEXT,
            source_type TEXT NOT NULL DEFAULT 'operator',
            updated_by TEXT,
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL
          );
          CREATE INDEX IF NOT EXISTS client_knowledge_client_id_is_active_idx ON client_knowledge (client_id, is_active);
          CREATE INDEX IF NOT EXISTS client_knowledge_client_id_kind_idx ON client_knowledge (client_id, kind);

          CREATE TABLE IF NOT EXISTS conversations (
            id TEXT PRIMARY KEY,
            client_id TEXT NOT NULL REFERENCES clients(id),
            channel_id TEXT NOT NULL REFERENCES client_channels(id),
            platform TEXT NOT NULL,
            customer_external_id TEXT NOT NULL,
            customer_name TEXT,
            customer_phone TEXT,
            locale TEXT,
            state TEXT NOT NULL DEFAULT 'new',
            detected_intent TEXT,
            assigned_to TEXT,
            first_inbound_at TEXT,
            first_response_at TEXT,
            last_inbound_at TEXT,
            last_outbound_at TEXT,
            human_takeover_at TEXT,
            service_window_expires_at TEXT,
            escalation_count INTEGER NOT NULL DEFAULT 0,
            message_count INTEGER NOT NULL DEFAULT 0,
            closed_at TEXT,
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL
          );
          CREATE UNIQUE INDEX IF NOT EXISTS conversations_channel_id_customer_external_id_unique_idx ON conversations (channel_id, customer_external_id);
          CREATE INDEX IF NOT EXISTS conversations_client_id_state_idx ON conversations (client_id, state);
          CREATE INDEX IF NOT EXISTS conversations_client_id_last_inbound_at_idx ON conversations (client_id, last_inbound_at);

          CREATE TABLE IF NOT EXISTS messages (
            id TEXT PRIMARY KEY,
            conversation_id TEXT NOT NULL REFERENCES conversations(id),
            client_id TEXT NOT NULL REFERENCES clients(id),
            direction TEXT NOT NULL,
            platform TEXT NOT NULL,
            external_message_id TEXT,
            role TEXT NOT NULL,
            content_type TEXT NOT NULL DEFAULT 'text',
            body TEXT,
            media_url TEXT,
            tool_calls JSONB,
            grounded_facts JSONB,
            status TEXT NOT NULL DEFAULT 'received',
            approved_by TEXT,
            approved_at TEXT,
            sent_at TEXT,
            failure_reason TEXT,
            latency_ms INTEGER,
            created_at TEXT NOT NULL
          );
          CREATE UNIQUE INDEX IF NOT EXISTS messages_platform_external_message_id_unique_idx ON messages (platform, external_message_id);
          CREATE INDEX IF NOT EXISTS messages_conversation_id_created_at_idx ON messages (conversation_id, created_at);
          CREATE INDEX IF NOT EXISTS messages_client_id_status_idx ON messages (client_id, status);

          CREATE TABLE IF NOT EXISTS bookings (
            id TEXT PRIMARY KEY,
            client_id TEXT NOT NULL REFERENCES clients(id),
            conversation_id TEXT REFERENCES conversations(id),
            service_id TEXT NOT NULL REFERENCES client_services(id),
            resource_id TEXT REFERENCES client_resources(id),
            customer_name TEXT,
            customer_phone TEXT,
            start_at TEXT NOT NULL,
            end_at TEXT NOT NULL,
            status TEXT NOT NULL DEFAULT 'held',
            hold_expires_at TEXT,
            price_quoted INTEGER,
            source TEXT NOT NULL DEFAULT 'ai_agent',
            notes TEXT,
            cancelled_reason TEXT,
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL
          );
          CREATE UNIQUE INDEX IF NOT EXISTS bookings_resource_id_start_at_unique_idx ON bookings (resource_id, start_at);
          CREATE INDEX IF NOT EXISTS bookings_client_id_start_at_idx ON bookings (client_id, start_at);
          CREATE INDEX IF NOT EXISTS bookings_client_id_status_idx ON bookings (client_id, status);
          CREATE INDEX IF NOT EXISTS bookings_conversation_id_idx ON bookings (conversation_id);

          CREATE TABLE IF NOT EXISTS inbound_events (
            id TEXT PRIMARY KEY,
            platform TEXT NOT NULL,
            external_event_id TEXT NOT NULL,
            signature_verified BOOLEAN NOT NULL,
            channel_external_id TEXT,
            payload JSONB NOT NULL,
            status TEXT NOT NULL DEFAULT 'queued',
            attempts INTEGER NOT NULL DEFAULT 0,
            last_error TEXT,
            received_at TEXT NOT NULL,
            processed_at TEXT
          );
          CREATE UNIQUE INDEX IF NOT EXISTS inbound_events_platform_external_event_id_unique_idx ON inbound_events (platform, external_event_id);
          CREATE INDEX IF NOT EXISTS inbound_events_status_received_at_idx ON inbound_events (status, received_at);

          CREATE TABLE IF NOT EXISTS escalations (
            id TEXT PRIMARY KEY,
            client_id TEXT NOT NULL REFERENCES clients(id),
            conversation_id TEXT NOT NULL REFERENCES conversations(id),
            reason TEXT NOT NULL,
            triggered_by TEXT NOT NULL,
            resolved_at TEXT,
            resolved_by TEXT,
            created_at TEXT NOT NULL
          );
          CREATE INDEX IF NOT EXISTS escalations_client_id_resolved_at_idx ON escalations (client_id, resolved_at);

          -- Operator Console, Proof, Reviews, Campaigns, Calibration additions
          ALTER TABLE clients ADD COLUMN IF NOT EXISTS is_demo BOOLEAN DEFAULT FALSE NOT NULL;
          CREATE INDEX IF NOT EXISTS clients_is_demo_status_idx ON clients (is_demo, status);

          CREATE TABLE IF NOT EXISTS demo_agents (
            id TEXT PRIMARY KEY,
            lead_id TEXT NOT NULL REFERENCES leads(id),
            demo_client_id TEXT NOT NULL REFERENCES clients(id),
            slug TEXT NOT NULL,
            status TEXT NOT NULL DEFAULT 'published',
            business_name_snapshot TEXT NOT NULL,
            service_count INTEGER NOT NULL DEFAULT 0,
            knowledge_count INTEGER NOT NULL DEFAULT 0,
            view_count INTEGER NOT NULL DEFAULT 0,
            visitor_session_count INTEGER NOT NULL DEFAULT 0,
            message_count INTEGER NOT NULL DEFAULT 0,
            reached_booking_intent BOOLEAN NOT NULL DEFAULT FALSE,
            first_viewed_at TEXT,
            last_viewed_at TEXT,
            expires_at TEXT NOT NULL,
            created_at TEXT NOT NULL
          );
          CREATE UNIQUE INDEX IF NOT EXISTS demo_agents_slug_unique_idx ON demo_agents (slug);
          CREATE INDEX IF NOT EXISTS demo_agents_lead_id_idx ON demo_agents (lead_id);
          CREATE INDEX IF NOT EXISTS demo_agents_status_expires_at_idx ON demo_agents (status, expires_at);

          CREATE TABLE IF NOT EXISTS proof_assets (
            id TEXT PRIMARY KEY,
            lead_id TEXT NOT NULL REFERENCES leads(id),
            mode TEXT NOT NULL,
            asset_type TEXT NOT NULL,
            slug TEXT NOT NULL,
            status TEXT NOT NULL DEFAULT 'published',
            headline TEXT NOT NULL,
            facts JSONB NOT NULL,
            html TEXT NOT NULL,
            view_count INTEGER NOT NULL DEFAULT 0,
            first_viewed_at TEXT,
            last_viewed_at TEXT,
            expires_at TEXT NOT NULL,
            created_at TEXT NOT NULL
          );
          CREATE UNIQUE INDEX IF NOT EXISTS proof_assets_slug_unique_idx ON proof_assets (slug);
          CREATE INDEX IF NOT EXISTS proof_assets_lead_id_idx ON proof_assets (lead_id);
          CREATE INDEX IF NOT EXISTS proof_assets_status_expires_at_idx ON proof_assets (status, expires_at);

          CREATE TABLE IF NOT EXISTS review_requests (
            id TEXT PRIMARY KEY,
            client_id TEXT NOT NULL REFERENCES clients(id),
            booking_id TEXT REFERENCES bookings(id),
            conversation_id TEXT REFERENCES conversations(id),
            customer_phone TEXT NOT NULL,
            status TEXT NOT NULL DEFAULT 'queued',
            channel TEXT NOT NULL DEFAULT 'whatsapp',
            message_id TEXT REFERENCES messages(id),
            public_review_url TEXT NOT NULL,
            private_feedback_url TEXT NOT NULL,
            sent_at TEXT,
            clicked_at TEXT,
            completed_at TEXT,
            failure_reason TEXT,
            created_at TEXT NOT NULL
          );
          CREATE UNIQUE INDEX IF NOT EXISTS review_requests_client_phone_booking_unique_idx ON review_requests (client_id, customer_phone, booking_id);
          CREATE INDEX IF NOT EXISTS review_requests_client_id_status_idx ON review_requests (client_id, status);

          CREATE TABLE IF NOT EXISTS review_responses (
            id TEXT PRIMARY KEY,
            client_id TEXT NOT NULL REFERENCES clients(id),
            external_review_id TEXT,
            review_rating INTEGER NOT NULL,
            review_text TEXT NOT NULL,
            draft_response TEXT NOT NULL,
            status TEXT NOT NULL DEFAULT 'drafted',
            approved_by TEXT,
            approved_at TEXT,
            posted_at TEXT,
            post_method TEXT NOT NULL DEFAULT 'manual',
            created_at TEXT NOT NULL
          );
          CREATE INDEX IF NOT EXISTS review_responses_client_id_status_idx ON review_responses (client_id, status);

          CREATE TABLE IF NOT EXISTS campaigns (
            id TEXT PRIMARY KEY,
            client_id TEXT NOT NULL REFERENCES clients(id),
            name TEXT NOT NULL,
            kind TEXT NOT NULL DEFAULT 'reactivation',
            status TEXT NOT NULL DEFAULT 'draft',
            template_name TEXT NOT NULL,
            template_language TEXT NOT NULL DEFAULT 'ur',
            template_variables JSONB,
            segment_definition JSONB,
            recipient_count INTEGER NOT NULL DEFAULT 0,
            estimated_cost INTEGER,
            daily_send_cap INTEGER NOT NULL DEFAULT 100,
            approved_by TEXT,
            approved_at TEXT,
            started_at TEXT,
            completed_at TEXT,
            created_at TEXT NOT NULL
          );
          CREATE INDEX IF NOT EXISTS campaigns_client_id_status_idx ON campaigns (client_id, status);

          CREATE TABLE IF NOT EXISTS campaign_recipients (
            id TEXT PRIMARY KEY,
            campaign_id TEXT NOT NULL REFERENCES campaigns(id),
            client_id TEXT NOT NULL REFERENCES clients(id),
            customer_phone TEXT NOT NULL,
            customer_name TEXT,
            status TEXT NOT NULL DEFAULT 'queued',
            message_id TEXT REFERENCES messages(id),
            sent_at TEXT,
            failure_reason TEXT,
            created_at TEXT NOT NULL
          );
          CREATE UNIQUE INDEX IF NOT EXISTS campaign_recipients_campaign_phone_unique_idx ON campaign_recipients (campaign_id, customer_phone);
          CREATE INDEX IF NOT EXISTS campaign_recipients_campaign_id_status_idx ON campaign_recipients (campaign_id, status);

          CREATE TABLE IF NOT EXISTS calibration_reports (
            id TEXT PRIMARY KEY,
            generated_at TEXT NOT NULL,
            window_start TEXT NOT NULL,
            window_end TEXT NOT NULL,
            stats JSONB NOT NULL,
            proposals JSONB NOT NULL,
            deal_value_mae REAL,
            status TEXT NOT NULL DEFAULT 'proposed',
            applied_at TEXT,
            applied_by TEXT,
            created_at TEXT NOT NULL
          );
          CREATE INDEX IF NOT EXISTS calibration_reports_status_generated_at_idx ON calibration_reports (status, generated_at);

          CREATE TABLE IF NOT EXISTS signal_weight_overrides (
            id TEXT PRIMARY KEY,
            signal_type TEXT NOT NULL,
            weight INTEGER NOT NULL,
            version INTEGER NOT NULL,
            source_report_id TEXT REFERENCES calibration_reports(id),
            applied_by TEXT NOT NULL,
            applied_at TEXT NOT NULL,
            is_active BOOLEAN NOT NULL DEFAULT TRUE,
            created_at TEXT NOT NULL
          );
          CREATE INDEX IF NOT EXISTS signal_weight_overrides_signal_type_is_active_idx ON signal_weight_overrides (signal_type, is_active);
          CREATE INDEX IF NOT EXISTS signal_weight_overrides_version_idx ON signal_weight_overrides (version);

          CREATE TABLE IF NOT EXISTS case_study_snippets (
            id TEXT PRIMARY KEY,
            client_id TEXT NOT NULL REFERENCES clients(id),
            category TEXT NOT NULL,
            city TEXT NOT NULL,
            anonymised_label TEXT NOT NULL,
            metric_sentence TEXT NOT NULL,
            window_start TEXT NOT NULL,
            window_end TEXT NOT NULL,
            approved_by TEXT,
            approved_at TEXT,
            is_active BOOLEAN NOT NULL DEFAULT FALSE,
            created_at TEXT NOT NULL
          );
          CREATE INDEX IF NOT EXISTS case_study_snippets_category_city_is_active_idx ON case_study_snippets (category, city, is_active);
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
        mode: run.mode || 'website',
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

  /**
   * Removes a run that was created only as an idempotency-claim placeholder.
   * This is used when a concurrent request already owns the same key; no
   * pipeline work or child rows have been created for the placeholder.
   */
  async deleteRun(runId: string): Promise<void> {
    await this.init();
    if (this.useMemoryFallback || !this.db || !this.pool) {
      delete this.memoryFallback.runs[runId];
      return;
    }
    await this.pool.query('DELETE FROM runs WHERE id = $1', [runId]);
  }

  async claimRunRequest(key: string, runId: string): Promise<{ claimed: boolean; runId: string }> {
    await this.init();
    if (this.useMemoryFallback || !this.db || !this.pool) {
      const existing = this.memoryFallback.runRequests[key];
      if (existing) {
        const existingRun = this.memoryFallback.runs[existing];
        if (existingRun && (existingRun.status === 'failed' || existingRun.status === 'cancelled')) {
          this.memoryFallback.runRequests[key] = runId;
          return { claimed: true, runId };
        }
        return { claimed: false, runId: existing };
      }
      this.memoryFallback.runRequests[key] = runId;
      return { claimed: true, runId };
    }
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const now = new Date().toISOString();
      const result = await client.query(
        `INSERT INTO run_requests (idempotency_key, run_id, created_at)
         VALUES ($1, $2, $3) ON CONFLICT (idempotency_key) DO NOTHING RETURNING run_id`,
        [key, runId, now]
      );
      if (result.rowCount) {
        await client.query('COMMIT');
        return { claimed: true, runId };
      }

      // Serialize retries for the same key. A terminal provider failure or
      // operator cancellation may be retried; active and successful runs are
      // still idempotent and are returned to the caller unchanged.
      const existing = await client.query(
        `SELECT rr.run_id, r.status
         FROM run_requests rr
         JOIN runs r ON r.id = rr.run_id
         WHERE rr.idempotency_key = $1
         FOR UPDATE`,
        [key]
      );
      const existingRunId = existing.rows[0]?.run_id || runId;
      const existingStatus = existing.rows[0]?.status;
      if (existingStatus === 'failed' || existingStatus === 'cancelled') {
        await client.query(
          'UPDATE run_requests SET run_id = $2, created_at = $3 WHERE idempotency_key = $1',
          [key, runId, now]
        );
        await client.query('COMMIT');
        return { claimed: true, runId };
      }

      await client.query('COMMIT');
      return { claimed: false, runId: existingRunId };
    } catch (err) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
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
        mode: (r.mode as LeadGenMode) || 'website',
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
      if (updates.mode !== undefined) updateData.mode = updates.mode;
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
        mode: (r.mode as LeadGenMode) || 'website',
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

  async countRecentMarketOutreach(city: string, since: string, category?: string): Promise<number | null> {
    await this.init();
    const cityToken = city.trim().toLowerCase().split(',')[0].trim();
    const categoryToken = category?.trim().toLowerCase() || '';
    const statuses = ['sent', 'contacted', 'replied', 'interested', 'meeting_booked', 'proposal_sent', 'won'];
    if (this.useMemoryFallback || !this.db) {
      return Object.values(this.memoryFallback.leads).filter((lead) => {
        const location = String(lead.raw?.city || '').toLowerCase();
        const leadCategory = String(lead.raw?.category || '').toLowerCase();
        return location.includes(cityToken) && (!categoryToken || leadCategory.includes(categoryToken) || categoryToken.includes(leadCategory)) && new Date(lead.updatedAt).getTime() >= new Date(since).getTime() && statuses.includes(lead.status);
      }).length;
    }
    try {
      const result = await this.pool!.query(
        `SELECT COUNT(*)::int AS count FROM leads
         WHERE LOWER(COALESCE(raw->>'city', '')) LIKE $1
           AND ($4 = '' OR LOWER(COALESCE(raw->>'category', '')) LIKE $4)
           AND updated_at >= $2
           AND status = ANY($3::text[])`,
        [`%${cityToken}%`, since, statuses, `%${categoryToken}%`]
      );
      return Number(result.rows[0]?.count || 0);
    } catch (err: any) {
      logger.warn({ err: err.message, city, category }, 'Market outreach count failed; continuing without saturation block');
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
        disposition: lead.disposition || null,
        contactabilityGrade: lead.contactabilityGrade || null,
        identityConfidence: lead.identityConfidence ?? null,
        commercialFit: lead.commercialFit ?? null,
        painEvidence: lead.painEvidence ?? null,
        contactability: lead.contactability || null,
        nurtureReason: lead.nurtureReason || null,
        recheckAfter: lead.recheckAfter || null,
        contactRoutes: lead.contactRoutes || null,
        nextReviewAt: lead.nextReviewAt || null,
        currentTrigger: lead.currentTrigger || null,
        decisionSummary: lead.decisionSummary || null,
        raw: lead.raw,
        isSynthetic: Boolean(lead.isSynthetic ?? lead.raw?.isSynthetic),
        possibleDuplicateUnresolved,
        enrichment: lead.enrichment,
        visualAudit: lead.visualAudit,
        buyerIntelligence: lead.buyerIntelligence,
        scoring: lead.scoring,
        arbiter: lead.arbiter,
        mode: (lead as any).mode || undefined,
        moneyScore: (lead as any).moneyScore,
        painScore: (lead as any).painScore,
        signalHarvest: (lead as any).signalHarvest,
        offerAssessment: (lead as any).offerAssessment,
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

  // --- Lead-Gen Modes: money/pain signals & the offer decider ---
  async saveLeadSignals(leadId: string, runId: string, mode: LeadGenMode, harvest: SignalHarvestOutput): Promise<void> {
    await this.init();
    if (this.useMemoryFallback || !this.db || !this.pool) {
      this.memoryFallback.leadSignals[leadId] = harvest.signals.map((signal) => ({ ...signal }));
      const lead = this.memoryFallback.leads[leadId];
      if (lead) {
        (lead as any).mode = mode;
        (lead as any).moneyScore = harvest.moneyScore;
        (lead as any).painScore = harvest.painScore;
        (lead as any).signalHarvest = harvest;
      }
      return;
    }
    try {
      // Delete-then-insert keeps the table an exact mirror of the latest harvest:
      // a re-harvest that emits fewer signals must not leave stale rows behind.
      await this.pool.query('DELETE FROM lead_signals WHERE lead_id = $1', [leadId]);
      for (let i = 0; i < harvest.signals.length; i++) {
        const signal = harvest.signals[i];
        await this.pool.query(
          `INSERT INTO lead_signals
            (id, lead_id, run_id, mode, kind, signal_type, strength, weight, detail, value, source, source_url, observed_at, corroborated, truth_claim_ids, trigger_id, previous_value, current_value, expires_at, freshness)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::jsonb,$11,$12,$13,$14,$15::jsonb,$16,$17::jsonb,$18::jsonb,$19,$20)
           ON CONFLICT (id) DO UPDATE SET
             run_id = EXCLUDED.run_id, mode = EXCLUDED.mode, kind = EXCLUDED.kind, signal_type = EXCLUDED.signal_type,
             strength = EXCLUDED.strength, weight = EXCLUDED.weight, detail = EXCLUDED.detail, value = EXCLUDED.value,
             source = EXCLUDED.source, source_url = EXCLUDED.source_url, observed_at = EXCLUDED.observed_at,
             corroborated = EXCLUDED.corroborated, truth_claim_ids = EXCLUDED.truth_claim_ids,
             trigger_id = EXCLUDED.trigger_id, previous_value = EXCLUDED.previous_value, current_value = EXCLUDED.current_value,
             expires_at = EXCLUDED.expires_at, freshness = EXCLUDED.freshness`,
          [`sig_${leadId}_${i}`, leadId, runId, mode, signal.kind, signal.type, signal.strength, signal.weight, signal.detail, JSON.stringify(signal.value ?? null), signal.source, signal.sourceUrl ?? null, signal.observedAt, signal.corroborated, JSON.stringify(signal.truthClaimIds ?? null), signal.triggerId ?? null, JSON.stringify(signal.previousValue ?? null), JSON.stringify(signal.currentValue ?? null), signal.expiresAt ?? null, signal.freshness ?? null]
        );
      }
      await this.pool.query(
        `UPDATE leads SET mode = $2, money_score = $3, pain_score = $4, signal_harvest = $5::jsonb, updated_at = $6 WHERE id = $1`,
        [leadId, mode, harvest.moneyScore, harvest.painScore, JSON.stringify(harvest), new Date().toISOString()]
      );
    } catch (err: any) {
      logger.error({ err: err.message, leadId }, 'Error saving lead signals');
      throw new Error(`Lead signal persistence failed: ${err.message}`);
    }
  }

  async getLeadSignals(leadId: string): Promise<HarvestedSignal[]> {
    await this.init();
    if (this.useMemoryFallback || !this.db || !this.pool) {
      return (this.memoryFallback.leadSignals[leadId] || []).map((signal) => ({ ...signal }));
    }
    try {
      const result = await this.pool.query(
        `SELECT kind, signal_type AS "signalType", strength, weight, detail, value, source, source_url AS "sourceUrl", observed_at AS "observedAt", corroborated, truth_claim_ids AS "truthClaimIds"
         FROM lead_signals WHERE lead_id = $1 ORDER BY weight DESC`,
        [leadId]
      );
      return result.rows.map((row: any) => ({
        kind: row.kind as HarvestedSignal['kind'],
        type: row.signalType,
        strength: row.strength,
        weight: row.weight,
        detail: row.detail,
        value: row.value ?? undefined,
        source: row.source as HarvestedSignal['source'],
        sourceUrl: row.sourceUrl,
        observedAt: row.observedAt,
        corroborated: row.corroborated,
        truthClaimIds: row.truthClaimIds ?? undefined,
      }));
    } catch (err: any) {
      logger.error({ err: err.message, leadId }, 'Error getting lead signals');
      return (this.memoryFallback.leadSignals[leadId] || []).map((signal) => ({ ...signal }));
    }
  }

  async saveOfferAssessment(leadId: string, runId: string, assessment: OfferAssessment): Promise<void> {
    await this.init();
    if (this.useMemoryFallback || !this.db || !this.pool) {
      this.memoryFallback.offerAssessments[leadId] = { ...assessment };
      const lead = this.memoryFallback.leads[leadId];
      if (lead) {
        (lead as any).mode = assessment.mode;
        (lead as any).moneyScore = assessment.moneyScore;
        (lead as any).painScore = assessment.painScore;
        (lead as any).offerAssessment = assessment;
      }
      return;
    }
    try {
      await this.pool.query(
        `INSERT INTO offer_assessments
          (id, lead_id, run_id, mode, verdict, offer_tier, primary_offer, pitch_angle, proof_asset_spec, estimated_deal_value, monthly_fee_target, money_score, pain_score, confidence, gate_results, reasoning, created_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb,$10,$11,$12,$13,$14,$15::jsonb,$16,$17)
         ON CONFLICT (id) DO UPDATE SET
           run_id = EXCLUDED.run_id, mode = EXCLUDED.mode, verdict = EXCLUDED.verdict, offer_tier = EXCLUDED.offer_tier,
           primary_offer = EXCLUDED.primary_offer, pitch_angle = EXCLUDED.pitch_angle, proof_asset_spec = EXCLUDED.proof_asset_spec,
           estimated_deal_value = EXCLUDED.estimated_deal_value, monthly_fee_target = EXCLUDED.monthly_fee_target,
           money_score = EXCLUDED.money_score, pain_score = EXCLUDED.pain_score, confidence = EXCLUDED.confidence,
           gate_results = EXCLUDED.gate_results, reasoning = EXCLUDED.reasoning, created_at = EXCLUDED.created_at`,
        [`offer_${leadId}`, leadId, runId, assessment.mode, assessment.verdict, assessment.offerTier, assessment.primaryOffer, assessment.pitchAngle, JSON.stringify(assessment.proofAssetSpec ?? null), assessment.estimatedDealValue, assessment.monthlyFeeTarget, assessment.moneyScore, assessment.painScore, assessment.confidence, JSON.stringify(assessment.gateResults ?? []), assessment.reasoning, assessment.assessedAt]
      );
      // Persist the full-fidelity assessment (incl. evidenceUsed/assessedAt not in
      // the table) onto the lead row, and denormalize the scores for fast reads.
      await this.pool.query(
        `UPDATE leads SET offer_assessment = $2::jsonb, money_score = $3, pain_score = $4, mode = $5, updated_at = $6 WHERE id = $1`,
        [leadId, JSON.stringify(assessment), assessment.moneyScore, assessment.painScore, assessment.mode, new Date().toISOString()]
      );
    } catch (err: any) {
      logger.error({ err: err.message, leadId }, 'Error saving offer assessment');
      throw new Error(`Offer assessment persistence failed: ${err.message}`);
    }
  }

  async getOfferAssessment(leadId: string): Promise<OfferAssessment | null> {
    await this.init();
    if (this.useMemoryFallback || !this.db || !this.pool) {
      return this.memoryFallback.offerAssessments[leadId] || null;
    }
    try {
      // Read from leads.offer_assessment for full fidelity — the offer_assessments
      // table intentionally omits evidenceUsed/assessedAt.
      const result = await this.pool.query('SELECT offer_assessment AS "offerAssessment" FROM leads WHERE id = $1 LIMIT 1', [leadId]);
      const value = result.rows[0]?.offerAssessment;
      return (value as OfferAssessment) || null;
    } catch (err: any) {
      logger.error({ err: err.message, leadId }, 'Error getting offer assessment');
      return this.memoryFallback.offerAssessments[leadId] || null;
    }
  }

  async getRunCandidatesForCohort(runId: string): Promise<RawLeadData[]> {
    await this.init();
    if (this.useMemoryFallback || !this.db || !this.pool) {
      return Object.values(this.memoryFallback.leads).filter((lead) => lead.runId === runId).map((lead) => lead.raw);
    }
    try {
      const result = await this.pool.query('SELECT raw FROM leads WHERE run_id = $1', [runId]);
      return result.rows.map((row: any) => row.raw as RawLeadData);
    } catch (err: any) {
      logger.error({ err: err.message, runId }, 'Error getting run candidates for cohort');
      return Object.values(this.memoryFallback.leads).filter((lead) => lead.runId === runId).map((lead) => lead.raw);
    }
  }

  async getModeMetrics(filters: { since?: string } = {}): Promise<Array<{ mode: LeadGenMode; total: number; qualified: number; contacted: number; replied: number; booked: number; closed: number }>> {
    await this.init();
    const MODES: LeadGenMode[] = ['website', 'ai_agent', 'instagram', 'facebook', 'reviews'];
    const buckets: Record<LeadGenMode, { mode: LeadGenMode; total: number; qualified: number; contacted: number; replied: number; booked: number; closed: number }> =
      Object.fromEntries(MODES.map((mode) => [mode, { mode, total: 0, qualified: 0, contacted: 0, replied: 0, booked: 0, closed: 0 }])) as Record<LeadGenMode, { mode: LeadGenMode; total: number; qualified: number; contacted: number; replied: number; booked: number; closed: number }>;

    // Predicates mirror the ungrouped sales metrics in server.ts, verbatim.
    const tally = (mode: LeadGenMode, status: string, finalScore: number | null | undefined, contactedAt: string | null | undefined) => {
      const bucket = buckets[mode] || buckets.website;
      bucket.total += 1;
      if ((finalScore ?? 0) >= 60 && !['rejected', 'failed', 'verification_required'].includes(status)) bucket.qualified += 1;
      if (Boolean(contactedAt) || ['sent', 'contacted', 'replied', 'interested', 'not_interested', 'meeting_booked', 'proposal_sent', 'won', 'lost'].includes(status)) bucket.contacted += 1;
      if (['replied', 'interested', 'meeting_booked', 'proposal_sent', 'won'].includes(status)) bucket.replied += 1;
      if (['meeting_booked', 'proposal_sent', 'won'].includes(status)) bucket.booked += 1;
      if (status === 'won') bucket.closed += 1;
    };

    if (this.useMemoryFallback || !this.db || !this.pool) {
      for (const lead of Object.values(this.memoryFallback.leads)) {
        if (filters.since && lead.createdAt < filters.since) continue;
        const mode = ((lead as any).mode as LeadGenMode) || this.memoryFallback.runs[lead.runId]?.mode || 'website';
        tally(mode, lead.status, lead.finalScore, lead.salesOutcome?.contactedAt);
      }
      return MODES.map((mode) => buckets[mode]);
    }
    try {
      const params: any[] = [];
      let where = '';
      if (filters.since) { params.push(filters.since); where = 'WHERE l.created_at >= $1'; }
      // Legacy null-mode leads attribute to the run's mode, else the default 'website'.
      const result = await this.pool.query(
        `SELECT COALESCE(l.mode, r.mode, 'website') AS mode, l.status AS status, l.final_score AS "finalScore", l.sales_outcome AS "salesOutcome"
         FROM leads l JOIN runs r ON l.run_id = r.id ${where}`,
        params
      );
      for (const row of result.rows) {
        tally((row.mode as LeadGenMode) || 'website', row.status, row.finalScore, row.salesOutcome?.contactedAt ?? null);
      }
      return MODES.map((mode) => buckets[mode]);
    } catch (err: any) {
      logger.error({ err: err.message }, 'Error computing mode metrics');
      return MODES.map((mode) => buckets[mode]);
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

  async getLeadIdentityByPlaceId(placeId: string): Promise<LeadIdentity | null> {
    await this.init();
    if (!placeId) return null;
    const match = await this.findExistingLeadIdentity('', '', undefined, undefined, placeId);
    return match ? match.identity : null;
  }

  async setSuppression(entityKey: string, doNotContact = true, reason?: string): Promise<void> {
    if (doNotContact) {
      await this.suppressOutreachContact(entityKey, 'all', reason || 'Suppressed by policy');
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
        disposition: (l as any).disposition || undefined,
        contactabilityGrade: (l as any).contactabilityGrade || undefined,
        identityConfidence: (l as any).identityConfidence ?? undefined,
        commercialFit: (l as any).commercialFit ?? undefined,
        painEvidence: (l as any).painEvidence ?? undefined,
        contactability: (l as any).contactability || undefined,
        nurtureReason: (l as any).nurtureReason ?? null,
        recheckAfter: (l as any).recheckAfter ?? null,
        contactRoutes: (l as any).contactRoutes || undefined,
        nextReviewAt: (l as any).nextReviewAt || null,
        currentTrigger: (l as any).currentTrigger || null,
        decisionSummary: (l as any).decisionSummary || undefined,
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
        mode: (l.mode as LeadGenMode) || undefined,
        moneyScore: l.moneyScore ?? undefined,
        painScore: l.painScore ?? undefined,
        signalHarvest: l.signalHarvest || undefined,
        offerAssessment: l.offerAssessment || undefined,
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
      if ((updates as any).mode !== undefined) updateData.mode = (updates as any).mode;
      if ((updates as any).moneyScore !== undefined) updateData.moneyScore = (updates as any).moneyScore;
      if ((updates as any).painScore !== undefined) updateData.painScore = (updates as any).painScore;
      if ((updates as any).signalHarvest !== undefined) updateData.signalHarvest = (updates as any).signalHarvest;
      if ((updates as any).offerAssessment !== undefined) updateData.offerAssessment = (updates as any).offerAssessment;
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
      if (updates.disposition !== undefined) updateData.disposition = updates.disposition;
      if (updates.contactabilityGrade !== undefined) updateData.contactabilityGrade = updates.contactabilityGrade;
      if (updates.identityConfidence !== undefined) updateData.identityConfidence = updates.identityConfidence;
      if (updates.commercialFit !== undefined) updateData.commercialFit = updates.commercialFit;
      if (updates.painEvidence !== undefined) updateData.painEvidence = updates.painEvidence;
      if (updates.contactability !== undefined) updateData.contactability = updates.contactability;
      if (updates.nurtureReason !== undefined) updateData.nurtureReason = updates.nurtureReason;
      if (updates.recheckAfter !== undefined) updateData.recheckAfter = updates.recheckAfter;
      if (updates.contactRoutes !== undefined) updateData.contactRoutes = updates.contactRoutes;
      if (updates.nextReviewAt !== undefined) updateData.nextReviewAt = updates.nextReviewAt;
      if (updates.currentTrigger !== undefined) updateData.currentTrigger = updates.currentTrigger;
      if ((updates as any).decisionSummary !== undefined) updateData.decisionSummary = (updates as any).decisionSummary;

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
      `UPDATE human_reviews SET completed_at=$2::text, duration_ms=GREATEST(0, EXTRACT(EPOCH FROM ($2::timestamptz - started_at::timestamptz))*1000)::INT, action=$3, reason=$4, before_state=$5, after_state=$6 WHERE id=$1 AND completed_at IS NULL RETURNING id, lead_id AS "leadId", run_id AS "runId", reviewer_id AS "reviewerId", started_at AS "startedAt", completed_at AS "completedAt", duration_ms AS "durationMs", action, reason, before_state AS "beforeState", after_state AS "afterState"`,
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
        disposition: (l as any).disposition || undefined,
        contactabilityGrade: (l as any).contactabilityGrade || undefined,
        identityConfidence: (l as any).identityConfidence ?? undefined,
        commercialFit: (l as any).commercialFit ?? undefined,
        painEvidence: (l as any).painEvidence ?? undefined,
        contactability: (l as any).contactability || undefined,
        nurtureReason: (l as any).nurtureReason ?? null,
        recheckAfter: (l as any).recheckAfter ?? null,
        contactRoutes: (l as any).contactRoutes || undefined,
        nextReviewAt: (l as any).nextReviewAt || null,
        currentTrigger: (l as any).currentTrigger || null,
        decisionSummary: (l as any).decisionSummary || undefined,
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
    let identityId = snapshot.identityId || null;
    if (!identityId) {
      // Attempt to resolve identityId from placeId or lead
      try {
        const lead = await this.getLead(snapshot.leadId);
        if (lead?.placeId) {
          const identity = await this.getLeadIdentityByPlaceId(lead.placeId);
          if (identity) identityId = identity.id;
        }
      } catch {}
    }
    const populated = { ...snapshot, identityId };
    if (this.useMemoryFallback || !this.pool) {
      this.memoryFallback.temporalSnapshots.push(populated);
      return populated;
    }
    await this.pool.query(
      `INSERT INTO temporal_snapshots (id, lead_id, identity_id, captured_at, source, facts)
       VALUES ($1,$2,$3,$4,$5,$6)
       ON CONFLICT (id) DO UPDATE SET identity_id = EXCLUDED.identity_id`,
      [populated.id, populated.leadId, populated.identityId, populated.capturedAt, populated.source, populated.facts]
    );
    return populated;
  }

  async getReviewCache(cacheKey: string): Promise<ReviewCacheRecord | null> {
    await this.init();
    if (this.useMemoryFallback || !this.pool) return this.memoryFallback.reviewCache[cacheKey] || null;
    const result = await this.pool.query(
      `SELECT cache_key AS "cacheKey", place_id AS "placeId", place_url AS "placeUrl",
              reviews, rating, review_count AS "reviewCount", latest_review_at AS "latestReviewAt",
              fetched_at AS "fetchedAt", expires_at AS "expiresAt", last_run_id AS "lastRunId", provider
       FROM review_cache WHERE cache_key = $1`, [cacheKey]
    );
    return (result.rows[0] as ReviewCacheRecord | undefined) || null;
  }

  async upsertReviewCache(record: ReviewCacheRecord): Promise<ReviewCacheRecord> {
    await this.init();
    if (this.useMemoryFallback || !this.pool) {
      this.memoryFallback.reviewCache[record.cacheKey] = { ...record };
      return record;
    }
    await this.pool.query(
      `INSERT INTO review_cache
        (cache_key, place_id, place_url, reviews, rating, review_count, latest_review_at, fetched_at, expires_at, last_run_id, provider)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
       ON CONFLICT (cache_key) DO UPDATE SET
         place_id=EXCLUDED.place_id, place_url=EXCLUDED.place_url, reviews=EXCLUDED.reviews,
         rating=EXCLUDED.rating, review_count=EXCLUDED.review_count, latest_review_at=EXCLUDED.latest_review_at,
         fetched_at=EXCLUDED.fetched_at, expires_at=EXCLUDED.expires_at, last_run_id=EXCLUDED.last_run_id,
         provider=EXCLUDED.provider`,
      [record.cacheKey, record.placeId || null, record.placeUrl, JSON.stringify(record.reviews), record.rating ?? null,
        record.reviewCount ?? null, record.latestReviewAt || null, record.fetchedAt, record.expiresAt, record.lastRunId || null, record.provider]
    );
    return record;
  }

  async getLatestTemporalSnapshot(leadId: string, identityId?: string): Promise<TemporalSnapshot | null> {
    await this.init();
    if (this.useMemoryFallback || !this.pool) {
      return this.memoryFallback.temporalSnapshots
        .filter((snapshot) => (identityId && snapshot.identityId === identityId) || snapshot.leadId === leadId)
        .sort((a, b) => Date.parse(b.capturedAt) - Date.parse(a.capturedAt))[0] || null;
    }
    const query = identityId
      ? `SELECT id, lead_id AS "leadId", identity_id AS "identityId", captured_at AS "capturedAt", source, facts
         FROM temporal_snapshots WHERE identity_id = $1 OR lead_id = $2 ORDER BY captured_at DESC LIMIT 1`
      : `SELECT id, lead_id AS "leadId", identity_id AS "identityId", captured_at AS "capturedAt", source, facts
         FROM temporal_snapshots WHERE lead_id = $1 ORDER BY captured_at DESC LIMIT 1`;
    const params = identityId ? [identityId, leadId] : [leadId];
    const result = await this.pool.query(query, params);
    return result.rows[0] || null;
  }

  async getTemporalReviewCounts(leadId: string, limit = 12, identityId?: string): Promise<number[]> {
    await this.init();
    const safeLimit = Math.max(2, Math.min(limit, 50));
    if (this.useMemoryFallback || !this.pool) {
      return this.memoryFallback.temporalSnapshots
        .filter((snapshot) => (identityId && snapshot.identityId === identityId) || snapshot.leadId === leadId)
        .sort((a, b) => Date.parse(a.capturedAt) - Date.parse(b.capturedAt))
        .slice(-safeLimit)
        .map((snapshot) => Number((snapshot.facts as Record<string, unknown>).reviewCount))
        .filter((count) => Number.isFinite(count));
    }
    const query = identityId
      ? `SELECT facts->>'reviewCount' AS review_count
         FROM temporal_snapshots
         WHERE (identity_id = $1 OR lead_id = $2) AND facts ? 'reviewCount'
         ORDER BY captured_at DESC LIMIT $3`
      : `SELECT facts->>'reviewCount' AS review_count
         FROM temporal_snapshots
         WHERE lead_id = $1 AND facts ? 'reviewCount'
         ORDER BY captured_at DESC LIMIT $2`;
    const params = identityId ? [identityId, leadId, safeLimit] : [leadId, safeLimit];
    const result = await this.pool.query(query, params);
    return result.rows
      .reverse()
      .map((row) => Number(row.review_count))
      .filter((count) => Number.isFinite(count));
  }

  async createTemporalTrigger(trigger: TemporalTrigger): Promise<TemporalTrigger> {
    await this.init();
    let identityId = trigger.identityId || null;
    if (!identityId) {
      try {
        const lead = await this.getLead(trigger.leadId);
        if (lead?.placeId) {
          const identity = await this.getLeadIdentityByPlaceId(lead.placeId);
          if (identity) identityId = identity.id;
        }
      } catch {}
    }
    const populated = { ...trigger, identityId };
    if (this.useMemoryFallback || !this.pool) {
      this.memoryFallback.temporalTriggers.push(populated);
      return populated;
    }
    await this.pool.query(
      `INSERT INTO temporal_triggers (id, lead_id, identity_id, type, previous_value, current_value, confidence, detected_at, expires_at, evidence, status)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
       ON CONFLICT (id) DO UPDATE SET identity_id = EXCLUDED.identity_id`,
      [populated.id, populated.leadId, populated.identityId, populated.type, populated.previousValue, populated.currentValue, populated.confidence, populated.detectedAt, populated.expiresAt, populated.evidence, populated.status]
    );
    return populated;
  }

  async listTemporalTriggers(leadId?: string, identityId?: string): Promise<TemporalTrigger[]> {
    await this.init();
    if (this.useMemoryFallback || !this.pool) {
      return this.memoryFallback.temporalTriggers.filter((trigger) => {
        if (identityId && trigger.identityId === identityId) return true;
        if (leadId && trigger.leadId === leadId) return true;
        return !leadId && !identityId;
      });
    }
    let query = `SELECT id, lead_id AS "leadId", identity_id AS "identityId", type, previous_value AS "previousValue", current_value AS "currentValue", confidence, detected_at AS "detectedAt", expires_at AS "expiresAt", evidence, status FROM temporal_triggers`;
    const params: unknown[] = [];
    if (identityId && leadId) {
      query += ` WHERE identity_id = $1 OR lead_id = $2 ORDER BY detected_at DESC`;
      params.push(identityId, leadId);
    } else if (identityId) {
      query += ` WHERE identity_id = $1 ORDER BY detected_at DESC`;
      params.push(identityId);
    } else if (leadId) {
      query += ` WHERE lead_id = $1 ORDER BY detected_at DESC`;
      params.push(leadId);
    } else {
      query += ` ORDER BY detected_at DESC`;
    }
    const result = await this.pool.query(query, params);
    return result.rows as TemporalTrigger[];
  }

  async expireTemporalTriggers(now = new Date().toISOString()): Promise<number> {
    await this.init();
    if (this.useMemoryFallback || !this.db) {
      let count = 0;
      for (const trigger of this.memoryFallback.temporalTriggers) {
        if (trigger.status === 'active' && trigger.expiresAt && Date.parse(trigger.expiresAt) < Date.parse(now)) {
          trigger.status = 'expired';
          count++;
        }
      }
      return count;
    }
    const result = await this.pool!.query(`UPDATE temporal_triggers SET status = 'expired' WHERE status = 'active' AND expires_at < $1`, [now]);
    return Number(result.rowCount || 0);
  }

  async backfillTemporalIdentities(): Promise<{ snapshotsUpdated: number; triggersUpdated: number }> {
    await this.init();
    if (this.useMemoryFallback || !this.pool) return { snapshotsUpdated: 0, triggersUpdated: 0 };
    const updateSnapshots = await this.pool.query(`
      UPDATE temporal_snapshots ts
      SET identity_id = li.id
      FROM leads l
      JOIN lead_identities li ON l.place_id = li.first_seen_place_id OR li.all_known_place_ids ? l.place_id
      WHERE ts.lead_id = l.id AND ts.identity_id IS NULL AND l.place_id IS NOT NULL
    `);
    const updateTriggers = await this.pool.query(`
      UPDATE temporal_triggers tt
      SET identity_id = li.id
      FROM leads l
      JOIN lead_identities li ON l.place_id = li.first_seen_place_id OR li.all_known_place_ids ? l.place_id
      WHERE tt.lead_id = l.id AND tt.identity_id IS NULL AND l.place_id IS NOT NULL
    `);
    return {
      snapshotsUpdated: updateSnapshots.rowCount || 0,
      triggersUpdated: updateTriggers.rowCount || 0,
    };
  }

  async saveInboundReply(reply: InboundReply): Promise<InboundReply> {
    await this.init();
    if (this.useMemoryFallback || !this.pool) {
      const idx = this.memoryFallback.inboundReplies.findIndex((r) => r.id === reply.id);
      if (idx >= 0) this.memoryFallback.inboundReplies[idx] = reply;
      else this.memoryFallback.inboundReplies.push(reply);
      return reply;
    }
    await this.pool.query(
      `INSERT INTO inbound_replies (
        id, lead_id, run_id, message_text, channel, sender_contact,
        category, confidence, sentiment, extracted_intent, requires_human_review,
        sla_target_at, status, handled_by, handled_at, action_taken, notes, urgency, extracted_facts, received_at, responded_at, created_at
      ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22)
      ON CONFLICT (id) DO UPDATE SET
        category = EXCLUDED.category,
        confidence = EXCLUDED.confidence,
        sentiment = EXCLUDED.sentiment,
        extracted_intent = EXCLUDED.extracted_intent,
        requires_human_review = EXCLUDED.requires_human_review,
        sla_target_at = EXCLUDED.sla_target_at,
        status = EXCLUDED.status,
        handled_by = EXCLUDED.handled_by,
        handled_at = EXCLUDED.handled_at,
        action_taken = EXCLUDED.action_taken,
        notes = EXCLUDED.notes`,
      [
        reply.id, reply.leadId || null, reply.runId || null, reply.messageText, reply.channel || 'email',
        reply.senderContact || null, reply.category, reply.confidence, reply.sentiment,
        reply.extractedIntent || null, reply.requiresHumanReview, reply.slaTargetAt || null,
        reply.status, reply.handledBy || null, reply.handledAt || null, reply.actionTaken || null,
        reply.notes || null, reply.urgency || null, JSON.stringify(reply.extractedFacts || null), reply.receivedAt || reply.createdAt, reply.respondedAt || null, reply.createdAt
      ]
    );
    return reply;
  }

  async getInboundReply(id: string): Promise<InboundReply | null> {
    await this.init();
    if (this.useMemoryFallback || !this.pool) {
      return this.memoryFallback.inboundReplies.find((r) => r.id === id) || null;
    }
    const result = await this.pool.query(
      `SELECT
        id, lead_id AS "leadId", run_id AS "runId", message_text AS "messageText",
        channel, sender_contact AS "senderContact", category, confidence, sentiment,
        extracted_intent AS "extractedIntent", requires_human_review AS "requiresHumanReview",
        sla_target_at AS "slaTargetAt", status, handled_by AS "handledBy", handled_at AS "handledAt",
        action_taken AS "actionTaken", notes, urgency, extracted_facts AS "extractedFacts", received_at AS "receivedAt", responded_at AS "respondedAt", created_at AS "createdAt"
       FROM inbound_replies WHERE id = $1`,
      [id]
    );
    return result.rows[0] || null;
  }

  async listInboundReplies(filter?: {
    status?: string;
    requiresHumanReview?: boolean;
    leadId?: string;
  }): Promise<InboundReply[]> {
    await this.init();
    if (this.useMemoryFallback || !this.pool) {
      return this.memoryFallback.inboundReplies
        .filter((r) => {
          if (filter?.status && r.status !== filter.status) return false;
          if (filter?.requiresHumanReview !== undefined && r.requiresHumanReview !== filter.requiresHumanReview) return false;
          if (filter?.leadId && r.leadId !== filter.leadId) return false;
          return true;
        })
        .sort((a, b) => (a.slaTargetAt && b.slaTargetAt ? Date.parse(a.slaTargetAt) - Date.parse(b.slaTargetAt) : Date.parse(b.createdAt) - Date.parse(a.createdAt)));
    }
    const conditions: string[] = [];
    const params: unknown[] = [];
    if (filter?.status) {
      params.push(filter.status);
      conditions.push(`status = $${params.length}`);
    }
    if (filter?.requiresHumanReview !== undefined) {
      params.push(filter.requiresHumanReview);
      conditions.push(`requires_human_review = $${params.length}`);
    }
    if (filter?.leadId) {
      params.push(filter.leadId);
      conditions.push(`lead_id = $${params.length}`);
    }
    const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
    const result = await this.pool.query(
      `SELECT
        id, lead_id AS "leadId", run_id AS "runId", message_text AS "messageText",
        channel, sender_contact AS "senderContact", category, confidence, sentiment,
        extracted_intent AS "extractedIntent", requires_human_review AS "requiresHumanReview",
        sla_target_at AS "slaTargetAt", status, handled_by AS "handledBy", handled_at AS "handledAt",
        action_taken AS "actionTaken", notes, urgency, extracted_facts AS "extractedFacts", received_at AS "receivedAt", responded_at AS "respondedAt", created_at AS "createdAt"
       FROM inbound_replies ${where}
       ORDER BY sla_target_at ASC NULLS LAST, created_at DESC`,
      params
    );
    return result.rows as InboundReply[];
  }

  async resolveInboundReply(id: string, updates: { handledBy: string; actionTaken: string; notes?: string }): Promise<InboundReply | null> {
    const existing = await this.getInboundReply(id);
    if (!existing) return null;
    const handledAt = new Date().toISOString();
    const updated: InboundReply = {
      ...existing,
      status: 'resolved',
      handledBy: updates.handledBy,
      handledAt,
      actionTaken: updates.actionTaken,
      notes: updates.notes || existing.notes,
    };
    return await this.saveInboundReply(updated);
  }

  async saveDiscoveryCell(cell: DiscoveryCell): Promise<DiscoveryCell> {
    await this.init();
    if (this.useMemoryFallback || !this.pool) {
      this.memoryFallback.discoveryCells[cell.id] = cell;
      return cell;
    }
    await this.pool.query(
      `INSERT INTO discovery_cells (
        id, category, city, country, estimated_supply, exhausted,
        last_run_at, next_eligible_at, total_leads_discovered, total_contacted,
        cooldown_days, market_cap_90d, walk_count, outreach_90d, created_at, updated_at
      ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16)
      ON CONFLICT (id) DO UPDATE SET
        category = EXCLUDED.category,
        city = EXCLUDED.city,
        country = EXCLUDED.country,
        estimated_supply = EXCLUDED.estimated_supply,
        exhausted = EXCLUDED.exhausted,
        last_run_at = EXCLUDED.last_run_at,
        next_eligible_at = EXCLUDED.next_eligible_at,
        total_leads_discovered = EXCLUDED.total_leads_discovered,
        total_contacted = EXCLUDED.total_contacted,
        cooldown_days = EXCLUDED.cooldown_days,
        market_cap_90d = EXCLUDED.market_cap_90d,
        walk_count = EXCLUDED.walk_count,
        outreach_90d = EXCLUDED.outreach_90d,
        updated_at = EXCLUDED.updated_at`,
      [
        cell.id, cell.category, cell.city, cell.country || '', cell.estimatedSupply, cell.exhausted,
        cell.lastRunAt || null, cell.nextEligibleAt || null, cell.totalLeadsDiscovered, cell.totalContacted,
        cell.cooldownDays, cell.marketCap90d, cell.walkCount || 0, cell.outreach90d ?? cell.totalContacted, cell.createdAt, cell.updatedAt
      ]
    );
    return cell;
  }

  async getDiscoveryCell(id: string): Promise<DiscoveryCell | null> {
    await this.init();
    if (this.useMemoryFallback || !this.pool) {
      return this.memoryFallback.discoveryCells[id] || null;
    }
    const result = await this.pool.query(
      `SELECT
        id, category, city, country,
        estimated_supply AS "estimatedSupply", exhausted,
        last_run_at AS "lastRunAt", next_eligible_at AS "nextEligibleAt",
        total_leads_discovered AS "totalLeadsDiscovered", total_contacted AS "totalContacted",
        cooldown_days AS "cooldownDays", market_cap_90d AS "marketCap90d",
        walk_count AS "walkCount", outreach_90d AS "outreach90d",
        created_at AS "createdAt", updated_at AS "updatedAt"
       FROM discovery_cells WHERE id = $1`,
      [id]
    );
    return result.rows[0] || null;
  }

  async getDiscoveryCellByLocation(category: string, city: string, country = ''): Promise<DiscoveryCell | null> {
    await this.init();
    const normalizedCat = category.trim().toLowerCase();
    const normalizedCity = city.trim().toLowerCase();
    const normalizedCountry = (country || '').trim().toUpperCase();
    if (this.useMemoryFallback || !this.pool) {
      return Object.values(this.memoryFallback.discoveryCells).find((c) =>
        c.category.trim().toLowerCase() === normalizedCat &&
        c.city.trim().toLowerCase() === normalizedCity &&
        (c.country || '').trim().toUpperCase() === normalizedCountry
      ) || null;
    }
    const result = await this.pool.query(
      `SELECT
        id, category, city, country,
        estimated_supply AS "estimatedSupply", exhausted,
        last_run_at AS "lastRunAt", next_eligible_at AS "nextEligibleAt",
        total_leads_discovered AS "totalLeadsDiscovered", total_contacted AS "totalContacted",
        cooldown_days AS "cooldownDays", market_cap_90d AS "marketCap90d",
        walk_count AS "walkCount", outreach_90d AS "outreach90d",
        created_at AS "createdAt", updated_at AS "updatedAt"
       FROM discovery_cells
       WHERE LOWER(TRIM(category)) = $1 AND LOWER(TRIM(city)) = $2 AND UPPER(TRIM(country)) = $3
       LIMIT 1`,
      [normalizedCat, normalizedCity, normalizedCountry]
    );
    return result.rows[0] || null;
  }

  async listDiscoveryCells(): Promise<DiscoveryCell[]> {
    await this.init();
    if (this.useMemoryFallback || !this.pool) {
      return Object.values(this.memoryFallback.discoveryCells);
    }
    const result = await this.pool.query(
      `SELECT
        id, category, city, country,
        estimated_supply AS "estimatedSupply", exhausted,
        last_run_at AS "lastRunAt", next_eligible_at AS "nextEligibleAt",
        total_leads_discovered AS "totalLeadsDiscovered", total_contacted AS "totalContacted",
        cooldown_days AS "cooldownDays", market_cap_90d AS "marketCap90d",
        walk_count AS "walkCount", outreach_90d AS "outreach90d",
        created_at AS "createdAt", updated_at AS "updatedAt"
       FROM discovery_cells ORDER BY category ASC, city ASC`
    );
    return result.rows as DiscoveryCell[];
  }

  async listLeadsDueForTemporalMonitoring(limit = 25): Promise<LeadRecord[]> {
    const leads = await this.listLeads();
    const now = Date.now();
    const due: LeadRecord[] = [];
    const excludedStatuses = new Set<LeadStatus>(['found', 'enriching', 'failed', 'rejected', 'scoring', 'arbitrating', 'drafting']);
    const p1Days = Math.max(1, Number(process.env.TEMPORAL_MONITOR_P1_INTERVAL_DAYS || 7));
    const p2Days = Math.max(p1Days, Number(process.env.TEMPORAL_MONITOR_P2_INTERVAL_DAYS || 14));
    const warmDays = Math.max(p2Days, Number(process.env.TEMPORAL_MONITOR_WARM_INTERVAL_DAYS || 30));
    const nurtureDays = Math.max(warmDays, Number(process.env.TEMPORAL_MONITOR_NURTURE_INTERVAL_DAYS || process.env.TEMPORAL_MONITOR_DEFAULT_INTERVAL_DAYS || 90));
    const dispositionRank: Record<string, number> = { hot: 0, warm: 1, nurture: 2, reject: 3 };
    const candidates: Array<{ lead: LeadRecord; capturedAt: number; intervalDays: number }> = [];
    for (const lead of leads) {
      // Every real, sufficiently processed lead with at least one refreshable
      // public source belongs to the monitoring population. Priority controls
      // frequency; it no longer decides whether a Nurture lead is invisible.
      const hasRefreshableSource = Boolean(lead.raw.googleMapsUrl || lead.raw.website || lead.raw.socialProfile || lead.raw.socialDiscovery);
      if (lead.isSynthetic || excludedStatuses.has(lead.status) || !hasRefreshableSource) continue;
      const disposition = String(lead.disposition || 'nurture').toLowerCase();
      const intervalDays = disposition === 'hot' || lead.priority === 'P1'
        ? p1Days
        : disposition === 'warm' || lead.priority === 'P2'
        ? p2Days
        : disposition === 'nurture' && lead.priority === 'P3'
        ? warmDays
        : nurtureDays;
      const identity = lead.placeId ? await this.getLeadIdentityByPlaceId(lead.placeId) : null;
      const latest = await this.getLatestTemporalSnapshot(lead.id, identity?.id || undefined);
      const capturedAt = latest ? Date.parse(latest.capturedAt) : 0;
      if (!latest || now - capturedAt >= intervalDays * 86400000) candidates.push({ lead, capturedAt, intervalDays });
    }
    candidates.sort((a, b) => (dispositionRank[String(a.lead.disposition || 'nurture')] ?? 2) - (dispositionRank[String(b.lead.disposition || 'nurture')] ?? 2) || a.capturedAt - b.capturedAt);
    due.push(...candidates.slice(0, Math.max(1, Math.min(limit, 100))).map((candidate) => candidate.lead));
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

  async addTraceEventsBatch(eventList: TraceEvent[]): Promise<void> {
    if (!eventList || eventList.length === 0) return;
    await this.init();
    if (this.useMemoryFallback || !this.db) {
      this.memoryFallback.events.push(...eventList);
      if (this.memoryFallback.events.length > 3000) {
        this.memoryFallback.events = this.memoryFallback.events.slice(-3000);
      }
      return;
    }

    try {
      const rows = eventList.map((event) => ({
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
      }));
      await this.db.insert(traceEvents).values(rows);
    } catch (err: any) {
      logger.error({ err: err.message, count: eventList.length }, 'Error batch adding trace events to PostgreSQL');
      if (process.env.NODE_ENV === 'production') this.throwOnProductionPersistenceFailure('Trace events batch persistence', err);
      this.memoryFallback.events.push(...eventList);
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

  // ==========================================================================
  // Multi-Tenant Client Layer & Grounded Conversation Engine Methods
  // Tenant-isolation invariant: All client-scoped queries require clientId parameter
  // ==========================================================================

  async createClient(data: Omit<ClientRecord, 'id' | 'createdAt' | 'updatedAt'> & { id?: string; isDemo?: boolean }): Promise<ClientRecord & { isDemo?: boolean }> {
    await this.init();
    const id = data.id || `cli_${randomUUID()}`;
    const now = new Date().toISOString();
    const isDemo = data.isDemo ?? false;
    const record: ClientRecord & { isDemo?: boolean } = {
      ...data,
      id,
      isDemo,
      planTier: data.planTier || null,
      monthlyFee: data.monthlyFee ?? null,
      sourceLeadId: data.sourceLeadId || null,
      escalationPhone: data.escalationPhone || null,
      escalationEmail: data.escalationEmail || null,
      businessHours: data.businessHours || null,
      notes: data.notes || null,
      createdAt: now,
      updatedAt: now,
    };

    if (this.useMemoryFallback || !this.db) {
      this.memoryFallback.clients[id] = record as any;
      return record;
    }

    try {
      await this.db.insert(clients).values({
        id: record.id,
        businessName: record.businessName,
        category: record.category,
        city: record.city,
        country: record.country,
        timezone: record.timezone,
        locale: record.locale,
        status: record.status,
        planTier: record.planTier,
        monthlyFee: record.monthlyFee,
        agentMode: record.agentMode,
        sourceLeadId: record.sourceLeadId,
        escalationPhone: record.escalationPhone,
        escalationEmail: record.escalationEmail,
        businessHours: record.businessHours,
        notes: record.notes,
        isDemo: isDemo,
        createdAt: record.createdAt,
        updatedAt: record.updatedAt,
      });
      return record;
    } catch (err: any) {
      logger.error({ err: err.message, clientId: id }, 'Error creating client in PostgreSQL');
      if (process.env.NODE_ENV === 'production') this.throwOnProductionPersistenceFailure('Create client', err);
      this.memoryFallback.clients[id] = record as any;
      return record;
    }
  }

  async getClient(clientId: string, options?: { includeDemo?: boolean }): Promise<(ClientRecord & { isDemo?: boolean }) | null> {
    // Tenant-isolation invariant: Lookup by primary key clientId
    await this.init();
    if (!clientId) return null;
    if (this.useMemoryFallback || !this.db) {
      const c = (this.memoryFallback.clients[clientId] as any) || null;
      if (!c) return null;
      if (!options?.includeDemo && c.isDemo) return null;
      return c;
    }

    try {
      const rows = await this.db.select().from(clients).where(eq(clients.id, clientId)).limit(1);
      if (rows.length === 0) {
        const fallback = (this.memoryFallback.clients[clientId] as any) || null;
        if (!fallback || (!options?.includeDemo && fallback.isDemo)) return null;
        return fallback;
      }
      const r = rows[0];
      if (!options?.includeDemo && r.isDemo) return null;
      return {
        id: r.id,
        businessName: r.businessName,
        category: r.category,
        city: r.city,
        country: r.country,
        timezone: r.timezone,
        locale: r.locale as any,
        status: r.status as any,
        planTier: r.planTier as any,
        monthlyFee: r.monthlyFee,
        agentMode: r.agentMode as any,
        sourceLeadId: r.sourceLeadId,
        escalationPhone: r.escalationPhone,
        escalationEmail: r.escalationEmail,
        businessHours: r.businessHours,
        notes: r.notes,
        isDemo: r.isDemo,
        createdAt: r.createdAt,
        updatedAt: r.updatedAt,
      };
    } catch (err: any) {
      logger.error({ err: err.message, clientId }, 'Error getting client from PostgreSQL');
      const c = (this.memoryFallback.clients[clientId] as any) || null;
      if (!c) return null;
      if (!options?.includeDemo && c.isDemo) return null;
      return c;
    }
  }

  async updateClient(clientId: string, data: Partial<ClientRecord & { isDemo?: boolean }>): Promise<ClientRecord | null> {
    // Tenant-isolation invariant: Scoped by clientId
    await this.init();
    const existing = await this.getClient(clientId, { includeDemo: true });
    if (!existing) return null;

    const now = new Date().toISOString();
    const updated: ClientRecord & { isDemo?: boolean } = {
      ...existing,
      ...data,
      id: clientId,
      updatedAt: now,
    };

    if (this.useMemoryFallback || !this.db) {
      this.memoryFallback.clients[clientId] = updated as any;
      return updated;
    }

    try {
      await this.db
        .update(clients)
        .set({
          businessName: updated.businessName,
          category: updated.category,
          city: updated.city,
          country: updated.country,
          timezone: updated.timezone,
          locale: updated.locale,
          status: updated.status,
          planTier: updated.planTier,
          monthlyFee: updated.monthlyFee,
          agentMode: updated.agentMode,
          sourceLeadId: updated.sourceLeadId,
          escalationPhone: updated.escalationPhone,
          escalationEmail: updated.escalationEmail,
          businessHours: updated.businessHours,
          notes: updated.notes,
          isDemo: updated.isDemo ?? existing.isDemo,
          updatedAt: now,
        })
        .where(eq(clients.id, clientId));
      return updated;
    } catch (err: any) {
      logger.error({ err: err.message, clientId }, 'Error updating client in PostgreSQL');
      if (process.env.NODE_ENV === 'production') this.throwOnProductionPersistenceFailure('Update client', err);
      this.memoryFallback.clients[clientId] = updated as any;
      return updated;
    }
  }

  async listClients(filters?: { status?: ClientStatus; includeDemo?: boolean }): Promise<(ClientRecord & { isDemo?: boolean })[]> {
    await this.init();
    if (this.useMemoryFallback || !this.db) {
      let list = Object.values(this.memoryFallback.clients) as (ClientRecord & { isDemo?: boolean })[];
      if (!filters?.includeDemo) list = list.filter((c) => !c.isDemo);
      if (filters?.status) list = list.filter((c) => c.status === filters.status);
      return list.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    }

    try {
      const conditions = [];
      if (!filters?.includeDemo) conditions.push(eq(clients.isDemo, false));
      if (filters?.status) conditions.push(eq(clients.status, filters.status));

      const query = conditions.length > 0
        ? this.db.select().from(clients).where(and(...conditions)).orderBy(desc(clients.createdAt))
        : this.db.select().from(clients).orderBy(desc(clients.createdAt));

      const rows = await query;
      if (rows.length === 0) {
        let fallback = Object.values(this.memoryFallback.clients) as (ClientRecord & { isDemo?: boolean })[];
        if (!filters?.includeDemo) fallback = fallback.filter((c) => !c.isDemo);
        if (filters?.status) fallback = fallback.filter((c) => c.status === filters.status);
        if (fallback.length) return fallback.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
      }
      return rows.map((r) => ({
        id: r.id,
        businessName: r.businessName,
        category: r.category,
        city: r.city,
        country: r.country,
        timezone: r.timezone,
        locale: r.locale as any,
        status: r.status as any,
        planTier: r.planTier as any,
        monthlyFee: r.monthlyFee,
        agentMode: r.agentMode as any,
        sourceLeadId: r.sourceLeadId,
        escalationPhone: r.escalationPhone,
        escalationEmail: r.escalationEmail,
        businessHours: r.businessHours,
        notes: r.notes,
        isDemo: r.isDemo,
        createdAt: r.createdAt,
        updatedAt: r.updatedAt,
      }));
    } catch (err: any) {
      logger.error({ err: err.message }, 'Error listing clients from PostgreSQL');
      let list = Object.values(this.memoryFallback.clients) as (ClientRecord & { isDemo?: boolean })[];
      if (!filters?.includeDemo) list = list.filter((c) => !c.isDemo);
      if (filters?.status) list = list.filter((c) => c.status === filters.status);
      return list.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    }
  }

  // --- Client Channels ---
  async createClientChannel(
    clientId: string,
    data: Omit<ClientChannelRecord, 'id' | 'clientId' | 'createdAt' | 'updatedAt'> & { id?: string }
  ): Promise<ClientChannelRecord> {
    // Tenant-isolation invariant: Created under verified clientId
    await this.init();
    const id = data.id || `chan_${randomUUID()}`;
    const now = new Date().toISOString();
    const record: ClientChannelRecord = {
      ...data,
      id,
      clientId,
      displayName: data.displayName || null,
      webhookVerifyToken: data.webhookVerifyToken || null,
      status: data.status || 'pending',
      lastInboundAt: data.lastInboundAt || null,
      lastOutboundAt: data.lastOutboundAt || null,
      lastErrorAt: data.lastErrorAt || null,
      lastError: data.lastError || null,
      createdAt: now,
      updatedAt: now,
    };

    if (this.useMemoryFallback || !this.db) {
      this.memoryFallback.clientChannels[id] = record;
      return record;
    }

    try {
      await this.db.insert(clientChannels).values({
        id: record.id,
        clientId: record.clientId,
        platform: record.platform,
        externalId: record.externalId,
        displayName: record.displayName,
        credentialsEncrypted: record.credentialsEncrypted,
        webhookVerifyToken: record.webhookVerifyToken,
        status: record.status,
        lastInboundAt: record.lastInboundAt,
        lastOutboundAt: record.lastOutboundAt,
        lastErrorAt: record.lastErrorAt,
        lastError: record.lastError,
        createdAt: record.createdAt,
        updatedAt: record.updatedAt,
      });
      return record;
    } catch (err: any) {
      logger.error({ err: err.message, clientId, channelId: id }, 'Error creating client channel in PostgreSQL');
      if (process.env.NODE_ENV === 'production') this.throwOnProductionPersistenceFailure('Create client channel', err);
      this.memoryFallback.clientChannels[id] = record;
      return record;
    }
  }

  async getClientChannel(clientId: string, channelId: string): Promise<ClientChannelRecord | null> {
    // Tenant-isolation invariant: Where clientId and channelId
    await this.init();
    if (!clientId || !channelId) return null;
    if (this.useMemoryFallback || !this.db) {
      const ch = this.memoryFallback.clientChannels[channelId];
      return ch && ch.clientId === clientId ? ch : null;
    }

    try {
      const rows = await this.db
        .select()
        .from(clientChannels)
        .where(and(eq(clientChannels.clientId, clientId), eq(clientChannels.id, channelId)))
        .limit(1);
      if (rows.length === 0) return null;
      const r = rows[0];
      return {
        id: r.id,
        clientId: r.clientId,
        platform: r.platform as any,
        externalId: r.externalId,
        displayName: r.displayName,
        credentialsEncrypted: r.credentialsEncrypted,
        webhookVerifyToken: r.webhookVerifyToken,
        status: r.status as any,
        lastInboundAt: r.lastInboundAt,
        lastOutboundAt: r.lastOutboundAt,
        lastErrorAt: r.lastErrorAt,
        lastError: r.lastError,
        createdAt: r.createdAt,
        updatedAt: r.updatedAt,
      };
    } catch (err: any) {
      logger.error({ err: err.message, clientId, channelId }, 'Error getting client channel from PostgreSQL');
      const ch = this.memoryFallback.clientChannels[channelId];
      return ch && ch.clientId === clientId ? ch : null;
    }
  }

  async getClientChannels(clientId: string): Promise<ClientChannelRecord[]> {
    // Tenant-isolation invariant: Where clientId
    await this.init();
    if (!clientId) return [];
    if (this.useMemoryFallback || !this.db) {
      return Object.values(this.memoryFallback.clientChannels).filter((c) => c.clientId === clientId);
    }

    try {
      const rows = await this.db
        .select()
        .from(clientChannels)
        .where(eq(clientChannels.clientId, clientId))
        .orderBy(desc(clientChannels.createdAt));
      return rows.map((r) => ({
        id: r.id,
        clientId: r.clientId,
        platform: r.platform as any,
        externalId: r.externalId,
        displayName: r.displayName,
        credentialsEncrypted: r.credentialsEncrypted,
        webhookVerifyToken: r.webhookVerifyToken,
        status: r.status as any,
        lastInboundAt: r.lastInboundAt,
        lastOutboundAt: r.lastOutboundAt,
        lastErrorAt: r.lastErrorAt,
        lastError: r.lastError,
        createdAt: r.createdAt,
        updatedAt: r.updatedAt,
      }));
    } catch (err: any) {
      logger.error({ err: err.message, clientId }, 'Error listing client channels from PostgreSQL');
      return Object.values(this.memoryFallback.clientChannels).filter((c) => c.clientId === clientId);
    }
  }

  async updateClientChannel(
    clientId: string,
    channelId: string,
    data: Partial<ClientChannelRecord>
  ): Promise<ClientChannelRecord | null> {
    // Tenant-isolation invariant: Where clientId and channelId
    await this.init();
    const existing = await this.getClientChannel(clientId, channelId);
    if (!existing) return null;

    const now = new Date().toISOString();
    const updated: ClientChannelRecord = {
      ...existing,
      ...data,
      id: channelId,
      clientId,
      updatedAt: now,
    };

    if (this.useMemoryFallback || !this.db) {
      this.memoryFallback.clientChannels[channelId] = updated;
      return updated;
    }

    try {
      await this.db
        .update(clientChannels)
        .set({
          platform: updated.platform,
          externalId: updated.externalId,
          displayName: updated.displayName,
          credentialsEncrypted: updated.credentialsEncrypted,
          webhookVerifyToken: updated.webhookVerifyToken,
          status: updated.status,
          lastInboundAt: updated.lastInboundAt,
          lastOutboundAt: updated.lastOutboundAt,
          lastErrorAt: updated.lastErrorAt,
          lastError: updated.lastError,
          updatedAt: now,
        })
        .where(and(eq(clientChannels.clientId, clientId), eq(clientChannels.id, channelId)));
      return updated;
    } catch (err: any) {
      logger.error({ err: err.message, clientId, channelId }, 'Error updating client channel in PostgreSQL');
      if (process.env.NODE_ENV === 'production') this.throwOnProductionPersistenceFailure('Update client channel', err);
      this.memoryFallback.clientChannels[channelId] = updated;
      return updated;
    }
  }

  async resolveChannelByExternalId(
    platform: ChannelPlatform,
    externalId: string
  ): Promise<{ channel: ClientChannelRecord; client: ClientRecord } | null> {
    // Global platform lookup using the unique index (platform, externalId)
    await this.init();
    if (this.useMemoryFallback || !this.db) {
      const ch = Object.values(this.memoryFallback.clientChannels).find(
        (c) => c.platform === platform && c.externalId === externalId
      );
      if (!ch) return null;
      const cl = this.memoryFallback.clients[ch.clientId];
      if (!cl) return null;
      return { channel: ch, client: cl };
    }

    try {
      const rows = await this.db
        .select()
        .from(clientChannels)
        .where(and(eq(clientChannels.platform, platform), eq(clientChannels.externalId, externalId)))
        .limit(1);
      if (rows.length === 0) return null;
      const chRow = rows[0];
      const channel: ClientChannelRecord = {
        id: chRow.id,
        clientId: chRow.clientId,
        platform: chRow.platform as any,
        externalId: chRow.externalId,
        displayName: chRow.displayName,
        credentialsEncrypted: chRow.credentialsEncrypted,
        webhookVerifyToken: chRow.webhookVerifyToken,
        status: chRow.status as any,
        lastInboundAt: chRow.lastInboundAt,
        lastOutboundAt: chRow.lastOutboundAt,
        lastErrorAt: chRow.lastErrorAt,
        lastError: chRow.lastError,
        createdAt: chRow.createdAt,
        updatedAt: chRow.updatedAt,
      };

      const client = await this.getClient(channel.clientId);
      if (!client) return null;
      return { channel, client };
    } catch (err: any) {
      logger.error({ err: err.message, platform, externalId }, 'Error resolving channel by external ID');
      const ch = Object.values(this.memoryFallback.clientChannels).find(
        (c) => c.platform === platform && c.externalId === externalId
      );
      if (!ch) return null;
      const cl = this.memoryFallback.clients[ch.clientId];
      if (!cl) return null;
      return { channel: ch, client: cl };
    }
  }

  // --- Client Services (Single Source of Truth for Prices) ---
  async createClientService(
    clientId: string,
    data: Omit<ClientServiceRecord, 'id' | 'clientId' | 'createdAt' | 'updatedAt'> & { id?: string }
  ): Promise<ClientServiceRecord> {
    // Tenant-isolation invariant: Created under verified clientId
    await this.init();
    const id = data.id || `svc_${randomUUID()}`;
    const now = new Date().toISOString();
    const record: ClientServiceRecord = {
      ...data,
      id,
      clientId,
      description: data.description || null,
      price: data.price ?? null,
      currency: data.currency || 'USD',
      depositRequired: data.depositRequired ?? null,
      isActive: data.isActive ?? true,
      sortOrder: data.sortOrder ?? null,
      createdAt: now,
      updatedAt: now,
    };

    if (this.useMemoryFallback || !this.db) {
      this.memoryFallback.clientServices[id] = record;
      return record;
    }

    try {
      await this.db.insert(clientServices).values({
        id: record.id,
        clientId: record.clientId,
        name: record.name,
        description: record.description,
        durationMinutes: record.durationMinutes,
        price: record.price,
        currency: record.currency,
        depositRequired: record.depositRequired,
        isActive: record.isActive,
        sortOrder: record.sortOrder,
        createdAt: record.createdAt,
        updatedAt: record.updatedAt,
      });
      return record;
    } catch (err: any) {
      logger.error({ err: err.message, clientId, serviceId: id }, 'Error creating client service in PostgreSQL');
      if (process.env.NODE_ENV === 'production') this.throwOnProductionPersistenceFailure('Create client service', err);
      this.memoryFallback.clientServices[id] = record;
      return record;
    }
  }

  async getClientServices(clientId: string, activeOnly = false): Promise<ClientServiceRecord[]> {
    // Tenant-isolation invariant: Scoped to clientId
    await this.init();
    if (!clientId) return [];
    if (this.useMemoryFallback || !this.db) {
      let list = Object.values(this.memoryFallback.clientServices).filter((s) => s.clientId === clientId);
      if (activeOnly) list = list.filter((s) => s.isActive);
      return list.sort((a, b) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0));
    }

    try {
      const query = activeOnly
        ? this.db
            .select()
            .from(clientServices)
            .where(and(eq(clientServices.clientId, clientId), eq(clientServices.isActive, true)))
            .orderBy(clientServices.sortOrder)
        : this.db
            .select()
            .from(clientServices)
            .where(eq(clientServices.clientId, clientId))
            .orderBy(clientServices.sortOrder);
      const rows = await query;
      if (rows.length === 0) {
        let fallback = Object.values(this.memoryFallback.clientServices).filter((s) => s.clientId === clientId);
        if (activeOnly) fallback = fallback.filter((s) => s.isActive);
        if (fallback.length) return fallback.sort((a, b) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0));
      }
      return rows.map((r) => ({
        id: r.id,
        clientId: r.clientId,
        name: r.name,
        description: r.description,
        durationMinutes: r.durationMinutes,
        price: r.price,
        currency: r.currency,
        depositRequired: r.depositRequired,
        isActive: r.isActive,
        sortOrder: r.sortOrder,
        createdAt: r.createdAt,
        updatedAt: r.updatedAt,
      }));
    } catch (err: any) {
      logger.error({ err: err.message, clientId }, 'Error listing client services from PostgreSQL');
      let list = Object.values(this.memoryFallback.clientServices).filter((s) => s.clientId === clientId);
      if (activeOnly) list = list.filter((s) => s.isActive);
      return list;
    }
  }

  async getClientService(clientId: string, serviceId: string): Promise<ClientServiceRecord | null> {
    // Tenant-isolation invariant: Scoped to clientId and serviceId
    await this.init();
    if (!clientId || !serviceId) return null;
    if (this.useMemoryFallback || !this.db) {
      const svc = this.memoryFallback.clientServices[serviceId];
      return svc && svc.clientId === clientId ? svc : null;
    }

    try {
      const rows = await this.db
        .select()
        .from(clientServices)
        .where(and(eq(clientServices.clientId, clientId), eq(clientServices.id, serviceId)))
        .limit(1);
      if (rows.length === 0) return null;
      const r = rows[0];
      return {
        id: r.id,
        clientId: r.clientId,
        name: r.name,
        description: r.description,
        durationMinutes: r.durationMinutes,
        price: r.price,
        currency: r.currency,
        depositRequired: r.depositRequired,
        isActive: r.isActive,
        sortOrder: r.sortOrder,
        createdAt: r.createdAt,
        updatedAt: r.updatedAt,
      };
    } catch (err: any) {
      logger.error({ err: err.message, clientId, serviceId }, 'Error getting client service from PostgreSQL');
      const svc = this.memoryFallback.clientServices[serviceId];
      return svc && svc.clientId === clientId ? svc : null;
    }
  }

  async updateClientService(
    clientId: string,
    serviceId: string,
    data: Partial<ClientServiceRecord>
  ): Promise<ClientServiceRecord | null> {
    // Tenant-isolation invariant: Scoped to clientId and serviceId
    await this.init();
    const existing = await this.getClientService(clientId, serviceId);
    if (!existing) return null;

    const now = new Date().toISOString();
    const updated: ClientServiceRecord = {
      ...existing,
      ...data,
      id: serviceId,
      clientId,
      updatedAt: now,
    };

    if (this.useMemoryFallback || !this.db) {
      this.memoryFallback.clientServices[serviceId] = updated;
      return updated;
    }

    try {
      await this.db
        .update(clientServices)
        .set({
          name: updated.name,
          description: updated.description,
          durationMinutes: updated.durationMinutes,
          price: updated.price,
          currency: updated.currency,
          depositRequired: updated.depositRequired,
          isActive: updated.isActive,
          sortOrder: updated.sortOrder,
          updatedAt: now,
        })
        .where(and(eq(clientServices.clientId, clientId), eq(clientServices.id, serviceId)));
      return updated;
    } catch (err: any) {
      logger.error({ err: err.message, clientId, serviceId }, 'Error updating client service in PostgreSQL');
      if (process.env.NODE_ENV === 'production') this.throwOnProductionPersistenceFailure('Update client service', err);
      this.memoryFallback.clientServices[serviceId] = updated;
      return updated;
    }
  }

  async deleteClientService(clientId: string, serviceId: string): Promise<boolean> {
    // Tenant-isolation invariant: Scoped to clientId and serviceId
    await this.init();
    const existing = await this.getClientService(clientId, serviceId);
    if (!existing) return false;

    if (this.useMemoryFallback || !this.db) {
      delete this.memoryFallback.clientServices[serviceId];
      return true;
    }

    try {
      await this.db
        .delete(clientServices)
        .where(and(eq(clientServices.clientId, clientId), eq(clientServices.id, serviceId)));
      return true;
    } catch (err: any) {
      logger.error({ err: err.message, clientId, serviceId }, 'Error deleting client service in PostgreSQL');
      return false;
    }
  }

  // --- Client Resources ---
  async createClientResource(
    clientId: string,
    data: Omit<ClientResourceRecord, 'id' | 'clientId' | 'createdAt'> & { id?: string }
  ): Promise<ClientResourceRecord> {
    // Tenant-isolation invariant: Scoped to clientId
    await this.init();
    const id = data.id || `res_${randomUUID()}`;
    const now = new Date().toISOString();
    const record: ClientResourceRecord = {
      ...data,
      id,
      clientId,
      workingHours: data.workingHours || null,
      isActive: data.isActive ?? true,
      createdAt: now,
    };

    if (this.useMemoryFallback || !this.db) {
      this.memoryFallback.clientResources[id] = record;
      return record;
    }

    try {
      await this.db.insert(clientResources).values({
        id: record.id,
        clientId: record.clientId,
        name: record.name,
        type: record.type,
        workingHours: record.workingHours,
        isActive: record.isActive,
        createdAt: record.createdAt,
      });
      return record;
    } catch (err: any) {
      logger.error({ err: err.message, clientId, resourceId: id }, 'Error creating client resource in PostgreSQL');
      if (process.env.NODE_ENV === 'production') this.throwOnProductionPersistenceFailure('Create client resource', err);
      this.memoryFallback.clientResources[id] = record;
      return record;
    }
  }

  async getClientResources(clientId: string, activeOnly = false): Promise<ClientResourceRecord[]> {
    // Tenant-isolation invariant: Scoped to clientId
    await this.init();
    if (!clientId) return [];
    if (this.useMemoryFallback || !this.db) {
      let list = Object.values(this.memoryFallback.clientResources).filter((r) => r.clientId === clientId);
      if (activeOnly) list = list.filter((r) => r.isActive);
      return list;
    }

    try {
      const query = activeOnly
        ? this.db
            .select()
            .from(clientResources)
            .where(and(eq(clientResources.clientId, clientId), eq(clientResources.isActive, true)))
        : this.db.select().from(clientResources).where(eq(clientResources.clientId, clientId));
      const rows = await query;
      return rows.map((r) => ({
        id: r.id,
        clientId: r.clientId,
        name: r.name,
        type: r.type as any,
        workingHours: r.workingHours,
        isActive: r.isActive,
        createdAt: r.createdAt,
      }));
    } catch (err: any) {
      logger.error({ err: err.message, clientId }, 'Error listing client resources from PostgreSQL');
      let list = Object.values(this.memoryFallback.clientResources).filter((r) => r.clientId === clientId);
      if (activeOnly) list = list.filter((r) => r.isActive);
      return list;
    }
  }

  async getClientResource(clientId: string, resourceId: string): Promise<ClientResourceRecord | null> {
    // Tenant-isolation invariant: Scoped to clientId and resourceId
    await this.init();
    if (!clientId || !resourceId) return null;
    if (this.useMemoryFallback || !this.db) {
      const res = this.memoryFallback.clientResources[resourceId];
      return res && res.clientId === clientId ? res : null;
    }

    try {
      const rows = await this.db
        .select()
        .from(clientResources)
        .where(and(eq(clientResources.clientId, clientId), eq(clientResources.id, resourceId)))
        .limit(1);
      if (rows.length === 0) return null;
      const r = rows[0];
      return {
        id: r.id,
        clientId: r.clientId,
        name: r.name,
        type: r.type as any,
        workingHours: r.workingHours,
        isActive: r.isActive,
        createdAt: r.createdAt,
      };
    } catch (err: any) {
      logger.error({ err: err.message, clientId, resourceId }, 'Error getting client resource from PostgreSQL');
      const res = this.memoryFallback.clientResources[resourceId];
      return res && res.clientId === clientId ? res : null;
    }
  }

  async updateClientResource(
    clientId: string,
    resourceId: string,
    data: Partial<ClientResourceRecord>
  ): Promise<ClientResourceRecord | null> {
    // Tenant-isolation invariant: Scoped to clientId and resourceId
    await this.init();
    const existing = await this.getClientResource(clientId, resourceId);
    if (!existing) return null;

    const updated: ClientResourceRecord = {
      ...existing,
      ...data,
      id: resourceId,
      clientId,
    };

    if (this.useMemoryFallback || !this.db) {
      this.memoryFallback.clientResources[resourceId] = updated;
      return updated;
    }

    try {
      await this.db
        .update(clientResources)
        .set({
          name: updated.name,
          type: updated.type,
          workingHours: updated.workingHours,
          isActive: updated.isActive,
        })
        .where(and(eq(clientResources.clientId, clientId), eq(clientResources.id, resourceId)));
      return updated;
    } catch (err: any) {
      logger.error({ err: err.message, clientId, resourceId }, 'Error updating client resource in PostgreSQL');
      if (process.env.NODE_ENV === 'production') this.throwOnProductionPersistenceFailure('Update client resource', err);
      this.memoryFallback.clientResources[resourceId] = updated;
      return updated;
    }
  }

  // --- Client Knowledge Base ---
  async createClientKnowledge(
    clientId: string,
    data: Omit<ClientKnowledgeRecord, 'id' | 'clientId' | 'version' | 'createdAt' | 'updatedAt'> & {
      id?: string;
      version?: number;
    }
  ): Promise<ClientKnowledgeRecord> {
    // Tenant-isolation invariant: Created under verified clientId
    await this.init();
    const id = data.id || `kb_${randomUUID()}`;
    const now = new Date().toISOString();
    const record: ClientKnowledgeRecord = {
      ...data,
      id,
      clientId,
      title: data.title || null,
      structured: data.structured || null,
      language: data.language || 'ur',
      isActive: data.isActive ?? true,
      version: data.version || 1,
      embedding: data.embedding || null,
      embeddingModel: data.embeddingModel || null,
      sourceType: data.sourceType || 'operator',
      updatedBy: data.updatedBy || null,
      createdAt: now,
      updatedAt: now,
    };

    if (this.useMemoryFallback || !this.db) {
      this.memoryFallback.clientKnowledge[id] = record;
      return record;
    }

    try {
      await this.db.insert(clientKnowledge).values({
        id: record.id,
        clientId: record.clientId,
        kind: record.kind,
        title: record.title,
        body: record.body,
        structured: record.structured,
        language: record.language,
        isActive: record.isActive,
        version: record.version,
        embedding: record.embedding as any,
        embeddingModel: record.embeddingModel,
        sourceType: record.sourceType,
        updatedBy: record.updatedBy,
        createdAt: record.createdAt,
        updatedAt: record.updatedAt,
      });
      return record;
    } catch (err: any) {
      logger.error({ err: err.message, clientId, knowledgeId: id }, 'Error creating client knowledge in PostgreSQL');
      if (process.env.NODE_ENV === 'production') this.throwOnProductionPersistenceFailure('Create client knowledge', err);
      this.memoryFallback.clientKnowledge[id] = record;
      return record;
    }
  }

  async getClientKnowledgeList(
    clientId: string,
    filters?: { kind?: KnowledgeKind; activeOnly?: boolean }
  ): Promise<ClientKnowledgeRecord[]> {
    // Tenant-isolation invariant: Scoped to clientId
    await this.init();
    if (!clientId) return [];
    if (this.useMemoryFallback || !this.db) {
      let list = Object.values(this.memoryFallback.clientKnowledge).filter((k) => k.clientId === clientId);
      if (filters?.kind) list = list.filter((k) => k.kind === filters.kind);
      if (filters?.activeOnly) list = list.filter((k) => k.isActive);
      return list.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    }

    try {
      let conditions = [eq(clientKnowledge.clientId, clientId)];
      if (filters?.kind) conditions.push(eq(clientKnowledge.kind, filters.kind));
      if (filters?.activeOnly) conditions.push(eq(clientKnowledge.isActive, true));

      const rows = await this.db
        .select()
        .from(clientKnowledge)
        .where(and(...conditions))
        .orderBy(desc(clientKnowledge.updatedAt));

      return rows.map((r) => ({
        id: r.id,
        clientId: r.clientId,
        kind: r.kind as any,
        title: r.title,
        body: r.body,
        structured: r.structured as any,
        language: r.language as any,
        isActive: r.isActive,
        version: r.version,
        embedding: (r.embedding as any) || null,
        embeddingModel: r.embeddingModel,
        sourceType: r.sourceType as any,
        updatedBy: r.updatedBy,
        createdAt: r.createdAt,
        updatedAt: r.updatedAt,
      }));
    } catch (err: any) {
      logger.error({ err: err.message, clientId }, 'Error listing client knowledge from PostgreSQL');
      let list = Object.values(this.memoryFallback.clientKnowledge).filter((k) => k.clientId === clientId);
      if (filters?.kind) list = list.filter((k) => k.kind === filters.kind);
      if (filters?.activeOnly) list = list.filter((k) => k.isActive);
      return list;
    }
  }

  async getClientKnowledge(clientId: string, knowledgeId: string): Promise<ClientKnowledgeRecord | null> {
    // Tenant-isolation invariant: Scoped to clientId and knowledgeId
    await this.init();
    if (!clientId || !knowledgeId) return null;
    if (this.useMemoryFallback || !this.db) {
      const kb = this.memoryFallback.clientKnowledge[knowledgeId];
      return kb && kb.clientId === clientId ? kb : null;
    }

    try {
      const rows = await this.db
        .select()
        .from(clientKnowledge)
        .where(and(eq(clientKnowledge.clientId, clientId), eq(clientKnowledge.id, knowledgeId)))
        .limit(1);
      if (rows.length === 0) return null;
      const r = rows[0];
      return {
        id: r.id,
        clientId: r.clientId,
        kind: r.kind as any,
        title: r.title,
        body: r.body,
        structured: r.structured as any,
        language: r.language as any,
        isActive: r.isActive,
        version: r.version,
        embedding: (r.embedding as any) || null,
        embeddingModel: r.embeddingModel,
        sourceType: r.sourceType as any,
        updatedBy: r.updatedBy,
        createdAt: r.createdAt,
        updatedAt: r.updatedAt,
      };
    } catch (err: any) {
      logger.error({ err: err.message, clientId, knowledgeId }, 'Error getting client knowledge from PostgreSQL');
      const kb = this.memoryFallback.clientKnowledge[knowledgeId];
      return kb && kb.clientId === clientId ? kb : null;
    }
  }

  async updateClientKnowledge(
    clientId: string,
    knowledgeId: string,
    data: Partial<ClientKnowledgeRecord>
  ): Promise<ClientKnowledgeRecord | null> {
    // Tenant-isolation invariant: Scoped to clientId and knowledgeId
    await this.init();
    const existing = await this.getClientKnowledge(clientId, knowledgeId);
    if (!existing) return null;

    const now = new Date().toISOString();
    const updated: ClientKnowledgeRecord = {
      ...existing,
      ...data,
      id: knowledgeId,
      clientId,
      version: (existing.version || 1) + 1,
      updatedAt: now,
    };

    if (this.useMemoryFallback || !this.db) {
      this.memoryFallback.clientKnowledge[knowledgeId] = updated;
      return updated;
    }

    try {
      await this.db
        .update(clientKnowledge)
        .set({
          kind: updated.kind,
          title: updated.title,
          body: updated.body,
          structured: updated.structured,
          language: updated.language,
          isActive: updated.isActive,
          version: updated.version,
          embedding: updated.embedding as any,
          embeddingModel: updated.embeddingModel,
          sourceType: updated.sourceType,
          updatedBy: updated.updatedBy,
          updatedAt: now,
        })
        .where(and(eq(clientKnowledge.clientId, clientId), eq(clientKnowledge.id, knowledgeId)));
      return updated;
    } catch (err: any) {
      logger.error({ err: err.message, clientId, knowledgeId }, 'Error updating client knowledge in PostgreSQL');
      if (process.env.NODE_ENV === 'production') this.throwOnProductionPersistenceFailure('Update client knowledge', err);
      this.memoryFallback.clientKnowledge[knowledgeId] = updated;
      return updated;
    }
  }

  async deactivateClientKnowledge(clientId: string, knowledgeId: string): Promise<boolean> {
    // Tenant-isolation invariant: Scoped to clientId and knowledgeId
    const res = await this.updateClientKnowledge(clientId, knowledgeId, { isActive: false });
    return Boolean(res);
  }

  async searchKnowledgeVector(
    clientId: string,
    embedding: number[],
    topK = 5,
    kinds?: KnowledgeKind[]
  ): Promise<Array<ClientKnowledgeRecord & { score: number }>> {
    // Tenant-isolation invariant: Scoped strictly to clientId and isActive
    await this.init();
    if (!clientId || !embedding || embedding.length === 0) return [];

    if (this.useMemoryFallback || !this.db) {
      let entries = Object.values(this.memoryFallback.clientKnowledge).filter(
        (k) => k.clientId === clientId && k.isActive && k.embedding && k.embedding.length > 0
      );
      if (kinds && kinds.length > 0) entries = entries.filter((k) => kinds.includes(k.kind));

      const scored = entries
        .map((entry) => {
          const sim = cosineSimilarityHelper(embedding, entry.embedding!);
          return { ...entry, score: sim };
        })
        .filter((e) => e.score > 0)
        .sort((a, b) => b.score - a.score)
        .slice(0, topK);
      return scored;
    }

    try {
      const vectorLiteral = `[${embedding.join(',')}]`;
      let kindClause = '';
      if (kinds && kinds.length > 0) {
        const quotedKinds = kinds.map((k) => `'${k.replace(/'/g, "''")}'`).join(',');
        kindClause = `AND kind IN (${quotedKinds})`;
      }

      const rawSql = `
        SELECT id, client_id, kind, title, body, structured, language, is_active, version,
               embedding, embedding_model, source_type, updated_by, created_at, updated_at,
               1 - (embedding <=> $1::vector) AS score
        FROM client_knowledge
        WHERE client_id = $2 AND is_active = true AND embedding IS NOT NULL ${kindClause}
        ORDER BY embedding <=> $1::vector
        LIMIT $3
      `;

      const result = await this.pool?.query(rawSql, [vectorLiteral, clientId, topK]);
      if (!result || !result.rows) return [];

      return result.rows.map((r: any) => ({
        id: r.id,
        clientId: r.client_id,
        kind: r.kind,
        title: r.title,
        body: r.body,
        structured: r.structured,
        language: r.language,
        isActive: r.is_active,
        version: r.version,
        embedding: r.embedding,
        embeddingModel: r.embedding_model,
        sourceType: r.source_type,
        updatedBy: r.updated_by,
        createdAt: r.created_at,
        updatedAt: r.updated_at,
        score: Number(r.score) || 0,
      }));
    } catch (err: any) {
      logger.warn({ err: err.message, clientId }, 'Vector search via pgvector failed; falling back to in-memory vector comparison');
      let entries = Object.values(this.memoryFallback.clientKnowledge).filter(
        (k) => k.clientId === clientId && k.isActive && k.embedding && k.embedding.length > 0
      );
      if (kinds && kinds.length > 0) entries = entries.filter((k) => kinds.includes(k.kind));
      return entries
        .map((entry) => ({ ...entry, score: cosineSimilarityHelper(embedding, entry.embedding!) }))
        .filter((e) => e.score > 0)
        .sort((a, b) => b.score - a.score)
        .slice(0, topK);
    }
  }

  async searchKnowledgeKeyword(
    clientId: string,
    query: string,
    topK = 5,
    kinds?: KnowledgeKind[]
  ): Promise<Array<ClientKnowledgeRecord & { score: number }>> {
    // Tenant-isolation invariant: Scoped strictly to clientId and isActive
    await this.init();
    if (!clientId || !query) return [];
    const lowerQuery = query.toLowerCase();
    const queryWords = lowerQuery.split(/\s+/).filter((w) => w.length > 1);

    const allKnowledge = await this.getClientKnowledgeList(clientId, { activeOnly: true, kind: kinds?.length === 1 ? kinds[0] : undefined });
    let filtered = allKnowledge;
    if (kinds && kinds.length > 1) {
      filtered = filtered.filter((k) => kinds.includes(k.kind));
    }

    const scored = filtered
      .map((item) => {
        const text = `${item.title || ''} ${item.body}`.toLowerCase();
        let matchCount = 0;
        for (const word of queryWords) {
          if (text.includes(word)) matchCount++;
        }
        const exactMatch = text.includes(lowerQuery) ? 0.3 : 0;
        const ratio = queryWords.length > 0 ? matchCount / queryWords.length : 0;
        const score = Math.min(0.75, 0.4 * ratio + exactMatch);
        return { ...item, score };
      })
      .filter((item) => item.score > 0.05)
      .sort((a, b) => b.score - a.score)
      .slice(0, topK);

    return scored;
  }

  // --- Conversations ---
  async createConversation(
    clientId: string,
    data: Omit<ConversationRecord, 'id' | 'clientId' | 'escalationCount' | 'messageCount' | 'createdAt' | 'updatedAt'> & {
      id?: string;
    }
  ): Promise<ConversationRecord> {
    // Tenant-isolation invariant: Created under verified clientId
    await this.init();
    const id = data.id || `conv_${randomUUID()}`;
    const now = new Date().toISOString();
    const record: ConversationRecord = {
      ...data,
      id,
      clientId,
      customerName: data.customerName || null,
      customerPhone: data.customerPhone || null,
      locale: data.locale || null,
      state: data.state || 'new',
      detectedIntent: data.detectedIntent || null,
      assignedTo: data.assignedTo || null,
      firstInboundAt: data.firstInboundAt || null,
      firstResponseAt: data.firstResponseAt || null,
      lastInboundAt: data.lastInboundAt || null,
      lastOutboundAt: data.lastOutboundAt || null,
      humanTakeoverAt: data.humanTakeoverAt || null,
      serviceWindowExpiresAt: data.serviceWindowExpiresAt || null,
      escalationCount: 0,
      messageCount: 0,
      closedAt: data.closedAt || null,
      createdAt: now,
      updatedAt: now,
    };

    if (this.useMemoryFallback || !this.db) {
      this.memoryFallback.conversations[id] = record;
      return record;
    }

    try {
      await this.db.insert(conversations).values({
        id: record.id,
        clientId: record.clientId,
        channelId: record.channelId,
        platform: record.platform,
        customerExternalId: record.customerExternalId,
        customerName: record.customerName,
        customerPhone: record.customerPhone,
        locale: record.locale,
        state: record.state,
        detectedIntent: record.detectedIntent,
        assignedTo: record.assignedTo,
        firstInboundAt: record.firstInboundAt,
        firstResponseAt: record.firstResponseAt,
        lastInboundAt: record.lastInboundAt,
        lastOutboundAt: record.lastOutboundAt,
        humanTakeoverAt: record.humanTakeoverAt,
        serviceWindowExpiresAt: record.serviceWindowExpiresAt,
        escalationCount: record.escalationCount,
        messageCount: record.messageCount,
        closedAt: record.closedAt,
        createdAt: record.createdAt,
        updatedAt: record.updatedAt,
      });
      return record;
    } catch (err: any) {
      logger.error({ err: err.message, clientId, conversationId: id }, 'Error creating conversation in PostgreSQL');
      if (process.env.NODE_ENV === 'production') this.throwOnProductionPersistenceFailure('Create conversation', err);
      this.memoryFallback.conversations[id] = record;
      return record;
    }
  }

  async getConversation(clientId: string, conversationId: string): Promise<ConversationRecord | null> {
    // Tenant-isolation invariant: Scoped to clientId and conversationId
    await this.init();
    if (!clientId || !conversationId) return null;
    if (this.useMemoryFallback || !this.db) {
      const conv = this.memoryFallback.conversations[conversationId];
      return conv && conv.clientId === clientId ? conv : null;
    }

    try {
      const rows = await this.db
        .select()
        .from(conversations)
        .where(and(eq(conversations.clientId, clientId), eq(conversations.id, conversationId)))
        .limit(1);
      if (rows.length === 0) return null;
      const r = rows[0];
      return {
        id: r.id,
        clientId: r.clientId,
        channelId: r.channelId,
        platform: r.platform as any,
        customerExternalId: r.customerExternalId,
        customerName: r.customerName,
        customerPhone: r.customerPhone,
        locale: r.locale,
        state: r.state as any,
        detectedIntent: r.detectedIntent,
        assignedTo: r.assignedTo,
        firstInboundAt: r.firstInboundAt,
        firstResponseAt: r.firstResponseAt,
        lastInboundAt: r.lastInboundAt,
        lastOutboundAt: r.lastOutboundAt,
        humanTakeoverAt: r.humanTakeoverAt,
        serviceWindowExpiresAt: r.serviceWindowExpiresAt,
        escalationCount: r.escalationCount,
        messageCount: r.messageCount,
        closedAt: r.closedAt,
        createdAt: r.createdAt,
        updatedAt: r.updatedAt,
      };
    } catch (err: any) {
      logger.error({ err: err.message, clientId, conversationId }, 'Error getting conversation from PostgreSQL');
      const conv = this.memoryFallback.conversations[conversationId];
      return conv && conv.clientId === clientId ? conv : null;
    }
  }

  async getConversationByCustomer(
    clientId: string,
    channelId: string,
    customerExternalId: string
  ): Promise<ConversationRecord | null> {
    // Tenant-isolation invariant: Scoped to clientId, channelId, and customerExternalId
    await this.init();
    if (!clientId || !channelId || !customerExternalId) return null;
    if (this.useMemoryFallback || !this.db) {
      const conv = Object.values(this.memoryFallback.conversations).find(
        (c) => c.clientId === clientId && c.channelId === channelId && c.customerExternalId === customerExternalId
      );
      return conv || null;
    }

    try {
      const rows = await this.db
        .select()
        .from(conversations)
        .where(
          and(
            eq(conversations.clientId, clientId),
            eq(conversations.channelId, channelId),
            eq(conversations.customerExternalId, customerExternalId)
          )
        )
        .limit(1);
      if (rows.length === 0) return null;
      const r = rows[0];
      return {
        id: r.id,
        clientId: r.clientId,
        channelId: r.channelId,
        platform: r.platform as any,
        customerExternalId: r.customerExternalId,
        customerName: r.customerName,
        customerPhone: r.customerPhone,
        locale: r.locale,
        state: r.state as any,
        detectedIntent: r.detectedIntent,
        assignedTo: r.assignedTo,
        firstInboundAt: r.firstInboundAt,
        firstResponseAt: r.firstResponseAt,
        lastInboundAt: r.lastInboundAt,
        lastOutboundAt: r.lastOutboundAt,
        humanTakeoverAt: r.humanTakeoverAt,
        serviceWindowExpiresAt: r.serviceWindowExpiresAt,
        escalationCount: r.escalationCount,
        messageCount: r.messageCount,
        closedAt: r.closedAt,
        createdAt: r.createdAt,
        updatedAt: r.updatedAt,
      };
    } catch (err: any) {
      logger.error({ err: err.message, clientId, channelId, customerExternalId }, 'Error getting conversation by customer');
      const conv = Object.values(this.memoryFallback.conversations).find(
        (c) => c.clientId === clientId && c.channelId === channelId && c.customerExternalId === customerExternalId
      );
      return conv || null;
    }
  }

  async updateConversation(
    clientId: string,
    conversationId: string,
    data: Partial<ConversationRecord>
  ): Promise<ConversationRecord | null> {
    // Tenant-isolation invariant: Scoped to clientId and conversationId
    await this.init();
    const existing = await this.getConversation(clientId, conversationId);
    if (!existing) return null;

    const now = new Date().toISOString();
    const updated: ConversationRecord = {
      ...existing,
      ...data,
      id: conversationId,
      clientId,
      updatedAt: now,
    };

    if (this.useMemoryFallback || !this.db) {
      this.memoryFallback.conversations[conversationId] = updated;
      return updated;
    }

    try {
      await this.db
        .update(conversations)
        .set({
          customerName: updated.customerName,
          customerPhone: updated.customerPhone,
          locale: updated.locale,
          state: updated.state,
          detectedIntent: updated.detectedIntent,
          assignedTo: updated.assignedTo,
          firstInboundAt: updated.firstInboundAt,
          firstResponseAt: updated.firstResponseAt,
          lastInboundAt: updated.lastInboundAt,
          lastOutboundAt: updated.lastOutboundAt,
          humanTakeoverAt: updated.humanTakeoverAt,
          serviceWindowExpiresAt: updated.serviceWindowExpiresAt,
          escalationCount: updated.escalationCount,
          messageCount: updated.messageCount,
          closedAt: updated.closedAt,
          updatedAt: now,
        })
        .where(and(eq(conversations.clientId, clientId), eq(conversations.id, conversationId)));
      return updated;
    } catch (err: any) {
      logger.error({ err: err.message, clientId, conversationId }, 'Error updating conversation in PostgreSQL');
      if (process.env.NODE_ENV === 'production') this.throwOnProductionPersistenceFailure('Update conversation', err);
      this.memoryFallback.conversations[conversationId] = updated;
      return updated;
    }
  }

  async listConversations(
    clientId: string,
    filters?: { state?: ConversationState; platform?: ChannelPlatform; limit?: number; offset?: number }
  ): Promise<ConversationRecord[]> {
    // Tenant-isolation invariant: Scoped to clientId
    await this.init();
    if (!clientId) return [];
    const limit = filters?.limit || 50;
    const offset = filters?.offset || 0;

    if (this.useMemoryFallback || !this.db) {
      let list = Object.values(this.memoryFallback.conversations).filter((c) => c.clientId === clientId);
      if (filters?.state) list = list.filter((c) => c.state === filters.state);
      if (filters?.platform) list = list.filter((c) => c.platform === filters.platform);
      return list.sort((a, b) => (b.lastInboundAt || b.createdAt).localeCompare(a.lastInboundAt || a.createdAt)).slice(offset, offset + limit);
    }

    try {
      let conditions = [eq(conversations.clientId, clientId)];
      if (filters?.state) conditions.push(eq(conversations.state, filters.state));
      if (filters?.platform) conditions.push(eq(conversations.platform, filters.platform));

      const rows = await this.db
        .select()
        .from(conversations)
        .where(and(...conditions))
        .orderBy(desc(conversations.lastInboundAt))
        .limit(limit)
        .offset(offset);

      return rows.map((r) => ({
        id: r.id,
        clientId: r.clientId,
        channelId: r.channelId,
        platform: r.platform as any,
        customerExternalId: r.customerExternalId,
        customerName: r.customerName,
        customerPhone: r.customerPhone,
        locale: r.locale,
        state: r.state as any,
        detectedIntent: r.detectedIntent,
        assignedTo: r.assignedTo,
        firstInboundAt: r.firstInboundAt,
        firstResponseAt: r.firstResponseAt,
        lastInboundAt: r.lastInboundAt,
        lastOutboundAt: r.lastOutboundAt,
        humanTakeoverAt: r.humanTakeoverAt,
        serviceWindowExpiresAt: r.serviceWindowExpiresAt,
        escalationCount: r.escalationCount,
        messageCount: r.messageCount,
        closedAt: r.closedAt,
        createdAt: r.createdAt,
        updatedAt: r.updatedAt,
      }));
    } catch (err: any) {
      logger.error({ err: err.message, clientId }, 'Error listing conversations from PostgreSQL');
      let list = Object.values(this.memoryFallback.conversations).filter((c) => c.clientId === clientId);
      if (filters?.state) list = list.filter((c) => c.state === filters.state);
      if (filters?.platform) list = list.filter((c) => c.platform === filters.platform);
      return list.slice(offset, offset + limit);
    }
  }

  // --- Messages ---
  async createMessage(
    clientId: string,
    data: Omit<MessageRecord, 'id' | 'clientId' | 'createdAt'> & { id?: string }
  ): Promise<MessageRecord> {
    // Tenant-isolation invariant: Created under verified clientId
    await this.init();
    const id = data.id || `msg_${randomUUID()}`;
    const now = new Date().toISOString();
    const record: MessageRecord = {
      ...data,
      id,
      clientId,
      externalMessageId: data.externalMessageId || null,
      body: data.body || null,
      mediaUrl: data.mediaUrl || null,
      toolCalls: data.toolCalls || null,
      groundedFacts: data.groundedFacts || null,
      approvedBy: data.approvedBy || null,
      approvedAt: data.approvedAt || null,
      sentAt: data.sentAt || null,
      failureReason: data.failureReason || null,
      latencyMs: data.latencyMs ?? null,
      createdAt: now,
    };

    if (this.useMemoryFallback || !this.db) {
      // Inbound idempotency check in memory
      if (record.externalMessageId) {
        const existing = Object.values(this.memoryFallback.messages).find(
          (m) => m.platform === record.platform && m.externalMessageId === record.externalMessageId
        );
        if (existing) return existing;
      }
      this.memoryFallback.messages[id] = record;
      // Increment conversation message count
      const conv = this.memoryFallback.conversations[record.conversationId];
      if (conv) conv.messageCount = (conv.messageCount || 0) + 1;
      return record;
    }

    try {
      await this.db.insert(messages).values({
        id: record.id,
        conversationId: record.conversationId,
        clientId: record.clientId,
        direction: record.direction,
        platform: record.platform,
        externalMessageId: record.externalMessageId,
        role: record.role,
        contentType: record.contentType,
        body: record.body,
        mediaUrl: record.mediaUrl,
        toolCalls: record.toolCalls,
        groundedFacts: record.groundedFacts,
        status: record.status,
        approvedBy: record.approvedBy,
        approvedAt: record.approvedAt,
        sentAt: record.sentAt,
        failureReason: record.failureReason,
        latencyMs: record.latencyMs,
        createdAt: record.createdAt,
      });

      // Increment message count on conversation
      await this.db
        .update(conversations)
        .set({ messageCount: sql`${conversations.messageCount} + 1` })
        .where(and(eq(conversations.clientId, clientId), eq(conversations.id, record.conversationId)));

      return record;
    } catch (err: any) {
      // Handle unique constraint on (platform, externalMessageId) for inbound idempotency
      if (record.externalMessageId && (err?.code === '23505' || err?.message?.includes('duplicate') || err?.message?.includes('unique'))) {
        const existingRows = await this.db
          .select()
          .from(messages)
          .where(and(eq(messages.platform, record.platform), eq(messages.externalMessageId, record.externalMessageId)))
          .limit(1);
        if (existingRows.length > 0) {
          const r = existingRows[0];
          return {
            id: r.id,
            conversationId: r.conversationId,
            clientId: r.clientId,
            direction: r.direction as any,
            platform: r.platform as any,
            externalMessageId: r.externalMessageId,
            role: r.role as any,
            contentType: r.contentType,
            body: r.body,
            mediaUrl: r.mediaUrl,
            toolCalls: r.toolCalls as any,
            groundedFacts: r.groundedFacts as any,
            status: r.status as any,
            approvedBy: r.approvedBy,
            approvedAt: r.approvedAt,
            sentAt: r.sentAt,
            failureReason: r.failureReason,
            latencyMs: r.latencyMs,
            createdAt: r.createdAt,
          };
        }
      }
      logger.error({ err: err.message, clientId, messageId: id }, 'Error creating message in PostgreSQL');
      if (process.env.NODE_ENV === 'production') this.throwOnProductionPersistenceFailure('Create message', err);
      this.memoryFallback.messages[id] = record;
      return record;
    }
  }

  async getMessage(clientId: string, messageId: string): Promise<MessageRecord | null> {
    // Tenant-isolation invariant: Scoped to clientId and messageId
    await this.init();
    if (!clientId || !messageId) return null;
    if (this.useMemoryFallback || !this.db) {
      const msg = this.memoryFallback.messages[messageId];
      return msg && msg.clientId === clientId ? msg : null;
    }

    try {
      const rows = await this.db
        .select()
        .from(messages)
        .where(and(eq(messages.clientId, clientId), eq(messages.id, messageId)))
        .limit(1);
      if (rows.length === 0) return null;
      const r = rows[0];
      return {
        id: r.id,
        conversationId: r.conversationId,
        clientId: r.clientId,
        direction: r.direction as any,
        platform: r.platform as any,
        externalMessageId: r.externalMessageId,
        role: r.role as any,
        contentType: r.contentType,
        body: r.body,
        mediaUrl: r.mediaUrl,
        toolCalls: r.toolCalls as any,
        groundedFacts: r.groundedFacts as any,
        status: r.status as any,
        approvedBy: r.approvedBy,
        approvedAt: r.approvedAt,
        sentAt: r.sentAt,
        failureReason: r.failureReason,
        latencyMs: r.latencyMs,
        createdAt: r.createdAt,
      };
    } catch (err: any) {
      logger.error({ err: err.message, clientId, messageId }, 'Error getting message from PostgreSQL');
      const msg = this.memoryFallback.messages[messageId];
      return msg && msg.clientId === clientId ? msg : null;
    }
  }

  async listMessages(clientId: string, conversationId: string, limit = 50): Promise<MessageRecord[]> {
    // Tenant-isolation invariant: Scoped to clientId and conversationId
    await this.init();
    if (!clientId || !conversationId) return [];
    if (this.useMemoryFallback || !this.db) {
      return Object.values(this.memoryFallback.messages)
        .filter((m) => m.clientId === clientId && m.conversationId === conversationId)
        .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
        .slice(-limit);
    }

    try {
      const rows = await this.db
        .select()
        .from(messages)
        .where(and(eq(messages.clientId, clientId), eq(messages.conversationId, conversationId)))
        .orderBy(messages.createdAt)
        .limit(limit);

      return rows.map((r) => ({
        id: r.id,
        conversationId: r.conversationId,
        clientId: r.clientId,
        direction: r.direction as any,
        platform: r.platform as any,
        externalMessageId: r.externalMessageId,
        role: r.role as any,
        contentType: r.contentType,
        body: r.body,
        mediaUrl: r.mediaUrl,
        toolCalls: r.toolCalls as any,
        groundedFacts: r.groundedFacts as any,
        status: r.status as any,
        approvedBy: r.approvedBy,
        approvedAt: r.approvedAt,
        sentAt: r.sentAt,
        failureReason: r.failureReason,
        latencyMs: r.latencyMs,
        createdAt: r.createdAt,
      }));
    } catch (err: any) {
      logger.error({ err: err.message, clientId, conversationId }, 'Error listing messages from PostgreSQL');
      return Object.values(this.memoryFallback.messages)
        .filter((m) => m.clientId === clientId && m.conversationId === conversationId)
        .slice(-limit);
    }
  }

  async listMessagesPendingApproval(clientId?: string, limit = 200): Promise<MessageRecord[]> {
    // Operator view: every client unless one is given.
    await this.init();
    if (this.useMemoryFallback || !this.db) {
      return Object.values(this.memoryFallback.messages)
        .filter((m) => m.status === 'pending_approval' && (!clientId || m.clientId === clientId))
        .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
        .slice(0, limit);
    }

    try {
      const rows = await this.db
        .select()
        .from(messages)
        .where(and(eq(messages.status, 'pending_approval'), ...(clientId ? [eq(messages.clientId, clientId)] : [])))
        .orderBy(messages.createdAt)
        .limit(limit);

      return rows.map((r) => ({
        id: r.id,
        conversationId: r.conversationId,
        clientId: r.clientId,
        direction: r.direction as any,
        platform: r.platform as any,
        externalMessageId: r.externalMessageId,
        role: r.role as any,
        contentType: r.contentType,
        body: r.body,
        mediaUrl: r.mediaUrl,
        toolCalls: r.toolCalls as any,
        groundedFacts: r.groundedFacts as any,
        status: r.status as any,
        approvedBy: r.approvedBy,
        approvedAt: r.approvedAt,
        sentAt: r.sentAt,
        failureReason: r.failureReason,
        latencyMs: r.latencyMs,
        createdAt: r.createdAt,
      }));
    } catch (err: any) {
      logger.error({ err: err.message, clientId }, 'Error listing messages pending approval from PostgreSQL');
      return Object.values(this.memoryFallback.messages)
        .filter((m) => m.status === 'pending_approval' && (!clientId || m.clientId === clientId))
        .slice(0, limit);
    }
  }

  async updateMessage(
    clientId: string,
    messageId: string,
    data: Partial<MessageRecord>
  ): Promise<MessageRecord | null> {
    // Tenant-isolation invariant: Scoped to clientId and messageId
    await this.init();
    const existing = await this.getMessage(clientId, messageId);
    if (!existing) return null;

    const updated: MessageRecord = {
      ...existing,
      ...data,
      id: messageId,
      clientId,
    };

    if (this.useMemoryFallback || !this.db) {
      this.memoryFallback.messages[messageId] = updated;
      return updated;
    }

    try {
      await this.db
        .update(messages)
        .set({
          externalMessageId: updated.externalMessageId,
          body: updated.body,
          mediaUrl: updated.mediaUrl,
          toolCalls: updated.toolCalls,
          groundedFacts: updated.groundedFacts,
          status: updated.status,
          approvedBy: updated.approvedBy,
          approvedAt: updated.approvedAt,
          sentAt: updated.sentAt,
          failureReason: updated.failureReason,
          latencyMs: updated.latencyMs,
        })
        .where(and(eq(messages.clientId, clientId), eq(messages.id, messageId)));
      return updated;
    } catch (err: any) {
      logger.error({ err: err.message, clientId, messageId }, 'Error updating message in PostgreSQL');
      if (process.env.NODE_ENV === 'production') this.throwOnProductionPersistenceFailure('Update message', err);
      this.memoryFallback.messages[messageId] = updated;
      return updated;
    }
  }

  // --- Bookings ---
  async createBookingHold(
    clientId: string,
    data: Omit<BookingRecord, 'id' | 'clientId' | 'status' | 'createdAt' | 'updatedAt'> & {
      id?: string;
      holdExpiresAt: string;
    }
  ): Promise<{ ok: boolean; booking?: BookingRecord; reason?: string }> {
    // Tenant-isolation invariant: Scoped to clientId
    await this.init();
    const id = data.id || `bkg_${randomUUID()}`;
    const now = new Date().toISOString();

    const record: BookingRecord = {
      ...data,
      id,
      clientId,
      conversationId: data.conversationId || null,
      resourceId: data.resourceId || null,
      customerName: data.customerName || null,
      customerPhone: data.customerPhone || null,
      status: 'held',
      holdExpiresAt: data.holdExpiresAt,
      priceQuoted: data.priceQuoted ?? null,
      source: data.source || 'ai_agent',
      notes: data.notes || null,
      cancelledReason: null,
      createdAt: now,
      updatedAt: now,
    };

    if (this.useMemoryFallback || !this.db) {
      // Check overlaps in memory
      const activeBookings = Object.values(this.memoryFallback.bookings).filter(
        (b) =>
          b.clientId === clientId &&
          (b.status === 'confirmed' || (b.status === 'held' && b.holdExpiresAt && b.holdExpiresAt > now)) &&
          (!record.resourceId || !b.resourceId || b.resourceId === record.resourceId) &&
          b.startAt < record.endAt &&
          b.endAt > record.startAt
      );

      if (activeBookings.length > 0) {
        return { ok: false, reason: 'slot_taken' };
      }

      this.memoryFallback.bookings[id] = record;
      return { ok: true, booking: record };
    }

    // Transaction with SELECT ... FOR UPDATE or unique index catch for race safety
    const client = await this.pool?.connect();
    if (!client) {
      return { ok: false, reason: 'database_unavailable' };
    }

    try {
      await client.query('BEGIN');

      // Check overlapping holds / confirmed bookings for this resource or client
      const overlapQuery = `
        SELECT id FROM bookings
        WHERE client_id = $1
          AND ($2::text IS NULL OR resource_id IS NULL OR resource_id = $2::text)
          AND (status = 'confirmed' OR (status = 'held' AND hold_expires_at > $3))
          AND start_at < $4 AND end_at > $5
        FOR UPDATE
      `;
      const overlapRes = await client.query(overlapQuery, [
        clientId,
        record.resourceId,
        now,
        record.endAt,
        record.startAt,
      ]);

      if (overlapRes.rows.length > 0) {
        await client.query('ROLLBACK');
        return { ok: false, reason: 'slot_taken' };
      }

      const insertQuery = `
        INSERT INTO bookings (
          id, client_id, conversation_id, service_id, resource_id,
          customer_name, customer_phone, start_at, end_at, status,
          hold_expires_at, price_quoted, source, notes, cancelled_reason,
          created_at, updated_at
        ) VALUES (
          $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17
        )
      `;
      await client.query(insertQuery, [
        record.id,
        record.clientId,
        record.conversationId,
        record.serviceId,
        record.resourceId,
        record.customerName,
        record.customerPhone,
        record.startAt,
        record.endAt,
        record.status,
        record.holdExpiresAt,
        record.priceQuoted,
        record.source,
        record.notes,
        record.cancelledReason,
        record.createdAt,
        record.updatedAt,
      ]);

      await client.query('COMMIT');
      return { ok: true, booking: record };
    } catch (err: any) {
      await client.query('ROLLBACK');
      if (err?.code === '23505' || err?.message?.includes('duplicate') || err?.message?.includes('unique')) {
        return { ok: false, reason: 'slot_taken' };
      }
      logger.error({ err: err.message, clientId, bookingId: id }, 'Error holding booking slot');
      return { ok: false, reason: err?.message || 'booking_error' };
    } finally {
      client.release();
    }
  }

  async confirmBooking(
    clientId: string,
    bookingId: string,
    customerName?: string,
    customerPhone?: string
  ): Promise<{ ok: boolean; booking?: BookingRecord; reason?: string }> {
    // Tenant-isolation invariant: Scoped to clientId and bookingId
    await this.init();
    const now = new Date().toISOString();

    if (this.useMemoryFallback || !this.db) {
      const bkg = this.memoryFallback.bookings[bookingId];
      if (!bkg || bkg.clientId !== clientId) return { ok: false, reason: 'booking_not_found' };
      if (bkg.status === 'held' && bkg.holdExpiresAt && bkg.holdExpiresAt < now) {
        bkg.status = 'cancelled';
        bkg.cancelledReason = 'hold_expired';
        return { ok: false, reason: 'hold_expired' };
      }
      bkg.status = 'confirmed';
      bkg.holdExpiresAt = null;
      if (customerName) bkg.customerName = customerName;
      if (customerPhone) bkg.customerPhone = customerPhone;
      bkg.updatedAt = now;
      return { ok: true, booking: bkg };
    }

    try {
      const rows = await this.db
        .select()
        .from(bookings)
        .where(and(eq(bookings.clientId, clientId), eq(bookings.id, bookingId)))
        .limit(1);

      if (rows.length === 0) return { ok: false, reason: 'booking_not_found' };
      const r = rows[0];
      if (r.status === 'held' && r.holdExpiresAt && r.holdExpiresAt < now) {
        await this.db
          .update(bookings)
          .set({ status: 'cancelled', cancelledReason: 'hold_expired', updatedAt: now })
          .where(and(eq(bookings.clientId, clientId), eq(bookings.id, bookingId)));
        return { ok: false, reason: 'hold_expired' };
      }

      await this.db
        .update(bookings)
        .set({
          status: 'confirmed',
          holdExpiresAt: null,
          customerName: customerName || r.customerName,
          customerPhone: customerPhone || r.customerPhone,
          updatedAt: now,
        })
        .where(and(eq(bookings.clientId, clientId), eq(bookings.id, bookingId)));

      const updated = await this.db
        .select()
        .from(bookings)
        .where(and(eq(bookings.clientId, clientId), eq(bookings.id, bookingId)))
        .limit(1);

      const u = updated[0];
      return {
        ok: true,
        booking: {
          id: u.id,
          clientId: u.clientId,
          conversationId: u.conversationId,
          serviceId: u.serviceId,
          resourceId: u.resourceId,
          customerName: u.customerName,
          customerPhone: u.customerPhone,
          startAt: u.startAt,
          endAt: u.endAt,
          status: u.status as any,
          holdExpiresAt: u.holdExpiresAt,
          priceQuoted: u.priceQuoted,
          source: u.source as any,
          notes: u.notes,
          cancelledReason: u.cancelledReason,
          createdAt: u.createdAt,
          updatedAt: u.updatedAt,
        },
      };
    } catch (err: any) {
      logger.error({ err: err.message, clientId, bookingId }, 'Error confirming booking in PostgreSQL');
      return { ok: false, reason: err?.message || 'confirm_error' };
    }
  }

  async completeBooking(clientId: string, bookingId: string): Promise<BookingRecord | null> {
    await this.init();
    const now = new Date().toISOString();
    if (this.useMemoryFallback || !this.db) {
      const booking = this.memoryFallback.bookings[bookingId];
      if (!booking || booking.clientId !== clientId || booking.status !== 'confirmed') return null;
      booking.status = 'completed';
      booking.updatedAt = now;
      return booking;
    }
    try {
      await this.db.update(bookings).set({ status: 'completed', updatedAt: now })
        .where(and(eq(bookings.clientId, clientId), eq(bookings.id, bookingId), eq(bookings.status, 'confirmed')));
      return (await this.listBookings(clientId, { status: 'completed' })).find((booking) => booking.id === bookingId) || null;
    } catch (err: any) {
      logger.error({ err: err.message, clientId, bookingId }, 'Error completing booking');
      return null;
    }
  }

  async cancelBooking(clientId: string, bookingId: string, reason?: string): Promise<{ ok: boolean; booking?: BookingRecord }> {
    // Tenant-isolation invariant: Scoped to clientId and bookingId
    await this.init();
    const now = new Date().toISOString();

    if (this.useMemoryFallback || !this.db) {
      const bkg = this.memoryFallback.bookings[bookingId];
      if (!bkg || bkg.clientId !== clientId) return { ok: false };
      bkg.status = 'cancelled';
      bkg.cancelledReason = reason || 'cancelled_by_user';
      bkg.updatedAt = now;
      return { ok: true, booking: bkg };
    }

    try {
      await this.db
        .update(bookings)
        .set({ status: 'cancelled', cancelledReason: reason || 'cancelled_by_user', updatedAt: now })
        .where(and(eq(bookings.clientId, clientId), eq(bookings.id, bookingId)));

      const updated = await this.db
        .select()
        .from(bookings)
        .where(and(eq(bookings.clientId, clientId), eq(bookings.id, bookingId)))
        .limit(1);
      if (updated.length === 0) return { ok: false };
      const u = updated[0];
      return {
        ok: true,
        booking: {
          id: u.id,
          clientId: u.clientId,
          conversationId: u.conversationId,
          serviceId: u.serviceId,
          resourceId: u.resourceId,
          customerName: u.customerName,
          customerPhone: u.customerPhone,
          startAt: u.startAt,
          endAt: u.endAt,
          status: u.status as any,
          holdExpiresAt: u.holdExpiresAt,
          priceQuoted: u.priceQuoted,
          source: u.source as any,
          notes: u.notes,
          cancelledReason: u.cancelledReason,
          createdAt: u.createdAt,
          updatedAt: u.updatedAt,
        },
      };
    } catch (err: any) {
      logger.error({ err: err.message, clientId, bookingId }, 'Error cancelling booking in PostgreSQL');
      return { ok: false };
    }
  }

  async listBookings(
    clientId: string,
    filters?: { status?: BookingStatus; resourceId?: string; fromDate?: string; toDate?: string }
  ): Promise<BookingRecord[]> {
    // Tenant-isolation invariant: Scoped to clientId
    await this.init();
    if (!clientId) return [];
    if (this.useMemoryFallback || !this.db) {
      let list = Object.values(this.memoryFallback.bookings).filter((b) => b.clientId === clientId);
      if (filters?.status) list = list.filter((b) => b.status === filters.status);
      if (filters?.resourceId) list = list.filter((b) => b.resourceId === filters.resourceId);
      if (filters?.fromDate) list = list.filter((b) => b.startAt >= filters.fromDate!);
      if (filters?.toDate) list = list.filter((b) => b.startAt <= filters.toDate!);
      return list.sort((a, b) => a.startAt.localeCompare(b.startAt));
    }

    try {
      let conditions = [eq(bookings.clientId, clientId)];
      if (filters?.status) conditions.push(eq(bookings.status, filters.status));
      if (filters?.resourceId) conditions.push(eq(bookings.resourceId, filters.resourceId));

      const rows = await this.db
        .select()
        .from(bookings)
        .where(and(...conditions))
        .orderBy(bookings.startAt);

      let results: BookingRecord[] = rows.map((r) => ({
        id: r.id,
        clientId: r.clientId,
        conversationId: r.conversationId,
        serviceId: r.serviceId,
        resourceId: r.resourceId,
        customerName: r.customerName,
        customerPhone: r.customerPhone,
        startAt: r.startAt,
        endAt: r.endAt,
        status: r.status as any,
        holdExpiresAt: r.holdExpiresAt,
        priceQuoted: r.priceQuoted,
        source: r.source as any,
        notes: r.notes,
        cancelledReason: r.cancelledReason,
        createdAt: r.createdAt,
        updatedAt: r.updatedAt,
      }));

      if (filters?.fromDate) results = results.filter((b) => b.startAt >= filters.fromDate!);
      if (filters?.toDate) results = results.filter((b) => b.startAt <= filters.toDate!);
      return results;
    } catch (err: any) {
      logger.error({ err: err.message, clientId }, 'Error listing bookings from PostgreSQL');
      let list = Object.values(this.memoryFallback.bookings).filter((b) => b.clientId === clientId);
      if (filters?.status) list = list.filter((b) => b.status === filters.status);
      return list;
    }
  }

  async getOverlappingBookings(
    clientId: string,
    startAt: string,
    endAt: string,
    resourceId?: string | null
  ): Promise<BookingRecord[]> {
    // Tenant-isolation invariant: Scoped to clientId
    await this.init();
    const now = new Date().toISOString();
    const all = await this.listBookings(clientId);
    return all.filter((b) => {
      if (b.status !== 'confirmed' && (b.status !== 'held' || (b.holdExpiresAt && b.holdExpiresAt <= now))) {
        return false;
      }
      if (resourceId && b.resourceId && b.resourceId !== resourceId) {
        return false;
      }
      return b.startAt < endAt && b.endAt > startAt;
    });
  }

  async expireStaleHolds(nowIso?: string): Promise<number> {
    await this.init();
    const now = nowIso || new Date().toISOString();

    if (this.useMemoryFallback || !this.db) {
      let count = 0;
      for (const bkg of Object.values(this.memoryFallback.bookings)) {
        if (bkg.status === 'held' && bkg.holdExpiresAt && bkg.holdExpiresAt <= now) {
          bkg.status = 'cancelled';
          bkg.cancelledReason = 'hold_expired';
          bkg.updatedAt = now;
          count++;
        }
      }
      return count;
    }

    try {
      const result = await this.pool?.query(
        `UPDATE bookings
         SET status = 'cancelled', cancelled_reason = 'hold_expired', updated_at = $1
         WHERE status = 'held' AND hold_expires_at IS NOT NULL AND hold_expires_at <= $1`,
        [now]
      );
      return result?.rowCount || 0;
    } catch (err: any) {
      logger.error({ err: err.message }, 'Error expiring stale holds in PostgreSQL');
      return 0;
    }
  }

  // --- Inbound Events Queue ---
  async createInboundEvent(
    data: Omit<InboundEventRecord, 'id' | 'status' | 'attempts' | 'receivedAt' | 'processedAt'> & {
      id?: string;
    }
  ): Promise<InboundEventRecord> {
    await this.init();
    const id = data.id || `evt_${randomUUID()}`;
    const now = new Date().toISOString();
    const record: InboundEventRecord = {
      ...data,
      id,
      channelExternalId: data.channelExternalId || null,
      status: 'queued',
      attempts: 0,
      lastError: null,
      receivedAt: now,
      processedAt: null,
    };

    if (this.useMemoryFallback || !this.db) {
      const existing = this.memoryFallback.inboundEvents.find(
        (e) => e.platform === record.platform && e.externalEventId === record.externalEventId
      );
      if (existing) {
        existing.status = 'duplicate';
        return existing;
      }
      this.memoryFallback.inboundEvents.push(record);
      return record;
    }

    try {
      await this.db.insert(inboundEvents).values({
        id: record.id,
        platform: record.platform,
        externalEventId: record.externalEventId,
        signatureVerified: record.signatureVerified,
        channelExternalId: record.channelExternalId,
        payload: record.payload as any,
        status: record.status,
        attempts: record.attempts,
        lastError: record.lastError,
        receivedAt: record.receivedAt,
        processedAt: record.processedAt,
      });
      return record;
    } catch (err: any) {
      if (err?.code === '23505' || err?.message?.includes('duplicate') || err?.message?.includes('unique')) {
        const rows = await this.db
          .select()
          .from(inboundEvents)
          .where(and(eq(inboundEvents.platform, record.platform), eq(inboundEvents.externalEventId, record.externalEventId)))
          .limit(1);
        if (rows.length > 0) {
          const r = rows[0];
          return {
            id: r.id,
            platform: r.platform as any,
            externalEventId: r.externalEventId,
            signatureVerified: r.signatureVerified,
            channelExternalId: r.channelExternalId,
            payload: r.payload,
            status: 'duplicate',
            attempts: r.attempts,
            lastError: r.lastError,
            receivedAt: r.receivedAt,
            processedAt: r.processedAt,
          };
        }
      }
      logger.error({ err: err.message, eventId: id }, 'Error inserting inbound event in PostgreSQL');
      this.memoryFallback.inboundEvents.push(record);
      return record;
    }
  }

  async claimQueuedInboundEvent(): Promise<InboundEventRecord | null> {
    await this.init();
    if (this.useMemoryFallback || !this.db) {
      const queued = this.memoryFallback.inboundEvents.find((e) => e.status === 'queued');
      if (!queued) return null;
      queued.status = 'processing';
      queued.attempts = (queued.attempts || 0) + 1;
      return queued;
    }

    try {
      const client = await this.pool?.connect();
      if (!client) return null;
      try {
        await client.query('BEGIN');
        const selectQuery = `
          SELECT id, platform, external_event_id, signature_verified, channel_external_id,
                 payload, status, attempts, last_error, received_at, processed_at
          FROM inbound_events
          WHERE status = 'queued'
          ORDER BY received_at ASC
          LIMIT 1
          FOR UPDATE SKIP LOCKED
        `;
        const res = await client.query(selectQuery);
        if (res.rows.length === 0) {
          await client.query('ROLLBACK');
          return null;
        }

        const row = res.rows[0];
        const updateQuery = `
          UPDATE inbound_events
          SET status = 'processing', attempts = attempts + 1
          WHERE id = $1
        `;
        await client.query(updateQuery, [row.id]);
        await client.query('COMMIT');

        return {
          id: row.id,
          platform: row.platform,
          externalEventId: row.external_event_id,
          signatureVerified: row.signature_verified,
          channelExternalId: row.channel_external_id,
          payload: row.payload,
          status: 'processing',
          attempts: row.attempts + 1,
          lastError: row.last_error,
          receivedAt: row.received_at,
          processedAt: row.processed_at,
        };
      } catch (err: any) {
        await client.query('ROLLBACK');
        logger.error({ err: err.message }, 'Error claiming queued inbound event');
        return null;
      } finally {
        client.release();
      }
    } catch (err: any) {
      logger.error({ err: err.message }, 'Error connecting to pool for event claim');
      return null;
    }
  }

  async updateInboundEventStatus(
    id: string,
    status: InboundEventRecord['status'],
    lastError?: string | null
  ): Promise<void> {
    await this.init();
    const now = new Date().toISOString();

    if (this.useMemoryFallback || !this.db) {
      const event = this.memoryFallback.inboundEvents.find((e) => e.id === id);
      if (event) {
        event.status = status;
        event.lastError = lastError || null;
        if (status === 'done' || status === 'failed' || status === 'duplicate') {
          event.processedAt = now;
        }
      }
      return;
    }

    try {
      await this.db
        .update(inboundEvents)
        .set({
          status,
          lastError: lastError || null,
          processedAt: status === 'done' || status === 'failed' || status === 'duplicate' ? now : undefined,
        })
        .where(eq(inboundEvents.id, id));
    } catch (err: any) {
      logger.error({ err: err.message, id, status }, 'Error updating inbound event status in PostgreSQL');
    }
  }

  // --- Escalations ---
  async createEscalation(
    clientId: string,
    data: Omit<EscalationRecord, 'id' | 'clientId' | 'resolvedAt' | 'resolvedBy' | 'createdAt'> & {
      id?: string;
    }
  ): Promise<EscalationRecord> {
    // Tenant-isolation invariant: Scoped to clientId
    await this.init();
    const id = data.id || `esc_${randomUUID()}`;
    const now = new Date().toISOString();
    const record: EscalationRecord = {
      ...data,
      id,
      clientId,
      resolvedAt: null,
      resolvedBy: null,
      createdAt: now,
    };

    if (this.useMemoryFallback || !this.db) {
      this.memoryFallback.escalations[id] = record;
      // Increment escalation count on conversation
      const conv = this.memoryFallback.conversations[record.conversationId];
      if (conv) conv.escalationCount = (conv.escalationCount || 0) + 1;
      return record;
    }

    try {
      await this.db.insert(escalations).values({
        id: record.id,
        clientId: record.clientId,
        conversationId: record.conversationId,
        reason: record.reason,
        triggeredBy: record.triggeredBy,
        resolvedAt: record.resolvedAt,
        resolvedBy: record.resolvedBy,
        createdAt: record.createdAt,
      });

      await this.db
        .update(conversations)
        .set({ escalationCount: sql`${conversations.escalationCount} + 1` })
        .where(and(eq(conversations.clientId, clientId), eq(conversations.id, record.conversationId)));

      return record;
    } catch (err: any) {
      logger.error({ err: err.message, clientId, escalationId: id }, 'Error creating escalation in PostgreSQL');
      if (process.env.NODE_ENV === 'production') this.throwOnProductionPersistenceFailure('Create escalation', err);
      this.memoryFallback.escalations[id] = record;
      return record;
    }
  }

  async listEscalations(clientId: string, resolved?: boolean): Promise<EscalationRecord[]> {
    // Tenant-isolation invariant: Scoped to clientId
    await this.init();
    if (!clientId) return [];
    if (this.useMemoryFallback || !this.db) {
      let list = Object.values(this.memoryFallback.escalations).filter((e) => e.clientId === clientId);
      if (resolved !== undefined) {
        list = list.filter((e) => (resolved ? Boolean(e.resolvedAt) : !e.resolvedAt));
      }
      return list.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    }

    try {
      let conditions = [eq(escalations.clientId, clientId)];
      const rows = await this.db
        .select()
        .from(escalations)
        .where(and(...conditions))
        .orderBy(desc(escalations.createdAt));

      let results: EscalationRecord[] = rows.map((r) => ({
        id: r.id,
        clientId: r.clientId,
        conversationId: r.conversationId,
        reason: r.reason,
        triggeredBy: r.triggeredBy as any,
        resolvedAt: r.resolvedAt,
        resolvedBy: r.resolvedBy,
        createdAt: r.createdAt,
      }));

      if (resolved !== undefined) {
        results = results.filter((e) => (resolved ? Boolean(e.resolvedAt) : !e.resolvedAt));
      }
      return results;
    } catch (err: any) {
      logger.error({ err: err.message, clientId }, 'Error listing escalations from PostgreSQL');
      let list = Object.values(this.memoryFallback.escalations).filter((e) => e.clientId === clientId);
      if (resolved !== undefined) {
        list = list.filter((e) => (resolved ? Boolean(e.resolvedAt) : !e.resolvedAt));
      }
      return list;
    }
  }

  async resolveEscalation(clientId: string, escalationId: string, resolvedBy: string): Promise<EscalationRecord | null> {
    // Tenant-isolation invariant: Scoped to clientId and escalationId
    await this.init();
    const now = new Date().toISOString();

    if (this.useMemoryFallback || !this.db) {
      const esc = this.memoryFallback.escalations[escalationId];
      if (!esc || esc.clientId !== clientId) return null;
      esc.resolvedAt = now;
      esc.resolvedBy = resolvedBy;
      return esc;
    }

    try {
      await this.db
        .update(escalations)
        .set({ resolvedAt: now, resolvedBy })
        .where(and(eq(escalations.clientId, clientId), eq(escalations.id, escalationId)));

      const rows = await this.db
        .select()
        .from(escalations)
        .where(and(eq(escalations.clientId, clientId), eq(escalations.id, escalationId)))
        .limit(1);

      if (rows.length === 0) return null;
      const r = rows[0];
      return {
        id: r.id,
        clientId: r.clientId,
        conversationId: r.conversationId,
        reason: r.reason,
        triggeredBy: r.triggeredBy as any,
        resolvedAt: r.resolvedAt,
        resolvedBy: r.resolvedBy,
        createdAt: r.createdAt,
      };
    } catch (err: any) {
      logger.error({ err: err.message, clientId, escalationId }, 'Error resolving escalation in PostgreSQL');
      return null;
    }
  }

  // --- Demo Agents ---
  async createDemoAgent(data: Omit<DemoAgentRecord, 'id' | 'createdAt'> & { id?: string }): Promise<DemoAgentRecord> {
    await this.init();
    const id = data.id || `demo_${randomUUID()}`;
    const now = new Date().toISOString();
    const record: DemoAgentRecord = {
      ...data,
      id,
      viewCount: data.viewCount ?? 0,
      visitorSessionCount: data.visitorSessionCount ?? 0,
      messageCount: data.messageCount ?? 0,
      reachedBookingIntent: data.reachedBookingIntent ?? false,
      firstViewedAt: data.firstViewedAt || null,
      lastViewedAt: data.lastViewedAt || null,
      createdAt: now,
    };

    if (this.useMemoryFallback || !this.db) {
      this.memoryFallback.demoAgents[id] = record;
      return record;
    }

    try {
      await this.db.insert(demoAgents).values({
        id: record.id,
        leadId: record.leadId,
        demoClientId: record.demoClientId,
        slug: record.slug,
        status: record.status,
        businessNameSnapshot: record.businessNameSnapshot,
        serviceCount: record.serviceCount,
        knowledgeCount: record.knowledgeCount,
        viewCount: record.viewCount,
        visitorSessionCount: record.visitorSessionCount,
        messageCount: record.messageCount,
        reachedBookingIntent: record.reachedBookingIntent,
        firstViewedAt: record.firstViewedAt,
        lastViewedAt: record.lastViewedAt,
        expiresAt: record.expiresAt,
        createdAt: record.createdAt,
      });
      return record;
    } catch (err: any) {
      logger.error({ err: err.message, demoAgentId: id }, 'Error creating demo agent in PostgreSQL');
      if (process.env.NODE_ENV === 'production') this.throwOnProductionPersistenceFailure('Create demo agent', err);
      this.memoryFallback.demoAgents[id] = record;
      return record;
    }
  }

  async getDemoAgent(id: string): Promise<DemoAgentRecord | null> {
    await this.init();
    if (!id) return null;
    if (this.useMemoryFallback || !this.db) {
      return this.memoryFallback.demoAgents[id] || null;
    }

    try {
      const rows = await this.db.select().from(demoAgents).where(eq(demoAgents.id, id)).limit(1);
      if (rows.length === 0) return null;
      const r = rows[0];
      return {
        id: r.id,
        leadId: r.leadId,
        demoClientId: r.demoClientId,
        slug: r.slug,
        status: r.status as any,
        businessNameSnapshot: r.businessNameSnapshot,
        serviceCount: r.serviceCount,
        knowledgeCount: r.knowledgeCount,
        viewCount: r.viewCount,
        visitorSessionCount: r.visitorSessionCount,
        messageCount: r.messageCount,
        reachedBookingIntent: r.reachedBookingIntent,
        firstViewedAt: r.firstViewedAt,
        lastViewedAt: r.lastViewedAt,
        expiresAt: r.expiresAt,
        createdAt: r.createdAt,
      };
    } catch (err: any) {
      logger.error({ err: err.message, id }, 'Error getting demo agent from PostgreSQL');
      return this.memoryFallback.demoAgents[id] || null;
    }
  }

  async getDemoAgentBySlug(slug: string): Promise<DemoAgentRecord | null> {
    await this.init();
    if (!slug) return null;
    if (this.useMemoryFallback || !this.db) {
      return Object.values(this.memoryFallback.demoAgents).find((a) => a.slug === slug) || null;
    }

    try {
      const rows = await this.db.select().from(demoAgents).where(eq(demoAgents.slug, slug)).limit(1);
      if (rows.length === 0) return null;
      const r = rows[0];
      return {
        id: r.id,
        leadId: r.leadId,
        demoClientId: r.demoClientId,
        slug: r.slug,
        status: r.status as any,
        businessNameSnapshot: r.businessNameSnapshot,
        serviceCount: r.serviceCount,
        knowledgeCount: r.knowledgeCount,
        viewCount: r.viewCount,
        visitorSessionCount: r.visitorSessionCount,
        messageCount: r.messageCount,
        reachedBookingIntent: r.reachedBookingIntent,
        firstViewedAt: r.firstViewedAt,
        lastViewedAt: r.lastViewedAt,
        expiresAt: r.expiresAt,
        createdAt: r.createdAt,
      };
    } catch (err: any) {
      logger.error({ err: err.message, slug }, 'Error getting demo agent by slug from PostgreSQL');
      return Object.values(this.memoryFallback.demoAgents).find((a) => a.slug === slug) || null;
    }
  }

  async getDemoAgentByLeadId(leadId: string): Promise<DemoAgentRecord | null> {
    await this.init();
    if (!leadId) return null;
    if (this.useMemoryFallback || !this.db) {
      return Object.values(this.memoryFallback.demoAgents).find((a) => a.leadId === leadId) || null;
    }

    try {
      const rows = await this.db.select().from(demoAgents).where(eq(demoAgents.leadId, leadId)).limit(1);
      if (rows.length === 0) return null;
      const r = rows[0];
      return {
        id: r.id,
        leadId: r.leadId,
        demoClientId: r.demoClientId,
        slug: r.slug,
        status: r.status as any,
        businessNameSnapshot: r.businessNameSnapshot,
        serviceCount: r.serviceCount,
        knowledgeCount: r.knowledgeCount,
        viewCount: r.viewCount,
        visitorSessionCount: r.visitorSessionCount,
        messageCount: r.messageCount,
        reachedBookingIntent: r.reachedBookingIntent,
        firstViewedAt: r.firstViewedAt,
        lastViewedAt: r.lastViewedAt,
        expiresAt: r.expiresAt,
        createdAt: r.createdAt,
      };
    } catch (err: any) {
      logger.error({ err: err.message, leadId }, 'Error getting demo agent by leadId from PostgreSQL');
      return Object.values(this.memoryFallback.demoAgents).find((a) => a.leadId === leadId) || null;
    }
  }

  async listDemoAgents(status?: DemoAgentStatus): Promise<DemoAgentRecord[]> {
    await this.init();
    if (this.useMemoryFallback || !this.db) {
      return Object.values(this.memoryFallback.demoAgents).filter((agent) => !status || agent.status === status);
    }
    try {
      const rows = status
        ? await this.db.select().from(demoAgents).where(eq(demoAgents.status, status))
        : await this.db.select().from(demoAgents);
      return rows.map((r) => ({ id: r.id, leadId: r.leadId, demoClientId: r.demoClientId, slug: r.slug, status: r.status as any, businessNameSnapshot: r.businessNameSnapshot, serviceCount: r.serviceCount, knowledgeCount: r.knowledgeCount, viewCount: r.viewCount, visitorSessionCount: r.visitorSessionCount, messageCount: r.messageCount, reachedBookingIntent: r.reachedBookingIntent, firstViewedAt: r.firstViewedAt, lastViewedAt: r.lastViewedAt, expiresAt: r.expiresAt, createdAt: r.createdAt }));
    } catch (err: any) {
      logger.error({ err: err.message }, 'Error listing demo agents');
      return Object.values(this.memoryFallback.demoAgents).filter((agent) => !status || agent.status === status);
    }
  }

  async updateDemoAgent(id: string, updates: Partial<DemoAgentRecord>): Promise<DemoAgentRecord | null> {
    await this.init();
    const existing = await this.getDemoAgent(id);
    if (!existing) return null;
    const updated: DemoAgentRecord = { ...existing, ...updates, id };

    if (this.useMemoryFallback || !this.db) {
      this.memoryFallback.demoAgents[id] = updated;
      return updated;
    }

    try {
      await this.db
        .update(demoAgents)
        .set({
          status: updated.status,
          viewCount: updated.viewCount,
          visitorSessionCount: updated.visitorSessionCount,
          messageCount: updated.messageCount,
          reachedBookingIntent: updated.reachedBookingIntent,
          firstViewedAt: updated.firstViewedAt,
          lastViewedAt: updated.lastViewedAt,
          expiresAt: updated.expiresAt,
        })
        .where(eq(demoAgents.id, id));
      return updated;
    } catch (err: any) {
      logger.error({ err: err.message, id }, 'Error updating demo agent in PostgreSQL');
      this.memoryFallback.demoAgents[id] = updated;
      return updated;
    }
  }

  async expireStaleDemoAgents(nowIso?: string): Promise<number> {
    await this.init();
    const now = nowIso || new Date().toISOString();
    if (this.useMemoryFallback || !this.db) {
      let count = 0;
      for (const [id, agent] of Object.entries(this.memoryFallback.demoAgents)) {
        if (agent.status === 'published' && agent.expiresAt <= now) {
          this.memoryFallback.demoAgents[id] = { ...agent, status: 'expired' };
          const demoClient = this.memoryFallback.clients[agent.demoClientId] as any;
          if (demoClient) this.memoryFallback.clients[agent.demoClientId] = { ...demoClient, status: 'paused', updatedAt: now };
          count++;
        }
      }
      return count;
    }

    try {
      const stale = await this.db.select({ demoClientId: demoAgents.demoClientId }).from(demoAgents)
        .where(and(eq(demoAgents.status, 'published'), sql`${demoAgents.expiresAt} <= ${now}`));
      const result = await this.db
        .update(demoAgents)
        .set({ status: 'expired' })
        .where(and(eq(demoAgents.status, 'published'), sql`${demoAgents.expiresAt} <= ${now}`));
      for (const row of stale) {
        await this.db.update(clients).set({ status: 'paused', updatedAt: now }).where(eq(clients.id, row.demoClientId));
      }
      return (result as any)?.rowCount || 0;
    } catch (err: any) {
      logger.error({ err: err.message }, 'Error expiring demo agents in PostgreSQL');
      return 0;
    }
  }

  // --- Proof Assets ---
  async createProofAsset(data: Omit<ProofAssetRecord, 'id' | 'createdAt'> & { id?: string }): Promise<ProofAssetRecord> {
    await this.init();
    const id = data.id || `proof_${randomUUID()}`;
    const now = new Date().toISOString();
    const record: ProofAssetRecord = {
      ...data,
      id,
      viewCount: data.viewCount ?? 0,
      firstViewedAt: data.firstViewedAt || null,
      lastViewedAt: data.lastViewedAt || null,
      createdAt: now,
    };

    if (this.useMemoryFallback || !this.db) {
      this.memoryFallback.proofAssets[id] = record;
      return record;
    }

    try {
      await this.db.insert(proofAssets).values({
        id: record.id,
        leadId: record.leadId,
        mode: record.mode,
        assetType: record.assetType,
        slug: record.slug,
        status: record.status,
        headline: record.headline,
        facts: record.facts,
        html: record.html,
        viewCount: record.viewCount,
        firstViewedAt: record.firstViewedAt,
        lastViewedAt: record.lastViewedAt,
        expiresAt: record.expiresAt,
        createdAt: record.createdAt,
      });
      return record;
    } catch (err: any) {
      logger.error({ err: err.message, proofAssetId: id }, 'Error creating proof asset in PostgreSQL');
      if (process.env.NODE_ENV === 'production') this.throwOnProductionPersistenceFailure('Create proof asset', err);
      this.memoryFallback.proofAssets[id] = record;
      return record;
    }
  }

  async getProofAsset(id: string): Promise<ProofAssetRecord | null> {
    await this.init();
    if (!id) return null;
    if (this.useMemoryFallback || !this.db) {
      return this.memoryFallback.proofAssets[id] || null;
    }

    try {
      const rows = await this.db.select().from(proofAssets).where(eq(proofAssets.id, id)).limit(1);
      if (rows.length === 0) return null;
      const r = rows[0];
      return {
        id: r.id,
        leadId: r.leadId,
        mode: r.mode as any,
        assetType: r.assetType as any,
        slug: r.slug,
        status: r.status as any,
        headline: r.headline,
        facts: r.facts as any,
        html: r.html,
        viewCount: r.viewCount,
        firstViewedAt: r.firstViewedAt,
        lastViewedAt: r.lastViewedAt,
        expiresAt: r.expiresAt,
        createdAt: r.createdAt,
      };
    } catch (err: any) {
      logger.error({ err: err.message, id }, 'Error getting proof asset from PostgreSQL');
      return this.memoryFallback.proofAssets[id] || null;
    }
  }

  async getProofAssetBySlug(slug: string): Promise<ProofAssetRecord | null> {
    await this.init();
    if (!slug) return null;
    if (this.useMemoryFallback || !this.db) {
      return Object.values(this.memoryFallback.proofAssets).find((p) => p.slug === slug) || null;
    }

    try {
      const rows = await this.db.select().from(proofAssets).where(eq(proofAssets.slug, slug)).limit(1);
      if (rows.length === 0) return null;
      const r = rows[0];
      return {
        id: r.id,
        leadId: r.leadId,
        mode: r.mode as any,
        assetType: r.assetType as any,
        slug: r.slug,
        status: r.status as any,
        headline: r.headline,
        facts: r.facts as any,
        html: r.html,
        viewCount: r.viewCount,
        firstViewedAt: r.firstViewedAt,
        lastViewedAt: r.lastViewedAt,
        expiresAt: r.expiresAt,
        createdAt: r.createdAt,
      };
    } catch (err: any) {
      logger.error({ err: err.message, slug }, 'Error getting proof asset by slug from PostgreSQL');
      return Object.values(this.memoryFallback.proofAssets).find((p) => p.slug === slug) || null;
    }
  }

  async getProofAssetsByLeadId(leadId: string): Promise<ProofAssetRecord[]> {
    await this.init();
    if (!leadId) return [];
    if (this.useMemoryFallback || !this.db) {
      return Object.values(this.memoryFallback.proofAssets).filter((p) => p.leadId === leadId);
    }

    try {
      const rows = await this.db.select().from(proofAssets).where(eq(proofAssets.leadId, leadId));
      return rows.map((r) => ({
        id: r.id,
        leadId: r.leadId,
        mode: r.mode as any,
        assetType: r.assetType as any,
        slug: r.slug,
        status: r.status as any,
        headline: r.headline,
        facts: r.facts as any,
        html: r.html,
        viewCount: r.viewCount,
        firstViewedAt: r.firstViewedAt,
        lastViewedAt: r.lastViewedAt,
        expiresAt: r.expiresAt,
        createdAt: r.createdAt,
      }));
    } catch (err: any) {
      logger.error({ err: err.message, leadId }, 'Error getting proof assets by leadId from PostgreSQL');
      return Object.values(this.memoryFallback.proofAssets).filter((p) => p.leadId === leadId);
    }
  }

  async updateProofAsset(id: string, updates: Partial<ProofAssetRecord>): Promise<ProofAssetRecord | null> {
    await this.init();
    const existing = await this.getProofAsset(id);
    if (!existing) return null;
    const updated: ProofAssetRecord = { ...existing, ...updates, id };

    if (this.useMemoryFallback || !this.db) {
      this.memoryFallback.proofAssets[id] = updated;
      return updated;
    }

    try {
      await this.db
        .update(proofAssets)
        .set({
          status: updated.status,
          viewCount: updated.viewCount,
          firstViewedAt: updated.firstViewedAt,
          lastViewedAt: updated.lastViewedAt,
          expiresAt: updated.expiresAt,
        })
        .where(eq(proofAssets.id, id));
      return updated;
    } catch (err: any) {
      logger.error({ err: err.message, id }, 'Error updating proof asset in PostgreSQL');
      this.memoryFallback.proofAssets[id] = updated;
      return updated;
    }
  }

  async expireStaleProofAssets(nowIso?: string): Promise<number> {
    await this.init();
    const now = nowIso || new Date().toISOString();
    if (this.useMemoryFallback || !this.db) {
      let count = 0;
      for (const [id, asset] of Object.entries(this.memoryFallback.proofAssets)) {
        if (asset.status === 'published' && asset.expiresAt <= now) {
          this.memoryFallback.proofAssets[id] = { ...asset, status: 'expired' };
          count++;
        }
      }
      return count;
    }

    try {
      const result = await this.db
        .update(proofAssets)
        .set({ status: 'expired' })
        .where(and(eq(proofAssets.status, 'published'), sql`${proofAssets.expiresAt} <= ${now}`));
      return (result as any)?.rowCount || 0;
    } catch (err: any) {
      logger.error({ err: err.message }, 'Error expiring proof assets in PostgreSQL');
      return 0;
    }
  }

  // --- Review Requests ---
  async createReviewRequest(clientId: string, data: any): Promise<any> {
    await this.init();
    const id = data.id || `rvq_${randomUUID()}`;
    const now = new Date().toISOString();
    const record = {
      ...data,
      id,
      clientId,
      status: data.status || 'queued',
      channel: data.channel || 'whatsapp',
      createdAt: now,
    };

    if (this.useMemoryFallback || !this.db) {
      this.memoryFallback.reviewRequests[id] = record;
      return record;
    }

    try {
      await this.db.insert(reviewRequests).values({
        id: record.id,
        clientId: record.clientId,
        bookingId: record.bookingId || null,
        conversationId: record.conversationId || null,
        customerPhone: record.customerPhone,
        status: record.status,
        channel: record.channel,
        messageId: record.messageId || null,
        publicReviewUrl: record.publicReviewUrl,
        privateFeedbackUrl: record.privateFeedbackUrl,
        sentAt: record.sentAt || null,
        clickedAt: record.clickedAt || null,
        completedAt: record.completedAt || null,
        failureReason: record.failureReason || null,
        createdAt: record.createdAt,
      });
      return record;
    } catch (err: any) {
      logger.error({ err: err.message, clientId, reviewRequestId: id }, 'Error creating review request in PostgreSQL');
      this.memoryFallback.reviewRequests[id] = record;
      return record;
    }
  }

  async getReviewRequest(clientId: string, id: string): Promise<any | null> {
    await this.init();
    if (!id) return null;
    if (this.useMemoryFallback || !this.db) {
      const r = this.memoryFallback.reviewRequests[id];
      return r && r.clientId === clientId ? r : null;
    }

    try {
      const rows = await this.db.select().from(reviewRequests).where(and(eq(reviewRequests.clientId, clientId), eq(reviewRequests.id, id))).limit(1);
      return rows[0] || null;
    } catch (err: any) {
      logger.error({ err: err.message, clientId, id }, 'Error getting review request from PostgreSQL');
      const r = this.memoryFallback.reviewRequests[id];
      return r && r.clientId === clientId ? r : null;
    }
  }

  async listReviewRequests(clientId: string, status?: ReviewRequestStatus): Promise<any[]> {
    await this.init();
    if (this.useMemoryFallback || !this.db) {
      let list = Object.values(this.memoryFallback.reviewRequests).filter((r: any) => r.clientId === clientId);
      if (status) list = list.filter((r: any) => r.status === status);
      return list;
    }

    try {
      const conditions = [eq(reviewRequests.clientId, clientId)];
      if (status) conditions.push(eq(reviewRequests.status, status));
      return await this.db.select().from(reviewRequests).where(and(...conditions)).orderBy(desc(reviewRequests.createdAt));
    } catch (err: any) {
      logger.error({ err: err.message, clientId }, 'Error listing review requests from PostgreSQL');
      let list = Object.values(this.memoryFallback.reviewRequests).filter((r: any) => r.clientId === clientId);
      if (status) list = list.filter((r: any) => r.status === status);
      return list;
    }
  }

  async updateReviewRequest(clientId: string, id: string, data: any): Promise<any | null> {
    await this.init();
    const existing = await this.getReviewRequest(clientId, id);
    if (!existing) return null;
    const updated = { ...existing, ...data, id, clientId };

    if (this.useMemoryFallback || !this.db) {
      this.memoryFallback.reviewRequests[id] = updated;
      return updated;
    }

    try {
      await this.db.update(reviewRequests).set(data).where(and(eq(reviewRequests.clientId, clientId), eq(reviewRequests.id, id)));
      return updated;
    } catch (err: any) {
      logger.error({ err: err.message, clientId, id }, 'Error updating review request in PostgreSQL');
      this.memoryFallback.reviewRequests[id] = updated;
      return updated;
    }
  }

  // --- Review Responses ---
  async createReviewResponse(clientId: string, data: any): Promise<any> {
    await this.init();
    const id = data.id || `rvr_${randomUUID()}`;
    const now = new Date().toISOString();
    const record = {
      ...data,
      id,
      clientId,
      status: data.status || 'drafted',
      postMethod: data.postMethod || 'manual',
      createdAt: now,
    };

    if (this.useMemoryFallback || !this.db) {
      this.memoryFallback.reviewResponses[id] = record;
      return record;
    }

    try {
      await this.db.insert(reviewResponses).values({
        id: record.id,
        clientId: record.clientId,
        externalReviewId: record.externalReviewId || null,
        reviewRating: record.reviewRating,
        reviewText: record.reviewText,
        draftResponse: record.draftResponse,
        status: record.status,
        approvedBy: record.approvedBy || null,
        approvedAt: record.approvedAt || null,
        postedAt: record.postedAt || null,
        postMethod: record.postMethod,
        createdAt: record.createdAt,
      });
      return record;
    } catch (err: any) {
      logger.error({ err: err.message, clientId, reviewResponseId: id }, 'Error creating review response in PostgreSQL');
      this.memoryFallback.reviewResponses[id] = record;
      return record;
    }
  }

  async listReviewResponses(clientId: string, status?: string): Promise<any[]> {
    await this.init();
    if (this.useMemoryFallback || !this.db) {
      let list = Object.values(this.memoryFallback.reviewResponses).filter((r: any) => r.clientId === clientId);
      if (status) list = list.filter((r: any) => r.status === status);
      return list;
    }

    try {
      const conditions = [eq(reviewResponses.clientId, clientId)];
      if (status) conditions.push(eq(reviewResponses.status, status as any));
      return await this.db.select().from(reviewResponses).where(and(...conditions)).orderBy(desc(reviewResponses.createdAt));
    } catch (err: any) {
      logger.error({ err: err.message, clientId }, 'Error listing review responses from PostgreSQL');
      let list = Object.values(this.memoryFallback.reviewResponses).filter((r: any) => r.clientId === clientId);
      if (status) list = list.filter((r: any) => r.status === status);
      return list;
    }
  }

  async updateReviewResponse(clientId: string, id: string, data: any): Promise<any | null> {
    await this.init();
    if (this.useMemoryFallback || !this.db) {
      const existing = this.memoryFallback.reviewResponses[id];
      if (!existing || existing.clientId !== clientId) return null;
      const updated = { ...existing, ...data, id, clientId };
      this.memoryFallback.reviewResponses[id] = updated;
      return updated;
    }

    try {
      await this.db.update(reviewResponses).set(data).where(and(eq(reviewResponses.clientId, clientId), eq(reviewResponses.id, id)));
      const rows = await this.db.select().from(reviewResponses).where(and(eq(reviewResponses.clientId, clientId), eq(reviewResponses.id, id))).limit(1);
      return rows[0] || null;
    } catch (err: any) {
      logger.error({ err: err.message, clientId, id }, 'Error updating review response in PostgreSQL');
      return null;
    }
  }

  // --- Campaigns & Recipients ---
  async createCampaign(clientId: string, data: any): Promise<any> {
    await this.init();
    const id = data.id || `cmp_${randomUUID()}`;
    const now = new Date().toISOString();
    const record = {
      ...data,
      id,
      clientId,
      kind: data.kind || 'reactivation',
      status: data.status || 'draft',
      // English is the safe fallback for campaigns created without an
      // explicit client locale. Regional language selection happens in the
      // campaign service when client context is available.
      templateLanguage: data.templateLanguage || 'en_US',
      recipientCount: data.recipientCount || 0,
      dailySendCap: data.dailySendCap || 100,
      createdAt: now,
    };

    if (this.useMemoryFallback || !this.db) {
      this.memoryFallback.campaigns[id] = record;
      return record;
    }

    try {
      await this.db.insert(campaigns).values({
        id: record.id,
        clientId: record.clientId,
        name: record.name,
        kind: record.kind,
        status: record.status,
        templateName: record.templateName,
        templateLanguage: record.templateLanguage,
        templateVariables: record.templateVariables || null,
        segmentDefinition: record.segmentDefinition || null,
        recipientCount: record.recipientCount,
        estimatedCost: record.estimatedCost || null,
        dailySendCap: record.dailySendCap,
        approvedBy: record.approvedBy || null,
        approvedAt: record.approvedAt || null,
        startedAt: record.startedAt || null,
        completedAt: record.completedAt || null,
        createdAt: record.createdAt,
      });
      return record;
    } catch (err: any) {
      logger.error({ err: err.message, clientId, campaignId: id }, 'Error creating campaign in PostgreSQL');
      this.memoryFallback.campaigns[id] = record;
      return record;
    }
  }

  async getCampaign(clientId: string, id: string): Promise<any | null> {
    await this.init();
    if (!id) return null;
    if (this.useMemoryFallback || !this.db) {
      const c = this.memoryFallback.campaigns[id];
      return c && c.clientId === clientId ? c : null;
    }

    try {
      const rows = await this.db.select().from(campaigns).where(and(eq(campaigns.clientId, clientId), eq(campaigns.id, id))).limit(1);
      return rows[0] || null;
    } catch (err: any) {
      logger.error({ err: err.message, clientId, id }, 'Error getting campaign from PostgreSQL');
      const c = this.memoryFallback.campaigns[id];
      return c && c.clientId === clientId ? c : null;
    }
  }

  async listCampaigns(clientId: string, status?: CampaignStatus): Promise<any[]> {
    await this.init();
    if (this.useMemoryFallback || !this.db) {
      let list = Object.values(this.memoryFallback.campaigns).filter((c: any) => c.clientId === clientId);
      if (status) list = list.filter((c: any) => c.status === status);
      return list;
    }

    try {
      const conditions = [eq(campaigns.clientId, clientId)];
      if (status) conditions.push(eq(campaigns.status, status));
      return await this.db.select().from(campaigns).where(and(...conditions)).orderBy(desc(campaigns.createdAt));
    } catch (err: any) {
      logger.error({ err: err.message, clientId }, 'Error listing campaigns from PostgreSQL');
      let list = Object.values(this.memoryFallback.campaigns).filter((c: any) => c.clientId === clientId);
      if (status) list = list.filter((c: any) => c.status === status);
      return list;
    }
  }

  async updateCampaign(clientId: string, id: string, data: any): Promise<any | null> {
    await this.init();
    if (this.useMemoryFallback || !this.db) {
      const existing = this.memoryFallback.campaigns[id];
      if (!existing || existing.clientId !== clientId) return null;
      const updated = { ...existing, ...data, id, clientId };
      this.memoryFallback.campaigns[id] = updated;
      return updated;
    }

    try {
      await this.db.update(campaigns).set(data).where(and(eq(campaigns.clientId, clientId), eq(campaigns.id, id)));
      const rows = await this.db.select().from(campaigns).where(and(eq(campaigns.clientId, clientId), eq(campaigns.id, id))).limit(1);
      return rows[0] || null;
    } catch (err: any) {
      logger.error({ err: err.message, clientId, id }, 'Error updating campaign in PostgreSQL');
      return null;
    }
  }

  async createCampaignRecipients(clientId: string, campaignId: string, recipients: Array<{ customerPhone: string; customerName?: string }>): Promise<any[]> {
    await this.init();
    const now = new Date().toISOString();
    const created: any[] = [];

    for (const r of recipients) {
      const id = `cmr_${randomUUID()}`;
      const rec = {
        id,
        campaignId,
        clientId,
        customerPhone: r.customerPhone,
        customerName: r.customerName || null,
        status: 'queued',
        messageId: null,
        sentAt: null,
        failureReason: null,
        createdAt: now,
      };
      created.push(rec);
      if (this.useMemoryFallback || !this.db) {
        this.memoryFallback.campaignRecipients[id] = rec;
      }
    }

    if (this.useMemoryFallback || !this.db) return created;

    try {
      if (created.length > 0) {
        await this.db.insert(campaignRecipients).values(created);
      }
      return created;
    } catch (err: any) {
      logger.error({ err: err.message, clientId, campaignId }, 'Error bulk inserting campaign recipients in PostgreSQL');
      for (const rec of created) {
        this.memoryFallback.campaignRecipients[rec.id] = rec;
      }
      return created;
    }
  }

  async listCampaignRecipients(clientId: string, campaignId: string, status?: string): Promise<any[]> {
    await this.init();
    if (this.useMemoryFallback || !this.db) {
      let list = Object.values(this.memoryFallback.campaignRecipients).filter((r: any) => r.clientId === clientId && r.campaignId === campaignId);
      if (status) list = list.filter((r: any) => r.status === status);
      return list;
    }

    try {
      const conditions = [eq(campaignRecipients.clientId, clientId), eq(campaignRecipients.campaignId, campaignId)];
      if (status) conditions.push(eq(campaignRecipients.status, status as any));
      return await this.db.select().from(campaignRecipients).where(and(...conditions));
    } catch (err: any) {
      logger.error({ err: err.message, clientId, campaignId }, 'Error listing campaign recipients from PostgreSQL');
      let list = Object.values(this.memoryFallback.campaignRecipients).filter((r: any) => r.clientId === clientId && r.campaignId === campaignId);
      if (status) list = list.filter((r: any) => r.status === status);
      return list;
    }
  }

  async updateCampaignRecipient(clientId: string, campaignId: string, customerPhone: string, updates: any): Promise<boolean> {
    await this.init();
    if (this.useMemoryFallback || !this.db) {
      const rec = Object.values(this.memoryFallback.campaignRecipients).find((r: any) => r.clientId === clientId && r.campaignId === campaignId && r.customerPhone === customerPhone);
      if (rec) {
        Object.assign(rec, updates);
        return true;
      }
      return false;
    }

    try {
      await this.db
        .update(campaignRecipients)
        .set(updates)
        .where(
          and(
            eq(campaignRecipients.clientId, clientId),
            eq(campaignRecipients.campaignId, campaignId),
            eq(campaignRecipients.customerPhone, customerPhone)
          )
        );
      return true;
    } catch (err: any) {
      logger.error({ err: err.message, clientId, campaignId, customerPhone }, 'Error updating campaign recipient in PostgreSQL');
      return false;
    }
  }

  async markCampaignRecipientsOptedOut(customerPhone: string): Promise<number> {
    await this.init();
    if (this.useMemoryFallback || !this.db) {
      let count = 0;
      for (const recipient of Object.values(this.memoryFallback.campaignRecipients)) {
        if (recipient.customerPhone === customerPhone && recipient.status !== 'opted_out') {
          recipient.status = 'opted_out';
          recipient.failureReason = 'Global opt-out';
          count++;
        }
      }
      return count;
    }
    try {
      const result = await this.db.update(campaignRecipients)
        .set({ status: 'opted_out', failureReason: 'Global opt-out' })
        .where(eq(campaignRecipients.customerPhone, customerPhone));
      return (result as any)?.rowCount || 0;
    } catch (err: any) {
      logger.error({ err: err.message, customerPhone }, 'Failed to mark campaign recipients opted out');
      return 0;
    }
  }

  // --- Calibration Reports ---
  async createCalibrationReport(data: Omit<CalibrationReport, 'id'> & { id?: string }): Promise<CalibrationReport> {
    await this.init();
    const id = data.id || `cal_${randomUUID()}`;
    const record: CalibrationReport = {
      ...data,
      id,
      dealValueMae: data.dealValueMae ?? null,
      status: data.status || 'proposed',
      appliedAt: data.appliedAt || null,
      appliedBy: data.appliedBy || null,
    };

    if (this.useMemoryFallback || !this.db) {
      this.memoryFallback.calibrationReports[id] = record;
      return record;
    }

    try {
      await this.db.insert(calibrationReports).values({
        id: record.id,
        generatedAt: record.generatedAt,
        windowStart: record.windowStart,
        windowEnd: record.windowEnd,
        stats: record.stats,
        proposals: record.proposals,
        dealValueMae: record.dealValueMae,
        status: record.status,
        appliedAt: record.appliedAt,
        appliedBy: record.appliedBy,
        createdAt: record.generatedAt,
      });
      return record;
    } catch (err: any) {
      logger.error({ err: err.message, id }, 'Error creating calibration report in PostgreSQL');
      if (process.env.NODE_ENV === 'production') this.throwOnProductionPersistenceFailure('Create calibration report', err);
      this.memoryFallback.calibrationReports[id] = record;
      return record;
    }
  }

  async getCalibrationReport(id: string): Promise<CalibrationReport | null> {
    await this.init();
    if (!id) return null;
    if (this.useMemoryFallback || !this.db) {
      return this.memoryFallback.calibrationReports[id] || null;
    }

    try {
      const rows = await this.db.select().from(calibrationReports).where(eq(calibrationReports.id, id)).limit(1);
      if (rows.length === 0) return null;
      const r = rows[0];
      return {
        id: r.id,
        generatedAt: r.generatedAt,
        windowStart: r.windowStart,
        windowEnd: r.windowEnd,
        stats: r.stats as any,
        proposals: r.proposals as any,
        dealValueMae: r.dealValueMae,
        status: r.status as any,
        appliedAt: r.appliedAt,
        appliedBy: r.appliedBy,
      };
    } catch (err: any) {
      logger.error({ err: err.message, id }, 'Error getting calibration report from PostgreSQL');
      return this.memoryFallback.calibrationReports[id] || null;
    }
  }

  async listCalibrationReports(status?: string): Promise<CalibrationReport[]> {
    await this.init();
    if (this.useMemoryFallback || !this.db) {
      let list = Object.values(this.memoryFallback.calibrationReports);
      if (status) list = list.filter((r) => r.status === status);
      return list.sort((a, b) => b.generatedAt.localeCompare(a.generatedAt));
    }

    try {
      const query = status
        ? this.db.select().from(calibrationReports).where(eq(calibrationReports.status, status as any)).orderBy(desc(calibrationReports.generatedAt))
        : this.db.select().from(calibrationReports).orderBy(desc(calibrationReports.generatedAt));
      const rows = await query;
      return rows.map((r) => ({
        id: r.id,
        generatedAt: r.generatedAt,
        windowStart: r.windowStart,
        windowEnd: r.windowEnd,
        stats: r.stats as any,
        proposals: r.proposals as any,
        dealValueMae: r.dealValueMae,
        status: r.status as any,
        appliedAt: r.appliedAt,
        appliedBy: r.appliedBy,
      }));
    } catch (err: any) {
      logger.error({ err: err.message }, 'Error listing calibration reports from PostgreSQL');
      let list = Object.values(this.memoryFallback.calibrationReports);
      if (status) list = list.filter((r) => r.status === status);
      return list.sort((a, b) => b.generatedAt.localeCompare(a.generatedAt));
    }
  }

  async updateCalibrationReport(id: string, updates: Partial<CalibrationReport>): Promise<CalibrationReport | null> {
    await this.init();
    const existing = await this.getCalibrationReport(id);
    if (!existing) return null;
    const updated: CalibrationReport = { ...existing, ...updates, id };

    if (this.useMemoryFallback || !this.db) {
      this.memoryFallback.calibrationReports[id] = updated;
      return updated;
    }

    try {
      await this.db
        .update(calibrationReports)
        .set({
          status: updated.status,
          appliedAt: updated.appliedAt,
          appliedBy: updated.appliedBy,
        })
        .where(eq(calibrationReports.id, id));
      return updated;
    } catch (err: any) {
      logger.error({ err: err.message, id }, 'Error updating calibration report in PostgreSQL');
      this.memoryFallback.calibrationReports[id] = updated;
      return updated;
    }
  }

  // --- Signal Weight Overrides ---
  async createSignalWeightOverride(data: {
    signalType: MoneySignalType | PainSignalType;
    weight: number;
    version: number;
    sourceReportId?: string;
    appliedBy: string;
  }): Promise<any> {
    await this.init();
    const id = `wgt_${randomUUID()}`;
    const now = new Date().toISOString();
    const record = {
      id,
      signalType: data.signalType,
      weight: data.weight,
      version: data.version,
      sourceReportId: data.sourceReportId || null,
      appliedBy: data.appliedBy,
      appliedAt: now,
      isActive: true,
      createdAt: now,
    };

    if (this.useMemoryFallback || !this.db) {
      this.memoryFallback.signalWeightOverrides[id] = record;
      return record;
    }

    try {
      await this.db.insert(signalWeightOverrides).values(record);
      return record;
    } catch (err: any) {
      logger.error({ err: err.message, id }, 'Error creating signal weight override in PostgreSQL');
      this.memoryFallback.signalWeightOverrides[id] = record;
      return record;
    }
  }

  async getActiveSignalWeightOverrides(): Promise<any[]> {
    await this.init();
    if (this.useMemoryFallback || !this.db) {
      return Object.values(this.memoryFallback.signalWeightOverrides).filter((w: any) => w.isActive);
    }

    try {
      return await this.db.select().from(signalWeightOverrides).where(eq(signalWeightOverrides.isActive, true));
    } catch (err: any) {
      logger.error({ err: err.message }, 'Error getting active signal weight overrides from PostgreSQL');
      return Object.values(this.memoryFallback.signalWeightOverrides).filter((w: any) => w.isActive);
    }
  }

  async deactivateSignalWeightOverrides(signalTypes: string[]): Promise<void> {
    await this.init();
    if (signalTypes.length === 0) return;

    if (this.useMemoryFallback || !this.db) {
      for (const item of Object.values(this.memoryFallback.signalWeightOverrides) as any[]) {
        if (signalTypes.includes(item.signalType)) {
          item.isActive = false;
        }
      }
      return;
    }

    try {
      await this.db
        .update(signalWeightOverrides)
        .set({ isActive: false })
        .where(and(eq(signalWeightOverrides.isActive, true), inArray(signalWeightOverrides.signalType, signalTypes as any)));
    } catch (err: any) {
      logger.error({ err: err.message }, 'Error deactivating signal weight overrides in PostgreSQL');
    }
  }

  // --- Case Study Snippets ---
  async createCaseStudySnippet(clientId: string, data: Omit<CaseStudySnippet, 'id' | 'createdAt'> & { id?: string }): Promise<CaseStudySnippet> {
    await this.init();
    const id = data.id || `cs_${randomUUID()}`;
    const now = new Date().toISOString();
    const record: CaseStudySnippet = {
      ...data,
      id,
      clientId,
      approvedBy: data.approvedBy || null,
      approvedAt: data.approvedAt || null,
      isActive: data.isActive ?? false,
      createdAt: now,
    };

    if (this.useMemoryFallback || !this.db) {
      this.memoryFallback.caseStudySnippets[id] = record;
      return record;
    }

    try {
      await this.db.insert(caseStudySnippets).values({
        id: record.id,
        clientId: record.clientId,
        category: record.category,
        city: record.city,
        anonymisedLabel: record.anonymisedLabel,
        metricSentence: record.metricSentence,
        windowStart: record.windowStart,
        windowEnd: record.windowEnd,
        approvedBy: record.approvedBy,
        approvedAt: record.approvedAt,
        isActive: record.isActive,
        createdAt: record.createdAt,
      });
      return record;
    } catch (err: any) {
      logger.error({ err: err.message, clientId, id }, 'Error creating case study snippet in PostgreSQL');
      this.memoryFallback.caseStudySnippets[id] = record;
      return record;
    }
  }

  async listCaseStudySnippets(filter?: { category?: string; city?: string; activeOnly?: boolean }): Promise<CaseStudySnippet[]> {
    await this.init();
    if (this.useMemoryFallback || !this.db) {
      let list = Object.values(this.memoryFallback.caseStudySnippets);
      if (filter?.category) list = list.filter((s) => s.category.toLowerCase() === filter.category!.toLowerCase());
      if (filter?.city) list = list.filter((s) => s.city.toLowerCase() === filter.city!.toLowerCase());
      if (filter?.activeOnly) list = list.filter((s) => s.isActive);
      return list;
    }

    try {
      const conditions = [];
      if (filter?.category) conditions.push(eq(caseStudySnippets.category, filter.category));
      if (filter?.city) conditions.push(eq(caseStudySnippets.city, filter.city));
      if (filter?.activeOnly) conditions.push(eq(caseStudySnippets.isActive, true));

      const query = conditions.length > 0
        ? this.db.select().from(caseStudySnippets).where(and(...conditions))
        : this.db.select().from(caseStudySnippets);
      const rows = await query;
      return rows.map((r) => ({
        id: r.id,
        clientId: r.clientId,
        category: r.category,
        city: r.city,
        anonymisedLabel: r.anonymisedLabel,
        metricSentence: r.metricSentence,
        windowStart: r.windowStart,
        windowEnd: r.windowEnd,
        approvedBy: r.approvedBy,
        approvedAt: r.approvedAt,
        isActive: r.isActive,
        createdAt: r.createdAt,
      }));
    } catch (err: any) {
      logger.error({ err: err.message }, 'Error listing case study snippets from PostgreSQL');
      let list = Object.values(this.memoryFallback.caseStudySnippets);
      if (filter?.category) list = list.filter((s) => s.category.toLowerCase() === filter.category!.toLowerCase());
      if (filter?.city) list = list.filter((s) => s.city.toLowerCase() === filter.city!.toLowerCase());
      if (filter?.activeOnly) list = list.filter((s) => s.isActive);
      return list;
    }
  }

  async updateCaseStudySnippet(id: string, updates: Partial<CaseStudySnippet>): Promise<CaseStudySnippet | null> {
    await this.init();
    if (this.useMemoryFallback || !this.db) {
      const s = this.memoryFallback.caseStudySnippets[id];
      if (!s) return null;
      const updated = { ...s, ...updates, id };
      this.memoryFallback.caseStudySnippets[id] = updated;
      return updated;
    }

    try {
      await this.db.update(caseStudySnippets).set(updates).where(eq(caseStudySnippets.id, id));
      const rows = await this.db.select().from(caseStudySnippets).where(eq(caseStudySnippets.id, id)).limit(1);
      if (rows.length === 0) return null;
      const r = rows[0];
      return {
        id: r.id,
        clientId: r.clientId,
        category: r.category,
        city: r.city,
        anonymisedLabel: r.anonymisedLabel,
        metricSentence: r.metricSentence,
        windowStart: r.windowStart,
        windowEnd: r.windowEnd,
        approvedBy: r.approvedBy,
        approvedAt: r.approvedAt,
        isActive: r.isActive,
        createdAt: r.createdAt,
      };
    } catch (err: any) {
      logger.error({ err: err.message, id }, 'Error updating case study snippet in PostgreSQL');
      return null;
    }
  }

  async clearAllData(): Promise<void> {
    await this.init();
    this.memoryFallback = {
      runs: {},
      leads: {},
      events: [],
      identities: {},
      outreachControls: {},
      outreachAttempts: [],
      agentTelemetry: [],
      costLedger: [],
      statusTransitions: [],
      runRequests: {},
      runLeases: {},
      leadStageClaims: {},
      humanReviews: [],
      truthClaims: {},
      temporalSnapshots: [],
      temporalTriggers: [],
      reviewCache: {},
      leadSignals: {},
      offerAssessments: {},
      clients: {},
      clientChannels: {},
      clientServices: {},
      clientResources: {},
      clientKnowledge: {},
      conversations: {},
      messages: {},
      bookings: {},
      inboundEvents: [],
      escalations: {},
      demoAgents: {},
      proofAssets: {},
      reviewRequests: {},
      reviewResponses: {},
      campaigns: {},
      campaignRecipients: {},
      calibrationReports: {},
      signalWeightOverrides: {},
      caseStudySnippets: {},
      inboundReplies: [],
      discoveryCells: {},
    };
    if (this.db) {
      try {
        await this.pool?.query('DELETE FROM case_study_snippets');
        await this.pool?.query('DELETE FROM signal_weight_overrides');
        await this.pool?.query('DELETE FROM calibration_reports');
        await this.pool?.query('DELETE FROM campaign_recipients');
        await this.pool?.query('DELETE FROM campaigns');
        await this.pool?.query('DELETE FROM review_responses');
        await this.pool?.query('DELETE FROM review_requests');
        await this.pool?.query('DELETE FROM proof_assets');
        await this.pool?.query('DELETE FROM demo_agents');
        await this.pool?.query('DELETE FROM escalations');
        await this.pool?.query('DELETE FROM inbound_events');
        await this.pool?.query('DELETE FROM bookings');
        await this.pool?.query('DELETE FROM messages');
        await this.pool?.query('DELETE FROM conversations');
        await this.pool?.query('DELETE FROM client_knowledge');
        await this.pool?.query('DELETE FROM client_resources');
        await this.pool?.query('DELETE FROM client_services');
        await this.pool?.query('DELETE FROM client_channels');
        await this.pool?.query('DELETE FROM clients');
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
        await this.pool?.query('DELETE FROM offer_assessments');
        await this.pool?.query('DELETE FROM lead_signals');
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
