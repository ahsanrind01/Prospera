import { pgTable, text, integer, boolean, jsonb, index } from 'drizzle-orm/pg-core';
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
  isDemoMode: boolean('is_demo_mode').notNull().default(false),
  startedAt: text('started_at').notNull(),
  completedAt: text('completed_at'),
  error: text('error'),
});

export const leads = pgTable(
  'leads',
  {
    id: text('id').primaryKey(),
    runId: text('run_id').notNull(),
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
    rejectedAt: text('rejected_at'),
    errorMessage: text('error_message'),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (table) => [
    index('leads_place_id_idx').on(table.placeId),
    index('leads_run_id_idx').on(table.runId),
  ]
);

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
    possibleDuplicateUnresolved: boolean('possible_duplicate_unresolved').notNull().default(false),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (table) => [
    index('lead_identities_norm_name_city_idx').on(table.normalizedName, table.city),
  ]
);

export const traceEvents = pgTable('trace_events', {
  id: text('id').primaryKey(),
  runId: text('run_id').notNull(),
  leadId: text('lead_id'),
  leadName: text('lead_name'),
  agent: text('agent').$type<AgentRole>().notNull(),
  status: text('status').$type<TraceEventStatus>().notNull(),
  message: text('message').notNull(),
  data: jsonb('data').$type<Record<string, unknown>>(),
  timestamp: text('timestamp').notNull(),
});
