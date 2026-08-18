# Prospera — Production Deployment & Integration Notes

This document provides production readiness guidelines, deployment instructions, and documentation for the messaging scope gap.

---

## 1. Outreach Transmission Scope Gap (Simulated vs Real Sending)

Currently, the endpoint `POST /api/leads/:id/send` performs a **simulated dispatch**:
- It validates that the lead is not synthetic (`isSynthetic === false`).
- It verifies that a human has explicitly approved the lead (`status === 'approved'`).
- It updates the database status to `sent`, records `sentAt`, and emits a trace event to the SSE stream.
- **No external packet is transmitted to WhatsApp or an email server.**

The simulator now fails closed unless the sender is authorized, the lead is human-approved and non-synthetic, a valid destination exists, the contact has explicit `opted_in` consent, the contact is not suppressed, no recent attempt exists, and the idempotency key has not already been claimed.

Consent and suppression controls are stored by normalized channel/contact identity, so they apply across duplicate leads, branches, and separate discovery runs. `POST /api/outreach/opt-out` records durable suppression. `POST /api/outreach/consent` records operator-entered consent evidence and is admin-protected. The send result remains explicitly `simulated` and is not provider acceptance or delivery.

To transition from simulated dispatch to live external transmission, the operator must deliberately choose and configure an outreach channel:

### Option A: WhatsApp Business API (Recommended for Pakistani SMBs & Mobile-First Regions)
1. **Account Setup**:
   - Register a Meta Business Manager account and create a WhatsApp Business Platform app.
   - Obtain a Phone Number ID, WhatsApp Business Account ID (WABA), and a permanent System User Access Token.
2. **Template Message Approval**:
   - Business-initiated conversations require pre-approved message templates (HSM - Highly Structured Messages).
   - Dynamic templates must specify variables (e.g. `{{1}}` for business name, `{{2}}` for website observation).
3. **Inbound Webhook Handling**:
   - Create a webhook endpoint (e.g., `POST /api/webhooks/whatsapp`) with `hub.verify_token` verification to receive delivery status (sent, delivered, read) and customer replies.
4. **Compliance & Legal Obligations**:
   - Explicit user opt-in is required before initiating outbound WhatsApp messages.
   - Must provide an immediate opt-out mechanism (e.g., replying "STOP" to unsubscribe).
   - Connect inbound webhooks to the suppression store and stop future sends after an opt-out.
   - Store provider message IDs and delivery/failure states; local `sent` status is not delivery proof.

### Option B: Transactional Email (Resend, SendGrid, Postmark)
1. **Domain Authentication**:
   - Purchase/connect a dedicated sending domain.
   - Configure DNS records: SPF (`v=spf1 ...`), DKIM, and DMARC (`p=reject` or `p=quarantine`) to ensure high deliverability and avoid spam filters.
2. **API Client Integration**:
   - Integrate an email SDK (e.g., `npm install resend`) or use standard SMTP via `nodemailer`.
   - Store the API key server-side (`RESEND_API_KEY` / `SENDGRID_API_KEY`).
3. **Legal Compliance (CAN-SPAM & GDPR)**:
   - Must include a clear physical postal address in the email footer.
   - Must include an automated 1-click unsubscribe link and `List-Unsubscribe` headers.
   - Honor opt-out requests within 10 business days.
   - Process hard bounces and complaints into the global suppression store before retries.
   - Use provider idempotency keys and retain provider event IDs for auditability.

## 2.1 Live-sending gates still required

The safety layer does not activate external transmission. Before enabling a provider, add and test provider-specific consent/template policy enforcement, authenticated webhook signatures, per-channel and per-recipient limits, quiet hours, sequence stopping after reply or opt-out, bounce/complaint/block transitions, provider message IDs, retry and dead-letter handling, and email SPF/DKIM/DMARC plus unsubscribe and reputation monitoring.

## 2.2 Agent operations telemetry

Agent attempts are recorded in `agent_telemetry` with outcome, retry number, failure class, duration, provider/model, token usage when returned, and configured cost when pricing variables are supplied. The read-only endpoint `GET /api/agent-metrics` reports success, failure, retry, malformed-output, timeout, average-latency, P95-latency, and cost-coverage metrics. Cost remains `null` when provider usage or pricing is unavailable; the system does not fabricate cost estimates.

The opt-in `eval/testModelSensitivity.ts` harness compares fixed fixtures across Gemini models and temperatures, and can include OpenAI for Drafting. It is disabled by default because it makes live provider calls. Results should be compared on schema validity, retry rate, factual/ranking quality, latency, and cost before changing the production model.

The `cost_ledger` records Apify discovery costs and priced LLM attempts with run/lead attribution where available. `/api/sales/metrics` now exposes `unitEconomics`, including cost per discovered, qualified, enriched, high-priority, outreach-ready, meeting, customer, and qualified sales opportunity. It also exposes `costCompleteness`; partial costs must not be presented as complete acquisition cost.

