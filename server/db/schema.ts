import { pgTable, text, integer, real, boolean, jsonb, index } from 'drizzle-orm/pg-core';
import {
  RawLeadData,
  EnrichmentOutput,
  BuyerIntelligenceOutput,
  ScoringOutput,
  ArbiterOutput,
  DraftingOutput,
  LeadStatus,
  ConversionTier,
  SalesPriority,
  SalesOutcome,
  AgentRole,
  TraceEventStatus,
  LeadTruthClaim,
} from '../../src/types';

export const runs = pgTable('runs', {
  id: text('id').primaryKey(),
  category: text('category').notNull(),
  city: text('city').notNull(),
  limit: integer('limit').notNull().default(4),
  status: text('status').notNull().default('running'),
  totalLeadsFound: integer('total_leads_found').notNull().default(0),
  leadsProcessed: integer('leads_processed').notNull().default(0),
  disagreementsCount: integer('disagreements_count').notNull().default(0),
  rawCandidatesDiscovered: integer('raw_candidates_discovered').notNull().default(0),
  duplicatesSkipped: integer('duplicates_skipped').notNull().default(0),
  uncertainDuplicates: integer('uncertain_duplicates').notNull().default(0),
  isDemoMode: boolean('is_demo_mode').notNull().default(false),
  startedAt: text('started_at').notNull(),
  completedAt: text('completed_at'),
  error: text('error'),
}, (table) => [
  index('runs_status_started_idx').on(table.status, table.startedAt),
]);

