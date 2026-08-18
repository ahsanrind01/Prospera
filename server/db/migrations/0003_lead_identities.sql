CREATE TABLE IF NOT EXISTS "lead_identities" (
	"id" text PRIMARY KEY NOT NULL,
	"normalized_name" text NOT NULL,
	"city" text NOT NULL,
	"lat" text,
	"lon" text,
	"category" text,
	"first_seen_place_id" text NOT NULL,
	"all_known_place_ids" jsonb NOT NULL,
	"possible_duplicate_unresolved" boolean DEFAULT false NOT NULL,
	"created_at" text NOT NULL,
	"updated_at" text NOT NULL
);
--> statement-breakpoint
ALTER TABLE "leads" ADD COLUMN IF NOT EXISTS "possible_duplicate_unresolved" boolean DEFAULT false NOT NULL;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "lead_identities_norm_name_city_idx" ON "lead_identities" USING btree ("normalized_name","city");
