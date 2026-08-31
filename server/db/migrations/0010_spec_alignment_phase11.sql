-- Durable schema for the temporal bridge, reply SLA queue, discovery cells,
-- and signal telemetry. Runtime bootstrap contains the same statements for
-- installations that do not run Drizzle migrations, so this migration is safe
-- to apply to both fresh and existing databases.

ALTER TABLE temporal_snapshots ADD COLUMN IF NOT EXISTS identity_id TEXT REFERENCES lead_identities(id);
ALTER TABLE temporal_triggers ADD COLUMN IF NOT EXISTS identity_id TEXT REFERENCES lead_identities(id);
CREATE INDEX IF NOT EXISTS temporal_snapshots_identity_time_idx ON temporal_snapshots (identity_id, captured_at DESC);
CREATE INDEX IF NOT EXISTS temporal_triggers_identity_status_idx ON temporal_triggers (identity_id, status, detected_at DESC);

ALTER TABLE lead_signals ADD COLUMN IF NOT EXISTS trigger_id TEXT;
ALTER TABLE lead_signals ADD COLUMN IF NOT EXISTS previous_value JSONB;
ALTER TABLE lead_signals ADD COLUMN IF NOT EXISTS current_value JSONB;
ALTER TABLE lead_signals ADD COLUMN IF NOT EXISTS expires_at TEXT;
ALTER TABLE lead_signals ADD COLUMN IF NOT EXISTS freshness DOUBLE PRECISION;
CREATE INDEX IF NOT EXISTS lead_signals_trigger_idx ON lead_signals (trigger_id);

ALTER TABLE inbound_replies ADD COLUMN IF NOT EXISTS urgency TEXT;
ALTER TABLE inbound_replies ADD COLUMN IF NOT EXISTS extracted_facts JSONB;
ALTER TABLE inbound_replies ADD COLUMN IF NOT EXISTS received_at TEXT;
ALTER TABLE inbound_replies ADD COLUMN IF NOT EXISTS responded_at TEXT;

ALTER TABLE discovery_cells ADD COLUMN IF NOT EXISTS walk_count INTEGER NOT NULL DEFAULT 0;
ALTER TABLE discovery_cells ADD COLUMN IF NOT EXISTS outreach_90d INTEGER NOT NULL DEFAULT 0;

UPDATE temporal_snapshots ts
SET identity_id = li.id
FROM leads l
JOIN lead_identities li ON li.place_id = l.place_id
WHERE ts.lead_id = l.id AND ts.identity_id IS NULL AND l.place_id IS NOT NULL;

UPDATE temporal_triggers tt
SET identity_id = li.id
FROM leads l
JOIN lead_identities li ON li.place_id = l.place_id
WHERE tt.lead_id = l.id AND tt.identity_id IS NULL AND l.place_id IS NOT NULL;