export const leads = pgTable(
  'leads',
  {
    id: text('id').primaryKey(),
    runId: text('run_id').notNull().references(() => runs.id),
    placeId: text('place_id'), // extracted from raw.placeId, indexed for fast cross-run deduplication
    status: text('status').$type<LeadStatus>().notNull().default('found'),
    raw: jsonb('raw').$type<RawLeadData>().notNull(),
    isSynthetic: boolean('is_synthetic').notNull().default(false),
    possibleDuplicateUnresolved: boolean('possible_duplicate_unresolved').notNull().default(false),
    enrichment: jsonb('enrichment').$type<EnrichmentOutput>(),
    buyerIntelligence: jsonb('buyer_intelligence').$type<BuyerIntelligenceOutput>(),
    scoring: jsonb('scoring').$type<ScoringOutput>(),
    arbiter: jsonb('arbiter').$type<ArbiterOutput>(),
    finalScore: integer('final_score'),
    tier: text('tier').$type<ConversionTier>(),
    priority: text('priority').$type<SalesPriority>(),
    draft: jsonb('draft').$type<DraftingOutput>(),
    salesOutcome: jsonb('sales_outcome').$type<SalesOutcome>(),
    approvedAt: text('approved_at'),
    sentAt: text('sent_at'),
    deliveryStatus: text('delivery_status'),
    deliveryAttemptKey: text('delivery_attempt_key'),
    rejectedAt: text('rejected_at'),
    errorMessage: text('error_message'),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (table) => [
    index('leads_place_id_idx').on(table.placeId),
    index('leads_run_id_idx').on(table.runId),
    index('leads_status_idx').on(table.status),
    index('leads_priority_score_idx').on(table.priority, table.finalScore),
    index('leads_created_at_idx').on(table.createdAt),
    index('leads_run_status_idx').on(table.runId, table.status),
  ]
);

export const leadTruthClaims = pgTable('lead_truth_claims', {
  id: text('id').primaryKey(),
  leadId: text('lead_id').notNull().references(() => leads.id),
  domain: text('domain').notNull(),
  predicate: text('predicate').notNull(),
  value: jsonb('value'),
  valueType: text('value_type').notNull(),
  polarity: text('polarity').notNull(),
  sourceKind: text('source_kind').notNull(),
  sourceUrl: text('source_url'),
  locator: text('locator'),
  observedAt: text('observed_at').notNull(),
  retrievedAt: text('retrieved_at').notNull(),
  observation: text('observation').notNull(),
  confidenceLevel: text('confidence_level').notNull(),
  confidenceScore: real('confidence_score'),
  detector: text('detector'),
  contentTrust: text('content_trust').notNull(),
  expiresAt: text('expires_at'),
  status: text('status').notNull().default('active'),
}, (table) => [
  index('lead_truth_claims_lead_idx').on(table.leadId, table.observedAt),
  index('lead_truth_claims_predicate_idx').on(table.predicate, table.status),
]);

export const leadIdentities = pgTable(
  'lead_identities',
  {
    id: text('id').primaryKey(),
    normalizedName: text('normalized_name').notNull(),
    city: text('city').notNull(),
    lat: text('lat'), // stored as numeric text for precise float handling
    lon: text('lon'),
    category: text('category'),
    firstSeenPlaceId: text('first_seen_place_id').notNull(),
    allKnownPlaceIds: jsonb('all_known_place_ids').$type<string[]>().notNull(),
    knownWebsites: jsonb('known_websites').$type<string[]>().notNull().default([]),
    knownPhones: jsonb('known_phones').$type<string[]>().notNull().default([]),
    knownSocialHandles: jsonb('known_social_handles').$type<string[]>().notNull().default([]),
    knownAddresses: jsonb('known_addresses').$type<string[]>().notNull().default([]),
    possibleDuplicateUnresolved: boolean('possible_duplicate_unresolved').notNull().default(false),
    duplicateResolution: text('duplicate_resolution').default('unresolved'),
    duplicateResolutionReason: text('duplicate_resolution_reason'),
    duplicateResolvedAt: text('duplicate_resolved_at'),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (table) => [
    index('lead_identities_norm_name_city_idx').on(table.normalizedName, table.city),
    index('lead_identities_duplicate_idx').on(table.possibleDuplicateUnresolved, table.duplicateResolution),
  ]
);

export const traceEvents = pgTable('trace_events', {
  id: text('id').primaryKey(),
  runId: text('run_id').notNull().references(() => runs.id),
  leadId: text('lead_id').references(() => leads.id),
  leadName: text('lead_name'),
  agent: text('agent').$type<AgentRole>().notNull(),
  status: text('status').$type<TraceEventStatus>().notNull(),
  message: text('message').notNull(),
  data: jsonb('data').$type<Record<string, unknown>>(),
  executionId: text('execution_id'),
  latencyMs: integer('latency_ms'),
  inputTokens: integer('input_tokens'),
  outputTokens: integer('output_tokens'),
  costUsd: real('cost_usd'),
  provider: text('provider'),
  model: text('model'),
  timestamp: text('timestamp').notNull(),
}, (table) => [
  index('trace_events_run_time_idx').on(table.runId, table.timestamp),
]);

export const costLedger = pgTable(
  'cost_ledger',
  {
    id: text('id').primaryKey(),
    runId: text('run_id').references(() => runs.id),
    leadId: text('lead_id').references(() => leads.id),
    stage: text('stage').notNull(),
    provider: text('provider').notNull(),
    amountUsd: real('amount_usd').notNull(),
    units: real('units'),
    metadata: jsonb('metadata'),
    createdAt: text('created_at').notNull(),
  },
  (table) => [
    index('cost_ledger_run_idx').on(table.runId, table.createdAt),
    index('cost_ledger_lead_idx').on(table.leadId, table.createdAt),
    index('cost_ledger_provider_idx').on(table.provider, table.createdAt),
  ]
);

export const leadStatusTransitions = pgTable('lead_status_transitions', {
  id: text('id').primaryKey(),
  leadId: text('lead_id').notNull().references(() => leads.id),
  fromStatus: text('from_status').$type<LeadStatus>().notNull(),
  toStatus: text('to_status').$type<LeadStatus>().notNull(),
  source: text('source').notNull(),
  metadata: jsonb('metadata'),
  changedAt: text('changed_at').notNull(),
}, (table) => [
  index('lead_status_transitions_lead_time_idx').on(table.leadId, table.changedAt),
]);

export const outreachAttempts = pgTable('outreach_attempts', {
  idempotencyKey: text('idempotency_key').primaryKey(),
  contactKey: text('contact_key').notNull(),
  leadId: text('lead_id').notNull().references(() => leads.id),
  channel: text('channel').notNull(),
  status: text('status').notNull(),
  createdAt: text('created_at').notNull(),
});

export const temporalSnapshots = pgTable('temporal_snapshots', {
  id: text('id').primaryKey(),
  leadId: text('lead_id').notNull().references(() => leads.id),
  capturedAt: text('captured_at').notNull(),
  source: text('source').notNull(),
  facts: jsonb('facts').notNull(),
}, (table) => [
  index('temporal_snapshots_lead_time_idx').on(table.leadId, table.capturedAt),
]);

export const temporalTriggers = pgTable('temporal_triggers', {
  id: text('id').primaryKey(),
  leadId: text('lead_id').notNull().references(() => leads.id),
  type: text('type').notNull(),
  previousValue: jsonb('previous_value'),
  currentValue: jsonb('current_value'),
  confidence: real('confidence').notNull(),
  detectedAt: text('detected_at').notNull(),
  expiresAt: text('expires_at').notNull(),
  evidence: jsonb('evidence').notNull(),
  status: text('status').notNull().default('active'),
}, (table) => [
  index('temporal_triggers_lead_status_idx').on(table.leadId, table.status, table.detectedAt),
]);
