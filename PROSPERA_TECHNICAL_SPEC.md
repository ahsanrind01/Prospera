# PROSPERA TECHNICAL SPEC v1.0
## Agents, Discovery, Tooling, Data Flow, Scoring, and Decision Mechanics

**Companion document to `PROSPERA_SYSTEM_SPEC.md` v1.0.** That document answers *what we are selling, to whom, and why*. This document answers *how the machine works*. Where the two disagree, the strategy spec wins on intent and this document wins on mechanism.

**Audience:** an LLM or engineer with zero prior context who must extend, debug, or rebuild Prospera. Every design decision below carries its reason, because a reason is the only thing that lets you know when a decision has expired.

---

## §0 — How to read this document

### 0.1 State tags

Every component is tagged with its real state as verified by source reading of the 2026-08-24 export (271 files). Do not trust a tag older than the last export.

| Tag | Meaning |
|---|---|
| **BUILT** | Exists, is imported, and executes in the live path. |
| **BUILT-UNWIRED** | Code exists and is correct, but nothing calls it, or its output is stored and never read. The most dangerous state in this repo — it looks done in a file listing. |
| **PARTIAL** | Executes but is missing a documented part of its contract. |
| **SPEC-ONLY** | Described here, not yet in the repo. |
| **FUTURE** | Deliberately deferred. Has a gate condition that must be met before it is built. |

### 0.2 Certainty tags on numbers

Carried over from the strategy spec, because the failure mode is identical:

- **LOCKED** — a decision, not a number. Do not relitigate without new evidence.
- **MEASURED** — came from this system's own data. Trustworthy, cite the sample size.
- **PRIOR** — my estimate from comparable campaigns. A hypothesis to be corrected, never a target to be hit.

> **Tuning a PRIOR before you have data is astrology.** Every weight in this document that is not MEASURED exists only to be overwritten by the first 200 logged sends.

### 0.3 The five laws

These constrain every design below. If a proposed change violates one, the change is wrong.

**Law 1 — LLM proposes, deterministic rules dispose.** No model output ever directly changes a lead's fate. A model may generate a candidate, a narrative, a hypothesis, or a draft. A deterministic function decides whether it counts. Reason: model outputs are unstable across versions and temperatures; a business rule that silently drifts is unauditable, and you cannot calibrate against a moving target.

**Law 2 — Not observed ≠ false.** Absence of evidence is its own state, distinct from negative evidence. Every fact is tri-state: `true` / `false` / `unknown`. Reason: the single largest funnel leak measured in this system came from encoding "we didn't find an email" and "we didn't find pain" as disqualifying facts. See §10.4 for the encoding.

**Law 3 — Spend in stage order.** Stage 0 (free, local, already-in-hand) must be exhausted before Stage 1 (free external, quota-limited), which must be exhausted before Stage 2 (metered). Every gate that can reject a lead must be evaluated at the earliest stage that has enough information to evaluate it. Reason: the current pipeline charges Stage 2 money and then applies a Stage 0 rejection rule (`runOrchestrator.ts:2173-2201`). That is pure burn.

**Law 4 — A second source may FIND, never APPROVE.** Corroboration decides who receives expensive treatment. It must never decide whether a lead exists or is eligible. Reason: requiring confirmation in a second source is a shrinking operation — a 1,000-lead pool becomes ~450 — and it shrinks hardest exactly where coverage is thinnest, which is where the underserved businesses are.

**Law 5 — Every claim in outbound copy must trace to a stored evidence row.** No agent may assert a fact it cannot cite by ID. Reason: this is what makes the outreach defensible when the recipient replies "how do you know that?", and it is the only mechanism that stops model hallucination from becoming a legal or reputational problem.

### 0.4 Document map

| § | Contents |
|---|---|
| 1 | System shape: two engines, one spine |
| 2 | The agent roster — contracts, models, authority, failure |
| 3 | Agent design laws and the prompt contract |
| 4 | Discovery: how leads are found, now and future |
| 5 | The change-detection subsystem |
| 6 | The tool ledger — every external call, cost, quota, fallback |
| 7 | The identity spine |
| 8 | End-to-end data flow |
| 9 | The signal catalog |
| 10 | Gates, tri-state encoding, dispositions |
| 11 | The scoring model |
| 12 | The arbiter |
| 13 | The master decision table |
| 14 | Drafting and claim validation |
| 15 | Sending |
| 16 | Reply handling |
| 17 | The learning loop |
| 18 | The delivery engine |
| 19 | Observability and kill switches |
| 20 | Schema additions |
| 21 | Future architecture, phased |
| 22 | Build order with acceptance tests |
| 23 | Open technical questions |

---

## §1 — System shape: two engines, one spine

Prospera is not one pipeline. It is **two engines that share a data spine**, and most confusion in the codebase comes from treating them as one.

```
                    ┌─────────────────────────────────────┐
                    │        THE SPINE (Postgres)         │
                    │  identities · leads · signals ·     │
                    │  evidence · costs · outcomes        │
                    └───────┬─────────────────┬───────────┘
                            │                 │
        ┌───────────────────▼──────┐   ┌──────▼────────────────────┐
        │   ENGINE A: ACQUISITION  │   │  ENGINE B: DELIVERY       │
        │   (find → prove → send)  │   │  (the concierge product)  │
        │                          │   │                           │
        │   Owns: who to contact,  │   │  Owns: answering the      │
        │   what to say, when      │   │  client's inquiries,      │
        │                          │   │  booking them            │
        │   State: PARTIAL —       │   │  State: BUILT             │
        │   cannot send email      │   │                           │
        └──────────┬───────────────┘   └───────────────────────────┘
                   │                                  ▲
                   │  proof asset / demo agent        │
                   └──────────────────────────────────┘
                      Engine B, run against a PROSPECT's
                      public data, is Engine A's ammunition
```

**The join between them is the artifact.** A demo agent built from a prospect's own public data (`buildDemoAgent`, `runOrchestrator.ts:2318`) is simultaneously Engine B's product and Engine A's best cold-email asset. This is why the concierge work was not wasted even though it was built out of order — but note that it is currently ammunition for a gun that cannot fire.

**Directional rule:** Engine A may read from Engine B's builders. Engine B must never depend on Engine A. A paying client's inquiry handling cannot be coupled to the prospecting pipeline's health.

### 1.1 The acquisition pipeline, stage by stage

Each stage is labelled with its spending stage (S0/S1/S2 per Law 3) and current state.

```
  ┌── S0 ── DISCOVERY ─────────────────────────────────────── BUILT
  │   Apify Google Places → raw place records
  │   ↓
  ├── S0 ── IDENTITY & DEDUPE ─────────────────────────────── BUILT
  │   normalize → match against lead_identities → merge or create
  │   ↓  (writes the key that makes change detection possible)
  │
  ├── S0 ── ELIGIBILITY ──────────────────────────────────────BUILT
  │   deterministic hard filters only: closed, wrong city,
  │   wrong category, suppressed, duplicate
  │   ↓  REJECT is terminal here and ONLY here
  │
  ├── S0 ── SIGNAL HARVEST (local pass) ────────────────────── BUILT
  │   derive everything possible from the place payload alone
  │   ↓
  ├── S0 ── COHORT BENCHMARK ─────────────────────────────────BUILT
  │   compute city×category medians so signals are relative
  │   ↓
  ├── S1 ── ENRICHMENT ───────────────────────────────────────BUILT
  │   Playwright fetch + visual audit + tech/pixel detection
  │   ↓
  ├── S1 ── SIGNAL HARVEST (re-derive) ───────────────────────BUILT
  │   same detectors, now with verified data → corroboration
  │   ↓
  ├── S1 ── MONEY & PAIN GATES ───────────────────────────────BUILT
  │   ↓  ⚠ currently TERMINAL on failure — must become soft
  │
  ├── S1 ── BUYER INTELLIGENCE (LLM) ────────────────────────BUILT
  │   who the human is, what they feel, review themes
  │   ↓
  ├── S1 ── OFFER STRATEGY (LLM) ────────────────────────────BUILT
  │   which door, which proof asset, confidence 0–100
  │   ↓
  ├── S2 ── CONTACT DISCOVERY & VERIFICATION ────────────────BUILT
  │   Snov / Hunter / ZeroBounce / Veriphone
  │   ↓  ⚠ gate here rejects role inboxes downstream
  │
  ├── S0 ── SCORING ─────────────────────────────────────────PARTIAL
  │   deterministic, four dimensions   (currently blended)
  │   ↓
  ├── S1 ── ARBITER (LLM, blind) ────────────────────────────BUILT
  │   independent re-score, disagreement → human queue
  │   ↓
  ├── S1 ── ARTIFACT BUILD ──────────────────────────────────BUILT
  │   proof asset + demo agent, public URLs
  │   ↓
  ├── S1 ── DRAFTING (LLM) ──────────────────────────────────PARTIAL
  │   4-touch sequence   (currently 3, hardcoded delays)
  │   ↓
  ├── ── HUMAN APPROVAL ─────────────────────────────────────BUILT
  │   ↓
  ├── ── SEND ───────────────────────────────────── BUILT-UNWIRED
  │   ↓  ⚠ no email adapter; flag inverted
  │
  ├── ── DELIVERY TELEMETRY ─────────────────────────────── SPEC-ONLY
  │   ↓
  ├── ── REPLY CLASSIFY & SLA QUEUE ────────────────────── SPEC-ONLY
  │   ↓
  └── ── OUTCOME LEDGER → CALIBRATION ─────────────────────── BUILT
```

**Read the state column as a diagnosis.** Everything upstream of send is built or nearly built. Everything from send onward is missing. A pipeline in that shape produces perfectly-scored leads forever and zero revenue.

---

## §2 — The agent roster

An **agent** in this system is a bounded unit with a typed input, a typed output, a declared model, a declared cost tier, and — critically — a declared **authority limit**: the set of decisions it is permitted to influence.

The repo has 13 files in `agents/`. Below, each gets the full contract. Where the contract in this document differs from the code, the difference is called out as a defect.

### 2.0 Roster summary

| Agent | File | Kind | Stage | Authority |
|---|---|---|---|---|
| Finder | `agents/finder/index.ts` | Tool wrapper | S0 | Proposes candidates only |
| WebSearchFinder | `agents/webSearchFinder/index.ts` | LLM + search | S1 | Proposes candidates only |
| SocialFinder | `agents/socialFinder/index.ts` | Tool wrapper | S1 | Proposes handles only |
| Eligibility | `agents/eligibility/index.ts` | Deterministic | S0 | **May reject terminally** |
| Enrichment | `agents/enrichment/index.ts` | Browser | S1 | Produces facts, no verdicts |
| VisualAudit | `agents/visualAudit/index.ts` | LLM (vision) | S1 | Produces facts, no verdicts |
| SocialEnrichment | `agents/socialEnrichment/index.ts` | Tool wrapper | S1 | Produces facts |
| BuyerIntelligence | `agents/buyerIntelligence/index.ts` | LLM | S1 | Narrative only, no score |
| OfferStrategy | `agents/offerStrategy/index.ts` | LLM | S1 | Recommends door + confidence |
| ContactStrategy | `agents/contactStrategy/index.ts` | LLM + tools | S2 | Ranks routes, may not reject |
| Scoring | `agents/scoring/index.ts` | Deterministic | S0 | Assigns priority |
| Arbiter | `agents/arbiter/index.ts` | LLM, blind | S1 | May flag, may not send |
| Drafting | `agents/drafting/index.ts` | LLM | S1 | Proposes copy for approval |

### 2.1 Finder — **BUILT**

**Purpose:** turn a `(category, city, country, limit)` request into raw business records.

**Tool:** Apify actor `compass/crawler-google-places` via `lib/apifyClient.ts`.

**Input contract**
```ts
{ category: string; city: string; country: string; limit: number; mode: LeadGenMode }
```

**Output contract** — an array of `RawLeadData`, each carrying at minimum: `name`, `placeId`, `address`, `city`, `country`, `lat`, `lon`, `phone`, `website`, `categoryName`, `rating`, `reviewCount`, `permanentlyClosed`/status, `publicReviewSnippets[]`, `googleMapsUrl`, `openingHours`, plus `provenance { provider, runId, collectedAt }`.

**Authority limit:** may propose candidates. May not reject, score, or judge. Reason: the finder sees the least information of any component and is the most expensive to re-run; a rejection made here is a rejection you cannot revisit without paying Apify again.

**Known defects**
1. `server.ts:150` caps `limit` at `max(10)` in the Zod request schema. This is the real per-run output ceiling and it is not env-tunable. Any volume plan is fiction until this is raised. **Fix: `z.coerce.number().int().min(1).max(Number(process.env.MAX_RUN_LIMIT || 200))`.**
2. `agents/finder/index.ts:940` sets `country: item.country || item.countryCode || country || undefined`. When all three are absent, `country` is `undefined`, and downstream `signalHarvester.ts:312` and `metaAdLibrary.ts:185` both default to `'PK'`. For a US/UK campaign this silently queries the wrong country in the Meta Ad Library, returns no ads, and fails the money gate on your best prospects. **Fix: default to `'US'`, and make the default an env var, and log a warning whenever the fallback fires.**

**Failure behavior:** on Apify error, the run must fail loudly and write a `cost_ledger` row for any partial usage. It must not silently return an empty array — an empty result and a failed scrape are different facts (Law 2).

### 2.2 WebSearchFinder / SocialFinder — **BUILT**, secondary

**Purpose:** supplementary candidate discovery when the Places grid is exhausted for a cell.

**Authority limit:** identical to Finder — propose only. Per Law 4, a business found here is a real lead even if Google Places does not confirm it.

**Design note:** these are the correct place to add every future source (§4.3). Do not add sources as new pipeline stages; add them as additional finders that emit the same `RawLeadData` shape with a distinct `provenance.provider`. Reason: the identity spine (§7) already merges across providers, so a new finder costs one adapter and zero pipeline changes.

### 2.3 Eligibility — **BUILT**, the only terminal rejector

**Purpose:** apply hard, factual, non-recoverable disqualifiers as early and as cheaply as possible.

**Kind:** deterministic. **There is no LLM in this path and there must never be one.** Reason: this is the only component with authority to destroy a lead, so its logic must be readable, testable, and diffable.

**The complete list of legitimate terminal rejections** — nothing may be added to this list without a written reason:

| Reason | Test | Why terminal |
|---|---|---|
| Closed | status in `{CLOSED, CLOSED_PERMANENTLY, CLOSED_TEMPORARILY}` (`lib/eligibilityPolicy.ts:22`) | Cannot become open by our action |
| Duplicate | resolves to an existing `lead_identities` row | Already in the funnel |
| Wrong city | outside the requested geography | Operator error, not lead quality |
| Wrong category | category mismatch beyond tolerance | Same |
| Suppressed | present in `lead_suppressions` | Legal and ethical obligation |
| Scorched-earth category | in the burnt-ground set (dentists, chiropractors, med spas, HVAC, roofing, plumbing, PI law) | PRIOR: cold-email response in these US verticals is at or below noise |

**Everything else soft-routes.** "No email found," "no pain signal," "low confidence," "small business," "already has an agency" — none of these are rejections. See §10.5.

**Defect:** `lib/signals/moneyPainGates.ts:11` has its own `CLOSED_STATUSES = new Set(['CLOSED_PERMANENTLY','CLOSED_TEMPORARILY'])` which misses bare `'CLOSED'`. It is currently harmless because `eligibilityPolicy.ts:22` catches it first, but two divergent definitions of "closed" in one repo is a latent bug. **Fix: export one `CLOSED_STATUSES` from `lib/eligibilityPolicy.ts` and import it everywhere.**

### 2.4 Enrichment + VisualAudit — **BUILT**

**Purpose:** establish ground truth about the prospect's web presence.

