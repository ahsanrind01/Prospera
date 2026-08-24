ALTER TABLE "runs" ADD COLUMN IF NOT EXISTS "mode" text DEFAULT 'website' NOT NULL;
--> statement-breakpoint
ALTER TABLE "leads" ADD COLUMN IF NOT EXISTS "mode" text;
--> statement-breakpoint
ALTER TABLE "leads" ADD COLUMN IF NOT EXISTS "money_score" integer;
--> statement-breakpoint
ALTER TABLE "leads" ADD COLUMN IF NOT EXISTS "pain_score" integer;
--> statement-breakpoint
ALTER TABLE "leads" ADD COLUMN IF NOT EXISTS "signal_harvest" jsonb;
--> statement-breakpoint
ALTER TABLE "leads" ADD COLUMN IF NOT EXISTS "offer_assessment" jsonb;
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "lead_signals" (
	"id" text PRIMARY KEY NOT NULL,
	"lead_id" text NOT NULL,
	"run_id" text NOT NULL,
	"mode" text NOT NULL,
	"kind" text NOT NULL,
	"signal_type" text NOT NULL,
	"strength" text NOT NULL,
	"weight" integer NOT NULL,
	"detail" text NOT NULL,
	"value" jsonb,
	"source" text NOT NULL,
	"source_url" text,
	"observed_at" text NOT NULL,
	"corroborated" boolean DEFAULT false NOT NULL,
	"truth_claim_ids" jsonb
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "offer_assessments" (
	"id" text PRIMARY KEY NOT NULL,
	"lead_id" text NOT NULL,
	"run_id" text NOT NULL,
	"mode" text NOT NULL,
	"verdict" text NOT NULL,
	"offer_tier" text,
	"primary_offer" text NOT NULL,
	"pitch_angle" text NOT NULL,
	"proof_asset_spec" jsonb,
	"estimated_deal_value" integer,
	"monthly_fee_target" integer,
	"money_score" integer,
	"pain_score" integer,
	"confidence" integer,
	"gate_results" jsonb,
	"reasoning" text,
	"created_at" text NOT NULL
);
--> statement-breakpoint
ALTER TABLE "lead_signals" ADD CONSTRAINT "lead_signals_lead_id_leads_id_fk" FOREIGN KEY ("lead_id") REFERENCES "public"."leads"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "lead_signals" ADD CONSTRAINT "lead_signals_run_id_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."runs"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "offer_assessments" ADD CONSTRAINT "offer_assessments_lead_id_leads_id_fk" FOREIGN KEY ("lead_id") REFERENCES "public"."leads"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "offer_assessments" ADD CONSTRAINT "offer_assessments_run_id_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."runs"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "lead_signals_lead_idx" ON "lead_signals" USING btree ("lead_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "lead_signals_run_type_idx" ON "lead_signals" USING btree ("run_id","signal_type");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "lead_signals_mode_kind_idx" ON "lead_signals" USING btree ("mode","kind");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "offer_assessments_lead_idx" ON "offer_assessments" USING btree ("lead_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "offer_assessments_run_verdict_idx" ON "offer_assessments" USING btree ("run_id","verdict");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "offer_assessments_mode_tier_idx" ON "offer_assessments" USING btree ("mode","offer_tier");
