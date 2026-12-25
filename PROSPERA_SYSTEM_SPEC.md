# Prospera — System Direction & Standards

**Version:** 1.0
**Date:** 23 August 2026
**Updated:** 25 December 2026. §0.1 says what the code does today. One decision was changed by the owner: §3.0, every service can be offered.
**Status:** Locked decisions + build order. Supersedes all earlier mode/offer specifications.
**Audience:** An engineer or LLM picking this project up with no prior context.

---

## 0. How to read this document

This is not a feature list. It is a set of **decisions with the reasoning attached**, because the reasoning is what lets you make the next decision correctly when reality differs from this document.

Three conventions:

- **LOCKED** — decided, do not relitigate without new evidence from real sends.
- **MEASURED** — a number read directly out of the codebase or a provider's pricing.
- **PRIOR** — an estimate from comparable campaigns, *not* from Prospera's own data. Every PRIOR is a hypothesis to be replaced by measurement after the first 200 sends. Treating a PRIOR as a fact is the most likely way this plan fails.

If you find yourself tuning a number, first check whether it is MEASURED or PRIOR. Tuning a PRIOR before you have data is astrology.

**Map of the document.** §1–§2 are context and the constraints everything else obeys. §3 is the product decision, and it is the one that determines the most. §4 is what we hunt for. §5–§7 are how leads are routed, scored and contacted — this is where the largest free gain is. §8–§9 are data. §10–§11 are outreach and sending. §12 is the build order. §13–§14 are how to know whether any of it worked. §15–§18 are the guardrails, the roadmap, and the honest list of what is still unknown. If you read only one section, read §5. If you read two, add §3.

### 0.1 What is different today (25 December 2026)

This document was written on 23 August 2026. **One decision was changed since then: what we sell (§3.0).** All others stand. But many sentences describe code and services of that day. Where a row below says something else, the row is right. How the machine works now stands in `PROSPERA_TECHNICAL_SPEC.md`.

| Section | The text says | Today |
|---|---|---|
| §3, §4.3, §18 | One product for every lead, and every door leads to it | **Changed by the owner on 25 December 2026, §3.0:** all nine services of swarmforge.agency can be offered. Each lead gets the one that solves its best proven problem. |
| §1, §11.1 | Sending does not work | Built in December 2026, not used for a real email yet: the app sends an approved email through SendCorex, one click for each. `PRODUCTION_SENDING_ENABLED` is gone. The points of §11.2 are in it, with one gap: answers are not detected, you record them. See §9.1 of the technical spec. |
| §2.1, §6.3, §12 no. 4 | Fees in PKR, floor "deal value ≥ fee × 3" | One place: `MONTHLY_FEE_USD` (500 to 900) in `lib/leadEngine/leadGenModes.ts`. There is no floor. The size of a job only sorts leads. |
| §2.1, §3.3, §16.2, §16.4 | Keep the Roman-Urdu wording and the Instagram and Facebook search | Taken out: searches cover only the US and the UK, so nothing could reach them. The last version with both is commit `d2bec82`. The WhatsApp adapter and the clients' chat in Urdu are still there. |
| §4.3 | "No messaging enabled on Google profile" | Google ended that chat in July 2024. Not used. |
| §4.3 | "Running ads", found with the Ad Library | Found through ad tags on the website and Google's own ad boxes (SerpAPI). |
| §4.3 | "Opened in the last 6 months" | Not detected. Only Companies House gives a date, for UK companies, and it is not used as a sign yet. |
| §4.3 | Eleven doors | Two strong ones are new: the business is in **Google's Local Services Ads**, where Google can charge for a missed call, and the business promises emergency service but is closed then. |
| §4.4 | Reviews come free with the Places data | They cost $0.0006 each (Apify, inside the free $5 a month). SerpAPI is the second source. |
| §4.4, §10.3 | `containsUnsupportedClaim` in `agents/drafting/index.ts` | It is in `agents/drafting/validators.ts`, and it was not weakened. |
| §4.5, §14 | 9,000 places a month from 9 Apify accounts | One account for each service: about 1,800 businesses found and 830 with reviews in a free month. With the realistic rate of §4.5 that is about 200 first emails. Reviews are the limit now, not businesses. |
| §5.1, §5.2, §7 | "The current code" deletes leads without an email or a pain signal | Fixed. Nothing is deleted for missing facts. |
| §5.4, §15 no. 4 | `lib/industryProfiles.ts` | Gone. `lib/leadEngine/trades.ts` holds about 70 trades with estimated job sizes. They are planning values, not market data, and they only sort. |
| §6.1 | Four scores | The four values stand on each lead, and the pieces decide between hot, warm and later. The score of 100 only sorts, and the screen shows its four parts. |
| §7 | The letters C1 to C5 | They sort email addresses first, because email is the channel: C1 one person's address, checked. C2 one person's address, not checked. C3 shared inbox. C4 contact form. C5 phone, social page or WhatsApp. C0 nothing. The idea is the same. |
| §7 | Unverifiable addresses are thrown away | They count as "not checked" and may be used. |
| §8 | Build change detection | Built. Not seen yet: a new address, new opening hours, a website that changed after a long time. |
| §9.4 | Ten approved sources | In use: own past data, Companies House, PageSpeed. New: SerpAPI, Apify reviews, Tavily, Firecrawl, Hunter, QuickEmailVerification. Taken out: Yelp (its API costs money since 2024), city licences, Wayback and Census (they changed no decision). Not used: Meta Ad Library (its API shows normal ads only for the UK and the EU), OpenStreetMap, Trustpilot. |
| §10.2 | Days 0/3/8/15 | Built. |
| §10.3 | The first email ends with the question | Below it stand your name, your postal address and one line about how to say no. US law asks for that. |
| §10.5 | Count who opens the page | Built. A visit counts after 3 seconds and only after your first message was recorded. It needs a public `PUBLIC_BASE_URL`. |
| §12 | Ranked code fixes | All done, except number 2 (the sender). Number 6: the signals are in use, the AI offer choice was deleted. Number 7: up to 25 good leads a run in the form, 50 on the server. Number 8: the limit per city is gone, a waiting list took its place. |
| §12.1 | Snov, `geoCoverage.ts`, `channelPriors.ts`, two dead settings | All gone. |
| §13.2 | The dashboard | Built. Replies come first. |
| §13.3, §15 no. 14 | Keep leads that were just below a limit | Every found business stays, with its reason, in the waiting list or under "later". |
| §16.1 | Sort answers, react to changes, learn from results | Built. Learning needs about 300 contacted leads before it can say anything. |
| §16.3 | Second AI judge, `baseDealValue`, Census | Taken out. Fixed rules decide, so there is nothing to judge. |
| §17 no. 2 | Terms of Google Maps Platform and Yelp | Answered: Yelp costs money. Google wants a billing account and does not allow its data to be stored, so it is optional and only asks if a business is still open. |

**What did not change:** §13.1. The next step is 200 emails.