**Tools:** Playwright (headless Chromium) for fetch, screenshot, and DOM extraction; a vision LLM call for the visual audit; regex/HTML analysis for pixel and tech detection (`lib/signals/adPixelDetection.ts`).

**Output contract** — `EnrichmentOutput`, which must include tri-state `websiteExistenceStatus: 'exists' | 'inaccessible' | 'none'`. Note the three values: this is Law 2 correctly implemented, and it is the field the change detector depends on most (§5).

**What it must produce, and why each matters**

| Fact | Feeds |
|---|---|
| `websiteExistenceStatus` | change triggers, door selection |
| `websiteQuality` (excellent→none ordinal) | quality-decline trigger, wedge sizing |
| Booking path present? | the core product's pain hypothesis |
| Contact form present? | contactability ladder rung C3 |
| Pixels/ads tech detected | money signal — they are already paying |
| Aggregator links (Booksy/Angi/Thumbtack/ZocDoc) | money signal, door #3 |
| Hiring/careers language | change trigger `new_hiring_signal` |
| Mobile rendering defects | third-party-voiced proof material |
| Page timing | PageSpeed cross-check |

**Authority limit:** produces facts, never verdicts. The visual audit LLM must return observations with screenshot coordinates or DOM selectors as evidence, not opinions. Reason: Law 5 — an observation with a locator can be cited in an email; an opinion cannot.

**Failure behavior:** a Playwright timeout sets `websiteExistenceStatus: 'inaccessible'`, **not** `'none'`. Collapsing these two is how a working business gets pitched "you have no website."

### 2.5 BuyerIntelligence — **BUILT**

**Purpose:** model the human being who will read the email. Not the business — the person.

**Model:** `gemini-2.5-flash`. Temperature: low (≤0.3). Reason: this output feeds copy that must not drift.

**Input:** enrichment facts, review snippets, review themes from `lib/reviewIntelligence.ts`, cohort context.

**Output contract**
```ts
{
  likelyRole: 'owner' | 'ops_manager' | 'front_desk' | 'marketing' | 'unknown',
  operationalState: string,        // what their week looks like
  feltFrustrations: Array<{ claim: string, evidenceIds: string[] }>,
  reviewThemes: Array<{ theme: string, count: number, quoteIds: string[] }>,
  incumbencySignals: string[],     // signs they already pay someone
  doNotSay: string[]               // topics that would misfire
}
```

**Authority limit:** narrative only. **It never sees or produces a score.** Reason: if the intelligence agent knows the score, its narrative will rationalize the score, and the arbiter's independence (§12) collapses.

**Critical wiring defect.** `lib/reviewIntelligence.ts:6` defines the theme `unanswered_phone` with pattern `/phone|call|voicemail|never answer|no answer|couldn't reach|didn't pick up/i`. This is **the winning pain signal** from the strategy spec — a customer stating in public that nobody answered. It is consumed only here, at `agents/buyerIntelligence/index.ts:280`, as narrative color. It never becomes a harvested signal row, so it cannot drive a gate, a score, or a send-order.

Note also the naming trap: `reviewSignals.ts` emits `unanswered_negative_reviews`, which means *the owner never replied to a review*. That is a different, much weaker fact. Do not confuse them. **Fix: emit `customer_reported_unreachable` as a first-class signal (§9.2) with the quote as evidence.**

### 2.6 OfferStrategy — **BUILT**, contradicts the strategy spec

**Purpose:** choose the **door** (the observation you lead with) and the **proof asset** to build.

**Output contract**
```ts
{
  door: DoorId,                    // one of the 11 doors, §4.5
  primaryOffer: string,
  proofAssetSpec: { assetType: string, inputs: Record<string, unknown> },
  confidence: number,              // 0–100
  verdict: 'pursue' | 'review',
  rationale: string,
  evidenceIds: string[]
}
```

**Confidence model — BUILT correctly** at `offerStrategy.ts:291-308`: starts at `50`, adds `+20/+15/+10` for evidence strength, subtracts `−20/−15/−10/−25` for penalties, clamps to `0–100`, and sets `verdict = confidence < 45 ? 'review' : 'pursue'`. This replaced a ceiling of 55 that made saturated categories (clinics, food, salons, realty) mathematically unreachable. Keep this shape.

**Defect against strategy:** the strategy spec is LOCKED on **one product, many doors**. The code still carries **five distinct `primaryOfferFamily` values** across `lib/leadGenModes.ts`, and `DEFAULT_MODE = 'website'` — which the strategy spec identifies as the single worst opening in US/UK cold email. **Fix: collapse `primaryOfferFamily` to one constant (`missed_inquiry_recovery`); keep `mode` as a *door selector and signal-source selector only*; change the default mode to `reviews`.**

**Authority limit:** may recommend and may set `verdict: 'review'`. May **not** reject. A `confidence: 12` lead is a nurture lead, not a dead lead.

### 2.7 ContactStrategy — **BUILT**, and better than I first assumed

**Purpose:** find and rank every way to reach the prospect.

**Tools, in stage order:** website HTML scrape for `mailto:`/footer addresses (S0, free) → pattern inference (S0) → Snov/Hunter lookup (S2, metered) → ZeroBounce verification (S2) → Veriphone/Twilio phone lookup (S2).

**What it correctly does:** `agents/contactStrategy/index.ts:226-229` accepts `['syntax_valid','deliverable','official_domain','role_based']`. Role inboxes (`info@`, `office@`, `hello@`) count. This is right — for local SMBs the footer address is usually the address the owner actually reads, and it costs nothing.

**The real blocker is downstream.** `lib/progressiveQualification.ts:328-334` — `canDraftLead` requires `contactVerification.email ∈ {provider_verified, operator_verified}`. And only `runOrchestrator.ts:1563` can set `provider_verified`, and only when `contactResearch.emailStatus === 'valid'`. So a perfectly good `info@` address passes ContactStrategy and then fails to reach drafting. `runOrchestrator.ts:2247` repeats the same two-value test.

**Fix — this is the second-largest funnel repair available:** replace the binary with the ladder (§11.4). `canDraftLead` should require `contactability ≥ C3`, not `email === provider_verified`. Send order then handles the risk: C1 addresses go first, C3 addresses go later and in smaller batches, and bounce rate per rung becomes a MEASURED number instead of a guess.

**Authority limit:** ranks routes. **Never rejects.** A lead with no route found is `qualified_no_contact` — a real, revisitable state that already exists in the code.

### 2.8 Scoring — **PARTIAL**

Covered in full in §11. Kind: deterministic, no LLM. Authority: assigns priority band, which controls spend and send order.

### 2.9 Arbiter — **BUILT**

Covered in full in §12. The one rule to state here: it must be **blind** — it receives evidence, never the primary score.

### 2.10 Drafting — **PARTIAL**, with a test defending the defect

Covered in full in §14. State summary: produces **3 touches** with `delayDays` hardcoded to `0/4/8` at `agents/drafting/index.ts:384/390/396` (defaults) and again at `:435/441/447` (finals), discarding the model's proposed cadence. The strategy spec requires **4 touches at 0/3/8/15**. Worse, `eval/testDraftingSequence.ts:93-95` now asserts `0`, `4`, `8`, so the wrong cadence is defended by a passing test. **Fix the test in the same commit as the code, or the fix will be reverted by whoever next runs the suite.**

Artifact injection **does** work — the proof URL is appended into touch 1's body.

### 2.11 ReplyClassifier — **SPEC-ONLY**

The single most important missing agent. Spec in §16.

---

## §3 — Agent design laws and the prompt contract

### 3.1 The seven agent laws

**A1 — One agent, one question.** If an agent's output schema has fields answering two unrelated questions, split it. Reason: you cannot attribute a calibration delta to a prompt change if the prompt does four jobs.

**A2 — No agent both generates and approves.** The generator and the validator are always separate code paths, and the validator is deterministic wherever possible. Reason: this is Law 1 restated at the component level. `containsUnsupportedClaim` validating `drafting`'s output is the pattern; copy it.

**A3 — Every output is schema-parsed at the boundary.** Zod 4 `.safeParse()` on every LLM response. A parse failure is a **soft failure**: retry once with the validation error appended to the prompt, then route the lead to `awaiting_approval` with `reason: 'agent_output_unparseable'`. Never crash a run, never silently substitute a default. Reason: a silently defaulted field looks like a real observation three stages later.

**A4 — Evidence IDs, not prose.** Any factual claim in an agent output must carry `evidenceIds: string[]` pointing at rows in `lead_truth_claims` or `lead_signals`. An agent output whose claims cannot be resolved to stored rows is treated as unparseable per A3. Reason: Law 5.

**A5 — Agents never read the score.** Score is computed after intelligence and is visible only to Scoring, the Arbiter's comparison step, and the operator. Reason: prevents post-hoc rationalization and preserves arbiter independence.

**A6 — Temperature by job.** Extraction and classification: `0`–`0.2`. Analysis and narrative: `0.3`. Copywriting: `0.6`–`0.7`, with the deterministic validator catching the resulting variance. Reason: creativity is only safe where a validator stands behind it.

**A7 — Declared budget, enforced.** Every agent declares `maxTokens` and `maxCalls` per lead. The orchestrator enforces them and writes a `cost_ledger` row per call. An agent that exceeds budget is cut off and its lead soft-fails. Reason: an unbounded retry loop on 1,000 leads is how a $150/month system becomes a $900 month.

### 3.2 Model assignment

Currently in use: `gemini-2.5-flash` (5 call sites), `gemini-3.5-flash-lite` (3), `gemini-3.1-flash-lite` (2). **Three model families across nine call sites is unmanaged drift.**

**Rule: two tiers, named by role, never by model string.**

```ts
// lib/models.ts  — SPEC-ONLY, build this
export const MODEL = {
  // extraction, classification, validation — high volume, low judgment
  CHEAP: process.env.MODEL_CHEAP || 'gemini-2.5-flash-lite',
  // analysis, copywriting, arbitration — low volume, high judgment
  SMART: process.env.MODEL_SMART || 'gemini-2.5-flash',
} as const;
```

Assignment: Finder/Enrichment parsing/ReplyClassifier/claim-validation → `CHEAP`. BuyerIntelligence/OfferStrategy/Drafting/Arbiter → `SMART`.

Reason for centralizing: when a model version is deprecated or a better one ships, that must be a one-line change, and the calibration log must be able to record *which tier* produced a given cohort of leads so you can tell a model regression apart from a market change.

### 3.3 The prompt contract

Every agent prompt has the same five blocks, in this order. Reason: a fixed skeleton makes prompts diffable, and diffable prompts make regressions attributable.

1. **ROLE** — one sentence. What this agent is and the single question it answers.
2. **EVIDENCE** — the facts, each with its ID and provenance. Never paraphrased into prose; always a structured block.
3. **CONSTRAINTS** — what it must not do. Includes the standing prohibitions: do not invent facts, do not assert anything absent from EVIDENCE, do not produce percentages or dollar figures unless they appear in EVIDENCE, do not reference a competitor by name.
4. **OUTPUT SCHEMA** — the exact JSON shape, with every field's meaning. Restate that unknown must be expressible.
5. **UNKNOWN HANDLING** — explicit: "if the evidence does not support a field, return `null` or `'unknown'`. Returning a plausible guess is a failure, not a help." Reason: without this line, models fabricate to satisfy a schema, and Law 2 is violated at the source.

---

## §4 — Discovery: how leads are found

### 4.1 The mental model

Discovery is a **grid walk**, not a search. The unit of work is a **cell**: one `(category × city)` pair. A run consumes one or more cells and emits candidates.

```
        city →   Austin   Dallas   Houston   Phoenix
category ↓
  med spa        cell     cell      cell      cell
  law firm       cell     cell      cell      cell
  venue          cell     cell      cell      cell
```

Everything about volume planning is a statement about cells: how many exist, how many candidates each yields, how fast a cell exhausts, and how long before a cell is safe to revisit. Reason for the framing: a cell is the natural unit of both cost (one Apify call) and cooldown (§13, market cap), so making it explicit removes the two biggest planning errors — assuming the base is infinite, and applying cooldowns at the wrong granularity.

### 4.2 Current discovery — **BUILT**

**Source:** Apify `compass/crawler-google-places`, one call per cell, via `agents/finder/index.ts` → `lib/apifyClient.ts`.

**Cell enumeration:** `lib/geoCoverage.ts` expands a metro into constituent localities. It is not PK-hardcoded and contains US examples, but it currently relies on model-generated locality names, which is the weak link — an LLM listing "suburbs of Austin" produces plausible names, some of which are not real places or not distinct markets. Fix in §4.3(8).

**Known ceilings and defects**

| Item | Current | Problem |
|---|---|---|
| Per-run output | `max(10)` at `server.ts:150` | Hard cap in the Zod schema, not env-tunable. This is the binding constraint on volume, and it is one line. |
| Country default | `undefined → 'PK'` | §2.1 defect 2. Silently misroutes the Meta Ad Library query. |
| Cell exhaustion | not tracked | The same cell re-scraped returns the same businesses; without a `cells` table you pay repeatedly for the identical result set. |
| Revisit interval | not modelled | Change detection needs a *deliberate* revisit cadence (§5.5), which requires knowing when a cell was last walked. |

**The supply arithmetic** (all PRIOR until measured): a metro cell for a mid-frequency category yields roughly 60–120 businesses. Applying the funnel in §10.6, expect ~15 sendable per 60 discovered *after* the two repairs, versus ~2 per 60 today. At a 330-send month that is ~1,300 discovered — well inside the Apify budget. **Conclusion that must be restated whenever someone proposes a new source: there is no discovery shortage. There is a retention shortage.**

### 4.3 Future sources, in priority order

Each entry states what **evidence** it adds, because per the strategy spec a source is judged on new evidence, not new businesses.

**The admission test — run before integrating anything.** One hour, 200 records, a single cell. Measure three percentages: (a) records that are businesses not already held; (b) records giving a contact route not already held; (c) records carrying an **evidence type** unavailable elsewhere. **All three below ~15% → reject as clutter.**

| # | Source | Evidence added | Cost | Notes |
|---|---|---|---|---|
| 1 | **Own past scrapes, diffed** | Change signals — the only real "why now" | $0 | §5. Highest leverage, already half-built, no competitor has your history. |
| 2 | **Yelp Fusion** | A second, independent review corpus | Free tier | Overlaps Google ~70–85% on *businesses* (useless for discovery) but lifts the reachability signal from ~10% to ~14–18% of base. Best addition on the list for exactly one reason: more complaint text. |
| 3 | **Meta Ad Library** | Money signal — they are demonstrably buying demand | Free | `lib/signals/metaAdLibrary.ts` exists. Fix the `'PK'` default before trusting one result. |
| 4 | **Companies House (UK)** | Incorporation date + **officer names** | Free | Officer names give you a real human name for the salutation, which is worth more than any enrichment credit. |
| 5 | **US city open data** (NYC, Chicago, LA, SF, Austin) | Business licence issue dates = "just opened" | Free | A licence issued 60 days ago is a change event with a date attached. |
| 6 | **Wayback CDX** | When the site last changed | Free | Converts "your site looks old" (an insult) into "your site last changed in 2019" (a fact). |
| 7 | **PageSpeed Insights** | Third-party-voiced performance facts | Free, quota'd | The value is the *third-party voice*, not the number. "Google rates your mobile site 31" is not your opinion. |
| 8 | **US Census County Business Patterns** | Deterministic city×category enumeration | Free | Replaces LLM-guessed locality names in `lib/geoCoverage.ts` with real establishment counts per NAICS × county. Fixes cell enumeration at the root and tells you a cell's true size before you pay to walk it. |
| 9 | OpenStreetMap / Overpass | Free geographic enumeration | Free | Lower priority; good for cell boundary sanity. |
| 10 | Trustpilot | Third review corpus, UK-weighted | Free tier | Only after Yelp proves the second-corpus thesis. |

