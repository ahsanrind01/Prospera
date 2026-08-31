CREATE TABLE IF NOT EXISTS review_cache (
  cache_key TEXT PRIMARY KEY,
  place_id TEXT,
  place_url TEXT NOT NULL,
  reviews JSONB NOT NULL DEFAULT '[]'::jsonb,
  rating DOUBLE PRECISION,
  review_count INTEGER,
  latest_review_at TEXT,
  fetched_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  last_run_id TEXT,
  provider TEXT NOT NULL DEFAULT 'apify_google_maps'
);

CREATE INDEX IF NOT EXISTS review_cache_place_id_idx ON review_cache (place_id);
CREATE INDEX IF NOT EXISTS review_cache_expiry_idx ON review_cache (expires_at);