---

## 1. What Prospera is, and what it is for

Prospera is a multi-agent lead-generation and outreach engine. It discovers local businesses, gathers public evidence about them, decides which ones have a problem worth solving, drafts outreach, and (once fixed — see §12) sends it.

It exists to acquire clients for a one-person service business.

### Operator constraints — LOCKED

| Constraint | Value | Consequence |
|---|---|---|
| Team size | 1 person | No offer can require a second human. |
| Time available | 2–3 hrs/day, ~55 hrs/month | Volume is capped by attention, not by data. |
| Market | **USA and UK** | Not Pakistan. Not the Gulf. See §2.1. |
| Channel | **Cold email** | Not WhatsApp, not Instagram DM. See §2.2. |
| Emails sent to date | **Zero** | There is no reply-rate prior. Every conversion number is a guess until 200 sends land. |
| Delivery ceiling | ~12 active clients | Beyond this the operator runs out of hours. |

### The goal — LOCKED

**Two new clients per month, sustained.** Not "maximum leads."

**Reason:** at ~12 active clients the operator is at 55 of 55 available hours. At $500–900/month that is $6,000–10,800/month recurring, reached in roughly 12–15 months. Any plan that generates more leads than 2 closes/month is generating leads that cannot be served, while consuming domain reputation and hours to do it. Volume above the delivery ceiling is not upside — it is waste with a deliverability risk attached.

---

## 2. Decisions locked before anything else

### 2.1 Market: USA and UK — LOCKED

**Reason:** Pakistani SMBs will not sustain the price point required for a one-person business to reach its income goal. The Gulf was previously recommended as a middle path and was **not** taken. Do not re-propose it.

**Consequences that must be honoured in code:**

- Pricing moves from PKR to USD (§6.3). `lib/leadGenModes.ts:17` currently declares `monthlyFeeTarget: number; // PKR`.
- `lib/channelPriors.ts` has a South-Asia/MENA regex branch (`\+92|\+91|\+971`) that routes to WhatsApp-first, and **no US/UK branch**. US/UK leads therefore fall through to email-first, which is correct — leave it, but understand why it works.
- The Roman-Urdu drafting path in `agents/drafting/index.ts` (triggered by an `isPakistan` regex, and only when channel is WhatsApp) is dormant for this market. Do not delete it; it is the PK/Gulf adapter for later.

### 2.2 Channel: cold email only — LOCKED

**Reason, per channel:**

- **Email** — the only channel where a stranger may legitimately initiate contact with a business at scale in the US/UK.
- **WhatsApp** — a public phone number is *not* permission. Business-initiated conversations require opt-in and approved templates. A visible WhatsApp button is a route signal, not a consent signal.
- **Instagram** — the official Messaging API **cannot initiate** a cold conversation at all; a business may only reply inside the 24-hour window after the customer messages first. Prospera's `instagram` and `facebook` modes are already flagged `manualSendOnly` for this reason (though that flag is currently read nowhere — see §12).

**Note:** the operator considers legal/compliance handled for their context and does not want channel/domain/legal re-raised as the headline risk. This section exists to explain *why the architecture is shaped this way*, not to relitigate it.

### 2.3 No vertical pivot — LOCKED

**The rule:** keep the broad Apify-discovered base. Do not re-target the project onto a narrow niche.

