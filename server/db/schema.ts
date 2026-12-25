import { pgTable, text, integer, real, boolean, jsonb, index, uniqueIndex, vector } from 'drizzle-orm/pg-core';
import {
  RawLeadData,
  EnrichmentOutput,
  ScoringOutput,
  DraftingOutput,
  ManualOutreachAsset,
  OutreachBundle,
  LeadStatus,
  LeadDisposition,
  ContactabilityGrade,
  ContactRoute,
  ConversionTier,
  SalesPriority,
  SalesOutcome,
  AgentRole,
  TraceEventStatus,
  VisualAuditOutput,
  DiscoveryCell,
  LeadGenMode,
  SignalHarvestOutput,
  OfferAssessment,
  DecisionSummary,
  HarvestedSignal,
  MoneySignalType,
  PainSignalType,
  ChangeSignalType,
  SignalStrength,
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
  ToolCallRecord,
  GroundedFact,
  ProofAssetType,
  ProofAssetStatus,
  DemoAgentStatus,
  ProofFact,
  ReviewRequestStatus,
  CampaignStatus,
  CalibrationStat,
  WeightProposal,
} from '../../src/types';

export const runs = pgTable('runs', {
  id: text('id').primaryKey(),
  category: text('category').notNull(),
  city: text('city').notNull(),
  country: text('country').notNull().default(''),
  mode: text('mode').$type<LeadGenMode>().notNull().default('reviews'),
  limit: integer('limit').notNull().default(4),
  minQualifyingScore: integer('min_qualifying_score'),
  status: text('status').notNull().default('running'),
  totalLeadsFound: integer('total_leads_found').notNull().default(0),
  leadsProcessed: integer('leads_processed').notNull().default(0),
  disagreementsCount: integer('disagreements_count').notNull().default(0), // older runs
  rawCandidatesDiscovered: integer('raw_candidates_discovered').notNull().default(0),
  duplicatesSkipped: integer('duplicates_skipped').notNull().default(0),
  uncertainDuplicates: integer('uncertain_duplicates').notNull().default(0),
  contactReadyCount: integer('contact_ready_count').notNull().default(0),
  manualReadyCount: integer('manual_ready_count').notNull().default(0),
  researchOnlyCount: integer('research_only_count').notNull().default(0),
  heldCount: integer('held_count').notNull().default(0),
  avoidedCount: integer('avoided_count').notNull().default(0),
  failedCount: integer('failed_count').notNull().default(0),
  providerFailureCount: integer('provider_failure_count').notNull().default(0),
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
    disposition: text('disposition').$type<LeadDisposition>(),
    contactabilityGrade: text('contactability_grade').$type<ContactabilityGrade>(),
    identityConfidence: integer('identity_confidence'),
    commercialFit: integer('commercial_fit'),
    painEvidence: integer('pain_evidence'),
    contactability: text('contactability').$type<ContactabilityGrade>(),
    nurtureReason: text('nurture_reason'),
    recheckAfter: text('recheck_after'),
    contactRoutes: jsonb('contact_routes').$type<ContactRoute[]>(),
    nextReviewAt: text('next_review_at'),
    /** Filled by older versions. The changes stand in signal_harvest, each with its end date. */
    currentTrigger: text('current_trigger'),
    decisionSummary: jsonb('decision_summary').$type<DecisionSummary>(),
    raw: jsonb('raw').$type<RawLeadData>().notNull(),
    isSynthetic: boolean('is_synthetic').notNull().default(false),
    possibleDuplicateUnresolved: boolean('possible_duplicate_unresolved').notNull().default(false),
    enrichment: jsonb('enrichment').$type<EnrichmentOutput>(),
    /** The next columns with "older leads" are not written any more. Older leads have an answer there. */
    visualAudit: jsonb('visual_audit').$type<VisualAuditOutput>(), // older leads
    buyerIntelligence: jsonb('buyer_intelligence'), // older leads
    scoring: jsonb('scoring').$type<ScoringOutput>(),
    arbiter: jsonb('arbiter'), // older leads
    mode: text('mode').$type<LeadGenMode>(),
    moneyScore: integer('money_score'),
    painScore: integer('pain_score'),
    signalHarvest: jsonb('signal_harvest').$type<SignalHarvestOutput>(),
    offerAssessment: jsonb('offer_assessment').$type<OfferAssessment>(), // older leads
    yieldScore: integer('yield_score'), // older leads
    yieldBand: text('yield_band'), // older leads
    finalScore: integer('final_score'),
    tier: text('tier').$type<ConversionTier>(),
    priority: text('priority').$type<SalesPriority>(),
    draft: jsonb('draft').$type<DraftingOutput>(),
    manualOutreachAsset: jsonb('manual_outreach_asset').$type<ManualOutreachAsset>(),
    outreachBundle: jsonb('outreach_bundle').$type<OutreachBundle>(),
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

export const leadSignals = pgTable('lead_signals', {
  id: text('id').primaryKey(),
  leadId: text('lead_id').notNull().references(() => leads.id),
  runId: text('run_id').notNull().references(() => runs.id),
  mode: text('mode').$type<LeadGenMode>().notNull(),
  kind: text('kind').$type<HarvestedSignal['kind']>().notNull(),
  signalType: text('signal_type').$type<MoneySignalType | PainSignalType | ChangeSignalType>().notNull(),
  strength: text('strength').$type<SignalStrength>().notNull(),
  weight: integer('weight').notNull(),
  detail: text('detail').notNull(),
  value: jsonb('value'),
  source: text('source').$type<HarvestedSignal['source']>().notNull(),
  sourceUrl: text('source_url'),
  observedAt: text('observed_at').notNull(),
  corroborated: boolean('corroborated').notNull().default(false),
  truthClaimIds: jsonb('truth_claim_ids').$type<string[]>(),
  triggerId: text('trigger_id'),
  previousValue: jsonb('previous_value'),
  currentValue: jsonb('current_value'),
  expiresAt: text('expires_at'),
  freshness: real('freshness'),
}, (table) => [
  index('lead_signals_lead_idx').on(table.leadId),
  index('lead_signals_run_type_idx').on(table.runId, table.signalType),
  index('lead_signals_mode_kind_idx').on(table.mode, table.kind),
]);

/** Older versions stored one offer per lead here. Nothing is written any more. */
export const offerAssessments = pgTable('offer_assessments', {
  id: text('id').primaryKey(),
  leadId: text('lead_id').notNull().references(() => leads.id),
  runId: text('run_id').notNull().references(() => runs.id),
  mode: text('mode').$type<LeadGenMode>().notNull(),
  verdict: text('verdict').notNull(),
  offerTier: text('offer_tier'),
  primaryOffer: text('primary_offer').notNull(),
  pitchAngle: text('pitch_angle').notNull(),
  proofAssetSpec: jsonb('proof_asset_spec'),
  estimatedDealValue: integer('estimated_deal_value'),
  monthlyFeeTarget: integer('monthly_fee_target'),
  moneyScore: integer('money_score'),
  painScore: integer('pain_score'),
  confidence: integer('confidence'),
  gateResults: jsonb('gate_results'),
  reasoning: text('reasoning'),
  createdAt: text('created_at').notNull(),
}, (table) => [
  index('offer_assessments_lead_idx').on(table.leadId),
  index('offer_assessments_run_verdict_idx').on(table.runId, table.verdict),
  index('offer_assessments_mode_tier_idx').on(table.mode, table.offerTier),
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
  index('trace_events_time_idx').on(table.timestamp),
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
  providerMessageId: text('provider_message_id'),
  messageId: text('message_id'),
  touch: integer('touch'),
  report: text('report'),
  reportedAt: text('reported_at'),
});

/** Filled by older versions. A check now compares with the lead itself. The table stays, because its rows must go when a lead goes. */
export const temporalSnapshots = pgTable('temporal_snapshots', {
  id: text('id').primaryKey(),
  leadId: text('lead_id').notNull().references(() => leads.id),
  identityId: text('identity_id').references(() => leadIdentities.id),
  capturedAt: text('captured_at').notNull(),
  source: text('source').notNull(),
  facts: jsonb('facts').notNull(),
}, (table) => [
  index('temporal_snapshots_lead_time_idx').on(table.leadId, table.capturedAt),
  index('temporal_snapshots_identity_time_idx').on(table.identityId, table.capturedAt),
]);

export const temporalTriggers = pgTable('temporal_triggers', {
  id: text('id').primaryKey(),
  leadId: text('lead_id').notNull().references(() => leads.id),
  identityId: text('identity_id').references(() => leadIdentities.id),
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
  index('temporal_triggers_identity_status_idx').on(table.identityId, table.status, table.detectedAt),
]);

/** Filled by older versions. The reviews are stored with the lead. */
export const reviewCache = pgTable('review_cache', {
  cacheKey: text('cache_key').primaryKey(),
  placeId: text('place_id'),
  placeUrl: text('place_url').notNull(),
  reviews: jsonb('reviews').notNull().default([]),
  rating: real('rating'),
  reviewCount: integer('review_count'),
  latestReviewAt: text('latest_review_at'),
  fetchedAt: text('fetched_at').notNull(),
  expiresAt: text('expires_at').notNull(),
  lastRunId: text('last_run_id'),
  provider: text('provider').notNull().default('apify_google_maps'),
}, (table) => [
  index('review_cache_place_id_idx').on(table.placeId),
  index('review_cache_expiry_idx').on(table.expiresAt),
]);

export const inboundReplies = pgTable('inbound_replies', {
  id: text('id').primaryKey(),
  leadId: text('lead_id').references(() => leads.id),
  runId: text('run_id'),
  messageText: text('message_text').notNull(),
  channel: text('channel').notNull().default('email'),
  senderContact: text('sender_contact'),
  category: text('category').notNull(),
  confidence: real('confidence').notNull().default(0.9),
  sentiment: text('sentiment').notNull().default('neutral'),
  extractedIntent: text('extracted_intent'),
  requiresHumanReview: boolean('requires_human_review').notNull().default(false),
  slaTargetAt: text('sla_target_at'),
  status: text('status').notNull().default('pending'),
  handledBy: text('handled_by'),
  handledAt: text('handled_at'),
  actionTaken: text('action_taken'),
  notes: text('notes'),
  createdAt: text('created_at').notNull(),
}, (table) => [
  index('inbound_replies_status_sla_idx').on(table.status, table.slaTargetAt),
  index('inbound_replies_lead_idx').on(table.leadId),
  index('inbound_replies_category_idx').on(table.category),
]);

export const discoveryCells = pgTable('discovery_cells', {
  id: text('id').primaryKey(),
  category: text('category').notNull(),
  city: text('city').notNull(),
  country: text('country').notNull().default(''),
  estimatedSupply: integer('estimated_supply').notNull().default(250),
  exhausted: boolean('exhausted').notNull().default(false),
  lastRunAt: text('last_run_at'),
  nextEligibleAt: text('next_eligible_at'),
  totalLeadsDiscovered: integer('total_leads_discovered').notNull().default(0),
  totalContacted: integer('total_contacted').notNull().default(0),
  cooldownDays: integer('cooldown_days').notNull().default(14),
  marketCap90d: integer('market_cap_90d').notNull().default(250),
  walkCount: integer('walk_count').notNull().default(0),
  outreach90d: integer('outreach_90d').notNull().default(0),
  // The columns between country and this one belong to an older version. Only these are read now.
  searches: jsonb('searches').$type<DiscoveryCell['searches']>(),
  createdAt: text('created_at').notNull(),
  updatedAt: text('updated_at').notNull(),
}, (table) => [
  uniqueIndex('discovery_cells_cat_city_country_idx').on(table.category, table.city, table.country),
  index('discovery_cells_next_eligible_idx').on(table.nextEligibleAt),
]);

/** Every business that a search found, until somebody worked on it. */
export const discoveredBusinesses = pgTable('discovered_businesses', {
  id: text('id').primaryKey(),
  cellId: text('cell_id').notNull(),
  raw: jsonb('raw').$type<RawLeadData>().notNull(),
  score: integer('score').notNull().default(0),
  status: text('status').notNull().default('waiting'),
  foundAt: text('found_at').notNull(),
  updatedAt: text('updated_at').notNull(),
}, (table) => [
  index('discovered_businesses_cell_idx').on(table.cellId, table.status, table.score),
]);

// ============================================================================
// Multi-Tenant Client Layer & Conversation Tables
// ============================================================================

export const clients = pgTable('clients', {
  id: text('id').primaryKey(), // cli_...
  businessName: text('business_name').notNull(),
  category: text('category').notNull(),
  city: text('city').notNull(),
  country: text('country').notNull().default(''),
  timezone: text('timezone').notNull(), // e.g. 'Asia/Karachi'
  locale: text('locale').$type<'ur-PK' | 'en-PK' | 'en' | 'ar'>().notNull().default('ur-PK'),
  status: text('status').$type<ClientStatus>().notNull().default('trial'),
  planTier: text('plan_tier').$type<'A' | 'B' | 'C'>(),
  monthlyFee: integer('monthly_fee'),
  agentMode: text('agent_mode').$type<AgentMode>().notNull().default('assist'),
  sourceLeadId: text('source_lead_id').references(() => leads.id),
  escalationPhone: text('escalation_phone'),
  escalationEmail: text('escalation_email'),
  businessHours: jsonb('business_hours').$type<BusinessHours>(),
  notes: text('notes'),
  isDemo: boolean('is_demo').notNull().default(false),
  createdAt: text('created_at').notNull(),
  updatedAt: text('updated_at').notNull(),
}, (table) => [
  index('clients_status_idx').on(table.status),
  index('clients_source_lead_id_idx').on(table.sourceLeadId),
  index('clients_is_demo_status_idx').on(table.isDemo, table.status),
]);

export const clientChannels = pgTable('client_channels', {
  id: text('id').primaryKey(), // chan_...
  clientId: text('client_id').notNull().references(() => clients.id),
  platform: text('platform').$type<ChannelPlatform>().notNull(),
  externalId: text('external_id').notNull(), // phone_number_id / ig account id / page id
  displayName: text('display_name'),
  credentialsEncrypted: text('credentials_encrypted').notNull(),
  webhookVerifyToken: text('webhook_verify_token'),
  status: text('status').$type<ChannelStatus>().notNull().default('pending'),
  lastInboundAt: text('last_inbound_at'),
  lastOutboundAt: text('last_outbound_at'),
  lastErrorAt: text('last_error_at'),
  lastError: text('last_error'),
  createdAt: text('created_at').notNull(),
  updatedAt: text('updated_at').notNull(),
}, (table) => [
  uniqueIndex('client_channels_platform_external_id_unique_idx').on(table.platform, table.externalId),
  index('client_channels_client_id_idx').on(table.clientId),
]);

export const clientServices = pgTable('client_services', {
  id: text('id').primaryKey(), // svc_...
  clientId: text('client_id').notNull().references(() => clients.id),
  name: text('name').notNull(),
  description: text('description'),
  durationMinutes: integer('duration_minutes').notNull(),
  price: integer('price'), // null = quote only
  currency: text('currency').notNull().default('USD'),
  depositRequired: integer('deposit_required'),
  isActive: boolean('is_active').notNull().default(true),
  sortOrder: integer('sort_order'),
  createdAt: text('created_at').notNull(),
  updatedAt: text('updated_at').notNull(),
}, (table) => [
  index('client_services_client_id_is_active_idx').on(table.clientId, table.isActive),
]);

export const clientResources = pgTable('client_resources', {
  id: text('id').primaryKey(), // res_...
  clientId: text('client_id').notNull().references(() => clients.id),
  name: text('name').notNull(),
  type: text('type').$type<'staff' | 'room' | 'equipment'>().notNull(),
  workingHours: jsonb('working_hours').$type<BusinessHours>(),
  isActive: boolean('is_active').notNull().default(true),
  createdAt: text('created_at').notNull(),
}, (table) => [
  index('client_resources_client_id_is_active_idx').on(table.clientId, table.isActive),
]);

export const clientKnowledge = pgTable('client_knowledge', {
  id: text('id').primaryKey(), // kb_...
  clientId: text('client_id').notNull().references(() => clients.id),
  kind: text('kind').$type<KnowledgeKind>().notNull(),
  title: text('title'),
  body: text('body').notNull(),
  structured: jsonb('structured').$type<Record<string, unknown>>(),
  language: text('language').$type<'ur' | 'en' | 'mixed'>().notNull().default('ur'),
  isActive: boolean('is_active').notNull().default(true),
  version: integer('version').notNull().default(1),
  embedding: vector('embedding', { dimensions: 768 }),
  embeddingModel: text('embedding_model'),
  sourceType: text('source_type').$type<'operator' | 'website_crawl' | 'imported'>().notNull().default('operator'),
  updatedBy: text('updated_by'),
  createdAt: text('created_at').notNull(),
  updatedAt: text('updated_at').notNull(),
}, (table) => [
  index('client_knowledge_client_id_is_active_idx').on(table.clientId, table.isActive),
  index('client_knowledge_client_id_kind_idx').on(table.clientId, table.kind),
]);

export const conversations = pgTable('conversations', {
  id: text('id').primaryKey(), // conv_...
  clientId: text('client_id').notNull().references(() => clients.id),
  channelId: text('channel_id').notNull().references(() => clientChannels.id),
  platform: text('platform').$type<ChannelPlatform>().notNull(),
  customerExternalId: text('customer_external_id').notNull(),
  customerName: text('customer_name'),
  customerPhone: text('customer_phone'),
  locale: text('locale'),
  state: text('state').$type<ConversationState>().notNull().default('new'),
  detectedIntent: text('detected_intent'),
  assignedTo: text('assigned_to'),
  firstInboundAt: text('first_inbound_at'),
  firstResponseAt: text('first_response_at'),
  lastInboundAt: text('last_inbound_at'),
  lastOutboundAt: text('last_outbound_at'),
  humanTakeoverAt: text('human_takeover_at'),
  serviceWindowExpiresAt: text('service_window_expires_at'),
  escalationCount: integer('escalation_count').notNull().default(0),
  messageCount: integer('message_count').notNull().default(0),
  closedAt: text('closed_at'),
  createdAt: text('created_at').notNull(),
  updatedAt: text('updated_at').notNull(),
}, (table) => [
  uniqueIndex('conversations_channel_id_customer_external_id_unique_idx').on(table.channelId, table.customerExternalId),
  index('conversations_client_id_state_idx').on(table.clientId, table.state),
  index('conversations_client_id_last_inbound_at_idx').on(table.clientId, table.lastInboundAt),
]);

export const messages = pgTable('messages', {
  id: text('id').primaryKey(), // msg_...
  conversationId: text('conversation_id').notNull().references(() => conversations.id),
  clientId: text('client_id').notNull().references(() => clients.id),
  direction: text('direction').$type<MessageDirection>().notNull(),
  platform: text('platform').$type<ChannelPlatform>().notNull(),
  externalMessageId: text('external_message_id'),
  role: text('role').$type<MessageRole>().notNull(),
  contentType: text('content_type').notNull().default('text'),
  body: text('body'),
  mediaUrl: text('media_url'),
  toolCalls: jsonb('tool_calls').$type<ToolCallRecord[]>(),
  groundedFacts: jsonb('grounded_facts').$type<GroundedFact[]>(),
  status: text('status').$type<MessageStatus>().notNull().default('received'),
  approvedBy: text('approved_by'),
  approvedAt: text('approved_at'),
  sentAt: text('sent_at'),
  failureReason: text('failure_reason'),
  latencyMs: integer('latency_ms'),
  createdAt: text('created_at').notNull(),
}, (table) => [
  uniqueIndex('messages_platform_external_message_id_unique_idx').on(table.platform, table.externalMessageId),
  index('messages_conversation_id_created_at_idx').on(table.conversationId, table.createdAt),
  index('messages_client_id_status_idx').on(table.clientId, table.status),
]);

export const bookings = pgTable('bookings', {
  id: text('id').primaryKey(), // bkg_...
  clientId: text('client_id').notNull().references(() => clients.id),
  conversationId: text('conversation_id').references(() => conversations.id),
  serviceId: text('service_id').notNull().references(() => clientServices.id),
  resourceId: text('resource_id').references(() => clientResources.id),
  customerName: text('customer_name'),
  customerPhone: text('customer_phone'),
  startAt: text('start_at').notNull(),
  endAt: text('end_at').notNull(),
  status: text('status').$type<BookingStatus>().notNull().default('held'),
  holdExpiresAt: text('hold_expires_at'),
  priceQuoted: integer('price_quoted'),
  source: text('source').$type<'ai_agent' | 'human' | 'manual'>().notNull().default('ai_agent'),
  notes: text('notes'),
  cancelledReason: text('cancelled_reason'),
  createdAt: text('created_at').notNull(),
  updatedAt: text('updated_at').notNull(),
}, (table) => [
  uniqueIndex('bookings_resource_id_start_at_unique_idx').on(table.resourceId, table.startAt),
  index('bookings_client_id_start_at_idx').on(table.clientId, table.startAt),
  index('bookings_client_id_status_idx').on(table.clientId, table.status),
  index('bookings_conversation_id_idx').on(table.conversationId),
]);

export const inboundEvents = pgTable('inbound_events', {
  id: text('id').primaryKey(), // evt_...
  platform: text('platform').$type<ChannelPlatform>().notNull(),
  externalEventId: text('external_event_id').notNull(),
  signatureVerified: boolean('signature_verified').notNull(),
  channelExternalId: text('channel_external_id'),
  payload: jsonb('payload').notNull(),
  status: text('status').$type<'queued' | 'processing' | 'done' | 'failed' | 'duplicate'>().notNull().default('queued'),
  attempts: integer('attempts').notNull().default(0),
  lastError: text('last_error'),
  receivedAt: text('received_at').notNull(),
  processedAt: text('processed_at'),
}, (table) => [
  uniqueIndex('inbound_events_platform_external_event_id_unique_idx').on(table.platform, table.externalEventId),
  index('inbound_events_status_received_at_idx').on(table.status, table.receivedAt),
]);

export const escalations = pgTable('escalations', {
  id: text('id').primaryKey(), // esc_...
  clientId: text('client_id').notNull().references(() => clients.id),
  conversationId: text('conversation_id').notNull().references(() => conversations.id),
  reason: text('reason').notNull(),
  triggeredBy: text('triggered_by').$type<'rule' | 'customer_request' | 'grounding_failure' | 'operator'>().notNull(),
  resolvedAt: text('resolved_at'),
  resolvedBy: text('resolved_by'),
  createdAt: text('created_at').notNull(),
}, (table) => [
  index('escalations_client_id_resolved_at_idx').on(table.clientId, table.resolvedAt),
]);

export const demoAgents = pgTable('demo_agents', {
  id: text('id').primaryKey(), // demo_...
  leadId: text('lead_id').notNull().references(() => leads.id),
  demoClientId: text('demo_client_id').notNull().references(() => clients.id),
  slug: text('slug').notNull(),
  status: text('status').$type<DemoAgentStatus>().notNull().default('published'),
  businessNameSnapshot: text('business_name_snapshot').notNull(),
  serviceCount: integer('service_count').notNull().default(0),
  knowledgeCount: integer('knowledge_count').notNull().default(0),
  viewCount: integer('view_count').notNull().default(0),
  visitorSessionCount: integer('visitor_session_count').notNull().default(0),
  messageCount: integer('message_count').notNull().default(0),
  reachedBookingIntent: boolean('reached_booking_intent').notNull().default(false),
  firstViewedAt: text('first_viewed_at'),
  lastViewedAt: text('last_viewed_at'),
  expiresAt: text('expires_at').notNull(),
  createdAt: text('created_at').notNull(),
}, (table) => [
  uniqueIndex('demo_agents_slug_unique_idx').on(table.slug),
  index('demo_agents_lead_id_idx').on(table.leadId),
  index('demo_agents_status_expires_at_idx').on(table.status, table.expiresAt),
]);

export const proofAssets = pgTable('proof_assets', {
  id: text('id').primaryKey(), // proof_...
  leadId: text('lead_id').notNull().references(() => leads.id),
  mode: text('mode').$type<LeadGenMode>().notNull(),
  assetType: text('asset_type').$type<ProofAssetType>().notNull(),
  slug: text('slug').notNull(),
  status: text('status').$type<ProofAssetStatus>().notNull().default('published'),
  headline: text('headline').notNull(),
  facts: jsonb('facts').$type<ProofFact[]>().notNull(),
  html: text('html').notNull(),
  viewCount: integer('view_count').notNull().default(0),
  firstViewedAt: text('first_viewed_at'),
  lastViewedAt: text('last_viewed_at'),
  expiresAt: text('expires_at').notNull(),
  createdAt: text('created_at').notNull(),
}, (table) => [
  uniqueIndex('proof_assets_slug_unique_idx').on(table.slug),
  index('proof_assets_lead_id_idx').on(table.leadId),
  index('proof_assets_status_expires_at_idx').on(table.status, table.expiresAt),
]);

export const reviewRequests = pgTable('review_requests', {
  id: text('id').primaryKey(), // rvq_...
  clientId: text('client_id').notNull().references(() => clients.id),
  bookingId: text('booking_id').references(() => bookings.id),
  conversationId: text('conversation_id').references(() => conversations.id),
  customerPhone: text('customer_phone').notNull(),
  status: text('status').$type<ReviewRequestStatus>().notNull().default('queued'),
  channel: text('channel').$type<ChannelPlatform>().notNull().default('whatsapp'),
  messageId: text('message_id').references(() => messages.id),
  publicReviewUrl: text('public_review_url').notNull(),
  privateFeedbackUrl: text('private_feedback_url').notNull(),
  sentAt: text('sent_at'),
  clickedAt: text('clicked_at'),
  completedAt: text('completed_at'),
  failureReason: text('failure_reason'),
  createdAt: text('created_at').notNull(),
}, (table) => [
  uniqueIndex('review_requests_client_phone_booking_unique_idx').on(table.clientId, table.customerPhone, table.bookingId),
  index('review_requests_client_id_status_idx').on(table.clientId, table.status),
]);

export const reviewResponses = pgTable('review_responses', {
  id: text('id').primaryKey(), // rvr_...
  clientId: text('client_id').notNull().references(() => clients.id),
  externalReviewId: text('external_review_id'),
  reviewRating: integer('review_rating').notNull(),
  reviewText: text('review_text').notNull(),
  draftResponse: text('draft_response').notNull(),
  status: text('status').$type<'drafted' | 'approved' | 'posted' | 'rejected'>().notNull().default('drafted'),
  approvedBy: text('approved_by'),
  approvedAt: text('approved_at'),
  postedAt: text('posted_at'),
  postMethod: text('post_method').$type<'manual' | 'gbp_api'>().notNull().default('manual'),
  createdAt: text('created_at').notNull(),
}, (table) => [
  index('review_responses_client_id_status_idx').on(table.clientId, table.status),
]);

export const campaigns = pgTable('campaigns', {
  id: text('id').primaryKey(), // cmp_...
  clientId: text('client_id').notNull().references(() => clients.id),
  name: text('name').notNull(),
  kind: text('kind').$type<'reactivation' | 'promo' | 'winback'>().notNull().default('reactivation'),
  status: text('status').$type<CampaignStatus>().notNull().default('draft'),
  templateName: text('template_name').notNull(),
  templateLanguage: text('template_language').notNull().default('en_US'),
  templateVariables: jsonb('template_variables').$type<Record<string, unknown>>(),
  segmentDefinition: jsonb('segment_definition').$type<Record<string, unknown>>(),
  recipientCount: integer('recipient_count').notNull().default(0),
  estimatedCost: integer('estimated_cost'),
  dailySendCap: integer('daily_send_cap').notNull().default(100),
  approvedBy: text('approved_by'),
  approvedAt: text('approved_at'),
  startedAt: text('started_at'),
  completedAt: text('completed_at'),
  createdAt: text('created_at').notNull(),
}, (table) => [
  index('campaigns_client_id_status_idx').on(table.clientId, table.status),
]);

export const campaignRecipients = pgTable('campaign_recipients', {
  id: text('id').primaryKey(), // cmr_...
  campaignId: text('campaign_id').notNull().references(() => campaigns.id),
  clientId: text('client_id').notNull().references(() => clients.id),
  customerPhone: text('customer_phone').notNull(),
  customerName: text('customer_name'),
  status: text('status').$type<'queued' | 'sent' | 'delivered' | 'replied' | 'failed' | 'suppressed' | 'opted_out'>().notNull().default('queued'),
  messageId: text('message_id').references(() => messages.id),
  sentAt: text('sent_at'),
  failureReason: text('failure_reason'),
  createdAt: text('created_at').notNull(),
}, (table) => [
  uniqueIndex('campaign_recipients_campaign_phone_unique_idx').on(table.campaignId, table.customerPhone),
  index('campaign_recipients_campaign_id_status_idx').on(table.campaignId, table.status),
]);

export const calibrationReports = pgTable('calibration_reports', {
  id: text('id').primaryKey(), // cal_...
  generatedAt: text('generated_at').notNull(),
  windowStart: text('window_start').notNull(),
  windowEnd: text('window_end').notNull(),
  stats: jsonb('stats').$type<CalibrationStat[]>().notNull(),
  proposals: jsonb('proposals').$type<WeightProposal[]>().notNull(),
  dealValueMae: real('deal_value_mae'), // Filled by older versions.
  status: text('status').$type<'proposed' | 'applied' | 'rejected'>().notNull().default('proposed'),
  appliedAt: text('applied_at'),
  appliedBy: text('applied_by'),
  createdAt: text('created_at').notNull(),
}, (table) => [
  index('calibration_reports_status_generated_at_idx').on(table.status, table.generatedAt),
]);

export const signalWeightOverrides = pgTable('signal_weight_overrides', {
  id: text('id').primaryKey(), // wgt_...
  signalType: text('signal_type').$type<MoneySignalType | PainSignalType>().notNull(),
  /** The points that are added to the signal's own points, for example 15 or -10. */
  weight: integer('weight').notNull(),
  /** The second in which it was accepted. */
  version: integer('version').notNull(),
  sourceReportId: text('source_report_id').references(() => calibrationReports.id),
  appliedBy: text('applied_by').notNull(),
  appliedAt: text('applied_at').notNull(),
  isActive: boolean('is_active').notNull().default(true),
  createdAt: text('created_at').notNull(),
}, (table) => [
  index('signal_weight_overrides_signal_type_is_active_idx').on(table.signalType, table.isActive),
  index('signal_weight_overrides_version_idx').on(table.version),
]);

export const caseStudySnippets = pgTable('case_study_snippets', {
  id: text('id').primaryKey(), // cs_...
  clientId: text('client_id').notNull().references(() => clients.id),
  category: text('category').notNull(),
  city: text('city').notNull(),
  anonymisedLabel: text('anonymised_label').notNull(),
  metricSentence: text('metric_sentence').notNull(),
  windowStart: text('window_start').notNull(),
  windowEnd: text('window_end').notNull(),
  approvedBy: text('approved_by'),
  approvedAt: text('approved_at'),
  isActive: boolean('is_active').notNull().default(false),
  createdAt: text('created_at').notNull(),
}, (table) => [
  index('case_study_snippets_category_city_is_active_idx').on(table.category, table.city, table.isActive),
]);
