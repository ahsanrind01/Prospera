CREATE TABLE "leads" (
	"id" text PRIMARY KEY NOT NULL,
	"run_id" text NOT NULL,
	"status" text DEFAULT 'found' NOT NULL,
	"raw" jsonb NOT NULL,
	"is_synthetic" boolean DEFAULT false NOT NULL,
	"enrichment" jsonb,
	"scoring" jsonb,
	"arbiter" jsonb,
	"final_score" integer,
	"draft" jsonb,
	"approved_at" text,
	"sent_at" text,
	"rejected_at" text,
	"error_message" text,
	"created_at" text NOT NULL,
	"updated_at" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE "runs" (
	"id" text PRIMARY KEY NOT NULL,
	"category" text NOT NULL,
	"city" text NOT NULL,
	"limit" integer DEFAULT 4 NOT NULL,
	"status" text DEFAULT 'running' NOT NULL,
	"total_leads_found" integer DEFAULT 0 NOT NULL,
	"leads_processed" integer DEFAULT 0 NOT NULL,
	"disagreements_count" integer DEFAULT 0 NOT NULL,
	"is_demo_mode" boolean DEFAULT false NOT NULL,
	"started_at" text NOT NULL,
	"completed_at" text,
	"error" text
);
--> statement-breakpoint
CREATE TABLE "trace_events" (
	"id" text PRIMARY KEY NOT NULL,
	"run_id" text NOT NULL,
	"lead_id" text,
	"lead_name" text,
	"agent" text NOT NULL,
	"status" text NOT NULL,
	"message" text NOT NULL,
	"data" jsonb,
	"timestamp" text NOT NULL
);
