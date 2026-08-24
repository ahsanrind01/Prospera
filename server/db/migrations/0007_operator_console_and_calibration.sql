-- Alter clients table to add is_demo
ALTER TABLE "clients" ADD COLUMN IF NOT EXISTS "is_demo" boolean DEFAULT false NOT NULL;
CREATE INDEX IF NOT EXISTS "clients_is_demo_status_idx" ON "clients" ("is_demo", "status");

-- demo_agents table
CREATE TABLE IF NOT EXISTS "demo_agents" (
  "id" text PRIMARY KEY NOT NULL,
  "lead_id" text NOT NULL REFERENCES "leads"("id") ON DELETE CASCADE,
  "demo_client_id" text NOT NULL REFERENCES "clients"("id") ON DELETE CASCADE,
  "slug" text NOT NULL,
  "status" text DEFAULT 'published' NOT NULL,
  "business_name_snapshot" text NOT NULL,
  "service_count" integer DEFAULT 0 NOT NULL,
  "knowledge_count" integer DEFAULT 0 NOT NULL,
  "view_count" integer DEFAULT 0 NOT NULL,
  "visitor_session_count" integer DEFAULT 0 NOT NULL,
  "message_count" integer DEFAULT 0 NOT NULL,
  "reached_booking_intent" boolean DEFAULT false NOT NULL,
  "first_viewed_at" text,
  "last_viewed_at" text,
  "expires_at" text NOT NULL,
  "created_at" text NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS "demo_agents_slug_unique_idx" ON "demo_agents" ("slug");
CREATE INDEX IF NOT EXISTS "demo_agents_lead_id_idx" ON "demo_agents" ("lead_id");
CREATE INDEX IF NOT EXISTS "demo_agents_status_expires_at_idx" ON "demo_agents" ("status", "expires_at");

-- proof_assets table
CREATE TABLE IF NOT EXISTS "proof_assets" (
  "id" text PRIMARY KEY NOT NULL,
  "lead_id" text NOT NULL REFERENCES "leads"("id") ON DELETE CASCADE,
  "mode" text NOT NULL,
  "asset_type" text NOT NULL,
  "slug" text NOT NULL,
  "status" text DEFAULT 'published' NOT NULL,
  "headline" text NOT NULL,
  "facts" jsonb NOT NULL,
  "html" text NOT NULL,
  "view_count" integer DEFAULT 0 NOT NULL,
  "first_viewed_at" text,
  "last_viewed_at" text,
  "expires_at" text NOT NULL,
  "created_at" text NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS "proof_assets_slug_unique_idx" ON "proof_assets" ("slug");
CREATE INDEX IF NOT EXISTS "proof_assets_lead_id_idx" ON "proof_assets" ("lead_id");
CREATE INDEX IF NOT EXISTS "proof_assets_status_expires_at_idx" ON "proof_assets" ("status", "expires_at");

-- review_requests table
CREATE TABLE IF NOT EXISTS "review_requests" (
  "id" text PRIMARY KEY NOT NULL,
  "client_id" text NOT NULL REFERENCES "clients"("id") ON DELETE CASCADE,
  "booking_id" text REFERENCES "bookings"("id") ON DELETE SET NULL,
  "conversation_id" text REFERENCES "conversations"("id") ON DELETE SET NULL,
  "customer_phone" text NOT NULL,
  "status" text DEFAULT 'queued' NOT NULL,
  "channel" text DEFAULT 'whatsapp' NOT NULL,
  "message_id" text REFERENCES "messages"("id") ON DELETE SET NULL,
  "public_review_url" text NOT NULL,
  "private_feedback_url" text NOT NULL,
  "sent_at" text,
  "clicked_at" text,
  "completed_at" text,
  "failure_reason" text,
  "created_at" text NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS "review_requests_client_phone_booking_unique_idx" ON "review_requests" ("client_id", "customer_phone", "booking_id");
CREATE INDEX IF NOT EXISTS "review_requests_client_id_status_idx" ON "review_requests" ("client_id", "status");

-- review_responses table
CREATE TABLE IF NOT EXISTS "review_responses" (
  "id" text PRIMARY KEY NOT NULL,
  "client_id" text NOT NULL REFERENCES "clients"("id") ON DELETE CASCADE,
  "external_review_id" text,
  "review_rating" integer NOT NULL,
  "review_text" text NOT NULL,
  "draft_response" text NOT NULL,
  "status" text DEFAULT 'drafted' NOT NULL,
  "approved_by" text,
  "approved_at" text,
  "posted_at" text,
  "post_method" text DEFAULT 'manual' NOT NULL,
  "created_at" text NOT NULL
);
CREATE INDEX IF NOT EXISTS "review_responses_client_id_status_idx" ON "review_responses" ("client_id", "status");

-- campaigns table
CREATE TABLE IF NOT EXISTS "campaigns" (
  "id" text PRIMARY KEY NOT NULL,
  "client_id" text NOT NULL REFERENCES "clients"("id") ON DELETE CASCADE,
  "name" text NOT NULL,
  "kind" text DEFAULT 'reactivation' NOT NULL,
  "status" text DEFAULT 'draft' NOT NULL,
  "template_name" text NOT NULL,
  "template_language" text DEFAULT 'ur' NOT NULL,
  "template_variables" jsonb,
  "segment_definition" jsonb,
  "recipient_count" integer DEFAULT 0 NOT NULL,
  "estimated_cost" integer,
  "daily_send_cap" integer DEFAULT 100 NOT NULL,
  "approved_by" text,
  "approved_at" text,
  "started_at" text,
  "completed_at" text,
  "created_at" text NOT NULL
);
CREATE INDEX IF NOT EXISTS "campaigns_client_id_status_idx" ON "campaigns" ("client_id", "status");

-- campaign_recipients table
CREATE TABLE IF NOT EXISTS "campaign_recipients" (
  "id" text PRIMARY KEY NOT NULL,
  "campaign_id" text NOT NULL REFERENCES "campaigns"("id") ON DELETE CASCADE,
  "client_id" text NOT NULL REFERENCES "clients"("id") ON DELETE CASCADE,
  "customer_phone" text NOT NULL,
  "customer_name" text,
  "status" text DEFAULT 'queued' NOT NULL,
  "message_id" text REFERENCES "messages"("id") ON DELETE SET NULL,
  "sent_at" text,
  "failure_reason" text,
  "created_at" text NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS "campaign_recipients_campaign_phone_unique_idx" ON "campaign_recipients" ("campaign_id", "customer_phone");
CREATE INDEX IF NOT EXISTS "campaign_recipients_campaign_id_status_idx" ON "campaign_recipients" ("campaign_id", "status");

-- calibration_reports table
CREATE TABLE IF NOT EXISTS "calibration_reports" (
  "id" text PRIMARY KEY NOT NULL,
  "generated_at" text NOT NULL,
  "window_start" text NOT NULL,
  "window_end" text NOT NULL,
  "stats" jsonb NOT NULL,
  "proposals" jsonb NOT NULL,
  "deal_value_mae" real,
  "status" text DEFAULT 'proposed' NOT NULL,
  "applied_at" text,
  "applied_by" text,
  "created_at" text NOT NULL
);
CREATE INDEX IF NOT EXISTS "calibration_reports_status_generated_at_idx" ON "calibration_reports" ("status", "generated_at");

-- signal_weight_overrides table
CREATE TABLE IF NOT EXISTS "signal_weight_overrides" (
  "id" text PRIMARY KEY NOT NULL,
  "signal_type" text NOT NULL,
  "weight" integer NOT NULL,
  "version" integer NOT NULL,
  "source_report_id" text REFERENCES "calibration_reports"("id") ON DELETE SET NULL,
  "applied_by" text NOT NULL,
  "applied_at" text NOT NULL,
  "is_active" boolean DEFAULT true NOT NULL,
  "created_at" text NOT NULL
);
CREATE INDEX IF NOT EXISTS "signal_weight_overrides_signal_type_is_active_idx" ON "signal_weight_overrides" ("signal_type", "is_active");
CREATE INDEX IF NOT EXISTS "signal_weight_overrides_version_idx" ON "signal_weight_overrides" ("version");

-- case_study_snippets table
CREATE TABLE IF NOT EXISTS "case_study_snippets" (
  "id" text PRIMARY KEY NOT NULL,
  "client_id" text NOT NULL REFERENCES "clients"("id") ON DELETE CASCADE,
  "category" text NOT NULL,
  "city" text NOT NULL,
  "anonymised_label" text NOT NULL,
  "metric_sentence" text NOT NULL,
  "window_start" text NOT NULL,
  "window_end" text NOT NULL,
  "approved_by" text,
  "approved_at" text,
  "is_active" boolean DEFAULT false NOT NULL,
  "created_at" text NOT NULL
);
CREATE INDEX IF NOT EXISTS "case_study_snippets_category_city_is_active_idx" ON "case_study_snippets" ("category", "city", "is_active");
