# Proof & Demo-Agent Playbook

## 1. Overview & Architecture

The Prospera Proof & Demo-Agent Subsystem empowers sales operators to generate deterministic, verifiable proof assets and provision self-contained AI demo assistants for prospective B2B clients.

```
+---------------------+     +--------------------------+     +------------------------+
|  Harvested Signals  | --> |   Proof Fact Validator   | --> |  HTML Asset Renderer   |
| (Places, Web, Ads)  |     | (Allow-list & Estimates) |     |  (Mobile + Inline SVG) |
+---------------------+     +--------------------------+     +------------------------+
                                                                         |
                                                                         v
+---------------------+     +--------------------------+     +------------------------+
| Prospect Lead Record| <-- | Demo Engagement Signals  | <-- | Public Demo Agent Chat |
| (Updated Pain Score)|     | (Views, Chats, Bookings) |     | (14-day expiry, $null) |
+---------------------+     +--------------------------+     +------------------------+
```

---

## 2. Verifiable Proof Fact Rules

To eliminate hallucinated metrics and protect agency credibility, proof facts are strictly validated by `lib/proof/proofFactValidator.ts`:

1. **Allow-Listed Metrics Only**: Facts must be derived from verified Place data, harvested signals, or deterministic calculations (`pageSpeed`, `reviewsNeededForTarget`, `cohortBenchmark`, `unansweredReviewCount`, etc.).
2. **Explicit Assumptions for Estimates**: Any estimated figure (e.g. `estimatedLostRevenue`, `monthlyBookingPotential`) MUST have `isEstimate: true` accompanied by an explicit, plausible explanation string in `assumption`.
3. **Stand-alone Responsive Rendering**: Generated HTML pages (`/proof/:id`) are self-contained with no external CSS/JS dependencies, complete with inline SVG charts and `noindex, nofollow` headers to prevent search indexing.

---

## 3. Trial Demo Agent Invariants

Demo agents (`lib/proof/demoAgentBuilder.ts` and `/demo/:slug`) allow prospects to test drive client AI assistants on simulated WhatsApp/web interfaces:

- **Isolated Demo Tenant**: Provisioned with `isDemo: true` and linked to the source lead record. Excluded by default from active client lists.
- **Strict Price Protection**: All provisioned default services have `price: null`. The demo agent will **NEVER** hallucinate or quote arbitrary service prices.
- **14-Day Expiry**: Automatically set with `expiresAt: now + 14 days`.
- **Engagement Signal Loop**:
  - `demo_viewed` (+10 pain weight): Logged when prospect opens demo.
  - `demo_engaged` (+20 pain weight): Logged when prospect exchanges >=3 messages.
  - `demo_booking_intent` (+35 pain weight): Logged when prospect triggers slot hold or booking intent.

---

## 4. Operator Console Workflows

1. **Proof Review & Preview**: Navigate to **Operator Console -> Proof & Demo** to inspect generated audit HTML and demo agent links.
2. **Live Test Drive**: Click "Test Drive" to open the prospect's interactive chat widget.
3. **One-Click Link Copy**: Copy verified URLs to paste directly into WhatsApp or email outreach drafts.
