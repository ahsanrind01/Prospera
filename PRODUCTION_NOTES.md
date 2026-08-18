# Prospera — Production Deployment & Integration Notes

This document provides production readiness guidelines, deployment instructions, and documentation for the messaging scope gap.

---

## 1. Outreach Transmission Scope Gap (Simulated vs Real Sending)

Currently, the endpoint `POST /api/leads/:id/send` performs a **simulated dispatch**:
- It validates that the lead is not synthetic (`isSynthetic === false`).
- It verifies that a human has explicitly approved the lead (`status === 'approved'`).
- It updates the database status to `sent`, records `sentAt`, and emits a trace event to the SSE stream.
- **No external packet is transmitted to WhatsApp or an email server.**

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
   - If deploying to a public URL beyond localhost, protect `/api/*` routes with a shared bearer token (`APP_ACCESS_TOKEN`) or HTTP Basic Auth.