**Reason (operator's own):** a niche pivot disturbs focus on the correctness of the current engine.

**What is allowed instead:** *send order*. Order the same broad list and send from the top. This is a runtime prioritisation decision, not an architecture change. See §5.4.

---

## 3. The product — the single most important decision

### 3.0 Every service, one per lead — decision of the owner, 25 December 2026

**This replaces §3.1, §3.3 and the last two rules of §3.5. The old text stays below, because its arithmetic is still true and is now the price of this decision.**

**Decision:** everything that swarmforge.agency lists can be offered to a lead. All clues of a lead together decide which service it needs, and the lead goes into that category.

**Why the old rule was too narrow:** a school that loses paper forms, or a clinic whose app crashes, has a real problem that we solve. Under the old rule it was "nurture it or drop it", although the work is on our own price list.

| Service | From | What shows from outside that a business needs it |
|---|---|---|
| AI assistant or workflow automation | $550 | Customers say nobody answers, closed when customers call, no booking |
| Business website or landing page | $200 | No website, a dead one, customers complain about it, ads that lead to a weak page |
| Custom web app | $1,200 | Paper forms, Google Forms, reviews about lost or mixed-up papers |
| Mobile app | $1,500 | Customers ask for an app. Many regular customers and no app is only a hint |
| Maintenance and support | $100 a month | Broken links and forms, no valid certificate, old WordPress, an app without updates |
| Software testing | $150 | App reviews about crashes, a low app rating |
| UI/UX design | $180 | App reviews that say it is hard to use |
| AI integration into an existing app | $450 | The business has its own app or customer login. That is a chance, not a problem |
| AI app development | $1,800 | Nothing public shows this. Only the owner of Prospera can choose it for a lead |

**Rules that come with it:**

1. **One message speaks about one service.** A list of nine offers reads like a freelancer who takes anything.
2. **Only a fact names a service.** A guess may start a question, never a claim.
3. **The price of this decision (§3.2):** 200 emails over nine services are 22 for each, and nobody can read a result from 22. So write about **one or two services in one trade** until each has 30 contacted businesses. "What works" shows the numbers for each service, and rows under 30 are grey.
4. **A website is still the most common cold offer there is.** It is written only when the fact is hard: no website, a dead one, or a customer who says it is wrong.

**Open, a decision for the owner:** the text after a missed call, the best door of §4.4, is not named on swarmforge.agency. An owner who looks us up does not find what the email offers. And the price there is "from $550" once, while §6.3 says $500 to $900 a month.

### 3.1 One product, many doors — REPLACED by §3.0

**You sell one thing to everyone. What changes per lead is the evidence you open with, not what they buy.**

**The product: Missed-Inquiry Recovery.** No inquiry to the client's business goes unanswered, and it gets booked.

**Three delivery surfaces**, all on one engine:

1. **Missed-call text-back** — call goes unanswered, an SMS fires within 30 seconds ("Sorry we missed you — what do you need?"), the agent handles it and books it. *This is the most sellable version in the US:* instantly understandable, universal pain, and the owner can test it in ten seconds by calling their own number.
2. **Web chat that books** — answers from the client's real pricing and services, offers a slot, writes to their calendar.
3. **Form and after-hours response** — an inquiry at 9pm gets a real answer at 9:01pm, not 9am tomorrow.

Same engine, three adapters. The existing WhatsApp work becomes the PK/Gulf adapter later — it is not wasted.

### 3.2 Why not match the offer to each lead's problem — still true, and the price of §3.0

This is the intuitive choice and it is the most expensive available mistake. The arithmetic:

| | 1 offer | 3 offers | 5 offers |
|---|---|---|---|
| Sends per offer in a 200-send test | 200 | 67 | 40 |
| Can you read a signal from that? | yes | no | no |
| Proof points per offer at 6 clients | 6 | 2 | 1.2 |
| Onboarding hours to reach 12 clients | ~79 | — | ~138 |

**The decisive reason: case studies do not transfer between products.** A website case study is worthless when you are selling a bot. Spread across five offers you arrive at month six with five weak proof points instead of one strong one, and you are still cold-pitching as if it were day one. The 59 hours saved on onboarding (~138 → ~79) is more than a full month of total operator capacity, because a single playbook gets faster with each repetition and five playbooks never do.

### 3.3 What the other four modes become — REPLACED by §3.0

They stop being offers. Each is reassigned:

| Mode | New role | Reason |
|---|---|---|
| `reviews` | **A door and the proof.** Never the product. | You do not sell better reviews. You sell "stop generating that review in the first place." The review is your evidence, not your deliverable. |
| `website` | **A delivery part.** Bundled, never itemised, never led with. | Build a one-page booking page only when the widget has nowhere to live. Saying "website" in a US/UK cold email is the single most commoditised, most spammed pitch in the market — it triggers instant pattern-match deletion. |
| `instagram` | **Parked** for US/UK. | Cannot be cold-started by email or API. It is the PK/Gulf play. Keep the code. |
| `facebook` | **Parked** for US/UK. | Same. Public data is also less consistent than Maps or IG. |
| Review-response setup | **The wedge.** $400–600 one-off. | For prospects who will not take a retainer yet. Gets a paying logo and a case study, with a natural upgrade path. |

### 3.4 Side effect worth noting

This one decision retires several outstanding code problems: the PKR deal-value floor across 11 industry profiles no longer needs fixing (§6.3 replaces it), the five-mode A/B comparison machinery is unnecessary because four modes are no longer offers, and `manualSendOnly` / `outreachChannel` going unread stops mattering because there is one channel. **When a decision makes backlog disappear, that is usually evidence it was correct.**

### 3.5 Product discipline — only the first rule still stands, see §3.0

- If a lead's problem does not fit the product, **nurture it or drop it.** Never contort the product. The alternative is becoming a generalist freelancer with eleven half-finished playbooks, competing on price — generalists always do.
- Add product #2 only when **five clients are live on product #1**, *or* when **two different clients ask for the same extra thing**. Not before.
- Product #2 should be something the same engine nearly does already. The natural candidate: **reactivation campaigns against the client's own dormant customer list** — you will already hold their calendar and customer data.

---

## 4. The hunting model — what we look for and why

### 4.1 The strategic error being corrected

**Old model:** hunt evidence that a business *should* care — no booking form, outdated site, weak Messenger response.

**Problem:** these are deficiencies *you* noticed. None is a problem the owner is already annoyed about. That gap is the difference between a ~1.5% reply rate and a ~10%+ reply rate.

**New model:** hunt evidence that a business *already* cares.

| Latent pain (avoid) | Felt pain (hunt) |
|---|---|
| "your site is outdated" | "your customers say nobody answers" |
| "your funnel leaks" | "you're the one on the phone at 9pm" |
| requires educating a stranger first | they agree before line 2 |
| ~1–3% reply | ~8–15% reply |

**The test for any new signal: would the owner nod before I finish the sentence?**

### 4.2 The five other strategy errors, and their fixes

**Targeting businesses instead of events.** A business in a steady state has no reason to change today. Signals like "has no booking form" are *state*; what converts is *change* — ads started 11 days ago, rating just dropped below 4.0, a second location just opened. State gives an evergreen list. Change gives a reason to email *this week*, which is also the only honest answer to "why are you contacting me now." **Fix: §8.**

**Solving the business's problem, not the owner's.** SMB owner-operators do not buy revenue optimisation, they buy relief. "More bookings" misses anyone already at capacity. "Stop answering your phone during dinner" lands on the same person. The engine models the business's *digital* state and has no model of the owner's *operational* state.

**Optimising the wrong metric.** Reply rate is a lagging indicator. The leading indicator is **artifact view rate** — did they click and look at the thing you built for them. That click is the only real differentiator a solo offshore operator has. Instrument it per lead, per door.

**Probably the wrong person.** Contact research aims at `info@` or the owner. In any multi-location business the person in daily pain is the practice/ops/office manager. They do not sign the cheque, but they *forward*, and an internally forwarded email outperforms cold email by a wide margin.

**Treating "already has an agency" as disqualifying.** It is *qualifying*. A business with no website has never spent a dollar and may never. A business running ads to a cheap template landing page is already paying someone who is underdelivering: budget validated, incumbent beatable. **Re-weight "clearly paying someone, clearly underserved" above "has nothing."**

### 4.3 The doors — the eleven evidence types

A **door** is a piece of public evidence that a business is losing inquiries. All eleven point at the same product, the first service of §3.0. The doors of the other services stand in the technical spec, §5.

| Door | Est. share of base | Cost to detect |
|---|---|---|
| Owner never replies to negative reviews | 22% | free (Places payload) |
| No messaging enabled on Google profile | 19% | free |
| Listed on an aggregator (Booksy / Angi / Thumbtack / ZocDoc) | 14% | free–cheap (SERP/crawl) |
| High review count = high call volume | 13% | free |
| "By appointment only" but no online booking | 12% | free + crawl |
| Closed evenings/weekends in an evening-demand trade | 11% | free |
| **A review says nobody answered / never called back** | **10%** | **free** |
| A review says waited, on hold, left a voicemail | 9% | free |
| Contact form only — no phone, no booking | 8% | crawl |
| Running ads to a page where the only option is to call | 7% | Ad Library + crawl |
| Opened in the last 6 months (no system yet) | 5% | free–cheap |

All shares are **PRIOR**.

### 4.4 Door #1 is the best, and here is the mechanism

**The winning door: a Google or Yelp review where a customer explicitly says they could not get through — no answer, no callback, left a voicemail, waited days — on a business that is simultaneously paying for demand (active ads or an aggregator listing).**

Six reasons, and they compound:

1. **Already felt.** The owner read that review. It stung. They may have replied to it publicly.
2. **Not your opinion — this is the decisive property.** Every other door is *you* asserting something about *their* business, which triggers the "who are you to tell me" reflex instantly. This one is their own paying customer saying it, in public, in writing. There is no available defence except agreeing. **Third-party voice is the most underused lever in cold email**, and for an unknown solo operator it substitutes for the trust you cannot borrow.
3. **Provable in five seconds.** You quote them. They click their own reviews and confirm.
4. **Converts to money as arithmetic, not a claim.** "One missed inquiry costs more than a month of this" is a calculation, not a promise. It also sidesteps `containsUnsupportedClaim` in `agents/drafting/index.ts`, which strips `\d+%`, `\d+x`, `$\d+`, "guarantee" and "revenue" — that guard is currently fighting your copy, and this framing does not need any of them.
5. **Free to detect.** Already in the Google Places payload you pay for. Stage 0, no metered spend. **Your highest-yield signal is also your cheapest** — which almost never happens.
6. **It aims at the product.** The complaint is "nobody answered." The fix is the concierge. Door, artifact and deliverable are the same object.

### 4.5 Supply — the answer to "won't this be too rare?"

The strict version of any single door *is* rare. But you never need one door.

```
share of base with at least one of the 11 doors:
  if fully independent          75%
  light correlation             57%   = 34 of every 60
  realistic                     45%   = 27 of every 60
  heavy correlation (pessimistic) 34%   = 20 of every 60
```

**Not 1 in 60. Roughly 20–27 in 60.** (PRIOR.)

**The reason the product was chosen this way:** almost every local service business misses inquiries. The *problem* is close to universal. What is rare is any one specific *proof* of it. So collect many kinds of proof.

**The product stays narrow. The evidence goes wide.**

Discovery required per month, at 330 emails/month:

| | door rate | emailable per discovered | need/month | Apify ceiling |
|---|---|---|---|---|
| pessimistic | 34% | 0.18 | ~1,800 | 9,000 |
| realistic | 45% | 0.24 | ~1,400 | 9,000 |

**You need roughly 20% of the discovery budget you already pay for.** Stop judging supply per run — 60-per-run is a setting, not a limit.

---

## 5. The disposition model — replaces the pass/fail gate

### 5.1 Where leads are actually being lost — MEASURED behaviour, illustrative counts

```
60 discovered
40 identity ok        −33%   dupes, closed, wrong category    ← healthy, keep this
20 has contact route  −50%   ← recoverable, and free
 2 passes pain gate   −90%   ← this is a logic bug, not a filter
```

Two of those three losses happen **downstream of discovery**, which is why adding data sources does not fix them:

```
Add sources, double discovery:   120 → 80 → 40 →  4 sendable
Fix the two leaks, same input:    60 → 40 → 32 → 15 sendable
```

**Fixing beats doubling by 3.8×, and it costs nothing** because it is a routing change, not a data purchase.

**There is no discovery shortage. There is a retention shortage.** Make this the default response to any proposal to add a data source.

### 5.2 The single most expensive bug in the system

> **"No email found" and "no pain signal found" mean *we don't know yet*. They do not mean *no*.**

The current code turns not-observed into false and deletes the lead. Public-data qualification is probabilistic: the absence of an email does not mean unreachable, the absence of an ad in one source does not mean no budget, the absence of a pain keyword does not mean no problem. It means **incomplete evidence**.

### 5.3 Four dispositions — LOCKED

Replace the single pass/fail outcome with four.

| Disposition | Minimum condition | Next action | Must not happen |
|---|---|---|---|
| **Reject / suppress** | **Hard facts only:** closed, duplicate, wrong city, wrong category, explicit opt-out, invalid identity | Suppress permanently with a reason code | Never reject for missing evidence |
| **Hot** | Strong commercial signal + clear door + usable contact route + current evidence | Full sequence, per-lead artifact, priority human follow-up | Never let weak or stale evidence reach this lane |
| **Warm** | Real business in the right market, with *either* a commercial signal *or* a door *or* a usable route — but one piece missing | One short diagnostic email, no expensive proof asset. Cheap enrichment. Trigger monitoring | Never discard solely because a second gate is unknown |
| **Nurture** | Right business, right market, no current trigger | Store evidence, refresh in 30–90 days, re-enter on a trigger | Never re-contact without a new reason |

**Reason:** the strict money-and-pain intersection is excellent for protecting *expensive* actions and catastrophic as a gate on *existence*. Keep the strict gate for deciding who gets premium agent time, a generated artifact, and the strongest offer. Remove it from deciding whether a real business stays in the system.

**Yield from the same 60:** ~4 Hot and ~11 Warm, versus 2 total today.

### 5.4 Send order — LOCKED, and compatible with §2.3

Not a re-targeting. Order the same broad list; send from the top.

**Criteria, in priority order:**

1. One lost customer is worth **≥ $400** (so recovering a single booking covers a month's fee — see §6.3)
2. The inquiry is **perishable** (miss it and the sale is gone, not deferred)
3. The **owner reads their own inbox** (small enough that mail is not filtered by a gatekeeper)
4. **Not in the scorched-earth set**

**Scorched-earth set — do not lead with these:** dentists, chiropractors, med spas, HVAC, roofing, plumbing, personal-injury law.

**Reason:** these seven receive 20+ agency emails per week. Your email is not rejected there, it is pattern-matched and deleted before it is read. Everything *adjacent* to them is wide open, precisely because every spammer copied the same list.

**Warning about a prior recommendation:** an external report recommended solar/HVAC/roofing/plumbing partly because `lib/industryProfiles.ts` marks them low-saturation. Those constants were typed by the operator; the report read the project's own assumptions back as market evidence. Do not repeat this error — **never treat a config value as market data.**

---

## 6. Scoring and pricing

### 6.1 Split the score into four independent dimensions — LOCKED

The current single score mashes together questions with different answers, so a lead with a great problem and no email looks identical to a lead with no problem at all. They are completely different leads.

| Score | Question it answers | Inputs |
|---|---|---|
| **Identity confidence** | Is this the correct, real business? | Place ID, matching domain, phone, address, city, category |
| **Commercial fit** | Could they benefit and pay? | Service value, maturity, branches, booking/ecommerce stack, active acquisition, hiring |
| **Door evidence** | Is a concrete inquiry-loss problem visible? | The eleven doors in §4.3 |
| **Contactability** | Is there a permitted, usable path to a human? | §7 route ladder + permission basis |

Then compute two outputs:

```
premium_readiness = commercial_fit + door_evidence + contactability + evidence_confidence
opportunity_value = commercial_fit + route_quality + future_trigger + expansion_potential
```

**A lead can fail `premium_readiness` and still pass `opportunity_value`. That lead is Warm or Nurture — never Reject.**

### 6.2 Keep three concepts separate — LOCKED

The current system conflates them, which produces false confidence.

| Concept | Question | Example |
|---|---|---|
| **Evidence confidence** | Is the observed fact real and corroborated? | Two sources show the same business running an ad |
| **Commercial fit** | Do they resemble a client who benefits? | Sells high-ticket booked services, loses after-hours enquiries |
| **Buying readiness** | Is there a reason to speak *now*? | Recent negative review, new campaign, new branch, hiring, artifact viewed |

A confirmed ad pixel is evidence of a technical configuration. It is not proof of budget, decision authority, or willingness to buy an outside vendor.

### 6.3 Pricing — LOCKED, and it replaces the deal-value floor

**Retainer: $500–900/month. Wedge: $400–600 one-off.**

**Why not lower:** PKR 30,000/month ≈ $107. For a US/UK SMB that is not a bargain, it is a warning label — it reads as "offshore, cheap, will disappear." $500–900 sits in the normal band where the buyer does not have to construct a theory about why it is so cheap. Discounting below this *creates* the objection it is trying to avoid; use risk reversal instead (§10.4).

**The floor test, replacing `dealValue ≥ fee × 3`:**

> **Does catching them one extra customer pay for a month of you — or do you need to catch ten?**

At $700/month:

| Their business | One job | What $700/month must catch |
|---|---|---|
| Solar installer | $15,000 | 1 extra job every ~21 months. Barely a conversation. |
| Wedding venue | $4,000 | 1 extra booking every ~6 months. Easy. |
| Immigration consultant | $2,500 | 1 extra client every ~4 months. Easy. |
| HVAC / plumber | $450 | ~1.6 jobs **every month**. Viable, but you must sell. |
| Dentist | $300 | ~2.3 visits **every month**. Viable, requires an argument. |
| Hair salon | $70 | 10 appointments **every month**. Do not bother. |

**Why this is better than the code floor:** it is one sentence the prospect can verify in their own numbers, it quietly enforces the operator's own unit-value gate with no code, and it can be said out loud in the sales conversation — "you charge ~$4,000 for a wedding, I cost $700 a month, catch one extra booking a year and I've paid for myself." That is arithmetic, and arithmetic is much harder to argue with than a promise.

**Currency warning — the highest-risk number in the codebase.** `lib/leadGenModes.ts:17` declares `monthlyFeeTarget // PKR`; `lib/industryProfiles.ts` sets `baseDealValue` at PKR 50,000–150,000; the floor is `dealValue ≥ fee × 3`. If you convert the fee to USD and leave `baseDealValue` at PKR magnitudes, the floor passes trivially and filters nothing. If you convert both honestly, **6 of 11 profiles fail the floor and stop producing leads.** Resolve units in a **single commit**, before touching any weight. Better still: adopt §6.3's test and retire the multiplier floor entirely.

---

## 7. Contactability is a ladder, not a boolean — LOCKED

> December 2026: built. The letters in the code mean something else than in this table, see §0.1.

`hasEmail()` in `agents/contactStrategy/index.ts` currently means "a verifier said this address is valid." Everything else is discarded. That is the −50% leak in §5.1.

| Grade | Route | Action |
|---|---|---|
| **C1** | Verified business email, or verified role inbox on the matching domain | Full email sequence after suppression/compliance checks |
| **C2** | Website contact form, quote form, booking form, or public business phone | Human-reviewed email/form/phone; record exact action + timestamp |
| **C3** | Public business social profile with visible customer-service activity | Manual message only. No automation. |
| **C4** | WhatsApp link or number visible, no opt-in | Request permission via another route, or wait for customer initiation |
| **C5** | Only a directory listing, or a stale phone | Warm/Nurture. Re-research on a new trigger. |
| **C0** | No route, invalid route, or suppressed | Nurture or Reject depending on identity and opt-out status |

`info@theclinic.com` scraped from the footer is a **perfectly good route** and is being thrown away today. This change alone moves contactability from ~50% to ~80%.

**Persist per route:** `contact_route_type`, `contact_value`, `contact_confidence` (verified / likely / unverified), `contact_source`, `contact_last_checked_at`, `target_role`, `permission_basis`, `verification_cost`.

**Also fix the catch-all pool.** ~28% of addresses are discarded as unverifiable. A catch-all is not invalid — it is *unknown*. Send to catch-alls from a separate domain, at low volume, with a tighter bounce threshold. This recovers roughly a quarter of the list.

---

## 8. Change detection — the highest-leverage free addition

**Build this before any new data source.**

State signals ("has no booking form") give you an evergreen list you could email any week, which is why they carry no urgency. Change signals give you a reason to email *today*.

**The asset already exists:** cross-run identity keys are already stored for deduplication. Turn that dedupe table into a **change-detection table** — diff each scrape against the previous one.

**Diffs to detect:**

| Change | Meaning |
|---|---|
| Ads appeared / ad count increased | Money just started moving |
| Rating crossed below 4.0 | Fresh, felt pain |
| Review count jumped | Demand spike → more missed calls |
| New negative review with a reachability complaint | Door #1, freshly opened |
| Address changed / second location appeared | Expansion; new systems needed |
| Hours changed | Operational change |
| Website changed after a long dormancy | Someone is spending again |
| `business_status` changed | Suppression trigger |

**Why this matters more than any vendor:** it costs nothing, it uses data you already collect, no competitor in that inbox has it, and it is the only honest answer to "why are you emailing me now."

---

## 9. Data sources

### 9.1 The rule that governs all sources — LOCKED

> **Use a second source to FIND things. Never to APPROVE things.**

Corroboration is a **shrinking** operation, always:

```
AND — require a match in both sources   →  1,000 leads becomes ~450
OR  — keep if either source has it      →  1,000 leads stays 1,000
```

Corroboration decides who deserves *expensive treatment*. It must never decide whether a lead **exists**.

### 9.2 The reframe — LOCKED

> **Judge a source by the new EVIDENCE it brings, not the new BUSINESSES it brings.**

**Worked example:** Yelp's business list overlaps Google Maps by roughly 70–85%, so as a discovery source it is near-worthless. But Yelp review text is an **independent corpus of customer complaints** — and complaints are the winning door. Searching two review corpuses instead of one lifts door #1 from ~10% to ~14–18% of base. Yelp brings almost no new businesses and ~50% more of the single most valuable signal.

Hotfrog is the inverse: a few new businesses, no new evidence.

### 9.3 The test — run before integrating anything

Pull 200 records for **one** city × category, then measure three things:

1. % that are businesses **not already in the base**
2. % that give a **contact route not already held**
3. % carrying an **evidence type unavailable elsewhere**

**If all three are under ~15%, the source is clutter. Reject it.** One hour of work; saves weeks of dedupe debt.

### 9.4 Approved sources, in build order

> December 2026: §0.1 says which of these are in use.

| # | Source | Cost | What it is for |
|---|---|---|---|
| 1 | **Own past scrapes, diffed** | free | Change signals (§8). Do this first. |
| 2 | **Yelp Fusion API** | free tier | Second review corpus → ~50% more of door #1 |
| 3 | **Meta Ad Library API** | free, public | The money signal: are they paying for demand right now |
| 4 | **Companies House (UK)** | free, API + bulk | Incorporation date ("just opened") and **officer names** — the real owner's name for the email. Almost nobody prospecting SMBs uses this. |
| 5 | **US city open-data portals** (NYC, Chicago, LA, SF, Austin, others) | free | Business licences with issue dates → "opened 6 weeks ago, no incumbent agency" |
| 6 | **Wayback Machine CDX API** | free, no key | When the site last meaningfully changed. Both "dormant 4 years" and "changed last month". |
| 7 | **PageSpeed Insights API** | free, generous | Google's own field data — a third party stating the fact, not you. Already wired at a 10,000 cap. |
| 8 | **US Census County Business Patterns** | free | Deterministic city × category list building. Replaces the LLM guessing suburb names in `lib/geoCoverage.ts`. |
| 9 | OpenStreetMap / Overpass | free | Free geographic enumeration |
| 10 | Trustpilot | free to read | Third review corpus, mainly UK |

### 9.5 Rejected, with reasons

| Source | Verdict | Reason |
|---|---|---|
| **Hotfrog** | Reject | Thin, stale, duplicate-heavy for the US — by its own search pages' evidence. Fails all three §9.3 tests. Costs dedupe work, returns no new evidence. |
| **Clay** | Defer to ~month 6 | Real tool. But at ~1 credit/record it pushes $150/month infra toward $250, to find emails that are mostly sitting in the website footer for free. For local SMBs, role inboxes are ~80% of the value at zero marginal cost. |
| **TinyFish** | Defer | Reasonable later for the awkward 10–20% of sites that will not parse. Not a pre-launch tool. |
| **BuiltWith / Wappalyzer** | Reject | Pixel and booking-stack detection already happens from raw HTML, cheaper. |

**Free-tier caveat:** several of these providers changed terms during 2025 — Google Maps Platform restructured its free allowance, and Yelp's daily call limit has moved. **Verify current limits before building against any specific number in this table.**

---

## 10. The outreach system

### 10.1 Volume — LOCKED, and this reverses an earlier recommendation

**One lane. 12–15 first-touch emails per day. ~264–330 per month. Every one carries the best available signal and a per-lead artifact.**

An earlier version of this plan proposed two lanes — a "sniper" lane at 12–15/day plus a volume lane at 55/day, ~1,474 sends/month. **That was wrong.** Re-running the funnel:

```
Sniper lane alone         →  1.61 closes/month
Sniper + volume combined  →  1.06 closes/month
```

The good lane alone produces **+52% more closes on 18% of the volume.** The volume lane is not merely inefficient, it is *negative*: it consumes ~18 of 55 monthly hours, ~$90/month in extra mailboxes and credits, and generates ~36 bounces that put the sending domain at risk — to deliver 0.38 closes. It also dilutes the learning signal, because mixed-quality sends make it impossible to tell whether a low reply rate came from the copy or the list.

**Record this reversal openly in any future discussion.** It is the clearest example of the standing rule: for a solo operator, throughput is not the constraint — attention is.

### 10.2 Sequence — LOCKED

| Touch | Day | Content |
|---|---|---|
| 1 | 0 | The observation + the artifact link. No ask beyond "worth a look?" |
| 2 | 3 | One line. Bump the artifact, nothing new. |
| 3 | 8 | Second angle, or a case study once one exists |
| 4 | 15 | "Should I close your file?" |

**Total window 21–30 days, 4 touches.** Stop instantly on reply, bounce, or unsubscribe.

**Why 0/3/8/15 instead of the hardcoded 0/4/8:** `agents/drafting/index.ts:425/431/437` re-hardcodes Day 0/4/8 and **discards the model's `delayDays`**. 0/4/8 compresses a US/UK B2B decision into eight days and reads as pressure. And the fourth touch is the one most operators omit and is frequently the highest-reply message in the sequence, because it is the only one that costs the recipient nothing to answer.

### 10.3 Copy constraints — LOCKED, imposed by the code

`containsUnsupportedClaim` in `agents/drafting/index.ts` rejects any draft containing `\d+%`, `\d+x`, `$\d+`, the word "guarantee", or the word "revenue".

**Do not weaken this guard. Write copy that does not need those tokens.** The constraint is a gift: it forces every email to be observation + arithmetic rather than claim + promise, which is exactly what survives a skeptical read. State *their* numbers, not your results.

**The shape of the Day 0 email:**

```
Subject: the review from [month]

[Name] —

Saw a review on your Google listing from [month]: "[exact quote about
not getting through]".

You're also running ads right now — so you're paying for the call that
review is about.

I set up a working version of a fix on your number: an unanswered call
gets a text back within 30 seconds, and the text books the job. Call
your own line and you'll see it.

  [artifact link]

Yours either way. Want me to leave it on?
```

Every sentence is either a fact they can check or a question. No adjectives, no claims, no attachment, no calendar link. **The ask is a click, not a call.**

### 10.4 The five levers — LOCKED

1. **Lead with the artifact, never the call.** A pre-built working thing shifts the burden of proof from them to you.
2. **Buy urgency with change-events (§8).** "Why now" must be a fact about their week, not enthusiasm about yours.
3. **Reverse risk instead of discounting.** "Yours either way", 30-day pilot, cancel anytime. Discounting below $500 creates the credibility objection it was meant to avoid (§6.3).
4. **Send narrow, learn, then widen.** 200 sends against ONE signal in ONE category band. Mixing signals early produces selection noise you cannot decompose.
5. **Hunt incumbency, not absence.** "Already has an agency" is *qualifying* — validated budget plus a beatable incumbent. Re-weight "clearly paying someone and clearly underserved" **above** "has nothing." Businesses with nothing often have nothing for a reason.

### 10.5 Optimise artifact view rate, not reply rate — LOCKED

**Primary leading indicator: the % of recipients who open the artifact link.**

Reply rate is lagging, sparse at this volume, and confounded by copy, timing, and inbox placement all at once. Artifact views arrive in hours, at roughly 5–10× the volume of replies, and isolate the one thing that actually differentiates this system from every other agency email in that inbox. If views are healthy and replies are not, the problem is the ask. If views are near zero, the problem is the subject line or the deliverability — and those are different fixes.

### 10.6 Who to address

**Target the operations or practice manager where identifiable, not the owner and not `info@` by default.** The person in daily pain from unanswered calls is the person answering them. They cannot buy, but they forward — and an internal forward is worth more than a cold open. Where no role is identifiable, `info@` at C1/C2 is fine.

---

## 11. Sending infrastructure

### 11.1 Current state — the blocker

**Sending has never worked and cannot work as written.** `server.ts:984` returns HTTP 503 `LIVE_SENDER_NOT_CONFIGURED` **when `PRODUCTION_SENDING_ENABLED === 'true'`.** The flag that enables sending is the flag that disables it, and there is no send adapter behind it. **Zero touches have ever fired.**

Everything else in this document is downstream of fixing that.

### 11.2 Required before the first real send — LOCKED

| # | Item | Why |
|---|---|---|
| 1 | SPF, DKIM, DMARC aligned on the sending domain | Without all three, bulk mail to Gmail/Yahoo is rejected outright under their bulk-sender rules |
| 2 | `List-Unsubscribe` **and** `List-Unsubscribe-Post` headers | One-click unsubscribe is mandatory for bulk senders to Gmail/Yahoo |
| 3 | Bounce + complaint webhook writing to the suppression table | Blind sending destroys a domain in days |
| 4 | Reply detection that halts the sequence | A follow-up after a reply is the single most damaging deliverability and credibility error |
| 5 | Circuit breakers: hard-stop at **>3% bounce** or **>0.1% complaint** | These are the thresholds at which providers begin filtering the domain, not warning about it |
| 6 | Real provider delivery states, not the local `sent` flag | The current flag records intent, not delivery |

### 11.3 Mailbox ramp

Warm the domain and mailbox before volume. Roughly: 5/day in week 1, 10/day in week 2, 15/day in week 3, then hold at the §10.1 target. At 12–15/day a single well-warmed mailbox is sufficient — this is another reason the volume lane was a mistake, since 55/day would have required multiple mailboxes and multiple domains to warm in parallel.

Keep catch-all sends on a **separate domain** (§7) so that pool's higher bounce risk cannot contaminate the primary.

**Unverified — verify before ramping:** whether Migadu's Acceptable Use Policy permits cold or bulk outreach. This could not be checked and must not be assumed.

---

## 12. Ranked code fixes

> December 2026: all of this is done, except number 2. See §0.1.

Do them in this order. The order is chosen so that every step makes the *next* measurement possible, rather than making the system larger.

| # | Fix | Reason |
|---|---|---|
| 1 | Add `'email'` to `allowedChannels` in `server.ts:938` (`/api/leads/:id/manual-outreach`) | **Highest value-per-character in the repo.** Its absence severs outcome logging for the primary channel — you cannot learn from sends you cannot record. |
| 2 | Build the send adapter and **invert** the flag at `server.ts:984`; add the bounce webhook and `List-Unsubscribe` headers | Unblocks everything |
| 3 | Follow-up scheduler that honours the model's `delayDays` (remove the hardcoded 0/4/8 at `agents/drafting/index.ts:425/431/437`) | Enables the §10.2 sequence |
| 4 | Resolve PKR vs USD in a single commit (`leadGenModes.ts:17`, `industryProfiles.ts` `baseDealValue`, the `× 3` floor) | Silent filter corruption either way; see §6.3 |
| 5 | Implement the four dispositions (§5.3) and the contactability ladder (§7) | The 3.8× yield gain, for $0 |
| 6 | **Wire or delete** `harvestSignals()` and `runOfferStrategyAgent()` | Both are orphaned — `harvestSignals()` has zero callers, `runOfferStrategyAgent()` is referenced only by its own definition. Tuning weights inside dead code is the worst possible use of time. |
| 7 | Raise the zod cap at `server.ts:114` (`limit: min(1).max(10)`) and make it env-tunable | It is the real per-run output ceiling and is currently unreachable from config |
| 8 | Change `MARKET_MAX_RECENT_OUTREACH` to per (city × category) at ~75, and move the check **before** Stage 2 spend | At 10/city/90d, 1,500 emails/month needs ~450 distinct US cities against ~340 metros over 100k. And the check currently runs *after* full enrichment, so you pay to enrich leads you then refuse. |
| 9 | Fix the confidence ceiling in `offerStrategy.ts` | Confidence maxes at 55, `pursue` needs ≥45, and `saturationLevel === 'high'` applies −15 → caps at 40. Clinics, food, salons and realty can **never** reach `pursue`. |
| 10 | Add bare `'CLOSED'` to `CLOSED_STATUSES` in `moneyPainGates.ts` | Currently pitching dead businesses |
| 11 | Fix `markCorroboration` (requires 2 distinct sources) | As written, **no money signal is ever corroborable** — a permanently unsatisfiable condition |
| 12 | Include `'simulated'` in the channel metrics at `server.ts:1336/1348` — or remove those metrics | They are permanently null today, which looks like zero performance rather than no data |

**Then, in this order:** scrape-diff change detection (§8) → the ads-to-weak-landing-page signal → the catch-all pool (recovers ~28% of discarded addresses) → reply classification.

### 12.1 Things previously called constraints that are not

Recorded so that time is not spent re-solving them:

- **ZeroBounce 100/month** is an env-overridable default; +2,000 credits ≈ $16. Snov is a parallel verification path, not a fallback.
- **`painScore` sums across all pain types**, so US/UK SMBs that have a website but no booking path *do* clear the gate.
- **`/api/outreach/consent` exists.**
- **`lib/geoCoverage.ts` is not PK-hardcoded** — it ships US examples (Denver, Austin).
- **`FINDER_MAX_PIPELINE_CANDIDATES` and `APIFY_MAX_QUERIES_PER_CATEGORY` are dead env vars** — setting them does nothing.
- **`lib/channelPriors.ts`** has a South-Asia/MENA regex routing to WhatsApp-first and **no US/UK branch**, which means US/UK leads correctly fall through to email. This is fine as-is.

---

## 13. Metrics and the 200-send learning protocol

### 13.1 The standing rule — LOCKED

> **Until 200 emails have been sent and logged, the answer to every "should we build X?" is: not yet.**

This applies to every external recommendation, including the ones adopted in this document. Two commissioned external audits produced dozens of build proposals; both were written for a system that had sent zero emails. Their own Priority 0 was the only priority. **Building more before sending anything is the failure mode this project is closest to.**

### 13.2 Dashboard — what the operator should see first

Not "leads discovered." In priority order:

1. **Replies waiting**, with an SLA clock per reply
2. **Artifact views** in the last 48 hours
3. Sends today vs the ramp target
4. Bounce % and complaint % against the circuit-breaker thresholds
5. **Per-signal emission counts** — how many leads each door produced this run

Item 5 matters beyond curiosity: a dashboard showing emission counts per signal would have surfaced the orphaned-subsystem bug months ago, because the count would have been flat zero.

### 13.3 What the first 200 sends must produce

Every number in §14 is a **PRIOR**. The first 200 logged sends exist to replace them:

| Prior to correct | Current assumption |
|---|---|
| Door #1 supply as % of base | ~10% |
| Door #1 reply rate | ~13% |
| Contactability after the ladder | ~80% |
| Artifact view rate | unknown — no prior at all |
| Reply → call rate | unknown |
| Call → close rate | unknown |

**Design constraint for the experiment:** 200 sends against ONE door in ONE category band. Mixing doors early makes a disappointing reply rate uninterpretable, because you cannot tell whether the door, the copy, or the list was at fault.

**Statistics discipline:** at n=200 with a 13% expected reply rate you expect ~26 replies, and the 95% confidence interval on that is roughly 9–18%. Use the **Wilson score lower bound**, not the raw proportion, when comparing doors — otherwise a door that got lucky in 40 sends will beat one that is genuinely better. Use **MAE** against closed-won values for deal-value calibration.

**Preserve the near-miss pool.** Leads that scored just below any threshold must be retained and labelled, not discarded. Without them there is no way to tell whether a threshold is set correctly — you only ever observe outcomes above it.

---

## 14. Numbers appendix — every figure, marked

Nothing here is a measurement from this project's own data unless marked MEASURED.

| Figure | Value | Status |
|---|---|---|
| Operator capacity | ~55 h/month (2–3 h/day) | MEASURED (stated) |
| Emails sent to date | 0 | MEASURED |
| Delivery ceiling | ~12 active clients ≈ 55 h | derived |
| Target | 2 closes/month | derived from the ceiling |
| Apify budget ceiling | 9 accounts × $5 = $45/mo ÷ $0.005/result = **9,000 places/mo** | MEASURED from `lib/apifyBudgetTracker.ts` |
| Discovery needed at 15/60 yield for 330 sends/mo | ~1,300/mo → **15–20% utilisation** | derived |
| Per-run output cap | 10 | MEASURED, `server.ts:114` |
| City cooldown | 10 per city / 90 days | MEASURED, `runOrchestrator.ts:2071-2098` |
| Current funnel yield | 60 → 40 → 20 → 2 | PRIOR (shape MEASURED from code logic) |
| Repaired funnel yield | 60 → 40 → 32 → 15 | PRIOR |
| Door #1 supply / reply | ~10% / ~13% | **PRIOR** |
| Generic "no website" supply / reply | ~38% / ~1.5% | **PRIOR** |
| Eleven-door union | 34% pessimistic / 45% realistic / 57% light-correlation | **PRIOR** |
| Sniper vs sniper+volume | 1.61 vs 1.06 closes/mo | derived from PRIORs |
| Scenario: engine as-written at US/UK | 0.03 closes/mo (~1 client / 29 months) | derived |
| Scenario: month 3 repaired | 1.1 closes/mo | derived |
| Scenario: month 6–9 with case studies | 3.0 closes/mo | derived |
| Infra cost | ~$150/mo | estimate |
| CAC vs LTV | $88–150 vs ~$6,000 | estimate |
| Retainer | $500–900/mo; wedge $400–600 | LOCKED decision |
| Yelp ∩ Google Maps business overlap | 70–85% | **PRIOR** |
| Catch-all share of discarded addresses | ~28% | **PRIOR** |

> **Tuning a PRIOR before you have data is astrology.** If a decision depends on a PRIOR, the decision is provisional; if it depends on a LOCKED item, it is not up for re-litigation.

---

## 15. Anti-patterns — do not do these

1. **Do not add a data source to fix a retention problem.** §5.1. Always ask which of the three losses the source addresses.
2. **Do not treat missing evidence as negative evidence.** §5.2. The most expensive bug in the system.
3. **Do not use a second source to approve a lead.** §9.1. Corroboration only ever shrinks.
4. **Do not read config values as market data.** §5.4. `industryProfiles.ts` saturation levels were typed by the operator, not measured.
5. **Do not tune weights inside dead code.** §12 item 6.
6. **Do not build a second product before 5 live clients on the first.** §3.5.
7. **Do not pivot to a narrow vertical.** §2.3. Propose runtime filters, doors, and send order.
8. **Do not increase volume to fix a low reply rate.** §10.1. It compounds the deliverability risk and destroys the learning signal.
9. **Do not discount below $500/month.** §6.3. Use risk reversal.
10. **Do not lead with "website" in a US/UK cold email.** §3.3. Most commoditised pitch in that market.
11. **Do not weaken `containsUnsupportedClaim`.** §10.3. Rewrite the copy instead.
12. **Do not re-raise channel, domain, Apify accounts, or legal as the primary risk.** The operator considers these settled for their context.
13. **Do not send a follow-up after a reply.** §11.2 item 4.
14. **Do not discard near-miss leads.** §13.3. They are the only way to validate a threshold.
15. **Do not automate Instagram or Facebook cold outreach.** §16.2. The API cannot initiate, and the account risk is real.

---

## 16. Future enhancements, phased

Each phase is gated on the previous one being *measured*, not merely built.

### 16.1 Phase 1 — after 200 logged sends

Reply classification (interested / not now / wrong person / unsubscribe) feeding disposition changes automatically. Change-detection triggers re-entering Nurture leads into Warm. Threshold re-fitting against the first real outcome data, using the near-miss pool. The first case study, written the day the first client sees a recovered booking.

### 16.2 Phase 2 — after 5 live clients

Second product, chosen by the §3.5 rule — most likely **reactivation campaigns against the client's existing customer list**, because the same engine nearly does it already and it requires no new channel. Clay for the awkward 10–20% of contact research (§9.5). TinyFish for sites that will not parse. The Instagram and Facebook modes reactivated **only** for PK/Gulf, where the WhatsApp adapter and the language edge apply — cold outreach there stays manual and human-approved, because the Instagram Messaging API cannot initiate a conversation and only permits replies inside the 24-hour window after the customer messages first. The concierge product itself is fully legitimate on those channels, because the client owns the Page and the customer initiates.

### 16.3 Phase 3 — after the funnel is calibrated

Multi-tenant concierge dashboard for clients. Outcome data from live clients feeding back into scoring calibration — closed-won deal values correcting `baseDealValue` by MAE. A blind Arbiter routed through a *different* model provider than the scorer, so that a single provider's systematic bias cannot pass unnoticed. Geographic expansion using Census CBP for deterministic city × category enumeration rather than an LLM inventing suburb names.

### 16.4 Explicitly parked

The Roman-Urdu drafting path (dormant for US/UK, keep the code). The WhatsApp channel adapter (becomes the PK/Gulf adapter, not wasted work). Anything that increases send volume beyond §10.1.

---

## 17. Open questions

Present these as unresolved, not as settled facts:

1. **Migadu's AUP** — does it permit cold or bulk outreach? Unverified. Read it before ramping.
2. **2025 free-tier terms** for Google Maps Platform and Yelp Fusion. Both changed; the numbers in §9.4 predate confirmation.
3. **Artifact view rate** — no prior exists at all. It is the primary metric in §10.5 and is completely unmeasured.
4. **Reply → call → close rates.** No data. The scenario figures in §14 are structurally sound and empirically unfounded.
5. **Whether the operator's own delivery quality holds at 12 clients.** The 55-hour ceiling assumes onboarding times that have never been observed.
6. **Which of the eleven doors actually correlates.** The union estimates in §4.5 assume light correlation; heavy correlation would cut supply materially.

---

## 18. The one-paragraph summary, if the reader stops here

*(August 2026. Since December, "one product" reads: the one service of nine that this lead needs, §3.0.)*

Prospera is an engine that has never fired. The strategy problem is not the market — US/UK cold email to local SMBs is fine — it is that the system hunts **latent** pain (deficiencies it noticed) rather than **felt** pain (what the owner is already annoyed about), and that it deletes any lead whose evidence is merely incomplete. Fix those two things and the same 60 discovered businesses yield 15 sendable leads instead of 2, at no cost. Sell **one product** — missed-inquiry recovery — through **many doors**, the best of which is a Google review where a customer says nobody answered, because that is the prospect's own customer stating the problem, it is free to detect, and it converts to money as arithmetic rather than a claim. Send **12–15 a day, not 55**, each carrying a pre-built working artifact. Price at **$500–900/month**, and qualify with one sentence: does catching them one extra customer pay for a month of you? Then send 200 emails and let the data replace every estimate in this document.
