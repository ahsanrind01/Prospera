ALTER TABLE "discovery_cells" ADD COLUMN IF NOT EXISTS "searches" jsonb;
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "discovered_businesses" (
	"id" text PRIMARY KEY NOT NULL,
	"cell_id" text NOT NULL,
	"raw" jsonb NOT NULL,
	"score" integer DEFAULT 0 NOT NULL,
	"status" text DEFAULT 'waiting' NOT NULL,
	"found_at" text NOT NULL,
	"updated_at" text NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "discovered_businesses_cell_idx" ON "discovered_businesses" USING btree ("cell_id","status","score");
