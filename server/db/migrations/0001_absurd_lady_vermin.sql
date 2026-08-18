ALTER TABLE "leads" ADD COLUMN "place_id" text;--> statement-breakpoint
ALTER TABLE "leads" ADD COLUMN "tier" text;--> statement-breakpoint
CREATE INDEX "leads_place_id_idx" ON "leads" USING btree ("place_id");--> statement-breakpoint
CREATE INDEX "leads_run_id_idx" ON "leads" USING btree ("run_id");