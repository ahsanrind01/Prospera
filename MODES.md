# Prospera lead-gen modes

Prospera has five discovery adapters, not five products. Every adapter requires both a money gate and a capture-pain gate; a lead that satisfies only one is not qualified. All adapters now route to the single primary product: missed-inquiry recovery through missed-call text-back, web chat booking, and after-hours response.

| Mode | Discovery | Money gate | Pain gate | Offer |
| --- | --- | --- | --- | --- |
| `website` | Maps | score ≥ 30 plus ads/pixel/booking/commerce/aggregator/branches evidence | score ≥ 25 plus dead/no-booking/weak-landing evidence | Conversion-ready site + booking funnel |
| `ai_agent` | Ad Library first | score ≥ 40 plus active/sustained ads or conversion pixel | score ≥ 30 plus unanswered enquiries/reviews, no booking, DM ordering, or weak landing | AI enquiry-capture concierge |
| `instagram` | Instagram | score ≥ 25 plus boosted posts, active ads, follower scale, or ecommerce | score ≥ 30 plus DM ordering, unanswered prices, WhatsApp bio, or no booking | Instagram DM concierge + catalogue ordering |
| `facebook` | Facebook | score ≥ 30 plus active/sustained ads, Meta pixel, or boosted posts | score ≥ 25 plus missing response badge, unanswered prices, no booking, or DM ordering | Messenger concierge + lead qualification |
| `reviews` | Maps | score ≥ 25 plus paid acquisition, booking/aggregator/branches, or positive review velocity | score ≥ 30 plus negative trend, unanswered negatives, low rating/volume, or stalled velocity | Reputation repair + compliant review-generation engine |

Harvesting is strictly ordered: Stage 0 is free/local, Stage 1 is free external and quota-controlled, and Stage 2 is metered. Stage 2 social harvesting may run only after the money and pain gates pass on Stage 0+1 evidence. Gate-driving signals are persisted with their truth-claim provenance.

Reviews mode is compliant by construction: never gate reviews, never create or incentivise reviews, and only draft owner responses to existing reviews through human approval.

The client engine uses the `vector` extension for knowledge retrieval. On Neon, Supabase, or another managed PostgreSQL service, an operator must enable pgvector once before applying the migration that creates `client_knowledge.embedding`.
