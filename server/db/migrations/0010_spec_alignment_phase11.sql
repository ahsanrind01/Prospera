-- Durable schema for the temporal bridge, reply SLA queue, discovery cells,
-- and signal telemetry. Runtime bootstrap contains the same statements for
-- installations that do not run Drizzle migrations, so this migration is safe
-- to apply to both fresh and existing databases.

CREATE TABLE IF NOT EXISTS temporal_snapshots (
  id TEXT PRIMARY KEY,
  lead_id TEXT NOT NULL REFERENCES leads(id),
  captured_at TEXT NOT NULL,
  source TEXT NOT NULL,
  facts JSONB NOT NULL
);

CREATE TABLE IF NOT EXISTS temporal_triggers (
  id TEXT PRIMARY KEY,
  lead_id TEXT NOT NULL REFERENCES leads(id),
  type TEXT NOT NULL,
  previous_value JSONB,
  current_value JSONB,
  confidence DOUBLE PRECISION NOT NULL,
  detected_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  evidence JSONB NOT NULL,
  status TEXT NOT NULL DEFAULT 'active'
);

CREATE TABLE IF NOT EXISTS inbound_replies (
  id TEXT PRIMARY KEY,
  lead_id TEXT REFERENCES leads(id),
  run_id TEXT,
  message_text TEXT NOT NULL,
  channel TEXT NOT NULL DEFAULT 'email',
  sender_contact TEXT,
  category TEXT NOT NULL,
  confidence DOUBLE PRECISION NOT NULL DEFAULT 0.9,
  sentiment TEXT NOT NULL DEFAULT 'neutral',
  extracted_intent TEXT,
  requires_human_review BOOLEAN NOT NULL DEFAULT FALSE,
  sla_target_at TEXT,
  status TEXT NOT NULL DEFAULT 'pending',
  handled_by TEXT,
  handled_at TEXT,
  action_taken TEXT,
  notes TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS discovery_cells (
  id TEXT PRIMARY KEY,
  category TEXT NOT NULL,
  city TEXT NOT NULL,
  country TEXT NOT NULL DEFAULT '',
  estimated_supply INTEGER NOT NULL DEFAULT 250,
  exhausted BOOLEAN NOT NULL DEFAULT FALSE,
  last_run_at TEXT,
  next_eligible_at TEXT,
  total_leads_discovered INTEGER NOT NULL DEFAULT 0,
  total_contacted INTEGER NOT NULL DEFAULT 0,
  cooldown_days INTEGER NOT NULL DEFAULT 14,
  market_cap_90d INTEGER NOT NULL DEFAULT 250,
  walk_count INTEGER NOT NULL DEFAULT 0,
  outreach_90d INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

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
JOIN lead_identities li ON l.place_id = li.first_seen_place_id OR li.all_known_place_ids ? l.place_id
WHERE ts.lead_id = l.id AND ts.identity_id IS NULL AND l.place_id IS NOT NULL;

UPDATE temporal_triggers tt
SET identity_id = li.id
FROM leads l
JOIN lead_identities li ON l.place_id = li.first_seen_place_id OR li.all_known_place_ids ? l.place_id
WHERE tt.lead_id = l.id AND tt.identity_id IS NULL AND l.place_id IS NOT NULL;
