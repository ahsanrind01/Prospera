ALTER TABLE "leads" ADD COLUMN IF NOT EXISTS "disposition" text;
ALTER TABLE "leads" ADD COLUMN IF NOT EXISTS "contactability_grade" text;
ALTER TABLE "leads" ADD COLUMN IF NOT EXISTS "contact_routes" jsonb;
ALTER TABLE "leads" ADD COLUMN IF NOT EXISTS "next_review_at" text;
ALTER TABLE "leads" ADD COLUMN IF NOT EXISTS "current_trigger" text;

CREATE TABLE IF NOT EXISTS "lead_change_events" (
  "id" text PRIMARY KEY NOT NULL,
  "lead_id" text NOT NULL REFERENCES "leads"("id"),
  "run_id" text NOT NULL REFERENCES "runs"("id"),
  "change_type" text NOT NULL,
  "previous_value" jsonb,
  "current_value" jsonb,
  "observed_at" text NOT NULL,
  "source" text NOT NULL,
  "created_at" text NOT NULL
);
CREATE INDEX IF NOT EXISTS "lead_change_events_lead_time_idx" ON "lead_change_events" ("lead_id", "observed_at");
CREATE INDEX IF NOT EXISTS "lead_change_events_run_type_idx" ON "lead_change_events" ("run_id", "change_type");
