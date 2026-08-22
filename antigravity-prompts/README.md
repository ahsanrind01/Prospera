# Antigravity Build Prompts — Prospera AI Concierge

These are the engineering prompts for **Antigravity**. The architecture is already decided — Antigravity implements it exactly, it does not make design choices. Feed the prompts **one at a time, in order**, and do not start the next one until the previous one's "Definition of Done" passes.

## What we are building (the one-line thesis)

Prospera already finds, qualifies, and drafts outreach to local SMBs. We are now building the **thing we actually sell**: a **multi-tenant AI customer-capture concierge** — a WhatsApp + Instagram bot that answers each client's own customers 24/7 (Urdu + English), grounded only in that client's price list / hours / services, and **books appointments or captures orders**. On top of it sits a **Decider agent** that looks at each hunted lead and decides which tiered offer to pitch (Tier A / B / C), plus a **proof generator** that gives every cold lead a live demo of their *own* AI receptionist.

The website is not the product. The AI that captures the customer is the product; the website is just one surface it can live on.

## The three prompts (build order)

1. **`01-foundation-decider-and-schema.md`** — the data + intelligence layer.
   Multi-tenant schema (clients, channels, knowledge, conversations, messages, bookings, offer_assessments), the **Decider / offer-fit agent** (`agents/offerStrategy.ts`) with a deterministic Tier A/B/C tree, and the free **Meta Ad Library** "money-in-motion" hunting signal. No live messaging yet.

2. **`02-conversation-engine-and-channels.md`** — the runtime that actually talks to customers.
   Channel abstraction + **Meta Cloud API adapter** (WhatsApp + Instagram), signed webhooks + a durable inbound queue, the **grounded function-calling concierge engine** (never invents a price or a slot), KB + pgvector RAG, the booking backend, and **assist-mode vs auto-mode** (human approval before send, mirroring Prospera's existing human-gate discipline).

3. **`03-dashboard-proof-growth-and-learning.md`** — surfaces, growth engines, and the learning loop.
   Operator dashboard (live conversations, human takeover, KB editor, booking calendar, analytics), the **per-lead proof/demo-agent generator**, reviews/GBP + reactivation add-ons (Tier C), and the **outcome → scoring/decider calibration loop**.

## House rules that apply to EVERY prompt (Antigravity must obey these)

These are repeated inside each prompt too, but stated once here as the source of truth:

- **Language/stack:** TypeScript strict, Node/Express backend run via `tsx server.ts`, React 19 + Vite frontend, PostgreSQL + Drizzle ORM, Google Gemini via `@google/genai`. `npm run lint` (which is `tsc --noEmit`) must pass with zero errors. Do not add heavy new dependencies without them being named in the prompt.
- **Database conventions (match existing `server/db/schema.ts` exactly):** primary keys are `text('id')` generated in app code with `randomUUID()` from `node:crypto`, usually semantically prefixed (e.g. `conv_${randomUUID()}`). **Timestamps are stored as ISO strings in `text` columns** (e.g. `text('created_at').notNull()`), NOT as postgres `timestamp` types. Structured columns use `jsonb('col').$type<TSType>()`. Every table has explicit `index(...)` declarations for its query paths. New tables are added to `server/db/schema.ts`; migrations are generated with `npx drizzle-kit generate` (matching the existing `server/db/migrations/NNNN_*.sql` naming).
- **DB access:** the database is a **singleton class instance** exported as `db` from `server/db/database.ts` and imported as `import { db } from '../server/db/database'`. Add new query methods to that class; do not open your own pool.
- **LLM calls go through `lib/llmClient.ts` only:** `LLMClient.generate<T>(agentName, prompt, schema?, options?)`. Never call the Gemini SDK directly from an agent.
- **Every customer/lead-supplied string is untrusted.** Wrap it with `safePromptData` from `lib/untrustedContent.ts` before putting it in a prompt, and validate model output with `lib/hallucinationGuard.ts`. This is a hard security requirement (prompt-injection defense).
- **Telemetry:** wrap every new agent/step in `runInAgentTelemetryContext(...)` and emit `emitTrace({ runId, agent, status, message, data })` (from `orchestrator/runOrchestrator.ts`), matching how existing agents report.
- **State transitions** go through `lib/leadStateMachine.ts` — never write a status column directly if a transition helper exists.
- **Admin HTTP endpoints** use the `requireAdminAuth` middleware (checks the `x-admin-token` header). **Webhooks are the only public endpoints** and must instead be protected by Meta signature verification.
- **"LLM proposes, deterministic rules dispose."** Any tier decision, price, slot, or booking is decided by deterministic code or by data from a tool/KB — the LLM only phrases things and picks angles. The LLM must never state a price or a slot that did not come from a tool call.
- **Nothing auto-sends to a real customer by default.** New client channels start in **assist mode** (draft → human approves). Auto mode is a per-client opt-in flag.
- **Do not break existing behavior.** The existing lead pipeline, evals (`npm run eval*`), and endpoints must still pass. Additive changes only unless a prompt explicitly says to modify a file.

## Environment / secrets these prompts assume

Add to `.env` / `.env.example` (Antigravity should add the example keys, never real secrets):
`META_APP_SECRET`, `META_VERIFY_TOKEN`, `META_GRAPH_API_VERSION` (e.g. `v21.0`), `WHATSAPP_ACCESS_TOKEN`, `WHATSAPP_PHONE_NUMBER_ID`, `META_AD_LIBRARY_TOKEN`, and per-client channel credentials are stored in the `client_channels` table (encrypted at rest — see Prompt 2), not in `.env`.

> Note on pricing/policy: current Meta WhatsApp Cloud API per-message pricing and template rules change often and must be verified on Meta's docs before going live. The code must not hard-code pricing assumptions.
