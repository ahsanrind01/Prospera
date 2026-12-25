ALTER TABLE "outreach_attempts" ADD COLUMN IF NOT EXISTS "provider_message_id" text;--> statement-breakpoint
ALTER TABLE "outreach_attempts" ADD COLUMN IF NOT EXISTS "message_id" text;--> statement-breakpoint
ALTER TABLE "outreach_attempts" ADD COLUMN IF NOT EXISTS "touch" integer;--> statement-breakpoint
ALTER TABLE "outreach_attempts" ADD COLUMN IF NOT EXISTS "report" text;--> statement-breakpoint
ALTER TABLE "outreach_attempts" ADD COLUMN IF NOT EXISTS "reported_at" text;