## 2.4 Database integrity and retention

New installations create foreign keys from leads, trace events, outreach attempts, telemetry, and costs to their parent run/lead records. Existing installations receive the operational indexes and a `schema_migrations` bookkeeping table during startup; existing orphaned data is not silently deleted or force-attached to a parent, so any legacy orphan cleanup must be reviewed before adding constraints manually.

Operational query paths are indexed for run/status, priority/score, creation time, trace time, duplicate-review state, telemetry time, and provider cost history. API list endpoints are paginated by default when pagination parameters are supplied, and trace history is bounded.

Set `DATA_RETENTION_ENABLED=true` and `DATA_RETENTION_DAYS` to prune old trace events, agent telemetry, and cost-ledger rows. Lead and identity records are retained. The job skips rows associated with currently running runs. Retention is disabled by default.

Large agent snapshots remain in JSONB for auditability, but they should not be treated as an analytics warehouse: keep list endpoints paginated, avoid `SELECT *` in reporting jobs, and move high-volume metrics to typed/aggregate tables if growth warrants it. Configure managed PostgreSQL backups/PITR, test restores, and document RPO/RTO; backup policy is provider-specific and cannot be safely synthesized by the application.

Lead status changes are validated against the centralized state graph in `lib/leadStateMachine.ts`. Sales outcomes require a valid predecessor state and admin authorization; invalid jumps such as `found → won` return `409 INVALID_LEAD_TRANSITION`. Each accepted change is recorded in `lead_status_transitions` for auditability. Generic database updates also pass through the same validation boundary.

## 2.5 Workflow execution controls

Run creation accepts an `Idempotency-Key`; repeated requests with the same key return the original run instead of starting another discovery workflow. Workers claim a database-backed run lease before execution, preventing two application instances from recovering the same run. Recovery preserves completed lead outputs and resumes from the highest persisted checkpoint rather than resetting every candidate to `found`.

Operators can cancel an active run with the admin-protected `POST /api/runs/:id/cancel` endpoint. Cancellation is persisted as `cancelled` and checked between lead stages. External calls already in progress finish at their provider timeout; full provider cancellation requires an abort signal supported by that provider. Rate-limit notifications are scoped to all active run IDs rather than a single global run variable.

Trace events now persist execution ID, provider/model, latency, token counts, and recorded cost alongside run/lead/agent attribution. Agent completion logs carry the same identifiers and usage fields. `/api/sales/metrics?windowHours=24` exposes runs/hour, leads and qualified leads per run, agent success rate, token totals, LLM cost, provider cost breakdown, human rejection rate, and Arbiter disagreement rate. Usage and cost remain explicitly incomplete when providers do not return them; the system does not estimate missing values.

Human review sessions are recorded in `human_reviews`. Opening an awaiting-approval lead starts a session; approval, rejection, score override, or draft actions can complete it with duration, reviewer ID, reason, and before/after state. The review UI exposes structured evidence claim types and supports a reasoned rejection plus a pre-send human score override. Review-time aggregates are available under `operationalMetrics.humanReviewTimeMs` in `/api/sales/metrics`.

---

## 2. Production Infrastructure Checklist

1. **Database (PostgreSQL via Drizzle ORM)**:
   - Provide a managed PostgreSQL instance (e.g. Supabase, Neon, AWS RDS, Railway Postgres).
   - Set the `DATABASE_URL` environment variable:
     ```bash
     DATABASE_URL="postgresql://username:password@host:5432/prospera?sslmode=require"
     ```
   - Run migrations if needed (`npx drizzle-kit migrate` or allow automatic table initialization on server start).
2. **Server Environment Variables**:
   - `GEMINI_API_KEY`: Google AI Studio Gemini API key.
   - `GEOAPIFY_PLACES_KEY`: Geoapify Places Search & Geocoding API key.
   - `GEOAPIFY_DETAILS_KEY`: Geoapify Place Details API key.
   - `ADMIN_TOKEN`: Secret token required for destructive reset and admin LLM actions in production.
   - `PORT`: Web server port (defaults to 3000).
   - `NODE_ENV`: Set to `production` for production builds (`npm run build && npm start`).
3. **Rate Limiting & Admin Access Control**:
   - In-memory rate limiting is enabled on `POST /api/runs` (5 runs/minute per IP).
   - Admin token authorization (`x-admin-token` header) is enforced for reset, test, and expensive lead mutations in production.
   - In multi-instance deployments behind a load balancer, configure a shared Redis store for `express-rate-limit`.
4. **Single-Operator Authentication Gate (Fix 3)**:
   - Production startup requires `APP_ACCESS_TOKEN`; all `/api/*` routes accept it as a bearer token or `x-app-access-token` header. Prefer enforcing the same control at a reverse proxy for browser deployments.
   - `ADMIN_TOKEN` remains a separate elevated credential for destructive/admin operations.