**Rejected, with reasons** — record these so they are not re-proposed:

- **Hotfrog** — fails the admission test on all three axes. A few new businesses, no new evidence, high duplicate and staleness rate.
- **Clay** — ~1 credit per record pushes ~$150/mo infrastructure to ~$250/mo to find addresses that are usually in the website footer for $0. Revisit at month 6 if footer coverage measures below 50%.
- **TinyFish** — genuinely useful for the 10–20% of sites that resist parsing. Not now; that 10–20% is not the constraint.
- **BuiltWith** — `lib/signals/adPixelDetection.ts` already detects pixels from raw HTML.

**Free-tier caveat, standing:** several of these allowances changed during 2025 (Google Maps Platform restructured its free tier; Yelp's daily call limit moved). Verify current terms against the provider's own docs before building against any specific number. I could not verify them in-session.

### 4.4 How a new source is integrated

The integration shape is fixed so that adding source #11 costs an adapter and nothing else:

```
   new source
       │
       ▼
  adapters/<source>.ts  ──►  emits RawLeadData[]
       │                      with provenance.provider = '<source>'
       ▼
  agents/finder/index.ts registry  ──►  identity spine (§7) merges by key
       │
       ▼
  lib/signals/<source>Signals.ts  ──►  emits SignalRow[] with source tag
```

**Two rules.** (1) A source never gets its own pipeline stage — it registers as a finder and/or a signal detector. (2) Per Law 4, a source may add a lead or add evidence; it may never veto a lead that another source found.

### 4.5 The eleven doors

A **door** is the observation you open with. All doors lead to the same product. This list is the enumeration `OfferStrategy.door` must select from, ordered by PRIOR reply strength.

| # | Door | Observable from | Detectability |
|---|---|---|---|
| 1 | Customer publicly said nobody answered | Google/Yelp review text | **S0, free** — the winner |
| 2 | Running paid ads with no booking path | Meta Ad Library + enrichment | S1 |
| 3 | Paying an aggregator (Booksy/Angi/Thumbtack/ZocDoc) | Enrichment link detection | S0 — highest supply |
| 4 | Rating declined recently | Change detection | S0 given history |
| 5 | New complaint theme appeared | Change detection | S0 given history |
| 6 | Website recently broke or disappeared | Change detection | S0 given history |
| 7 | Hiring front-desk/reception staff | Enrichment careers text | S1 |
| 8 | Just opened / newly licensed | City open data, Companies House | S1 |
| 9 | Review velocity stalled vs cohort | Cohort benchmark | S0 |
| 10 | Mobile site materially broken | Visual audit, PageSpeed | S1 |
| 11 | Site unchanged for years | Wayback CDX | S1 |

**Doors 4, 5 and 6 are change signals** and are the only ones that answer "why are you emailing me today?" with a date. That is why §5 matters more than any new source.

---

## §5 — The change-detection subsystem

**State: BUILT and scheduled. Consumption: ZERO.** I previously reported this as absent. That was wrong, and the correction matters because the remaining work is much smaller than I said.

### 5.1 What exists

| Component | Location | State |
|---|---|---|
| `temporal_snapshots` table | `server/db/schema.ts:291` | BUILT — `(id, leadId, capturedAt, source, facts jsonb)`, indexed on `(leadId, capturedAt)` |
| `temporal_triggers` table | `server/db/schema.ts:301` | BUILT — `(id, leadId, type, previousValue, currentValue, confidence, detectedAt, expiresAt, evidence, status)`, indexed on `(leadId, status, detectedAt)` |
| Diff engine | `lib/temporalMonitoring.ts:78-119` | BUILT — 11 trigger types |
| Persistence | `database.ts:2664/2679/2694/2708` — `saveTemporalSnapshot`, `getLatestTemporalSnapshot`, `createTemporalTrigger`, `listTemporalTriggers` | BUILT |
| Manual endpoint | `server.ts:786-798` | BUILT |
| Scheduled loop | `server.ts:1785-1797`, interval from `TEMPORAL_MONITOR_BATCH_SIZE` and `monitorIntervalHours` | BUILT |
| Read path | `server.ts:672/741` → lead detail `temporal: { latestSnapshot, triggers }` | BUILT |

The trigger schema is genuinely well designed. `previousValue` + `currentValue` + `evidence` + `expiresAt` is exactly the right shape: it gives you the before/after pair the email needs, the citation Law 5 demands, and an expiry so a stale "why now" cannot be used as if it were fresh.

### 5.2 The eleven trigger types — **BUILT**

From `lib/temporalMonitoring.ts:80-118`, with the confidence each is assigned:

| Trigger | Condition | Confidence |
|---|---|---|
| `website_recently_disappeared` | `exists` → `inaccessible`/`none` | 0.90 |
| `website_recently_launched` | `none` → `exists` | 0.84 |
| `website_recently_reappeared` | `inaccessible` → `exists` | 0.88 |
| `website_quality_declined` | quality ordinal worsened | 0.72 |
| `website_quality_changed` | quality ordinal improved | 0.72 |
| `review_volume_increased` | +5 or more reviews | 0.80 |
| `rating_declined` | −0.2 stars or more | 0.84 |
| `new_negative_review` | new review with complaint language | 0.76 |
| `new_review_complaint_theme` | theme appears for the first time, count ≥2 | 0.78 |
| `review_complaint_theme_increased` | existing theme +2 | 0.74 |
| `new_reviews_observed` | new reviews, none negative | 0.70 |
| `new_hiring_signal` | `hiringSignal` false → true | 0.82 |

Note `new_review_complaint_theme` — this is door #5, and because `reviewThemeCounts` includes `unanswered_phone` from `lib/reviewIntelligence.ts:6`, the system **can already detect "a customer newly complained about not being able to reach them."** That is the highest-value event in the whole design, and it is currently written to a table and then ignored.

### 5.3 The gap — precisely stated

`grep` across `agents/`, `lib/progressiveQualification.ts`, `lib/scoring*` and `orchestrator/` for any reference to temporal triggers returns **nothing**. So:

- Triggers do not affect **scoring** — a lead with a fresh `rating_declined` scores identically to one without.
- Triggers do not affect **send order** — no recency-of-event ordering exists.
- Triggers do not reach **drafting** — the copy cannot say "your rating dropped 0.4 stars last month," which is the single most compelling opening line the system is capable of producing.
- Triggers do not create **re-entry** — a `Nurture` lead that suddenly acquires a trigger is not promoted.

### 5.4 What to build — the four connections

**(1) Trigger → signal.** After monitoring, convert active, unexpired triggers into `lead_signals` rows so they flow through the normal scoring path:

```ts
// SPEC-ONLY — lib/signals/changeSignals.ts
export function triggersToSignals(triggers: TemporalTrigger[], now = Date.now()): SignalRow[] {
  return triggers
    .filter(t => t.status === 'active' && Date.parse(t.expiresAt) > now)
    .map(t => ({
      signalId: `change:${t.type}`,
      kind: 'change' as const,                 // vs 'state' — see §9.1
      weight: CHANGE_WEIGHTS[t.type] ?? 20,
      confidence: t.confidence,
      observedAt: t.detectedAt,
      expiresAt: t.expiresAt,
      evidence: t.evidence,
      previousValue: t.previousValue,
      currentValue: t.currentValue,
    }));
}
```

**(2) Signal → score.** Change signals enter `pain_evidence` (§11.2) with a **freshness multiplier**, because a change signal's entire value is its recency:

```
freshness = clamp(1 - (daysSinceDetected / 45), 0.2, 1.0)
effectiveWeight = weight × confidence × freshness
```
Reason for 45 days: PRIOR. A rating drop is conversation-worthy for about six weeks and becomes "old news you noticed late" after that. Correct this from reply data.

**(3) Signal → send order.** A lead with any change signal whose `freshness > 0.6` jumps the queue within its disposition band. Reason: perishability. The window is the asset.

**(4) Trigger → drafting evidence.** Pass `previousValue`/`currentValue` into the drafting EVIDENCE block so the copy can state the delta with a citation. This is the only place in the system where a specific number is both true and provable, which matters because `containsUnsupportedClaim` strips unsupported figures (§14.3).

### 5.5 Two design defects in the monitor itself

**Defect A — it monitors leads, not cells.** `db.listLeadsDueForTemporalMonitoring(limit)` selects existing P1/P2 leads. That detects change on businesses you already like. It does **not** detect change on the ~85% you deprioritized — which is where the money is, because a `Nurture` lead acquiring a fresh complaint theme is precisely the lead you want to promote. **Fix: monitor the full identity table on a slower cadence, prioritized by `(disposition, daysSinceLastCheck)`, not by priority band alone.**

**Defect B — it re-scrapes reviews via Apify on every pass** (`runGoogleReviewsRefresh`, `lib/temporalMonitoring.ts:136-150`). That is Stage 2 money spent on a Stage 0 question. At 25 leads per interval this is affordable; at full-table coverage it is not. **Fix: two-speed monitoring. Cheap pass (website inspect + Places basic fields) weekly across everything; expensive pass (full review refresh) only for leads that the cheap pass flagged, or that are queued to send within 7 days.**

### 5.6 Why this is the highest-leverage remaining work after sending

Three reasons, in order. It is the only source of a defensible "why now," and "why now" is the difference between an email that reads as research and one that reads as a list purchase. It is free — it uses history you already paid for. And no competitor can replicate it without your scrape archive, which makes it the one durable advantage in the design.

---

## §6 — The tool ledger

Every external dependency, its stage, its cost, and — most importantly — **what happens when it fails**. Reason for the last column: an unhandled provider failure that silently returns empty is indistinguishable from a true negative, which violates Law 2 at the infrastructure level.

### 6.1 Stage 0 — free, local, already in hand

| Tool | Used for | Failure behavior required |
|---|---|---|
| Postgres + Drizzle | The spine | Hard fail the run. Never degrade to memory fallback in production — `database.ts` has a `memoryFallback` path that will silently lose snapshots. |
| `lib/reviewIntelligence.ts` | Theme extraction from review text (regex) | Deterministic; cannot fail. |
| `lib/signals/reviewSignals.ts` | Review-derived signals | — |
| `lib/signals/cohortBenchmark.ts` | City×category medians | If cohort N < 8, mark cohort `unknown` and skip relative signals. Do **not** compare against a median of three. |
| `lib/signals/placeStatus.ts` | Open/closed normalization | — |
| `lib/eligibilityPolicy.ts` | Hard filters | — |
| `lib/signals/adPixelDetection.ts` | Pixel/tech detection from stored HTML | Absence ⇒ `unknown`, not `false`. |

### 6.2 Stage 1 — free external, quota-limited, or local compute

| Tool | Used for | Quota | Failure behavior required |
|---|---|---|---|
| Playwright / Chromium | Fetch, screenshot, DOM | Local CPU | Timeout ⇒ `websiteExistenceStatus: 'inaccessible'`. **Never `'none'`.** |
| Gemini `CHEAP` tier | Extraction, classification | Token budget | Retry once with the parse error; then soft-fail the lead. |
| Gemini `SMART` tier | Analysis, copy, arbitration | Token budget | Same. |
| PageSpeed Insights | Third-party perf facts | Daily quota | Quota exhausted ⇒ signal `unknown`. Queue for tomorrow; do not block the lead. |
| Meta Ad Library | Money signal | Free, rate-limited | **Must log the country actually queried.** Currently defaults to `'PK'` (`metaAdLibrary.ts:185`). |
| Yelp Fusion *(future)* | Second review corpus | Daily call cap | Independent corpus — a Yelp miss must not downgrade a Google-derived signal. |
| Companies House *(future)* | Officer names, incorporation | Free | — |
| Wayback CDX *(future)* | Last site change | Free | — |
| Census CBP *(future)* | Cell enumeration | Free, bulk | Cache locally; it changes annually. |

### 6.3 Stage 2 — metered, real money

| Tool | Used for | Cost shape | Guardrail required |
|---|---|---|---|
| **Apify** `compass/crawler-google-places` | Discovery | Per-result | Per-run and per-day caps; write `cost_ledger` before the call resolves, not after. |
| **Apify** Google Reviews refresh | Change monitoring | Per-result | §5.5 defect B — gate behind the cheap pass. |
| **Snov / Hunter** | Email discovery | Per-lookup credit | Only for leads already `pursue` **and** above the score threshold. Never for the whole batch. |
| **ZeroBounce** | Email verification | Per-credit | Default 100/mo is env-overridable; +2,000 ≈ $16. Not a real constraint. Verify only C1/C2 candidates. |
| **Veriphone / Twilio Lookup** | Phone validation | Per-lookup | Lookup only. No calls, no SMS from this system today. |
| Email sending provider | Sending | Per-mailbox/month | §15. Does not exist yet. |

### 6.4 The spend-order invariant

**Every rejection rule must run at the earliest stage that can evaluate it.** The one currently violating this is the market cap (`runOrchestrator.ts:2173-2201`), which sits under the comment `// 5. CONTACT-VERIFIED CHANNEL SELECTION (B5)` — after enrichment, intelligence, scoring and arbitration. So the system pays for Playwright, four LLM calls, and possibly a Snov credit, and *then* refuses the lead because its city is at cap.

**Fix, and it is a move not a rewrite:** evaluate the cap immediately after identity resolution, at Stage 0. The cap needs only `(city, category, last-90-days count)` — all of which are known before a single external call.

While moving it, fix the granularity: `MARKET_MAX_RECENT_OUTREACH || 10` is **per city**. At 10 per city per 90 days, a 330-send month requires ~99 distinct cities and a 1,500-send month requires ~450 — against roughly 340 US metros above 100k population. The cap is arithmetically incompatible with the plan. **Make it per `(city × category)` at ~75**, which is both defensible as an anti-saturation measure and reachable.

### 6.5 Cost accounting

`cost_ledger` (`schema.ts:250`) is the single source of truth for spend. Rules: one row per external call, written with the intended cost *before* the call and reconciled after; every row carries `runId`, `leadId` (nullable for run-level costs), `provider`, `units`, `unitCostUsd`, `stage`. Reason: cost-per-sendable-lead and cost-per-reply are the two numbers that decide whether the business works, and neither is computable from provider invoices alone.

---

## §7 — The identity spine

This is the most under-appreciated component in the system. Everything durable depends on it: dedupe, change detection, suppression, and multi-source merging. **BUILT** at `schema.ts:201` as `lead_identities`.

### 7.1 What it stores

```
lead_identities
  id
  normalizedName          ─┐
  city                     ├─ the match key
  lat, lon (numeric text)  │
  category                ─┘
  firstSeenPlaceId
  allKnownPlaceIds   jsonb[]   ← Google can issue multiple place IDs per business
  knownWebsites      jsonb[]
  knownPhones        jsonb[]
  knownSocialHandles jsonb[]
  knownAddresses     jsonb[]
  possibleDuplicateUnresolved  bool
  duplicateResolution          'unresolved' | ...
  duplicateResolutionReason
  createdAt, updatedAt
  INDEX (normalizedName, city)
  INDEX (possibleDuplicateUnresolved, duplicateResolution)
```

Two details worth preserving deliberately. `lat`/`lon` are stored as **numeric text**, not float — correct, because float round-tripping breaks exact-match dedupe. And `possibleDuplicateUnresolved` is a first-class *unresolved* state rather than a forced binary — that is Law 2 applied to identity, and it is why ambiguous duplicates can be reviewed instead of silently merged or silently duplicated.

### 7.2 Key derivation

Matching runs cheapest-first and stops at the first confident match:

| Tier | Test | Confidence |
|---|---|---|
| 1 | `placeId ∈ allKnownPlaceIds` | Exact |
| 2 | normalized website domain ∈ `knownWebsites` | Exact |
| 3 | E.164 phone ∈ `knownPhones` | Exact |
| 4 | `normalizedName` + `city` equal, and haversine distance < 150 m | High |
| 5 | `normalizedName` + `city` equal, distance 150 m – 2 km | **Ambiguous → `possibleDuplicateUnresolved = true`** |
| 6 | fuzzy name ≥ 0.92 + same city + same category | Ambiguous → same |
| — | none | New identity |

**Normalization rules for `normalizedName`:** lowercase; strip diacritics; strip legal suffixes (`llc`, `inc`, `ltd`, `co`, `pllc`, `pc`); strip punctuation; collapse whitespace; **do not** strip category words (removing "dental" from "Dental Studio" collides distinct businesses).

**Website normalization:** registrable domain only — drop scheme, `www`, path, query, and trailing dot. `https://www.foo.com/contact?x=1` and `http://foo.com` are the same key.

**Phone normalization:** E.164 with the country from the identity's city, not from the request. Reason: a US grid walk with a stray `country: undefined` must not produce Pakistani phone parsing — the same class of bug as §2.1 defect 2.

### 7.3 Rules

**Never delete an identity.** Suppression, rejection, and duplication are all *states*. Reason: a deleted identity is re-discovered on the next grid walk and re-paid for, and worse, a suppressed contact can be re-emailed — which is the one mistake with legal weight.

**Merging is additive.** Merging two identities unions all `known*` arrays and preserves both place IDs. Never overwrite; a business that changed phone numbers is a *change signal*, and discarding the old value destroys the signal.

**The identity, not the lead, is the unit of history.** A `leads` row is one observation of an identity at one time. Snapshots and triggers hang off the lead today (`temporal_snapshots.leadId`), which works only while one identity has one lead. **SPEC-ONLY fix: add `identityId` to `temporal_snapshots` and `temporal_triggers`** so change history survives re-discovery across runs. Without this, a business re-found in a later run starts its history from zero and its change signals silently vanish.

---

## §8 — End-to-end data flow

### 8.1 The tables and what each is for

The spine is 33 tables. Grouped by role, because the grouping is the architecture:

**Acquisition core**

| Table | Role |
|---|---|
| `runs` | One grid-walk execution. Carries `category`, `city`, `country`, `limit`, `mode`, status. |
| `leads` | One observation of a business in one run. **Not** the durable entity. |
| `lead_identities` | The durable entity (§7). |
| `lead_truth_claims` | **The evidence store.** See §8.2 — this is the best-designed table in the repo. |
| `lead_signals` | Scored, weighted interpretations of evidence. |
| `offer_assessments` | Door + proof spec + money/pain scores + `gateResults` + confidence. |
| `lead_status_transitions` | Append-only audit of every state change. |
| `outreach_attempts` | One row per touch attempted. |
| `lead_suppressions` | Do-not-contact. Consulted at eligibility. |
| `route_outcome_logs` | Which contact route was tried and what happened. |
| `trace_events` | Per-agent execution log for the operator console. |
| `cost_ledger` | Every metered call. |

**Change detection** — `temporal_snapshots`, `temporal_triggers` (§5).

**Artifacts** — `demo_agents`, `proof_assets`, `case_study_snippets`.

**Learning** — `calibration_reports`, `signal_weight_overrides`.

**Delivery engine (Engine B)** — `clients`, `client_channels`, `client_services`, `client_resources`, `client_knowledge`, `conversations`, `messages`, `bookings`, `inbound_events`, `escalations`, `review_requests`, `review_responses`, `campaigns`, `campaign_recipients`.

### 8.2 `lead_truth_claims` — the evidence contract

This table already implements Laws 2 and 5 correctly and should be treated as the model for anything new:

```
lead_truth_claims
  domain            e.g. 'website' | 'reviews' | 'ads' | 'contact'
  predicate         e.g. 'has_booking_path'
  value / valueType structured
  polarity          positive | negative | neutral   ← Law 2 lives here
  sourceKind        how we know
  sourceUrl         where
  locator           the exact selector / quote offset  ← Law 5 lives here
  observedAt        when the fact was true
  retrievedAt       when we looked
  observation       human-readable sentence
  confidenceLevel   + confidenceScore
  detector          which code produced it
  contentTrust      how much we trust the source
  expiresAt         when it must be re-checked
  status            active | superseded | ...
```

Four properties worth naming so they are not lost in a future refactor. `polarity` separate from `value` means "we checked and there is no booking path" is storable as distinct from "we did not check." `locator` is what makes a claim quotable in an email. `observedAt` separate from `retrievedAt` is what makes change detection sound — you can tell "this became true recently" from "we noticed recently." And `expiresAt` + `status` mean a claim decays rather than lying forever.

**Rule: every signal must reference the claims it was derived from** via `lead_signals.truthClaimIds`. A signal with an empty `truthClaimIds` is unciteable and must not be usable by drafting.

### 8.3 The write sequence for one lead

```
 1. runs INSERT                                  (status running)
 2. Apify call ──► cost_ledger INSERT
 3. for each raw record:
      identity resolve ──► lead_identities INSERT or UPDATE (union arrays)
      leads INSERT                               (status discovered)
      lead_status_transitions INSERT
 4. eligibility  ──► pass:  status → eligible
                     fail:  status → rejected  + transition row (terminal)
 5. ⚠ MOVE HERE: market cap check   (currently at step 12)
 6. cohort benchmark (in-memory, per cell, cached for the run)
 7. enrichment ──► lead_truth_claims INSERT × n
                   trace_events INSERT
 8. signal harvest, local pass ──► lead_signals INSERT × n
 9. signal harvest, re-derive with verified data
      ──► sets lead_signals.corroborated where 2+ sources agree
10. money/pain gates ──► offer_assessments INSERT (gateResults)
      ⚠ currently: fail → status rejected. MUST become disposition = Nurture.
11. buyer intelligence (LLM)  ──► trace_events, claims
12. offer strategy (LLM)      ──► offer_assessments UPDATE (door, confidence)
13. contact discovery ──► route_outcome_logs, cost_ledger
14. scoring (deterministic)   ──► leads UPDATE (dimensions, priority)
15. arbiter (LLM, blind)      ──► trace_events + disagreement flag
16. artifact build ──► proof_assets INSERT, demo_agents INSERT
17. drafting (LLM) ──► outreach_attempts INSERT (status draft)
18. human approval ──► status → approved
19. send ──► outreach_attempts UPDATE (provider id, status queued→sent)
20. webhooks ──► outreach_attempts UPDATE (delivered/bounced/complained)
21. reply ──► conversations/messages, reply classification, SLA clock
22. outcome ──► route_outcome_logs, feeds calibration_reports
```

Steps 20 and 21 do not exist. Step 19 cannot execute. Step 10 is wrong. Step 5 is in the wrong place.

### 8.4 Idempotency and resumption

**Every stage must be re-runnable without duplicating rows.** The mechanism is a deterministic ID per `(leadId, stage, runId)` so a re-run upserts rather than inserts. Reason: runs will be interrupted — by a provider timeout, a process restart, a rate limit — and a pipeline that cannot resume forces you to re-pay Stage 2 costs for work already done.

**Checkpointing:** `leads.status` plus `lead_status_transitions` is the resume cursor. On restart, a run reloads its leads and resumes each at the stage implied by its status. This mostly works today via `executeRunPipeline` (`runOrchestrator.ts:536/559`); what is missing is a stage marker fine-grained enough to distinguish "enriched but not harvested" from "enriched and harvested."

**SPEC-ONLY:** add `leads.pipelineStage text` updated after every stage, with an index on `(runId, pipelineStage)`.

### 8.5 Caching and TTLs

| Data | TTL | Reason |
|---|---|---|
| Enrichment HTML + screenshot | 30 days | Sites change slowly; re-fetch is Playwright CPU, not money, so the TTL is about freshness not cost. |
| Places verification | 14 days | Ratings and status move. |
| Review corpus | 7 days for P1/P2, 30 days otherwise | This is a metered Apify call — the two-speed rule from §5.5. |
| Email verification | 90 days | ZeroBounce results are stable; re-verifying is money for nothing. |
| Cohort benchmark | per run | Cheap to recompute, must be internally consistent within a run. |
| Meta Ad Library | 7 days | Ad activity is the money signal and it turns over fast. |
| PageSpeed | 30 days | — |

**Cache misses must be recorded as `unknown`, never as absence.** A cache miss on "do they run ads" is not "they do not run ads."

### 8.6 Where the near-miss pool sits — **BUILT**

`runOrchestrator.ts:907-912` filters candidates with `yieldAssessment?.yieldBand === 'near_miss'` and merges them back into `candidateProcessingList`. This is the right instinct and it is already working: leads that narrowly fail a threshold get reconsidered instead of discarded. Extend the same pattern to gate failures (§10.5) rather than inventing a second mechanism.

---

## §9 — The signal catalog

### 9.1 Signal anatomy

The `HarvestedSignal` contract (`src/types.ts:1370-1384`) is sound:

```ts
{
  kind: 'money' | 'pain',      // ⚠ needs a third: 'change'
  type: MoneySignalType | PainSignalType,
  strength: 'strong' | 'medium' | 'weak',
  weight: number,              // contribution to moneyScore/painScore
  detail: string,              // shown to the operator verbatim
  value?: unknown,             // structured, e.g. { activeAdCount: 4 }
  source: 'local_html' | 'apify_ad_library' | 'meta_ad_library_api'
        | 'places_api' | 'psi_api' | 'apify_maps' | 'apify_instagram'
        | 'apify_facebook' | 'instaloader' | 'cohort' | 'operator',
  sourceUrl?: string | null,
  observedAt: string,
  corroborated: boolean,       // ≥2 independent sources agree
  truthClaimIds?: string[]
}
```

**The missing third kind.** Signals are currently `money` or `pain` — both **state** signals, describing how a business *is*. Change signals describe what *happened*, and they behave differently: they decay fast, they carry a before/after pair, and they justify timing rather than fit. They must not be blended into `painScore`, because a decayed change signal would then permanently inflate pain. **Add `kind: 'change'` with its own accumulator and the freshness multiplier from §5.4.**

### 9.2 Money signals — **BUILT**

Money signals answer one question: *is there evidence this business already spends money to get customers?* Reason this matters more than size: a business that buys demand has a validated budget and a comparison price, which makes it a shorter sale than a bigger business that has never bought anything.

| Type | Evidence | Stage | Notes |
|---|---|---|---|
| `meta_sustained_ads` | Ads running ≥ N days | S1 | Strongest — sustained spend, not a trial |
| `meta_active_ads` | Any active ad | S1 | |
| `google_ads_pixel` | gtag/AdWords remarketing tag | S0 | Free, from stored HTML |
| `meta_pixel` | fbq init | S0 | |
| `tiktok_pixel` | TikTok pixel | S0 | |
| `booking_saas` | Booking platform embedded | S0 | Paying for software already |
| `ecommerce_platform` | Shopify/Woo/etc. | S0 | |
| `aggregator_listing` | Booksy/Angi/Thumbtack/ZocDoc | S0 | **Door #3, highest supply** |
| `multi_branch` | Multiple locations | S0 | |
| `hiring_signal` | Careers/hiring language | S1 | Spending on headcount |
| `review_velocity_positive` | Accelerating reviews | S0* | **Currently dead — see 9.5** |
| `boosted_social_posts` | Paid social markers | S1 | |
| `follower_scale` | Audience above cohort | S1 | Weakest |
| `analytics_only` | GA present, no ad tech | S0 | Marginal — treat as weak |

### 9.3 Pain signals — **BUILT**, with the most important one absent

| Type | Weight | Evidence | Notes |
|---|---|---|---|
| `recent_negative_trend` | 40 | Negative review pattern | Highest weight, correctly |
| `unanswered_negative_reviews` | 30 | Negative reviews with no owner reply | **Naming trap — see below** |
| `rating_below_threshold` | 30 | Rating under cohort floor | |
| `low_review_volume_vs_cohort` | 25 | Below cohort median | Requires cohort N ≥ 8 |
| `stalled_review_velocity` | 20 | No recent reviews | |
| `ads_to_weak_landing` | — | Ads + no booking path | Door #2 |
| `no_booking_capability` | — | No booking path found | Core product hypothesis |
| `no_website_or_dead` | — | `websiteExistenceStatus ≠ exists` | Must respect the tri-state |
| `missing_response_badge` | — | No responsiveness indicator | |
| `unanswered_price_comments` | — | Social comments unanswered | PK/Gulf-weighted |
| `dm_to_order_language` | — | "DM to order" | PK/Gulf-weighted |
| `wa_link_in_bio` | — | WhatsApp as the funnel | PK/Gulf-weighted |
| `demo_viewed` | — | Prospect opened the artifact | **Engagement fed back as signal — excellent** |
| `demo_engaged` | — | Interacted with the demo | |
| `demo_booking_intent` | — | Tried to book in the demo | Strongest buying signal in the system |

**The naming trap, restated because it will cause a wrong decision otherwise.** `unanswered_negative_reviews` means *the owner did not reply to a review*. That is marketing hygiene. It is **not** the strategy spec's winning signal, which is *a customer publicly stated they could not reach the business*. The second is felt pain in the customer's own voice; the first is an observation about the owner's social media habits.

**SPEC-ONLY, highest-value signal addition in the document:**

```ts
{
  kind: 'pain',
  type: 'customer_reported_unreachable',   // add to PainSignalType
  weight: 45,                              // above recent_negative_trend
  strength: 'strong',
  source: 'apify_maps',                    // or yelp_fusion later
  detail: 'A customer stated in a public review that they could not reach the business.',
  value: { quote: string, reviewDate: string, theme: 'unanswered_phone' },
  truthClaimIds: [/* the review claim with locator = quote offset */]
}
```

The detector already exists — `lib/reviewIntelligence.ts:6`, theme `unanswered_phone`, pattern `/phone|call|voicemail|never answer|no answer|couldn't reach|didn't pick up/i`. It is currently read only at `agents/buyerIntelligence/index.ts:280` for narrative. **The work is wiring, not detection.** Weight 45 is a PRIOR justified by three properties: the pain is already felt, the voice is the customer's not ours, and it is provable in five seconds by quoting the review back.

**Three engagement signals deserve a note.** `demo_viewed`, `demo_engaged`, `demo_booking_intent` mean artifact interaction re-enters the scoring loop as evidence. That is the strategy spec's "optimize artifact view rate, not reply rate" implemented in the data model, and it is the most forward-looking thing in the repo. Make sure these survive any scoring refactor.

### 9.4 Corroboration — **BUILT correctly**

`lib/signals/moneyPainGates.ts:72-88`:

```ts
const moneyPassed = moneyThresholdMet && moneyHasSignal;
// corroboration only attaches UNCORROBORATED_REASON — a soft downgrade
```

This is Law 4 correctly implemented: an uncorroborated signal still counts, it just counts less. The earlier version required two independent sources before a money signal was admissible, which meant no money signal was ever admissible. Do not regress this.

The two-pass harvest (`signalHarvester.ts:292` local, `:305` re-derived with verified Places data) is how corroboration is earned: the same signal type derived from two different sources sets `corroborated: true`.

### 9.5 Two dead signals

**`review_velocity_positive` can never fire.** `lib/signals/reviewSignals.ts:26` declares `temporalReviewCounts?: number[]` and line 100 reads it, but `buildReviewInput` (`signalHarvester.ts:250-263`) never passes it — it passes `enrichment`, `place`, `cohort`, `reviewSnippets`, `daysSinceLastReview`, `sourceUrl` and nothing else. **Fix: `temporal_snapshots` already stores `reviewCount` per capture, so pass the last N snapshot counts. One line in `buildReviewInput`, and a dead signal comes alive using data you already collect.**

**`customer_reported_unreachable` does not exist** (§9.3).

### 9.6 Per-signal emission counts — **SPEC-ONLY**, and it is a diagnostic, not a feature

A dashboard panel: for each signal type, count of emissions in the last 30 days, plus its distribution across dispositions and its correlation with replies once replies exist.

Reason this is non-negotiable: the money/pain subsystem sat orphaned and executing zero times for months, and nobody noticed, because nothing displayed "this signal has fired 0 times." A signal with zero emissions is either dead code or a broken detector, and both are invisible without this panel. `lead_signals` is already indexed on `(runId, signalType)` and `(mode, kind)`, so the query is cheap.

---

## §10 — Gates, tri-state encoding, and dispositions

### 10.1 The money gate — **BUILT**

**Question:** is there evidence of spend? **Implementation:** `moneyPassed = moneyThresholdMet && moneyHasSignal` — both a score threshold and at least one concrete signal. Requiring both is right: a score assembled from three weak signals should not pass as "they spend money."

### 10.2 The pain gate — **BUILT**

**Question:** is there evidence of a problem our product addresses? `painScore` sums across all pain types, which means a US SMB with a website but no booking path does clear the gate — an earlier concern of mine that turned out to be wrong.

### 10.3 The failure mode that must change — **DEFECT**

`runOrchestrator.ts:1602-1625`: on gate failure the system sets `verdict: 'deprioritize'`, then calls `updateLeadStatusChecked(leadId, 'rejected', ...)` and increments `avoidedCount`.

**`deprioritize` and `rejected` are not the same word and must not share an implementation.** Per §2.3, the only legitimate terminal rejections are hard facts. "We found no money signal" is not a fact about the business; it is a fact about our observation. Reason this is the single largest funnel leak: the loss map from 60 discovered runs 60 → 40 (identity, −33%, normal) → 20 (contact route, −50%, recoverable) → 2 (pain gate, −90%). Fixing the last two stages yields ~15 sendable from the same 60 instead of 2 — **3.8× better than doubling discovery, for $0.**

**Fix:** gate failure sets `disposition = 'nurture'` with `nurtureReason = 'no_money_signal_observed'`, and the lead remains eligible for re-entry when change detection or a new source produces evidence. The near-miss mechanism at `runOrchestrator.ts:907-912` is the pattern to reuse.

To be precise about what happens today, because it is better than "deleted": gate-failed and unverified-email leads route to `buildManualOutreachAsset` and land in `awaiting_approval` or `qualified_no_contact`. Those are real, revisitable states. The problem is narrower than data loss — it is that `rejected` is applied where `nurture` belongs, and `rejected` leads are excluded from re-entry.

### 10.4 Tri-state encoding — the implementation of Law 2

Every observable fact carries three parts, not one:

```ts
type Observation<T> = {
  value: T | null;
  state: 'observed_true' | 'observed_false' | 'not_observed' | 'observation_failed';
  checkedAt: string | null;
  detector: string | null;
};
```

Four states, not three, and the fourth matters. `not_observed` means we never looked. `observation_failed` means we looked and the attempt broke — a Playwright timeout, a quota exhaustion, a 403. These must be distinguishable because `observation_failed` is *retryable* and `not_observed` is *schedulable*, and neither is evidence.

**Enforcement rule:** any code that reads a fact must handle all four states explicitly. A truthiness test (`if (lead.hasBookingPath)`) collapses three of the four into `false`, which is exactly the bug pattern that produced the 90% pain-gate loss. `lead_truth_claims.polarity` + `status` already model this in the database; the gap is in the TypeScript read paths.

### 10.5 The four dispositions — **SPEC-ONLY**

Replace the pass/fail gate with four outcomes.

| Disposition | Meaning | Entry condition | Action |
|---|---|---|---|
| **Hot** | Strong felt-pain evidence, money evidence, contactable at C1–C2, fresh change signal | all four | Send this week, top of queue |
| **Warm** | Good evidence, contactable, no fresh change event | pain + contact, money soft | Send in normal rotation |
| **Nurture** | Something is unknown, not negative | any `not_observed` on a required dimension | Re-check on the monitoring cadence; promote on new evidence |
| **Reject** | A hard fact from the §2.3 list | closed / duplicate / wrong geo / wrong category / suppressed / scorched-earth | Terminal, never revisited |

**The core principle, stated as a rule for reviewers:** if a proposed rejection reason begins with the words "we could not find," it is a Nurture, not a Reject.

**Re-entry:** a Nurture lead is promoted when (a) a change trigger fires, (b) a new source supplies the missing dimension, or (c) an operator overrides. Re-entry is the mechanism that makes the whole nurture concept pay — without it, Nurture is a politer name for a graveyard.

### 10.6 The repaired funnel — the arithmetic that justifies all of §10

| Stage | Today | With §10 fixes | Change |
|---|---|---|---|
| Discovered | 60 | 60 | — |
| Identity resolved | 40 | 40 | keep the −33%, it is normal |
| Contact route found | 20 | 32 | ladder replaces binary (§11.4) |
| Passed gates | 2 | 15 | nurture replaces reject |
| **Sendable** | **2** | **15** | **7.5×** |

And at 15/60 yield, a 330-send month needs roughly 1,300 discovered — against an Apify budget that supports many times that. **This is why "add another data source" is the wrong answer to "I need more leads," and why it will keep being the wrong answer until the sendable yield is measured above 20%.**

---

## §11 — The scoring model

### 11.0 Correction to §2.8

Scoring is **not** deterministic. `runScoringAgent` (`agents/scoring/index.ts:174`) is an LLM call that produces seven dimension scores under a `Type.INTEGER` response schema, which are then clamped, ceilinged and capped by deterministic code. That is a legitimate Law 1 pattern — model proposes, rules dispose — and it is better built than I first described. What follows documents it accurately before proposing the change.

### 11.1 The current model — **BUILT**

**Seven dimensions, LLM-scored, deterministically clamped** (`agents/scoring/index.ts:423-429`):

| Dimension | Max | What it measures |
|---|---|---|
| `websiteOpportunity` | 25 | Gap between current web presence and what the product needs |
| `commercialValue` | 20 | Size of the opportunity |
| `abilityToPay` | 15 | Evidence they can afford it |
| `buyingIntentTiming` | 15 | Why now |
| `reachability` | 10 | Can we reach the business at all |
| `decisionMakerAccess` | 10 | Can we reach the person who decides |
| `serviceFit` | 5 | Does our product actually solve it |
| **Total** | **100** | |

**Evidence confidence is separately and genuinely rule-based** (`calculateEvidenceConfidence`, `agents/scoring/index.ts:68`, explicitly commented "immune to model hallucinations"). It awards up to 25 for a verified website, 20 for a verified *absence* of website, 20 (+5 for a WhatsApp CTA) for a valid phone, and 15–25 for reputation depth, with a deliberate carve-out: `js_rendered_uncertain` and `inaccessible` award **zero** website confidence rather than being treated as absence. That carve-out is Law 2 implemented correctly, by hand, in the right place. Preserve it through any refactor.

**Deterministic guardrails layered on top:** `applyVisualWebsiteQuality` (`scoring.ts:30`) caps the website dimension at 25 and can pull it down for a visibly broken site; `computeEvidenceTier` (`:140`) buckets confidence; `applyEvidenceQualityCeilings` (`arbiter.ts:147`) prevents a dimension from exceeding what the evidence supports; `applyScoreCap` (`lib/scoringGuardrails.ts:123`) caps the total; `computeWeightedTotal` (`lib/scoringMath.ts:19`) applies per-industry weights from `industryProfiles.ts`.

**Priority mapping — fully deterministic** (`calculateSalesPriority`, `scoring.ts:151`):

```
REJECT   if isDisqualified || score < minViableScore
P1       if score >= 75 && confidence >= 60
P2       if score >= 60 && confidence >= 50
P3       if score >= 45 || (score >= 75 && confidence < 60)
P4       otherwise
```

Note the third clause: a high score with low confidence lands in P3, not P1. That is a well-judged rule — it says "this looks great but we cannot back it up," which is exactly the right treatment. `minViableScore` is per-industry (`industryProfiles.ts:15`, e.g. 50 for urgent high-ticket, 55 elsewhere) falling back to `REJECT_BELOW_SCORE`.

### 11.2 The problem with a total — and the four-dimension replacement (**SPEC-ONLY**)

Summing seven dimensions into one 0–100 number destroys the information needed to route the lead. Consider two leads that both total 62:

| | Lead A | Lead B |
|---|---|---|
| Pain evidence | very strong (a customer publicly said nobody answers) | weak |
| Commercial fit | modest | strong |
| Contactability | none found | verified owner email |
| Total | **62** | **62** |

These require opposite actions. Lead A should go to contact discovery and then straight to the top of the send queue. Lead B should be nurtured until real pain evidence appears, because emailing it produces a polite "no thanks" that burns the address. A single total cannot express that, so the system treats them identically.

**The replacement: four independent dimensions that are never summed.**

| Dimension | 0–100 | Composed from | Answers |
|---|---|---|---|
| `identityConfidence` | | identity tier (§7.2), evidence confidence, cohort N | Is this a real, correctly-identified business? |
| `commercialFit` | | commercialValue, abilityToPay, serviceFit, the one-extra-customer test | Can they pay, and is our product right? |
| `painEvidence` | | pain signals × strength × corroboration, **+ change signals × freshness** | Is there a felt problem we can prove? |
| `contactability` | | the C0–C5 ladder (§11.4) | Can we reach the deciding human? |

**Routing is a pattern match on the four, not a threshold on a total:**

```
painEvidence  ≥ 60  ∧ contactability ≥ C2 ∧ commercialFit ≥ 50  → HOT
painEvidence  ≥ 40  ∧ contactability ≥ C3 ∧ commercialFit ≥ 40  → WARM
any dimension is `not_observed`                                  → NURTURE (with the reason)
hard fact from §2.3                                              → REJECT
otherwise                                                        → NURTURE
```

**Migration path — do not rewrite the LLM prompt.** Keep the seven LLM dimensions as *inputs*; stop summing them. Map: `websiteOpportunity + serviceFit → commercialFit` contribution, `commercialValue + abilityToPay → commercialFit`, `buyingIntentTiming → painEvidence`, `reachability + decisionMakerAccess → contactability`, `calculateEvidenceConfidence → identityConfidence`. Keep P1–P4 as a derived display label so the console and calibration reports do not break. Reason for the conservative path: the seven-dimension prompt and its guardrails are working code with careful edge-case handling; the defect is in the aggregation, so fix the aggregation.

### 11.3 Signal-to-score mathematics

```
For each signal s:
  base(s)        = weight(s)                        // from the catalog, §9
  strengthMul(s) = { strong: 1.0, medium: 0.7, weak: 0.4 }[strength(s)]
  corrobMul(s)   = corroborated(s) ? 1.15 : 1.0     // soft bonus, never a gate (Law 4)
  fresh(s)       = kind(s) === 'change'
                     ? clamp(1 - daysSince(s)/45, 0.2, 1.0)
                     : clamp(1 - daysSince(s)/180, 0.5, 1.0)
  eff(s)         = base(s) × strengthMul(s) × corrobMul(s) × fresh(s)

painEvidence = clamp( Σ eff(s) for s where kind ∈ {pain, change}, 0, 100 )
```

Three deliberate choices. **Diminishing returns:** cap any single signal *type* at 40% of the total so five weak signals cannot impersonate one strong one — reason: five weak observations of the same underlying thing are one observation, and without the cap the score rewards detector redundancy instead of evidence. **Change signals decay four times faster than state signals** (45 vs 180 days) — reason: a broken booking form is still broken next quarter; a rating drop stops being news. **Corroboration is a 15% bonus, not a multiplier of 2 and never a gate** — Law 4.

### 11.4 The contactability ladder C0–C5 — **SPEC-ONLY**

Replaces the binary at `lib/progressiveQualification.ts:328-334`.

| Rung | Route | Deliverability risk | Send policy |
|---|---|---|---|
| **C1** | Named-person email, provider-verified | Lowest | Send freely, main lane |
| **C2** | Named-person email, pattern-inferred + syntax valid | Low | Send, verify first if credits allow |
| **C3** | Role inbox (`info@`, `office@`, `hello@`) on the official domain | Moderate | Send in the main lane; measure bounce per rung |
| **C4** | Website contact form | None (no bounce risk at all) | Manual/assisted, no deliverability exposure |
| **C5** | Phone / social DM | None | Manual only; already `manualSendOnly` |
| **C0** | Nothing found | — | `qualified_no_contact`; re-check on cadence |

**Two rules.** `canDraftLead` requires `contactability ≥ C3`, not `email === 'provider_verified'`. And bounce rate is tracked **per rung**, so the risk of C3 becomes a MEASURED number within the first 200 sends instead of a permanent assumption.

**Catch-all handling:** addresses on catch-all domains are pooled and sent from a **separate domain** so their bounce behavior cannot contaminate the primary domain's reputation. PRIOR: this recovers roughly 28% of addresses currently discarded outright.

**Why this is the second-biggest repair in the document:** it converts the −50% contact-route loss into roughly −20% (§10.6), and it costs nothing but a threshold change plus per-rung telemetry.

### 11.5 Cohort normalization

Every relative signal compares against a `(city × category)` cohort median (`lib/signals/cohortBenchmark.ts`). **Hard rule: if cohort N < 8, mark the cohort `unknown` and emit no relative signals.** Reason: "below the median" computed from three businesses is noise wearing the costume of a fact, and it will produce confident, wrong copy.

### 11.6 Two worked examples

**Lead A — "Cedar Park Family Dental," Austin TX**

Evidence: rating 4.1 vs cohort median 4.6; three reviews in the last 60 days matching `unanswered_phone`; a Booksy listing; Meta pixel present, no active ads; booking path absent; `info@` found in the footer, syntax valid, official domain; `rating_declined` trigger from 41 days ago.

```
identityConfidence  82   verified site + valid phone + 180 reviews
commercialFit       48   dental: one recovered booking ≈ $300 vs $700 fee → needs 2.3/mo
painEvidence        —
  customer_reported_unreachable  45 × 1.0 strong × 1.0 × 1.0  = 45.0
  rating_below_threshold         30 × 0.7 medium × 1.15 corrob = 24.2
  no_booking_capability          25 × 1.0 strong               = 25.0
  change:rating_declined         30 × 0.84 conf × fresh(41d→0.09→floor 0.2) = 5.0
  type cap (no single type > 40) → no change
  Σ = 99.2 → 99
contactability      C3   role inbox on official domain
```
Routing: `painEvidence 99 ≥ 60 ∧ C3 ≥ C2 ∧ commercialFit 48 < 50` → **WARM**, not HOT, because dental at a $300 booking value needs 2.3 recovered bookings a month to justify $700. Correct outcome — and note that the scorched-earth rule in §2.3 would in fact reject this at eligibility, which is also correct and shows the two mechanisms agreeing.

**Lead B — "Hill Country Event Venue," Austin TX**

Evidence: rating 4.8, 42 reviews; two reviews mentioning slow response; four active Meta ads sustained 60 days; landing page is a one-pager with a `mailto:` and no form; no booking path; a named contact `sarah@…` verified deliverable; `new_review_complaint_theme: unanswered_phone` trigger from 6 days ago.

```
identityConfidence  88
commercialFit       86   venue: $4,000 booking vs $700 fee → 0.2 recovered/mo
painEvidence        —
  customer_reported_unreachable  45 × 0.7 medium              = 31.5
  ads_to_weak_landing            35 × 1.0 strong × 1.15       = 40.3
  no_booking_capability          25 × 1.0 strong              = 25.0
  change:new_review_complaint_theme 35 × 0.78 × fresh(6d→0.87) = 23.8
  Σ = 120.6 → clamp 100
contactability      C1
```
Routing: **HOT.** Send this week, top of queue, door #2 ("running ads with nowhere to land") with door #5 as the timing hook ("a review last week said the same thing"). The change signal is 6 days old, so `fresh = 0.87` and the "why now" is real.

**The comparison is the whole argument for §11.2.** Under the current model these two would produce similar totals and be handled identically. Under the four-dimension model, one is a WARM that should probably never be emailed and the other is the best lead of the week.

---

## §12 — The arbiter

### 12.1 What it does — **BUILT and well built**

`agents/arbiter/index.ts` runs a **structurally blind** second assessment. `runBlindArbiterScoring` (`:35`) scores the same seven dimensions from evidence alone, **without seeing the Scoring agent's output** — the comment at `:35` says so and the code honors it. Then `applyEvidenceQualityCeilings` (`:147`) constrains the blind scores, `computeWeightedTotal` + `applyScoreCap` produce `blindTotal`, and `dimensionComparisons` (`:302-308`) pairs blind against scoring per dimension.

**Disagreement detection** (`arbiter.ts:~311`):

```ts
const dimensionDeltas = dimensionComparisons.map(i => ({ ...i, delta: Math.abs(i.blind - i.scoring) }));
const deterministicDisagreement =
  Math.abs(blindTotal - scoring.score) > 8 || dimensionDeltas.some(i => i.delta > 4);
```

A total delta above 8 **or** any single dimension delta above 4 flags disagreement, and the disagreeing dimensions are named in the log. That is the correct design: an aggregate agreement can hide two dimensions that cancel each other out, and the per-dimension test catches it.

### 12.2 Why blindness is non-negotiable

If the arbiter sees the primary score, it anchors, agreement rate rises toward 100%, and the mechanism becomes a rubber stamp that costs an LLM call per lead. The value is entirely in the independence. This is the same reason for Law A5 — no agent may read the score.

### 12.3 What disagreement should do — **PARTIAL**

Today disagreement is logged (`logger.warn`) and surfaced. It should also:

1. **Route to the human queue** rather than proceeding on the primary score. Reason: the operator has 2–3 hours a day, and the highest-value use of a slice of that is adjudicating the leads the machine is unsure about.
2. **Record the pair** for MAE tracking (§17.3). Arbiter-vs-scoring mean absolute error over time is the cheapest available proxy for scoring stability, and it is computable before a single reply exists — which makes it the only quality metric available in the pre-send period.
3. **Never override silently.** The arbiter may flag. It may not send, and it may not promote.

### 12.4 When to retire it

The arbiter costs one `SMART` call per lead. Once MAE across 500 leads is stable and low, sample it — run it on 20% of leads instead of 100% — and spend the savings on volume. Do not retire it entirely; it is the regression detector for every future prompt change.

---

## §13 — The master decision table

Every decision the system makes, who owns it, and what happens on unknown input. **This table is the specification of "how decisions are made."** The `On unknown` column is the one to read carefully — it is where Law 2 either holds or fails.

### 13.1 Discovery and identity

| Decision | Owner | Inputs | Rule | On unknown | Reversible |
|---|---|---|---|---|---|
| Which cell to walk | Operator + queue | cell inventory, cooldown, last-walked | Highest `(estimated supply × days since walked)` not in cooldown | — | Yes |
| How many to request | Deterministic | `limit` | `min(request, MAX_RUN_LIMIT)` — currently hardcoded 10 | — | Yes |
| Is this a new business? | Deterministic | identity keys §7.2 | Tier 1–4 match → existing; tier 5–6 → `possibleDuplicateUnresolved`; none → new | Mark unresolved, **do not merge, do not duplicate** | Yes |
| Merge two identities? | Operator | ambiguous pair | Additive union only | Leave unresolved | Yes |

### 13.2 Eligibility and spend

| Decision | Owner | Inputs | Rule | On unknown | Reversible |
|---|---|---|---|---|---|
| Terminal reject? | Deterministic | status, geo, category, suppression | Only the six reasons in §2.3 | **Never reject on unknown** | **No — the only irreversible decision** |
| Cell at market cap? | Deterministic | 90-day count per `(city × category)` | Count ≥ 75 → defer the lead, do not reject | — | Yes |
| Spend Stage 1? | Deterministic | eligibility passed | Always, if eligible | — | Yes |
| Spend Stage 2 (contact credits)? | Deterministic | `painEvidence ≥ 40` ∧ `commercialFit ≥ 40` ∧ `verdict = pursue` | All three | Do not spend; leave at C0 and re-check | Yes |
| Spend Stage 2 (review refresh)? | Deterministic | cheap-pass flag OR queued to send ≤7d | Either | Skip | Yes |

### 13.3 Interpretation

| Decision | Owner | Inputs | Rule | On unknown | Reversible |
|---|---|---|---|---|---|
| Website exists? | Deterministic + Playwright | fetch result | 3-state: `exists` / `inaccessible` / `none` | Timeout ⇒ `inaccessible`, **never `none`** | Yes |
| Money signal present? | Deterministic | signal rows | `moneyThresholdMet ∧ moneyHasSignal` | `not_observed` ⇒ soft downgrade, not fail | Yes |
| Pain signal present? | Deterministic | signal rows | Sum across types, with the 40% per-type cap | Same | Yes |
| Corroborated? | Deterministic | ≥2 independent sources | Sets a 1.15× bonus only | Uncorroborated ⇒ `UNCORROBORATED_REASON` | Yes |
| Who is the reader? | LLM (BuyerIntelligence) | reviews, site, cohort | Proposes role + frustrations, each with evidence IDs | `'unknown'` is a valid, expected output | Yes |
| Which door? | LLM (OfferStrategy) | signals, intelligence | Proposes 1 of 11; confidence 0–100 | `confidence < 45` ⇒ `verdict: 'review'`, **not reject** | Yes |
| Which proof asset? | LLM proposes, deterministic builds | `proofAssetSpec` | Builder must support the type or fall back to the generic asset | Fall back | Yes |

### 13.4 Scoring and routing

| Decision | Owner | Inputs | Rule | On unknown | Reversible |
|---|---|---|---|---|---|
| Seven dimension scores | LLM, clamped | evidence block | Clamped to per-dimension maxima; ceilings + caps applied | Low evidence ⇒ low confidence ⇒ P3 not P1 | Yes |
| Evidence confidence | **Deterministic** | site/phone/reputation verification | Rule-based; `js_rendered_uncertain`/`inaccessible` award 0 | 0 contribution, not a penalty | Yes |
| Priority band | Deterministic | score + confidence | The P1–P4 ladder, §11.1 | — | Yes |
| Disposition | Deterministic | the four dimensions | The pattern match, §11.2 | Any dimension `not_observed` ⇒ **Nurture** | Yes |
| Contactability rung | Deterministic | routes found | C0–C5, §11.4 | C0 | Yes |
| Arbiter agrees? | LLM, blind + deterministic threshold | independent re-score | `|Δtotal| > 8 ∨ any Δdim > 4` ⇒ disagreement | Blind call fails ⇒ manual review | Yes |
| Send order | Deterministic | disposition, change freshness, rung | Sort by `(disposition, change freshness desc, painEvidence desc, rung asc)` | — | Yes |

### 13.5 Outreach

| Decision | Owner | Inputs | Rule | On unknown | Reversible |
|---|---|---|---|---|---|
| Copy content | LLM | EVIDENCE block | Must cite evidence IDs; validator strips unsupported figures | Cannot cite ⇒ regenerate once ⇒ then manual | Yes (until sent) |
| Claim admissible? | **Deterministic** | draft text | `containsUnsupportedClaim` | Reject the claim, keep the draft | Yes |
| Approve the send | **Human** | draft + evidence + artifact | Operator judgment | — | Yes (until sent) |
| Actually send | Deterministic | approval + circuit breakers + daily cap + warmup stage | All must pass | Any breaker unknown ⇒ **do not send** | **No** |
| Send touch 2/3/4 | Deterministic scheduler | `delayDays`, reply state, suppression | Reply or unsubscribe ⇒ stop the whole sequence | Delivery state unknown ⇒ pause, do not guess | No, per touch |
| Stop the campaign | Deterministic | bounce > 3% ∨ complaint > 0.1% | Automatic halt, operator notified | Rates uncomputable ⇒ halt | Yes |

### 13.6 The three principles behind the table

**Only one row is irreversible before send: terminal rejection.** Everything else can be revisited, which is why "we could not find X" must never appear in that row.

**Unknown never advances a lead and never destroys one.** It defers. This is the operational meaning of Law 2, and every `On unknown` cell above is an instance of it.

**Humans decide two things and only two:** which leads to approve, and which arbiter disagreements to adjudicate. Reason: at 2–3 hours a day those are the two decisions where human judgment is worth more than a rule, and every other human touchpoint should be automated away or it will not happen.

---

## §14 — Drafting and claim validation

### 14.1 The required sequence

| Touch | Day | Job | Content rule |
|---|---|---|---|
| 1 | 0 | The observation + the artifact link | One specific observed fact, one link, one question. No pitch. |
| 2 | 3 | Bump | One line. Reference the artifact, not the email. |
| 3 | 8 | Second angle or a case study | A *different* door, or proof from a similar business. |
| 4 | 15 | "Should I close your file?" | Highest-reply touch in cold email and the one everyone omits. |

**State: PARTIAL.** `agents/drafting/index.ts` produces **three** touches with `delayDays` hardcoded to `0/4/8` at `:384/390/396` (defaults) and again at `:435/441/447` (finals). The model's proposed cadence is discarded at both points.

**And the defect is now defended by a test.** `eval/testDraftingSequence.ts:93-95` asserts `delayDays === 0`, `=== 4`, `=== 8`. **Change the code and the test in one commit**, or the next person to run the suite will revert the fix as a regression.

Reason 0/3/8/15 beats 0/4/8: US B2B decision-makers read cold email on a weekly rhythm, not a 4-day rhythm. A day-4 follow-up lands inside the same mental week as the first email and reads as pestering; day 15 lands in a third week and reads as persistence. This is PRIOR — correct it from the per-touch reply data the moment 200 sends are logged, which is exactly why `delayDays` must be data-driven rather than a literal.

### 14.2 What already works

**Artifact injection.** Touch 1's body has the proof URL appended (`touch1.message = \`${touch1.message}\n\n${proofInsert}…\``). This is the strategy's most important lever — lead with the artifact, never with a call — and it is live.

### 14.3 The claim validator — **BUILT**, and stronger than expected

`containsUnsupportedClaim` (`agents/drafting/index.ts:82-97`) returns `true` (inadmissible) when the draft contains:

- **Placeholders** — `[...]`, "your name", "company name", "insert", "placeholder".
- **Any unsupported quantity or hype** — `\d+%`, `\d+x`, `\d+ times`, `$\d+`, plus `guarantee`, `will definitely`, `revenue`, `customers gained/lost`, `competitors`, `most customers`, `many customers`.
- **An unverified first name** — a salutation naming a person whose name is not in the evidence corpus (with `there` and `team` allowed).
- **A topic claim without matching evidence** — five paired patterns: booking/appointment, mobile/responsive, ssl/https, social, and competitor/lost-customers. If the claim pattern appears in the message but its evidence pattern does not appear in the corpus, the draft is rejected.

This is Law 5 enforced deterministically, and it is the correct half of the A2 generate/approve split.

**The consequence for copywriting, which must be understood or every draft will fail:** you cannot write "recover 30% of missed calls" or "worth $2,400/month." The copy must make its case with *arithmetic the reader performs*, not figures you assert. "You get calls after 6pm. Right now they go to voicemail." That passes. "You're losing $3,000/month in after-hours calls" does not, and should not.

**One thing that does pass and should be exploited:** decimal ratings. `4.6` and `4.2` are not matched by `\d+%|\d+x|\$\s?\d+`, so a change signal can be stated exactly — "your Google rating went from 4.6 to 4.2 over the last two months" — as a citable fact with a `temporal_triggers` row behind it. That is the single strongest admissible sentence the system can generate, and it requires §5.4 connection (4) to reach drafting.

### 14.4 Copy constraints

Under 90 words for touch 1. No adjectives about the prospect's business. No "I noticed" (used by every sequence in the market). Subject line under 5 words, lowercase, no question mark. Sign-off with a first name and nothing else — no title, no company, no signature block with links. Reason for the last one: a signature block is the strongest "this is a template" signal in cold email, and it is the cheapest to remove.

**Targeting note that changes the copy:** the person in daily pain is usually the practice or operations manager, not the owner. Write to the person who *answers the phone*, not the person who *signs the cheque* — the manager forwards, and a forwarded email carries internal credibility that a cold email never has.

### 14.5 Stop conditions

The sequence halts immediately and permanently on: any reply (including out-of-office ⇒ pause, reschedule +7 days, do not count as a reply), unsubscribe or `List-Unsubscribe-Post`, hard bounce, spam complaint, manual operator stop, or the lead entering `lead_suppressions`.

**Reply-triggered stop must be implemented before the first send, not after.** Continuing a sequence after someone has replied is the single most damaging thing this system could do to its own reputation, and it is the failure mode that a "we'll add reply detection later" plan guarantees.

---

## §15 — Sending

### 15.1 Current state — **BUILT-UNWIRED**, two blockers

```ts
// server.ts:1017 — 'email' is absent
const allowedChannels = ['phone','whatsapp','instagram','facebook','linkedin','contact_form'];

// server.ts:1068-1073 — the flag is inverted
if (process.env.PRODUCTION_SENDING_ENABLED === 'true') {
  return res.status(503).json({ code: 'LIVE_SENDER_NOT_CONFIGURED' });
}
```

The first severs outcome logging for the primary channel — email attempts cannot even be *recorded*, let alone sent. The second returns 503 precisely when sending is enabled. There is no adapter behind either.

### 15.2 The `outreach_attempts` table is too thin — **DEFECT**

```
outreach_attempts (schema.ts:282)
  idempotencyKey  PK
  contactKey
  leadId
  channel
  status
  createdAt
```

Six columns. Missing everything sending requires: no touch number, no provider message ID, no thread ID, no subject or body reference, no mailbox identity, no separate timestamps for queued/sent/delivered/opened/bounced/complained, no bounce classification, no contactability rung.

**Required additions (SPEC-ONLY):**

```sql
ALTER TABLE outreach_attempts
  ADD COLUMN touch_number      integer NOT NULL DEFAULT 1,
  ADD COLUMN sequence_id       text,               -- groups the 4 touches
  ADD COLUMN mailbox_id        text,               -- which sending identity
  ADD COLUMN contactability    text,               -- C1..C5 at send time
  ADD COLUMN provider          text,
  ADD COLUMN provider_message_id text,
  ADD COLUMN thread_id         text,               -- for reply matching
  ADD COLUMN subject           text,
  ADD COLUMN body_hash         text,               -- variant identification
  ADD COLUMN scheduled_for     text,
  ADD COLUMN sent_at           text,
  ADD COLUMN delivered_at      text,
  ADD COLUMN bounced_at        text,
  ADD COLUMN bounce_type       text,               -- hard | soft | block
  ADD COLUMN complained_at     text,
  ADD COLUMN replied_at        text,
  ADD COLUMN unsubscribed_at   text;

CREATE INDEX outreach_attempts_lead_touch_idx ON outreach_attempts(lead_id, touch_number);
CREATE INDEX outreach_attempts_status_sched_idx ON outreach_attempts(status, scheduled_for);
CREATE INDEX outreach_attempts_provider_msg_idx ON outreach_attempts(provider_message_id);
CREATE INDEX outreach_attempts_rung_status_idx  ON outreach_attempts(contactability, status);
```

Reason for `contactability` on the attempt row: it is what makes per-rung bounce rate (§11.4) computable. Reason for `body_hash`: it is what makes A/B variant analysis possible without storing duplicate bodies. Reason for `mailbox_id`: reputation is per-mailbox, so a bad mailbox must be identifiable and retirable.

**The status machine:**

```
draft → approved → queued → sent → delivered ─┬→ opened → replied
                                              ├→ bounced
                                              ├→ complained
                                              └→ (silence)
      ↘ skipped (breaker/cap/suppression)
      ↘ failed  (provider error, retryable)
```

**Rule: `sent` means the provider accepted it. Only a webhook may set `delivered`.** The current design's `sent` flag is a local optimism marker and must not be confused with delivery. Reason: local `sent` counts will overstate delivery by exactly the bounce rate, which is the one number you cannot afford to be wrong about.

### 15.3 The adapter contract

```ts
// SPEC-ONLY — lib/channels/emailAdapter.ts
export interface EmailAdapter {
  readonly provider: string;
  send(msg: {
    mailboxId: string;
    to: string;
    subject: string;
    text: string;                 // plain text primary
    html?: string;                // optional, must degrade
    headers: {
      'List-Unsubscribe': string;        // <mailto:...>, <https://...>
      'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click';
      'Message-ID': string;
      'In-Reply-To'?: string;
      'References'?: string;
    };
    idempotencyKey: string;
  }): Promise<{ providerMessageId: string; accepted: boolean }>;

  verifyWebhook(rawBody: Buffer, signature: string): boolean;
  parseWebhook(payload: unknown): DeliveryEvent[];
}
```

**Register it in `lib/channels/registry.ts`**, which currently holds only `{ whatsapp, instagram, facebook: messengerAdapter }`.

**Six items required before the first send** — all of them, not most:

1. **SPF, DKIM, DMARC** all passing on the sending domain, verified by sending to a seed address and reading the headers.
2. **`List-Unsubscribe` + `List-Unsubscribe-Post: List-Unsubscribe=One-Click`** on every message, with a working one-click endpoint that writes to `lead_suppressions` synchronously.
3. **Delivery + bounce + complaint webhooks** wired to `outreach_attempts`, with signature verification.
4. **Circuit breakers**: halt the campaign automatically at bounce > 3% or complaint > 0.1%, measured on a rolling 500-message window (or all messages if fewer than 500).
5. **Suppression check at send time**, not only at draft time. A lead can unsubscribe between approval and touch 3.
6. **A seed-list test** — send the full 4-touch sequence to your own addresses across Gmail, Outlook and one custom domain, and read the raw headers.

### 15.4 Warmup and volume ramp

| Week | Per mailbox / day | Cumulative note |
|---|---|---|
| 1 | 5 | Replies to your own seeds count; get real human replies if possible |
| 2 | 10 | |
| 3 | 15 | |
| 4 | 20 | |
| 5+ | 25–30 max | Never exceed 30/mailbox/day for cold |

Target throughput is **12–15 sends/day total** (the one-lane plan), which one warmed mailbox covers comfortably with headroom. Reason for staying at one lane: the modelled comparison was 1.61 closes/month for the single high-signal lane versus 1.06 for both lanes combined — the volume lane consumed ~18 of 55 monthly hours and ~$90/month for 0.38 closes and ~36 extra bounces against the domain.

**Catch-all addresses send from a separate domain** so their bounce behavior cannot contaminate the primary domain (§11.4).

### 15.5 Sending-time gates, in evaluation order

```
1. lead in lead_suppressions?              → skip, terminal
2. circuit breaker tripped?                → skip all, halt campaign
3. mailbox daily cap reached?               → defer to tomorrow
4. global daily cap reached?                → defer
5. (city × category) 90-day cap reached?    → defer
6. any reply on this thread?                → cancel remaining touches
7. touch scheduled_for <= now?              → otherwise defer
8. human approval present?                  → otherwise do not send
→ send
```

Every one of these must be re-evaluated at send time, not at draft time. Reason: there can be 15 days between drafting touch 1 and sending touch 4, and every condition above can change inside that window.

---

## §16 — Reply handling

**Everything in this section is SPEC-ONLY. It is the largest missing subsystem, and it is worth more than any additional lead.**

### 16.1 The ReplyClassifier agent

**Model:** `CHEAP`. **Temperature:** 0. **Input:** the reply body plus the thread. **Output:**

```ts
{
  category:
    | 'interested'            // wants to talk
    | 'question'              // asking something specific
    | 'referral'              // "talk to X instead"
    | 'not_now'               // timing objection, real future value
    | 'not_interested'        // clear no
    | 'unsubscribe'           // must suppress
    | 'hostile'               // suppress, and review the targeting
    | 'auto_reply'            // OOO — pause, do not count
    | 'bounce_notification'   // parse as a bounce, not a reply
    | 'wrong_person',
  urgency: 'now' | 'today' | 'this_week',
  suggestedAction: string,
  extractedFacts: Array<{ predicate: string, value: unknown }>,  // → truth claims
  confidence: number
}
```

**Routing:** `unsubscribe` and `hostile` write to `lead_suppressions` immediately and automatically — this is the one classification permitted to act without human review, because the cost of delay is legal and the cost of a false positive is one lost lead. Everything else stops the sequence and enters the SLA queue. `auto_reply` pauses and reschedules +7 days without counting as a reply.

**Note the two categories that are not replies at all.** `auto_reply` and `bounce_notification` will otherwise inflate your reply rate and corrupt the first thing you measure. Classify them out explicitly.

### 16.2 The SLA queue — the dashboard's home screen

**This must be the default view of the operator console, replacing whatever currently occupies it.** Reason: the current console's most prominent metrics concern leads discovered. Leads discovered is a vanity metric — it measures the cheapest part of the pipeline. Replies waiting is the only screen where operator attention converts directly to revenue.

| Field | Rule |
|---|---|
| Clock | Starts at reply receipt. Target first response < 1 hour during working hours. |
| Sort | `urgency` desc, then clock desc |
| Aging | Visual escalation at 1h / 4h / 24h |
| Metric | Median time-to-first-response, tracked weekly |

Reason a 1-hour target matters more than it sounds: a cold-email reply is a window that closes. The prospect's attention is on you for minutes, not days, and response latency is the one variable entirely under your control at zero cost.

### 16.3 Reply → evidence

`extractedFacts` from a reply are the highest-trust evidence in the entire system — the prospect told you directly. Write them to `lead_truth_claims` with `sourceKind: 'prospect_reply'` and the highest `contentTrust` value. A reply saying "we do miss a lot of after-hours calls" is worth more than every inferred signal combined, and it should be reusable as a `case_study_snippets` candidate once the deal closes.

---

## §17 — The learning loop

### 17.1 What exists — **BUILT and honest**

| Table | Contents |
|---|---|
| `calibration_reports` | `stats`, `proposals`, `dealValueMae`, `status: proposed\|applied\|rejected`, `appliedAt`, `appliedBy` |
| `signal_weight_overrides` | `signalType`, `weight`, `version`, `sourceReportId`, `appliedBy`, `isActive` |

**The invariants already enforced**, and each is worth naming because each prevents a specific failure:

- **Wilson 95% lower bound** on every observed rate, never the raw rate. Prevents 1-for-3 from reading as a 33% reply rate.
- **N ≥ 30 minimum** before a signal's weight may be proposed for change. Prevents fitting to noise.
- **±15 delta clamping** per calibration cycle. Prevents one lucky cohort from swinging a weight from 20 to 60.
- **Operator approval required** — `status` starts `proposed` and only a human sets `applied` with `appliedBy`. Prevents an unattended feedback loop from optimizing itself into a corner.
- **Versioned, reversible overrides** via `signal_weight_overrides.version` + `isActive`. A bad calibration is one UPDATE away from being undone.

This is the most mature subsystem in the repo. **Do not weaken any of the five.**

### 17.2 The one thing that will corrupt it

`src/components/console/ModePerformanceBoard.tsx:47-92` contains hardcoded fallback statistics with no visible disclaimer, flagged `sufficientSample: true`:

```
website   { contacted: 45, replied: 12, won: 5, replyRate: 0.266, replyRateLowerBound: 0.16, sufficientSample: true }
instagram { contacted: 38, replied: 11, won: 4, replyRate: 0.289, replyRateLowerBound: 0.17, sufficientSample: true }
facebook  { contacted: 22, replied: 4,  won: 1, replyRate: 0.181, replyRateLowerBound: 0.07, sufficientSample: false }
ai_agent  { contacted: 52, replied: 18, won: 8, replyRate: 0.346, replyRateLowerBound: 0.23, sufficientSample: true }
```

Zero emails have been sent. These numbers are invented, they carry a fabricated Wilson bound, and three of four assert sufficient sample. **Delete them, or replace with an explicit empty state reading "no sends recorded — 0 of 30 minimum sample."**

Reason this is more than cosmetic: the operator is the approval gate on every calibration proposal (§17.1). An approval gate calibrated against fictional baselines is not a gate. Every careful invariant above is defeated by one seeded default in the UI.

### 17.3 What to measure, in the order it becomes available

**Available now, before any send:**

| Metric | Why |
|---|---|
| Per-signal emission count (30d) | Catches dead detectors — see §9.6 |
| Arbiter-vs-scoring MAE | Scoring stability, computable with zero replies |
| Sendable yield (sendable ÷ discovered) | The §10.6 number. Today ~3%; target > 20% |
| Cost per sendable lead | From `cost_ledger` |
| Stage-2 spend on leads later rejected | Pure waste; should approach zero after the §6.4 fix |

**Available after the first sends:**

| Metric | Target / note |
|---|---|
| Delivery rate | > 97% |
| Bounce rate per contactability rung | The number that validates or kills C3 |
| Complaint rate | < 0.1%, hard breaker |
| **Artifact view rate** | **The leading indicator.** Optimize this, not reply rate |
| Reply rate per door | Which of the 11 doors actually works |
| Reply rate per touch number | Corrects the 0/3/8/15 PRIOR |
| Median time-to-first-response | Operator discipline |
| Positive-reply rate | Replies minus `not_interested`/`hostile` |
| Calls booked, closes | The only two that pay |

### 17.4 The 200-send protocol

The strategy spec's LOCKED experiment, restated as a data requirement:

Send 200 first-touches on **one door**, in **one category band**, in **one geography**, over 3–4 weeks. Log every touch with `door`, `contactability rung`, `body_hash`, `mailbox_id`, and every outcome. Do not change the copy mid-experiment, do not add a second door, do not add a data source.

Reason for the discipline: with 200 sends split across 5 doors you have 40 per cell, which cannot distinguish a 5% reply rate from a 15% one at any useful confidence — you would spend a month to learn nothing and then tune weights on noise, which §0.2 calls astrology. With 200 on one door you get a Wilson bound tight enough to act on.

**Everything in §21 is gated behind this experiment.** The standing answer to any new build proposal until it completes is: not yet.

---

## §18 — The delivery engine (Engine B)

**State: BUILT.** This section is short because the work is done; what it needs is retargeting, not building.

### 18.1 What exists

Conversation engine with grounded generation; pgvector RAG at 768 dimensions (`gemini-embedding-2`) with hybrid vector+lexical retrieval fused by RRF at k=60; a grounding validator that blocks unsupported assertions; booking with atomic 10-minute holds using `FOR UPDATE SKIP LOCKED` over an inbound event queue; assist-vs-auto agent modes; AES-256-GCM credential storage via `secretBox`; Meta's 24-hour service-window policy enforced; escalation rules inline at `lib/conversation/engine.ts:178-188`; multi-tenant client isolation across `clients`, `client_channels`, `client_services`, `client_resources`, `client_knowledge`.

The booking hold design deserves specific credit: a 10-minute hold with `FOR UPDATE SKIP LOCKED` is the correct answer to concurrent inquiries competing for one slot, and getting that right unprompted is unusual.

### 18.2 The retargeting problem

`lib/channels/registry.ts` contains `{ whatsapp, instagram, facebook: messengerAdapter }`. Those are the PK/Gulf surfaces. The three US/UK surfaces the strategy spec selected do not exist:

| Surface | Status | Note |
|---|---|---|
| **Missed-call text-back** (call unanswered → SMS in 30s → agent books) | SPEC-ONLY | The most sellable version in the US. The owner can test it by calling their own number, which makes the demo self-service. Twilio is present but lookup-only. |
| **Web chat** grounded in real pricing/services, writing to their calendar | SPEC-ONLY | The RAG and booking layers already exist — this is an adapter, not a build. |
| **Form + after-hours response** | SPEC-ONLY | Cheapest of the three. |

**Do not delete the Meta adapters.** They are the PK/Gulf play, and the adapter interface is the reusable part. The engine, the RAG, the grounding validator, and the booking system are all channel-agnostic and already built — which means the US/UK surfaces are three adapters against a working engine, not three products.

### 18.3 The one architectural rule

Engine B must never import from Engine A's orchestrator. A paying client's inquiry handling cannot break because the prospecting pipeline is mid-refactor. The permitted direction is Engine A calling Engine B's *builders* (`buildDemoAgent`, `renderProofAsset`) to produce prospect-facing artifacts.

### 18.4 Dead modules to remove

Four files with zero importers, two of which duplicate live code:

| File | Problem |
|---|---|
| `lib/knowledge/embeddings.ts` | Duplicates the live `embedder.ts` |
| `lib/knowledge/retrieval.ts` | Duplicates the live `retriever.ts` |
| `lib/knowledge/knowledgeStore.ts` | Dead |
| `lib/conversation/escalationRules.ts` | Dead — escalation is inline at `engine.ts:178-188` |

Also: root `AGENT.md`, `MODES.md`, `CALIBRATION.md`, `PROOF_PLAYBOOK.md` duplicate and now contradict the longer `docs/` versions. Keep one copy of each; `docs/` has the better content.

Reason this matters beyond tidiness: a duplicated module is how the money/pain subsystem stayed orphaned and unnoticed for months. Two files with the same purpose means every future reader has to determine which one runs, and eventually someone edits the wrong one.

---

## §19 — Observability and kill switches

### 19.1 The four panels that matter

**1. Replies waiting** (§16.2) — the default screen. **2. Per-signal emission counts** (§9.6) — the dead-detector alarm. **3. Funnel yield by stage** — discovered → identified → contactable → gated → sendable → sent → delivered → replied, with the loss at each step, so the §10.6 arithmetic is visible rather than asserted. **4. Spend** — cost per sendable lead and Stage-2 spend on leads later rejected.

Explicitly *not* on the home screen: total leads discovered. It measures the cheapest and most abundant thing in the system, and putting it front and center is what produced a codebase optimized for discovery and incapable of sending.

### 19.2 Kill switches

| Switch | Trigger | Effect |
|---|---|---|
| Bounce breaker | > 3% rolling 500 | Halt all sending |
| Complaint breaker | > 0.1% rolling 500 | Halt all sending |
| Daily spend cap | `MAX_DAILY_SPEND_USD` | Halt Stage 2, continue Stage 0/1 |
| Per-run spend cap | `MAX_RUN_SPEND_USD` | Abort the run, keep partial results |
| Global send pause | Manual | Immediate |
| Mailbox retirement | Per-mailbox bounce > 5% | Remove from the rotation pool |

**Every breaker fails closed.** If the bounce rate cannot be computed — because the webhook is down, or `outreach_attempts` is missing delivery states — sending stops. Reason: an uncomputable bounce rate and a catastrophic bounce rate are indistinguishable from the inside, and only one of them is survivable.

### 19.3 Trace discipline

`trace_events` already records per-agent execution. Two additions: every agent writes a trace row with `tokensIn`, `tokensOut`, `latencyMs`, `model`, and `outcome`; and every deterministic gate writes a row naming which rule fired and with which inputs. Reason for the second: "why was this lead rejected?" must be answerable from the database in one query, without re-running the pipeline. Today it often is not.

---

## §20 — Schema additions

All SPEC-ONLY. Grouped by the capability each unlocks, so a partial implementation is still coherent.

### 20.1 To make sending possible

The `outreach_attempts` extension in §15.2, plus:

```sql
CREATE TABLE mailboxes (
  id             text PRIMARY KEY,
  address        text NOT NULL UNIQUE,
  domain         text NOT NULL,
  provider       text NOT NULL,
  purpose        text NOT NULL,          -- 'primary' | 'catchall_pool'
  warmup_stage   integer NOT NULL DEFAULT 1,
  daily_cap      integer NOT NULL DEFAULT 5,
  sent_today     integer NOT NULL DEFAULT 0,
  is_active      boolean NOT NULL DEFAULT true,
  retired_at     text,
  retired_reason text,
  created_at     text NOT NULL
);

CREATE TABLE delivery_events (
  id                  text PRIMARY KEY,
  provider_message_id text NOT NULL,
  attempt_key         text REFERENCES outreach_attempts(idempotency_key),
  event_type          text NOT NULL,     -- delivered|bounced|complained|opened|unsubscribed
  bounce_type         text,
  raw_payload         jsonb NOT NULL,
  signature_verified  boolean NOT NULL,
  occurred_at         text NOT NULL,
  received_at         text NOT NULL
);
CREATE INDEX delivery_events_msg_idx  ON delivery_events(provider_message_id);
CREATE INDEX delivery_events_type_idx ON delivery_events(event_type, occurred_at);
```

`delivery_events` is append-only and stores the raw payload. Reason: when a provider disputes your bounce numbers, or when you change providers and need to compare, the derived columns are not enough — you need the original.

### 20.2 To make replies actionable

```sql
CREATE TABLE inbound_replies (
  id             text PRIMARY KEY,
  lead_id        text NOT NULL REFERENCES leads(id),
  attempt_key    text REFERENCES outreach_attempts(idempotency_key),
  thread_id      text,
  from_address   text NOT NULL,
  subject        text,
  body           text NOT NULL,
  received_at    text NOT NULL,
  category       text,                   -- ReplyClassifier output, §16.1
  urgency        text,
  confidence     real,
  classified_at  text,
  responded_at   text,                   -- powers the SLA metric
  responded_by   text
);
CREATE INDEX inbound_replies_unresponded_idx ON inbound_replies(responded_at, urgency, received_at);
```

The index is deliberately on `responded_at` first so the SLA queue query — unresponded, most urgent, oldest — is a single index scan.

### 20.3 To make change detection pay

```sql
-- §7.3: history must survive re-discovery
ALTER TABLE temporal_snapshots ADD COLUMN identity_id text REFERENCES lead_identities(id);
ALTER TABLE temporal_triggers  ADD COLUMN identity_id text REFERENCES lead_identities(id);
CREATE INDEX temporal_snapshots_identity_idx ON temporal_snapshots(identity_id, captured_at);
CREATE INDEX temporal_triggers_identity_idx  ON temporal_triggers(identity_id, status, detected_at);

-- §5.4(1): change signals need their own kind
-- lead_signals.kind currently accepts 'money' | 'pain'; add 'change'
ALTER TABLE lead_signals
  ADD COLUMN previous_value jsonb,
  ADD COLUMN expires_at     text,
  ADD COLUMN trigger_id     text REFERENCES temporal_triggers(id);
```

### 20.4 To make the four dimensions and dispositions real

```sql
ALTER TABLE leads
  ADD COLUMN identity_confidence integer,
  ADD COLUMN commercial_fit      integer,
  ADD COLUMN pain_evidence       integer,
  ADD COLUMN contactability      text,     -- 'C0'..'C5'
  ADD COLUMN disposition         text,     -- 'hot'|'warm'|'nurture'|'reject'
  ADD COLUMN nurture_reason      text,
  ADD COLUMN pipeline_stage      text,     -- §8.4 resume cursor
  ADD COLUMN recheck_after       text;     -- nurture re-entry cadence

CREATE INDEX leads_disposition_idx  ON leads(disposition, pain_evidence);
CREATE INDEX leads_recheck_idx      ON leads(disposition, recheck_after);
CREATE INDEX leads_run_stage_idx    ON leads(run_id, pipeline_stage);
```

### 20.5 To fix discovery accounting

```sql
CREATE TABLE cells (
  id                text PRIMARY KEY,     -- hash(category, city)
  category          text NOT NULL,
  city              text NOT NULL,
  country           text NOT NULL,
  estimated_supply  integer,              -- from Census CBP once available
  discovered_count  integer NOT NULL DEFAULT 0,
  last_walked_at    text,
  walk_count        integer NOT NULL DEFAULT 0,
  exhausted         boolean NOT NULL DEFAULT false,
  outreach_90d      integer NOT NULL DEFAULT 0,   -- powers the market cap
  created_at        text NOT NULL
);
CREATE UNIQUE INDEX cells_cat_city_idx ON cells(category, city);
```

`cells.outreach_90d` is what makes the §6.4 market-cap fix a Stage-0 lookup instead of a scan.

### 20.6 Currency — the one that must be a single commit

```sql
ALTER TABLE leads             ALTER COLUMN currency SET DEFAULT 'USD';  -- schema.ts:401
ALTER TABLE offer_assessments ADD COLUMN currency text NOT NULL DEFAULT 'USD';
```

And in code, in the same commit: `lib/leadGenModes.ts:17-18` (`monthlyFeeTarget // PKR`, values 25,000–60,000) and `lib/industryProfiles.ts` (`baseDealValue` 50,000–150,000, `DEFAULT_PROFILE_FIELDS.baseDealValue: 60000`).

**Do not convert one and not the other.** The eligibility floor is `dealValue ≥ fee × 3`. Converting the fee to USD while leaving `baseDealValue` at PKR magnitude makes the floor pass trivially for everything; converting both honestly makes 6 of 11 industry profiles fail. The second outcome is the correct one and the profiles should then be re-based on real US deal values — but the two changes must land together or the funnel silently changes shape.

Also in the same commit: the `|| 'PK'` defaults at `lib/signals/signalHarvester.ts:312` and `lib/signals/metaAdLibrary.ts:185`.

---

## §21 — Future architecture, phased

Every phase carries a **gate**: the condition that must be true before it is started. The gates exist because the current state of the repo is what happens without them.

### Phase 1 — Make it send

**Gate: none. This is now.** Scope in §22.

### Phase 2 — Make change detection pay

**Gate: 200 sends logged with outcomes.**

Connect triggers to signals, scoring, send order and drafting (§5.4). Fix the two monitor defects (§5.5). Add `identity_id` to the temporal tables. Pass `temporalReviewCounts` so `review_velocity_positive` comes alive. Emit `customer_reported_unreachable`.

Why second: it is the only source of a defensible "why now," it is free, and it is unreplicable by competitors — but its value is measured in reply-rate lift, which requires a reply-rate baseline to measure against.

### Phase 3 — Widen supply on evidence, not on businesses

**Gate: sendable yield > 20% (§10.6) and a reply-rate baseline exists.**

Add Yelp Fusion first (second complaint corpus, lifts the winning signal from ~10% to ~14–18% of base). Then Companies House for real officer names. Then Census CBP to replace LLM-guessed cell enumeration. Each must pass the 3×15% admission test (§4.3) on 200 records before integration.

Why third: adding sources before retention is fixed pours more water into a leaking bucket, and §10.6 shows the leak is worth 7.5× while a new source is worth maybe 1.3×.

### Phase 4 — Multi-source identity graph

**Gate: three or more sources live.**

Promote `lead_identities` from a table to a resolution service with confidence-scored edges between source records. At three-plus sources, pairwise merge rules stop composing and you need a graph with transitive resolution.

### Phase 5 — Learn from won clients

**Gate: five closed clients.**

Embed the signal profile of each won client and score new leads by vector similarity to the won set. This is the natural use of the pgvector infrastructure already built for Engine B. It cannot be built earlier for a plain reason: with two clients, similarity-to-won is similarity-to-two-anecdotes.

Also at five clients: reactivation campaigns against clients' own dormant customer lists — the natural product #2, because the engine nearly does it already (`campaigns`, `campaign_recipients` exist).

### Phase 6 — Adaptive send policy

**Gate: 1,000 sends with per-door, per-rung, per-touch outcomes.**

Let the system propose door selection and cadence per cohort from measured data, under the same calibration invariants as §17.1 — Wilson bounds, N ≥ 30, clamped deltas, operator approval. Never let it self-apply.

### Phase 7 — US/UK delivery surfaces at scale

**Gate: three paying clients on one surface.**

Build the second and third surfaces (§18.2) only after the first is delivering. Reason: three half-built surfaces serve nobody, and the strategy spec's product-discipline rule requires five live clients on product #1 before product #2.

### What must never be built

**A second product before five clients on the first.** **A narrower vertical target** — the standing NO-VERTICAL-PIVOT rule; propose runtime filters, doors and send order instead. **A volume send lane** — modelled at 1.61 vs 1.06 closes/month against the single-lane plan. **Automated weight application without operator approval.** **Any source that fails the 3×15% test.**

---

## §22 — Build order with acceptance tests

Each step states its acceptance test, because "done" without a test is how the twelve ranked fixes became five.

### Step 1 — Send one email (target: one working day)

| Change | File |
|---|---|
| Add `'email'` to `allowedChannels` | `server.ts:1017` |
| Invert the flag: 503 when `!== 'true'` | `server.ts:1068-1073` |
| Default country `'US'`, log when the fallback fires | `signalHarvester.ts:312`, `metaAdLibrary.ts:185` |
| Delete the fabricated stats | `ModePerformanceBoard.tsx:47-92` |
| Raise the run cap to env-tunable | `server.ts:150` |

**Acceptance:** one email, manually approved, arrives in a Gmail inbox; its raw headers show SPF/DKIM/DMARC pass and a `List-Unsubscribe` header; `outreach_attempts` has a row with status `sent`; clicking unsubscribe writes to `lead_suppressions` before the HTTP response returns.

### Step 2 — Make sending safe (2–3 days)

Extend `outreach_attempts` (§15.2). Build `mailboxes` and `delivery_events`. Implement the adapter (§15.3) with webhook signature verification. Wire the two circuit breakers. Implement the send-time gate order (§15.5).

**Acceptance:** a seeded hard-bounce address produces a `delivery_events` row and an `outreach_attempts.bounced_at`; forcing bounce rate above 3% halts sending automatically without a restart; a suppressed lead is skipped at send time even when its draft was approved beforehand.

### Step 3 — Make the sequence correct (1 day)

Fix `delayDays` to honor the model's values with 0/3/8/15 defaults; add touch 4; **update `eval/testDraftingSequence.ts:93-95` in the same commit**; implement all stop conditions (§14.5).

**Acceptance:** a test lead produces four scheduled touches at 0/3/8/15; injecting a reply after touch 1 cancels touches 2–4; an out-of-office reply reschedules rather than cancelling and does not increment the reply count.

### Step 4 — Reply handling (2–3 days)

ReplyClassifier, `inbound_replies`, the SLA queue as the console's default screen.

**Acceptance:** a reply classified `unsubscribe` writes to `lead_suppressions` within one classification cycle with no human action; the SLA queue is the first screen on load and shows median time-to-first-response; `auto_reply` and `bounce_notification` are excluded from the reply-rate numerator.

### Step 5 — Fix the funnel leaks (2–3 days)

Contactability ladder C0–C5; `canDraftLead` requires ≥ C3; gate failure sets `disposition = 'nurture'` not `rejected`; move the market cap to Stage 0 and re-granulate to `(city × category)` at 75.

**Acceptance:** sendable-yield-per-discovered is measured before and after, on the same 200 discovered leads, and the after number is at least 3× the before; zero Stage-2 spend appears on leads subsequently deferred for market cap.

### Step 6 — Currency (half a day, one commit)

§20.6. Both units, both defaults, both `'PK'` fallbacks, in one commit.

**Acceptance:** no `PKR` string remains outside an explicitly-labelled PK/Gulf module; the `dealValue ≥ fee × 3` floor is recomputed and the count of industry profiles that now fail is recorded in the commit message.

### Step 7 — Run the 200-send protocol (3–4 weeks)

One door, one category band, one geography. Change nothing mid-flight.

**Acceptance:** 200 first touches logged with door, rung, `body_hash`, mailbox, and outcome; the first MEASURED reply rate with a Wilson lower bound exists; every PRIOR in this document and the strategy spec is either confirmed or corrected in writing.

### Step 8 — Cleanup, any time

Delete the four dead modules (§18.4); de-duplicate the four root markdown files; unify `CLOSED_STATUSES` into one export; centralize model selection into `lib/models.ts` (§3.2); add the per-signal emission panel (§9.6).

**Acceptance:** zero files with zero importers; one definition of "closed"; `grep -c "gemini-"` outside `lib/models.ts` returns 0.

---

## §23 — Open technical questions

These are genuinely open. Answering them by guessing is worse than leaving them open.

**1. Which email provider, and does its AUP permit cold outreach?** Migadu was under consideration and I could not verify its acceptable-use policy — web access failed in-session, and it failed again during this audit. Read the AUP before ramping. An account terminated at 150 sends costs more than the two weeks spent choosing correctly.

**2. Can this repo actually compile?** I could not typecheck or run a single test: `npm` returns 403 on the registry from this workspace, so there is no network. Every claim in this document is source-reading, not compilation. **Run `tsc --noEmit` and the eval suite before trusting any structural claim here.**

**3. What is the real bounce rate on C3 role inboxes?** The entire contactability-ladder argument rests on the assumption that `info@` addresses bounce at an acceptable rate. This is a PRIOR. It is answerable cheaply — send 50 C3 addresses in a controlled batch and count — and it should be answered before the ladder is trusted at volume.

**4. Does `unanswered_phone` theme detection have acceptable precision?** The regex at `lib/reviewIntelligence.ts:6` is broad — `/phone|call|voicemail|.../i` will match "great phone manner" as readily as "nobody ever answers the phone." Before weighting this signal at 45, hand-label 100 matched reviews and measure precision. If precision is below ~70%, add a negation check or a sentiment gate before the theme counts.

**5. Do the free tiers still say what we think?** Google Maps Platform restructured its free allowance and Yelp's daily call limit moved during 2025. Verify against provider documentation before building against any specific quota number in §6.

**6. Is one mailbox enough?** At 12–15 sends/day one warmed mailbox suffices arithmetically. Whether one mailbox on one domain is enough *reputationally* for cold outreach in the US is an operational question the 200-send protocol will answer, and the answer changes the infrastructure cost by roughly $30–60/month.

---

## §24 — One paragraph

Prospera is two engines sharing one data spine. The delivery engine — conversation, RAG, grounded generation, booking — is built to a good standard and needs three US/UK adapters rather than new architecture. The acquisition engine is built everywhere except the places where it touches the outside world: discovery, identity, evidence, signals, scoring and arbitration all work, and sending, delivery telemetry and reply handling do not exist. The evidence layer (`lead_truth_claims`), the identity spine (`lead_identities`), the change detector (`temporal_snapshots` / `temporal_triggers`) and the calibration invariants are the four best-designed things in the repo, and three of the four are currently written to and never read. That is the pattern to fix, and it is not an architecture problem — it is a wiring problem, which is much better news. The work in order: add one word so email attempts can be logged, invert one flag and put a real sender behind it, honor the cadence the model already proposes, connect the change triggers that are already being detected into scoring and copy, replace the binary email test with the contactability ladder, stop calling "we did not find evidence" a rejection, fix the currency in one commit, and then send 200 emails on one door and let the data correct every estimate in this document.

---

*End of PROSPERA_TECHNICAL_SPEC v1.0. Companion to PROSPERA_SYSTEM_SPEC v1.0. All state tags verified by source reading of the 2026-08-24 export (271 files). Not compilation-verified — see §23.2.*

