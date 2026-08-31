-- Persist the deterministic four-dimension routing profile required by
-- PROSPERA_TECHNICAL_SPEC.md §20.4. Safe for existing installations.
ALTER TABLE leads ADD COLUMN IF NOT EXISTS identity_confidence INTEGER;
ALTER TABLE leads ADD COLUMN IF NOT EXISTS commercial_fit INTEGER;
ALTER TABLE leads ADD COLUMN IF NOT EXISTS pain_evidence INTEGER;
ALTER TABLE leads ADD COLUMN IF NOT EXISTS contactability TEXT;
ALTER TABLE leads ADD COLUMN IF NOT EXISTS nurture_reason TEXT;
ALTER TABLE leads ADD COLUMN IF NOT EXISTS recheck_after TEXT;

CREATE INDEX IF NOT EXISTS leads_disposition_idx ON leads (disposition, pain_evidence);
CREATE INDEX IF NOT EXISTS leads_recheck_idx ON leads (disposition, recheck_after);

UPDATE leads
SET identity_confidence = CASE WHEN scoring->>'identityConfidence' ~ '^[0-9]+$' THEN (scoring->>'identityConfidence')::integer ELSE identity_confidence END,
    commercial_fit = CASE WHEN scoring->>'commercialFit' ~ '^[0-9]+$' THEN (scoring->>'commercialFit')::integer ELSE commercial_fit END,
    pain_evidence = CASE WHEN scoring->>'painEvidence' ~ '^[0-9]+$' THEN (scoring->>'painEvidence')::integer ELSE pain_evidence END,
    contactability = COALESCE(contactability, NULLIF(scoring->>'contactability', '')),
    nurture_reason = COALESCE(nurture_reason, scoring->>'nurtureReason'),
    recheck_after = COALESCE(recheck_after, scoring->>'recheckAfter')
WHERE scoring IS NOT NULL;
