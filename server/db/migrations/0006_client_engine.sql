CREATE TABLE IF NOT EXISTS "clients" (
	"id" text PRIMARY KEY NOT NULL,
	"business_name" text NOT NULL,
	"category" text NOT NULL,
	"city" text NOT NULL,
	"country" text DEFAULT '' NOT NULL,
	"timezone" text NOT NULL,
	"locale" text DEFAULT 'ur-PK' NOT NULL,
	"status" text DEFAULT 'trial' NOT NULL,
	"plan_tier" text,
	"monthly_fee" integer,
	"agent_mode" text DEFAULT 'assist' NOT NULL,
	"source_lead_id" text,
	"escalation_phone" text,
	"escalation_email" text,
	"business_hours" jsonb,
	"notes" text,
	"created_at" text NOT NULL,
	"updated_at" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "client_channels" (
	"id" text PRIMARY KEY NOT NULL,
	"client_id" text NOT NULL,
	"platform" text NOT NULL,
	"external_id" text NOT NULL,
	"display_name" text,
	"credentials_encrypted" text NOT NULL,
	"webhook_verify_token" text,
	"status" text DEFAULT 'pending' NOT NULL,
	"last_inbound_at" text,
	"last_outbound_at" text,
	"last_error_at" text,
	"last_error" text,
	"created_at" text NOT NULL,
	"updated_at" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "client_services" (
	"id" text PRIMARY KEY NOT NULL,
	"client_id" text NOT NULL,
	"name" text NOT NULL,
	"description" text,
	"duration_minutes" integer NOT NULL,
	"price" integer,
	"currency" text DEFAULT 'PKR' NOT NULL,
	"deposit_required" integer,
	"is_active" boolean DEFAULT true NOT NULL,
	"sort_order" integer,
	"created_at" text NOT NULL,
	"updated_at" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "client_resources" (
	"id" text PRIMARY KEY NOT NULL,
	"client_id" text NOT NULL,
	"name" text NOT NULL,
	"type" text NOT NULL,
	"working_hours" jsonb,
	"is_active" boolean DEFAULT true NOT NULL,
	"created_at" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "client_knowledge" (
	"id" text PRIMARY KEY NOT NULL,
	"client_id" text NOT NULL,
	"kind" text NOT NULL,
	"title" text,
	"body" text NOT NULL,
	"structured" jsonb,
	"language" text DEFAULT 'ur' NOT NULL,
	"is_active" boolean DEFAULT true NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"embedding" vector(768),
	"embedding_model" text,
	"source_type" text DEFAULT 'operator' NOT NULL,
	"updated_by" text,
	"created_at" text NOT NULL,
	"updated_at" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "conversations" (
	"id" text PRIMARY KEY NOT NULL,
	"client_id" text NOT NULL,
	"channel_id" text NOT NULL,
	"platform" text NOT NULL,
	"customer_external_id" text NOT NULL,
	"customer_name" text,
	"customer_phone" text,
	"locale" text,
	"state" text DEFAULT 'new' NOT NULL,
	"detected_intent" text,
	"assigned_to" text,
	"first_inbound_at" text,
	"first_response_at" text,
	"last_inbound_at" text,
	"last_outbound_at" text,
	"human_takeover_at" text,
	"service_window_expires_at" text,
	"escalation_count" integer DEFAULT 0 NOT NULL,
	"message_count" integer DEFAULT 0 NOT NULL,
	"closed_at" text,
	"created_at" text NOT NULL,
	"updated_at" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "messages" (
	"id" text PRIMARY KEY NOT NULL,
	"conversation_id" text NOT NULL,
	"client_id" text NOT NULL,
	"direction" text NOT NULL,
	"platform" text NOT NULL,
	"external_message_id" text,
	"role" text NOT NULL,
	"content_type" text DEFAULT 'text' NOT NULL,
	"body" text,
	"media_url" text,
	"tool_calls" jsonb,
	"grounded_facts" jsonb,
	"status" text DEFAULT 'received' NOT NULL,
	"approved_by" text,
	"approved_at" text,
	"sent_at" text,
	"failure_reason" text,
	"latency_ms" integer,
	"created_at" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "bookings" (
	"id" text PRIMARY KEY NOT NULL,
	"client_id" text NOT NULL,
	"conversation_id" text,
	"service_id" text NOT NULL,
	"resource_id" text,
	"customer_name" text,
	"customer_phone" text,
	"start_at" text NOT NULL,
	"end_at" text NOT NULL,
	"status" text DEFAULT 'held' NOT NULL,
	"hold_expires_at" text,
	"price_quoted" integer,
	"source" text DEFAULT 'ai_agent' NOT NULL,
	"notes" text,
	"cancelled_reason" text,
	"created_at" text NOT NULL,
	"updated_at" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "inbound_events" (
	"id" text PRIMARY KEY NOT NULL,
	"platform" text NOT NULL,
	"external_event_id" text NOT NULL,
	"signature_verified" boolean NOT NULL,
	"channel_external_id" text,
	"payload" jsonb NOT NULL,
	"status" text DEFAULT 'queued' NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"last_error" text,
	"received_at" text NOT NULL,
	"processed_at" text
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "escalations" (
	"id" text PRIMARY KEY NOT NULL,
	"client_id" text NOT NULL,
	"conversation_id" text NOT NULL,
	"reason" text NOT NULL,
	"triggered_by" text NOT NULL,
	"resolved_at" text,
	"resolved_by" text,
	"created_at" text NOT NULL
);
--> statement-breakpoint
ALTER TABLE "clients" ADD CONSTRAINT "clients_source_lead_id_leads_id_fk" FOREIGN KEY ("source_lead_id") REFERENCES "public"."leads"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "client_channels" ADD CONSTRAINT "client_channels_client_id_clients_id_fk" FOREIGN KEY ("client_id") REFERENCES "public"."clients"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "client_services" ADD CONSTRAINT "client_services_client_id_clients_id_fk" FOREIGN KEY ("client_id") REFERENCES "public"."clients"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "client_resources" ADD CONSTRAINT "client_resources_client_id_clients_id_fk" FOREIGN KEY ("client_id") REFERENCES "public"."clients"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "client_knowledge" ADD CONSTRAINT "client_knowledge_client_id_clients_id_fk" FOREIGN KEY ("client_id") REFERENCES "public"."clients"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "conversations" ADD CONSTRAINT "conversations_client_id_clients_id_fk" FOREIGN KEY ("client_id") REFERENCES "public"."clients"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "conversations" ADD CONSTRAINT "conversations_channel_id_client_channels_id_fk" FOREIGN KEY ("channel_id") REFERENCES "public"."client_channels"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "messages" ADD CONSTRAINT "messages_conversation_id_conversations_id_fk" FOREIGN KEY ("conversation_id") REFERENCES "public"."conversations"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "messages" ADD CONSTRAINT "messages_client_id_clients_id_fk" FOREIGN KEY ("client_id") REFERENCES "public"."clients"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "bookings" ADD CONSTRAINT "bookings_client_id_clients_id_fk" FOREIGN KEY ("client_id") REFERENCES "public"."clients"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "bookings" ADD CONSTRAINT "bookings_conversation_id_conversations_id_fk" FOREIGN KEY ("conversation_id") REFERENCES "public"."conversations"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "bookings" ADD CONSTRAINT "bookings_service_id_client_services_id_fk" FOREIGN KEY ("service_id") REFERENCES "public"."client_services"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "bookings" ADD CONSTRAINT "bookings_resource_id_client_resources_id_fk" FOREIGN KEY ("resource_id") REFERENCES "public"."client_resources"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "escalations" ADD CONSTRAINT "escalations_client_id_clients_id_fk" FOREIGN KEY ("client_id") REFERENCES "public"."clients"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "escalations" ADD CONSTRAINT "escalations_conversation_id_conversations_id_fk" FOREIGN KEY ("conversation_id") REFERENCES "public"."conversations"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "clients_status_idx" ON "clients" USING btree ("status");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "clients_source_lead_id_idx" ON "clients" USING btree ("source_lead_id");
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "client_channels_platform_external_id_unique_idx" ON "client_channels" USING btree ("platform","external_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "client_channels_client_id_idx" ON "client_channels" USING btree ("client_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "client_services_client_id_is_active_idx" ON "client_services" USING btree ("client_id","is_active");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "client_resources_client_id_is_active_idx" ON "client_resources" USING btree ("client_id","is_active");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "client_knowledge_client_id_is_active_idx" ON "client_knowledge" USING btree ("client_id","is_active");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "client_knowledge_client_id_kind_idx" ON "client_knowledge" USING btree ("client_id","kind");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "client_knowledge_embedding_hnsw_idx" ON "client_knowledge" USING hnsw ("embedding" vector_cosine_ops);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "conversations_channel_id_customer_external_id_unique_idx" ON "conversations" USING btree ("channel_id","customer_external_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "conversations_client_id_state_idx" ON "conversations" USING btree ("client_id","state");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "conversations_client_id_last_inbound_at_idx" ON "conversations" USING btree ("client_id","last_inbound_at");
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "messages_platform_external_message_id_unique_idx" ON "messages" USING btree ("platform","external_message_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "messages_conversation_id_created_at_idx" ON "messages" USING btree ("conversation_id","created_at");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "messages_client_id_status_idx" ON "messages" USING btree ("client_id","status");
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "bookings_resource_id_start_at_unique_idx" ON "bookings" USING btree ("resource_id","start_at");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "bookings_client_id_start_at_idx" ON "bookings" USING btree ("client_id","start_at");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "bookings_client_id_status_idx" ON "bookings" USING btree ("client_id","status");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "bookings_conversation_id_idx" ON "bookings" USING btree ("conversation_id");
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "inbound_events_platform_external_event_id_unique_idx" ON "inbound_events" USING btree ("platform","external_event_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "inbound_events_status_received_at_idx" ON "inbound_events" USING btree ("status","received_at");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "escalations_client_id_resolved_at_idx" ON "escalations" USING btree ("client_id","resolved_at");
