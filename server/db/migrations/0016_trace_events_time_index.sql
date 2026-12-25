CREATE INDEX IF NOT EXISTS "trace_events_time_idx" ON "trace_events" USING btree ("timestamp");
