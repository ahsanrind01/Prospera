# Prospera — Audit Findings & Action Plan (context for Codex)

This file compiles two pieces of feedback on the Prospera lead-intelligence swarm, both from a code/strategy review (Claude Fable 5). Use this as background context before making changes.

---

## Part 1: The real mistakes (in order of damage)

1. **Validation inversion** — your biggest mistake by far. You have a 51KB spec, an arbiter LLM, a nightly calibration loop, an eval harness with 3,181-line golden datasets... and zero market contact. The calibration system literally learns from outcomes — of which you have none. You're optimizing a scoring model against imaginary data. Every hour spent on pipeline polish before 200 real sends is likely wasted, because first contact with the market will invalidate assumptions baked into the gates and scoring weights.

2. **The consent-gate paradox.** server/routes/outreach.ts refuses to send unless consentStatus === 'opted_in' — but cold prospects by definition never opted in. As coded, the send path is a logical dead-end even once a channel adapter exists. Decide your actual legal basis (UK B2B cold email is workable under PECR/legitimate interest with proper opt-out) and encode that, not a gate that can never pass.

3. **No follow-up scheduler.** Touches 2–4 have delayDays (hardcoded 0/3/8/15 in agents/drafting/pipeline.ts) but nothing dispatches them. In cold outreach, 50–70% of replies come from follow-ups, not touch 1. A 4-touch sequence that only ever sends touch 1 cuts your reply rate roughly in half.

4. **No reply ingestion.** The reply classifier is nice, but nothing feeds it. A lead who replies "interested" and gets silence for 3 days is a dead lead. Your SLA config says interested = 1h response; nothing enforces it end-to-end.

5. **The funnel math doesn't support your goal.** Target: 2 clients/month. Realistic cold email to local businesses: ~1–3% positive reply, ~10–20% of those close. That's ~500–1,500 sends/month, i.e. ~20–50 approved, verified-email leads per working day. With PIPELINE_LEAD_CONCURRENCY=1, $5/account budgets, REJECT_BELOW_SCORE=45, low-confidence gates, market cooldowns, and 90-day recontact windows, I doubt the pipeline currently emits anywhere near that volume. Run the arithmetic on your own funnel — my bet is your gates are tuned for precision when your actual constraint is going to be volume.

6. **Market-mismatch artifacts.** evidenceBoundFallback in validators.ts:105 opens with "Salam", and reactivationCampaigner.ts has a hardcoded Pakistani sample campaign — for a US/UK market. Small things, but if a fallback template ever fires, it torches credibility instantly.

7. **Building product #2 before selling product #1.** The multi-tenant concierge engine (bookings, RAG, grounding validator) is fully built with a test suite — for clients you don't have yet. That's weeks of effort spent on the wrong side of the funnel.

---

## Part 2: What would dramatically increase your chances

1. **This week, not after more code:** manually send to 25–50 approved leads. Copy-paste the drafts. Buy a separate domain (never your main one), set up SPF/DKIM/DMARC, warm it 2 weeks, send 15–25/day plain-text. You need real reply-rate data more than you need any feature. If touch-1 reply rate is ~0%, no scheduler will save you — the offer needs fixing, and you can only learn that by sending.

2. **Lead with your demo assets** — they're your strongest weapon and you're underusing them. You already generate working AI-agent demo transcripts (/demo/:slug) and annotated audits per lead. "I built a working AI receptionist trained on your business — here's the link, it answers your actual FAQs" is a radically better cold opener than any 99-word pitch. Show, don't tell. Make the demo link the entire email.

3. **Go multi-channel** — email is the worst channel for local businesses. Restaurant/salon/clinic owners live in their phone and Facebook/Instagram inbox, not email. You already generate manualSendOnly IG/FB assets — actually use them daily. Add phone calls for Tier S leads. For local, a call referencing their specific 1-star reviews will outperform 50 emails.

4. **Niche down hard: one vertical, one metro.** Right now the modes are generic. Pick e.g. dental clinics in one UK city. Personalization gets templatable, proof assets compound ("here's what I did for the clinic two streets over"), and referrals become possible. Broad targeting is why cold outreach usually dies.

5. **Loosen the gates for the first 200 sends.** Drop REJECT_BELOW_SCORE, disable the arbiter, skip verification_required holds temporarily. You cannot calibrate precision with zero recall data. Send to B-tier leads too — you may discover your scoring model's "B" converts as well as "S".

6. **Then build only three things, in this order:** email send adapter with bounce/complaint webhooks → follow-up scheduler for touches 2–4 → inbound reply routing to your existing classifier. Everything else in the backlog (more sources, more enrichment, more agents) is a distraction until the loop closes.

7. **Freeze the concierge engine until client #1 signs.** It's your delivery product, not your acquisition problem.

**Bottom line:** the engineering is not your risk — it's arguably too good. Your risk is that you've spent 100% of effort on lead qualification and 0% on lead contact. The single highest-leverage action available to you costs no code: send 50 emails by hand next week and let reality grade your scoring model.