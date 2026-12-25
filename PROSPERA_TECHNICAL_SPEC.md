# PROSPERA TECHNICAL SPEC v2.0

How the machine works, and why it works that way.

- **Date:** 25 December 2026. It replaces v1.0 of 24 August 2026. The old text is still in git: `git show 2e6ce98:PROSPERA_TECHNICAL_SPEC.md`.
- **Companion:** `PROSPERA_SYSTEM_SPEC.md` says what we sell, to whom, and why. This document says how the app does it. Where the two disagree, the system spec wins on intent and this one wins on mechanism.
- **For:** an engineer or an LLM who has to extend or repair the app without knowing its history. Every decision stands next to its reason. When the reason is gone, the decision can go too.

Everything described in §1 to §17 is built and runs. What is not built stands in §19.

---

## 0. How to read the numbers, and five laws

| Tag | Meaning |
|---|---|
| **LOCKED** | A decision. Do not discuss it again without new evidence. |
| **MEASURED** | Read from this app or from the provider. |
| **PRIOR** | An estimate. It waits for real data. |

Every weight and limit of the score (§5, §6) is a **PRIOR**. Tuning a PRIOR before you have data is astrology. The first 200 logged emails are the data.

**Law 1. AI proposes, fixed rules decide.** No model output changes what happens to a lead. Today AI does two things in the lead engine: it makes the wording of an email sound natural, and rules check the result; and it reads chat answers that have no clear words, where you have the last word. Reason: models change between versions, and a rule that drifts in silence cannot be checked.

**Law 2. "Not seen" is not "no".** A fact is true, false or unknown. "We found no email" is unknown, not "cannot be reached". Reason: this mistake threw away more good leads than any other.

**Law 3. Spend in order.** First what is free and already here, then free limited services, then paid ones. A rule that can end the work on a lead runs as early as it can.

**Law 4. A second source may find a business. It never has to approve one.** Asking two sources to agree shrinks the list, and most where the coverage is thin.

**Law 5. Every sentence to a business stands on a stored fact.** Reason: the owner can ask "how do you know that?", and nothing else stops a model from inventing.

---

## 1. The shape: two engines, one database

```
                  PostgreSQL (server/db)
        leads · signals · facts · contacts · clients · talks
              ▲                               ▲
              │                               │
   A. LEAD ENGINE                    B. CLIENT ENGINE
   finds, checks, scores,            answers a client's customers
   writes the message                on WhatsApp, Messenger,
   orchestrator/ agents/ lib/        Instagram and web chat, and books
              │                      server/services/{conversation,
              │                      booking,knowledge,delivery}
              │                               ▲
              └── builds a demo with ─────────┘
                  the public facts of a lead
```

**The rule between them:** A may use the builders of B. B never imports anything from `orchestrator/`. A paying client's chat must not stop because a lead search has a problem.

| Directory | What is in it |
|---|---|
| `server.ts`, `server/app.ts` | Start and stop; the web server with the login gate and all routes |
| `orchestrator/` | The order of the work: searches, one lead from start to end, the live log |
| `agents/finder` | Google Maps, ads, hard facts, who comes first |
| `agents/enrichment` | Reads websites |
| `agents/contactStrategy` | Finds an address, plans the contact |
| `agents/drafting` | Writes and checks the message |
| `agents/replyClassifier` | Sorts answers |
| `lib/leadEngine` | The rules: decision, contact ladder, trades, permission, status flow |
| `lib/signals` | What counts as proof, and how much |
| `lib/budget`, `lib/search`, `lib/core` | Limits, outside services, AI models, cache |
| `server/services`, `server/workers` | Everything around a lead after the search, the client engine, timed jobs |
| `src/` | The screens |
| `tests/` | One command runs all of it: `npm test` |

---

## 2. The way of one lead

```
 SEARCH "septic service in Austin"                          orchestrator/pipeline.ts
   │
   ▼
 found businesses of this cell ── too few? ── Google Maps    orchestrator/foundBusinesses.ts
   │  hard facts leave some out   (max. 2 searches a run)    agents/finder/*
   │  who pays Google comes first
   ▼
 a round of 4 to 12, best first ── reviews for this round    lib/reviews/googleReviews.ts
   │
   ▼                      (8 at the same time)               orchestrator/leadProcessor.ts
 read the website, the app, the register, the reviews        agents/enrichment
   ▼
 signals: demand, problems, changes, interest                lib/signals
   ▼
 which of the nine services solves the best problem          lib/leadEngine/services.ts
   ▼
 decision ── stop ──► left out                               lib/leadEngine/leadDecision.ts
   │
   ├─ a good address can still change it ── find one, decide again    agents/contactStrategy
   ▼
 ┌──────────────┬────────────────┬───────────────┬──────────────┐
 email to       words for a      one question    later, with
 approve        call or form     for you         a date
 (hot, warm)    (warm)           (check)         and a reason
   │
   ▼
 you approve ─► you send it ─► follow-ups 3/8/15 ─► answer ─► meeting ─► client
```

The run goes on in rounds until it has the number of good leads that was asked for (an email to approve or words for a call), or until nobody is left. A round is twice as long as the number that is still missing, because about every second business becomes a good lead (PRIOR).

**No step waits for AI.** Without AI the standard text goes out, and it is a complete email (§8).

**Status of a lead** (`lib/leadEngine/leadStateMachine.ts`):

```
found → enriching → enriched → scored → drafting → awaiting_approval → approved → sent → contacted
                                   ├→ qualified_no_contact (by hand) ────────────────────────┘
                                   ├→ verification_required (a question)
                                   ├→ nurture (later)            replied → interested → meeting_booked
                                   └→ rejected / failed                  → proposal_sent → won / lost
```

A lead whose work was cut off starts again at `enriching`. What it needs is in the cache, so nothing is paid twice.

---

## 3. Finding businesses

### 3.1 Cells and the waiting list

A **cell** is one trade in one place. Google Maps shows up to 120 businesses for one search, and a run needs perhaps ten. All of them are stored (`discovered_businesses`), best first. The next search for the same cell starts with those that wait, and Google Maps is asked again only when too few are left.

Reason: before, a search bought 50 businesses, used about 15, and marked the rest as "already seen" for ever.

- The same words are not asked again for 30 days, because Google shows nearly the same businesses. After that the search uses other names under which Google lists the trade there.
- At most 2 Google Maps searches per run, 40 to 120 places each.
- The search request has a key, so a double click starts one search. The key holds only while that search runs.
- A run holds a lease of 10 minutes that it renews. After a restart another process continues it.
- A lock per business (`withBusiness`) keeps two searches from working on the same one.

### 3.2 Sources

1. **SerpAPI**: 20 businesses cost one of 250 free searches a month.
2. **Apify**: $0.004 per business. It comes second, because its free $5 is the only way to read many reviews, and reviews are the proof.

100 of the 250 SerpAPI searches stay for work on single leads.

### 3.3 What leaves a business out (`hardFacts.ts`)

Only facts: closed for good, not in the country that was searched, a public body (a `.gov`, `.edu`, `.nhs.uk` website, or the whole Google category), a directory. A word inside a name proves nothing: "Courtney's Salon" is no court. Everything that is only less likely changes the order, not the list.

### 3.4 Who comes first (`firstScore.ts`)

This order is made before anything is paid for one business.

| Fact | Points |
|---|---|
| Size of one job in the trade | very high 30, high 24, medium 16, low 6, unknown 12 |
| Customers need help at once | +10 |
| Customers call in the evening, and it is closed then | +6 or +12 |
| Reviews: 10 / 30 / 100 or more | +5 / +10 / +15 |
| Rating under 4.6 / under 4.2 | +12 / +18 |
| Has a website, or none but a phone and 10 or more reviews / a phone / neither | +12 / +8 / −40 |
| Shown in Local Services Ads / in other Google ads | +25 / +15 |
| Crowded trade (gets sales emails every day) | −15 |
| Part of a chain | −15 |

Crowded trades are the ones the system spec wants last: plumber, heating and cooling, roofer, solar, med spa, dentist, chiropractor, personal injury lawyer, real estate, insurance. Last, not forbidden.

### 3.5 Who pays Google (`googleAds.ts`)

Two SerpAPI searches per new cell show the ads and, in the US, everybody in the Local Services Ads of that trade. The answer is kept for 30 days.

For the AI assistant this is the best sign of demand we know: Google can charge a Local Services advertiser for a call that was missed during business hours when the caller waits more than 20 seconds. So a missed call costs this business twice.

An ad that was not seen proves nothing (Law 2). Nobody is ever marked "does not advertise".

### 3.6 Reviews (`googleReviews.ts`)

- For the round that is worked on: the 10 lowest rated reviews of each business, about $0.006 (Apify). When Apify cannot, SerpAPI reads them, one search per business.
- A business with 4.95 or better and fewer than 60 reviews has no bad review, so nothing is bought.
- When all ten are bad and none shows a problem that one of our services solves, one more search looks through all its reviews for the word "call". Google takes one word, and calls are what people complain about most.
- Reviews are saved with the business at once, so a restart does not pay for them again. Up to 100 are kept.
- The name of the reviewer is not stored.

### 3.7 One business, one lead (`businessKeys.ts`)

Two listings are one business when they share the Google place id, the phone number (E.164) or the own website. An equal name proves nothing, and a shared platform such as Facebook or Booksy proves nothing either.

### 3.8 What a free month gives (calculated from the provider's prices)

| | Businesses |
|---|---|
| Found through SerpAPI (150 searches, 5 per new cell with 60 places) | about 1,800 |
| With reviews through Apify ($5, 10 reviews each) | about 830 |
| Needed for 330 first emails a month (system spec §4.5, PRIOR) | about 1,400 |

So **reviews are the bottleneck, not businesses**. The rule for businesses with only top ratings and the SerpAPI fallback help a little. With the rate that the system spec expects (0.24 emails for each business found, PRIOR), a free month is enough for about 200 first emails. That is the number that §13.1 there asks for before anything else is built.

---

## 4. Reading a business (`agents/enrichment`)

No AI takes part here, so nothing is a guess.

1. **The website**, home page and the contact, about and booking pages. First our own request and local browser (Playwright). Firecrawl gets only the sites that turn us away, up to 4 credits.
2. **No website on the listing?** One web search first. The site counts only when it shows the same phone number or street. Nobody wants an email that says "you have no website" when they have one.
3. **Ways in:** booking, form, phone, WhatsApp: working, broken or missing.
4. **Tools and ad tags:** booking software, job software, call tracking, tags of Google, Meta and TikTok ads.
5. **UK only:** Companies House: is it registered, does it still trade, who is the director.
6. **The owner:** from the site, then from signed replies to reviews, then from the register.
7. **Speed on a phone:** Google PageSpeed, free.
8. **Reviews:** fixed patterns find "nobody answered", "they lost my paperwork", "I wish they had an app", "the website is wrong" and similar (`complaintPatterns.ts`). Praise with the word "never" in it is praise. A wish for an app counts in a good review too.
9. **Software and handwork** (`siteFacts.ts`, from the pages that are read anyway): paper forms to download, Google Forms, forms that go back by email, a job advert for the office, a customer login at their own address, links to an app, the version of WordPress.
10. **Their app** (`server/services/externalSources/appStore.ts`): when the site links to an app in the App Store, Apple tells us its rating, its last update and the newest reviews. Free, no key, at most two questions for one app. An app counts as theirs only when the publisher carries their name. When a booking company publishes it, we cannot repair it. Google Play has no free list like this, so of an app there we only know that it exists.

Why a site could not be read matters:

| Reason | Meaning |
|---|---|
| `gone` | The address does not exist or answers 404. Counts as a dead website. |
| `no_answer`, `server_error` | Unknown. If too little is known for a decision, the lead is looked at again after 14 days (3 days when we are not sure who the business is). |
| `blocked`, `robots` | Unknown. The site does not want programs. |
| `certificate` | A browser warns its visitors. |

Website quality is `none`, `poor`, `decent`, `good`, `excellent` or `unknown`. "Unknown" is never shown as "decent".

---

## 5. Signals (`lib/signals`)

A signal is one observed fact with a weight, a source, a date and a stored piece of evidence. `signalList.ts` is the only list.

**Demand** (the business pays for customers, or has many):

| Signal | Weight |
|---|---|
| In Google's Local Services Ads now | 50 |
| Runs Google ads now | 45 |
| Tag of Google Ads on the site / call tracking | 35 / 35 |
| Tag of Meta ads / of TikTok ads | 30 / 20 |
| Job software / booking software | 25 / 25 |
| Gets customers from a marketplace | 20 |
| Online shop / is hiring | 15 / 15 |
| 40 / 100 / 300 or more reviews | 15 / 30 / 40 |

`detectSignals` in `signalHarvester.ts` is the only list of detectors. The search and the tests both use it.

**Problems: a customer who wants to buy cannot get through**

| Signal | Weight |
|---|---|
| Customers say nobody answers: 1 / 2 / 3 or more reviews | 45 / 50 / 55 |
| Booking link broken / contact page broken | 45 / 45 |
| Website gone / no website on the listing | 45 / 40 |
| Pays for ads that lead to a page without a way in / a very slow page | 45, 40 / 20 |
| Appointment trade without online booking | 40 |
| Promises emergency service, but is closed then | 40 |
| Closed when its customers call | 30 |
| Bad reviews without an answer (3 or more) | 25 |
| Only a phone number / a form that needs the visitor's own email program | 25 / 25 |
| No online booking / not made for phones | 20 / 20 |

**Problems: handwork, old software, no software**

| Signal | Weight |
|---|---|
| Certificate not valid / no HTTPS at all | 40 / 35 |
| Customers ask for an app: 1 / 2 or more reviews | 40 / 50 |
| App reviews about faults: 1 / 2 or more | 40 / 45 |
| App reviews that say it is hard to use: 1 / 2 or more | 35 / 40 |
| Paper forms / forms that go back by email / Google Forms | 35 / 30 / 25 |
| Customers say the office lost or mixed up something: 1 / 2 or more | 35 / 45 |
| Customers complain about the website: 1 / 2 or more | 35 / 45 |
| Customers say booking is hard: 1 / 2 or more | 30 / 40 |
| WordPress of two years ago or older / an old year in the footer | 30 / 15 |
| App rating under 3.5 (20 or more ratings) / app without an update for 18 months | 30 / 30 |
| Looks for office staff (hint) | 20 |
| 200 or more reviews in a trade with weekly customers, and no app (hint) | 20 |

**Own app or customer login** (25) counts as demand, and it is the clue for an AI feature.

**Shown, but without points:** a rating under 4.0, and trouble that no service of ours repairs, such as rude staff. It stands on the lead under "Also wrong".

**Changes** since the last check (45 days, the weight falls with time): website disappeared 45, new complaint 45, more complaints 40, new bad review 40, rating fell by 0.2 or more 35, booking removed 35, booking or contact page broke 35, ads appeared 30, reviews rose 30, hiring 20, new website 20. A change counts only when the fact was known both times.

**Interest:** opened the page or demo 35, wrote to the demo 50, tried to book 60. It stays on the lead for 45 days.

**Points together** (`signalClusters.ts`): signals with the same cause describe one problem, so only the strongest of them counts. Different causes add up, to at most 100. An old complaint weighs less: full weight for 120 days, then down to 40%.

---

## 6. The decision (`lib/leadEngine/leadDecision.ts`)

No AI and no network. The same facts always give the same answer.

### 6.1 Which service (`services.ts`)

`SERVICES` holds the nine services of swarmforge.agency with name, price, scope and the clues for each. It is the only place that knows a service: decision, score, email, words for a call, page, filters and reports read it. **Change it when the website changes.**

```
 every clue ─► its weight × how well this service solves it (0 to 1)
                 │
                 ▼
 per service: the best clue in full + 35% of the others
                 │
                 ▼
 best clue 30 or more: clear │ 14 or more: worth a question │ less: not this service
                 │
                 ▼
 the highest one is the service of the lead, the others are "Also fits"
```

| Example | Best clue | Service |
|---|---|---|
| Site without HTTPS, good otherwise | 35 × 1 = 35 | Maintenance. A new website for that alone would be too much |
| The same, and not made for phones | Website 35 × 0.9 + 7 = 39, maintenance 35 | Website |
| One review: "They lost my paperwork" | 35 × 1 = 35 | Web app |
| Nobody answers, and paper forms | 45 × 1 against 35 × 1 | AI assistant. Web app stands under "Also fits" |

- **The strongest clue decides, not the number of clues.** Three guesses do not beat one fact.
- **You can choose another service** on the lead (`POST /api/leads/:id/service`), until you contact it. No fact is looked up again: the score and the texts are made again. Your choice always wins.
- **AI app development has no clue.** Nothing public shows that somebody has an idea.
- The factors and the 35% are **PRIORS**.

### 6.2 Hot, warm or later

Three pieces make a lead: **a problem** that the service solves, **demand**, and **an email address that may be used**.

| Pieces | Result | What you get |
|---|---|---|
| All three, and problem and demand are clear | **Hot** | 4 emails, and a page and a demo when the app has a public address |
| Two of three | **Warm** | One short email. Without an address: words for a call or a form |
| Fewer, or under the lowest score you want (45) | **Later** | Looked at again after 60 days (14 when the site did not open) |
| Who the business is stays unclear | **Question** | One question for you |
| Closed for good, directory, public body | **Stop** | Nothing |

A problem counts from 25 points. Below that it is a hint: good for a question, not for a claim.

"Clear" means: the problems score 30 or more, and demand 25 or more (or the problem 40 with one sign of demand). A lead that used its page or demo is hot as well.

**The score** only sorts leads. It does not decide between hot and warm.

| Part | Points | From |
|---|---|---|
| Problem | 40 | Problem points, full at 60. Only a hint: at most 20. No clue for the chosen service: 0 |
| Worth of a customer | 30 | Demand 18, trade 12 |
| Email | 20 | C1 20, C2 16, C3 12, C4 5, C5 3 |
| Proof | 10 | Who it is, website read, reviews read, two sources or a customer's words, address checked |

Then: page opened +10, demo used +20, something changed +5, already has a text-back tool −15 (only when we offer the AI assistant), chain −10, crowded trade −5.

**The contact ladder** (`contactRoutes.ts`):

| Grade | Route |
|---|---|
| C1 | One person's address, checked in the last 30 days |
| C2 | One person's address, not checked. A small firm's own Gmail counts too |
| C3 | Shared inbox such as info@ |
| C4 | Contact form |
| C5 | Phone, social page or WhatsApp |
| C0 | Nothing |

**One business, five situations** (from the real code, 25 December 2026). All five get the AI assistant:

| Septic service in Austin, 4.3 stars, info@ address | Score | Result |
|---|---|---|
| 210 reviews, one says "Called three times and nobody picked up", in Local Services Ads | 40 + 28 + 12 + 9 = **89** | Hot, 4 emails |
| The same without ads and with 30 reviews | 40 + 10 + 12 + 9 = **71** | Warm, one email |
| The first one, but only a contact form | 40 + 28 + 5 + 9 = **82** | Warm, by hand |
| No complaint, no ads, 30 reviews | 13 + 10 + 12 + 8 = **43** | Later |
| The first one as a plumber (crowded trade) | 89 − 5 = **84** | Hot, 4 emails |

The third line shows why the score does not decide: 82 points, but no email address, so no email.

A driving school with 210 reviews, no complaint and an enrolment form to print gets 37 + 15 + 12 + 8 = **72**, hot, with the web app as the offer. Before December 2026 its paper form was not even seen.

---

## 7. Finding an address (`agents/contactStrategy/lib`)

It runs only when an address can still change the decision. The order is by how sure an address is, and it stops at the first one that is alive.

```
 published by the business (up to 3) → one web search → Hunter
   → up to 5 usual names (info@, office@ …), only when a mailbox check can confirm them
   → jobs@ or billing@, only when nothing else is there
```

**Is it alive?** Does the domain accept mail (own DNS question, free), then QuickEmailVerification, then ZeroBounce. The result is `valid`, `invalid`, `catch_all` (accepts everything, so nobody knows) or `unknown`. An unchecked address is still an address (Law 2).

**A check gets old.** `valid` counts for 30 days and only for the address that was checked (`emailCheck` in `contactRoutes.ts`). After that the address is "not checked" again, the lead window says so, and **Check again** asks once more. An old `valid` from Hunter is checked again too. The weekly look at a good lead does not buy a new check in the first 15 days; after that it renews it. When the free checks are used up that day, the earlier answer keeps counting until its 30 days are over. Reason: people leave and mailboxes are closed, and too many emails that come back put the next ones into the spam folder.

An address that came back once is never used again.

---

## 8. The message (`agents/drafting`)

```
 signals ─► talking points ─► standard text ─► AI rewrites it ─► checks ─► you approve
            (fact + offer)    (complete)       (2 tries)          │
                                    ▲                             │ any fault
                                    └─────────────────────────────┘ standard text goes out
```

- **Hot:** first email (up to 90 words), then day 3, 8 and 15. The third one is written only when there is a second fact or a client story. **Warm:** one email, up to 80 words.
- **One message, one service** (§6.1). A second fact comes in only when the same service solves it.
- **Order:** the fact, why it matters to them, what we can do, one easy question. Without a fact the message only asks.
- **The checks** (`validators.ts`): every number, name and quote stands in the facts of this lead; no promise, no "%", no "$", no "guarantee"; no phrase from mass emails; the text ends with a question. **Do not weaken `containsUnsupportedClaim`.** Write the text differently.
- **The end** of each email: name, postal address, and 'Not interested? Reply "no" and I will not write again.' US law asks for the address and a way to say no. (v1.0 wanted a first name only. The law wins.)
- A message without a sender name cannot be approved.

---

## 9. Contact, follow-ups, do not contact

**Nothing goes out without a click.** The app sends an approved email through SendCorex, or you send it yourself and record it. Without `SENDCOREX_API_KEY` everything goes by hand.

- `approved` → "Send email" or "Mark as sent" → `sent`. The next follow-up appears on day 3, 8 or 15 after the first email, and never closer than 2 days after the last one.
- **30-day pause:** after a contact on any channel the business gets no new first message for 30 days. The follow-ups of the running series go on. A call that nobody answered and an email that came back do not count as a contact.
- After the pause, a lead starts again only when something new happened since the last contact.
- **Do not contact** blocks email, phone and website of the business, also when a later search finds it again. It is checked when a message is written and again right before it is sent or marked as sent. When the list cannot be read, nothing goes out.

**Permission** (`permission.ts`, rules as of October 2026, no legal advice):

| Who | First email |
|---|---|
| US business | Allowed with honest sender, address and a way to say no (CAN-SPAM) |
| UK registered company | Allowed (PECR) |
| UK, no registration found | May be a sole trader: record their yes first |
| WhatsApp, any country | Record their yes first |

### 9.1 Sending from the app (`server/services/outreach`)

```
click ─► what became of the last emails? (read again when older than an hour)
      ─► the rules below ─► row "sending" ─► SendCorex ─► "accepted", lead is `sent`
                                                      └► refused: row away, lead stays `approved`
                                                      └► no clear answer: row stays, same key at the next click
every 15 minutes ─► complaints, dead addresses, unsubscribed ─► do not contact, new address, or back to approval
```

| Rule | Why |
|---|---|
| The address is published, not guessed. No personal mailbox without permission | Rules of SendCorex for first emails |
| It was checked in the last 30 days (first email only). A server that takes every address counts, a check without an answer does not | A dead address harms the sender |
| Text with name, company and postal address, an honest subject, an unsubscribe link | US law, SendCorex |
| 5 emails in 24 hours until 25 went out in total, then 10 (until 75), 15 (150), 20 (250), 25 | A new address that sends much lands in the spam folder. SendCorex allows 30 |
| Rest of 7 days after a spam complaint, or after 3 dead addresses that are more than 3% of the last 30 days | The next emails would land in the spam folder |
| The reports cannot be read: nothing goes out | Nobody knows who said no |
| Follow-ups go to the same address, into the same conversation, and only when the first email went out from the app | A stranger's address in the middle of a talk looks like a trick |

- **Never twice:** one email after the other, one key per email (`Idempotency-Key`). When no answer comes, only the sending log of SendCorex decides: found means sent, not found after 24 hours means never sent.
- **`accepted` is not `delivered`.** `delivered` comes from the sending log.
- **Asked, not told:** the app asks for reports, because SendCorex could reach a webhook only at a public address. The last 30 days are read each time, so nothing is lost while the app is off.
- **What the app cannot see:** answers. They go to your mailbox. Record them, or the follow-up stays on the list.
- **Not tested against the real service yet** (December 2026): the tests use a stand-in that answers as the documentation of SendCorex says.

---

## 10. Answers (`agents/replyClassifier`, `server/routes/replies.ts`)

The app does not read your mailbox. On the Replies page you choose the business and what its answer means. You can add the text.

| Answer | What happens | Answer them within |
|---|---|---|
| Interested | Lead moves to `interested` | 1 hour |
| Question | `replied` | 4 hours |
| Passes it on to somebody | `replied` | 8 hours |
| Not now, wrong person | `replied` | 24 hours |
| Not interested, unsubscribe, angry | On the do-not-contact list, for good: email, phone and the whole website | |
| Out of office | No answer. The next message waits 7 days | |
| Email came back | No answer. Another address is searched, or words for a call are written | |

Only a chat message (WhatsApp and others) is sorted by the app: clear words first, then AI. **Only you or clear words can block a business for good.** When AI reads a no, the answer waits for you, because a wrong block loses a client for ever.

**Only what they wrote counts.** Everything from the quoted old message on is cut off first. Our own email says "reply no", so it would read as their no.

**The block is only "saved" when it is in the database.** Each entry is written, read back, and missed ones are reported. If the database does not answer, the app says so (503), the answer stays on the Replies page, and you press "Will not contact them again" once more. On a platform such as Facebook the block holds for that one page, never for everybody there.

**Any answer from a person ends the follow-ups.**

---

## 11. Page and demo for a hot lead (`server/services/proof`)

A hot lead gets one page with what we found, and a chat to try when we offer the AI assistant. Both only when `PUBLIC_BASE_URL` is an address that others can open. More in `docs/PROOF_PLAYBOOK.md`.

- The page shows only stored facts. Nothing is estimated.
- The demo knows the public facts of the business. It has no prices, and it says so.
- A visit counts after 3 seconds in a browser, and only after your first message was recorded. So your own look and link scanners do not count.
- Who looked two days ago and stayed quiet appears as "write again", once.
- Page and demo end after 30 days, or when you press "Take down".

---

## 12. Looking again (`server/workers`)

A lead that is not good enough in spring can be good in autumn. The check starts 3 minutes after the app and then every 6 hours, 25 leads each time.

| Lead | Next check |
|---|---|
| P1 / P2 / P3 / others | 7 / 14 / 30 / 60 days |
| "Later" and questions | On their own date |
| Failed or cut off | 1 day |
| Answered, won, lost, rejected | Never |

- It buys only reviews that are newer than the last check, at most $1 a month.
- A lead that you work with keeps its place and its text. The text is written again only when its reason is not true any more, or when you did not touch it and there is a better reason.
- A contacted lead stays in its follow-ups. It starts again only after the 30-day pause, with a new reason.
- The visit to its page is kept. A new look at the website cannot find that again.

---

## 13. Learning (`server/services/calibration`)

Once a day the app compares signals with answers and suggests other points. More in `docs/CALIBRATION.md`.

**Do not weaken any of these five:** the lower end of the 95% range (Wilson) instead of the raw rate; at least 30 contacted leads per signal; at most 15 points per change; you approve every change; every change can be undone.

Added in v2.0, because without them pure chance gave 7 to 11 suggestions per report: a lead counts only 21 days after the contact, a signal needs at least 5 good answers before its points go up, and there are 60 days between two changes of one signal. With random data, about one report in five to eight still holds a suggestion. Below about 300 contacted leads, expect none.

---

## 14. Data

### 14.1 Tables

`server/db/schema.ts` lists them all. The ones of the lead engine:

| Table | Holds |
|---|---|
| `runs`, `run_requests`, `run_leases` | Searches, the double-click key, who works on a search |
| `discovery_cells`, `discovered_businesses` | Searched places and the waiting list |
| `leads` | One row per business: `raw` (listing), `enrichment` (website), signals, decision, message |
| `lead_identities` | Known place ids, phones, websites, addresses |
| `lead_truth_claims` | Every fact with source, date and end date |
| `lead_signals`, `temporal_triggers` | Signals, changes |
| `outreach_attempts` | Every contact. `failed` = nobody got it. Emails of the app also have the id at SendCorex, the Message-ID, the number in the series and what came back |
| `outreach_contact_controls` | Do not contact, permission |
| `inbound_replies` | Answers |
| `proof_assets`, `demo_agents` | Pages and demos |
| `calibration_reports`, `signal_weight_overrides` | Suggestions and approved points |
| `cost_ledger`, `trace_events` | Money, the live log |

**A truth claim** has: what is said, the value, seen or not seen or inferred, the source and its address, the time, the confidence and an end date. A message stores the ids of the claims it uses. That is Law 5.

### 14.2 Tables are made at the start

`initializePersistence()` in `server/db/database.ts` creates and completes all tables when the app starts. The files in `server/db/migrations/` run on an empty database too, but alone they miss older columns. **After a change of `schema.ts`, change both.** `tests/databaseSchema.test.ts` compares the schema with the start-up SQL.

### 14.3 Database traffic

Free databases limit what is read from them (Neon: 5 GB a month). Before December 2026 one browser tab during a search read 1.7 GB in 25 seconds, because every live step loaded all leads again. Now (1,000 leads, MEASURED):

| | Before | Now |
|---|---|---|
| 25 seconds of a running search | 1,710 MB | 1.5 MB |
| Opening the app | 217 MB | 19 MB, only the first time after a start |

How: the server keeps the leads in memory and asks the database only which rows changed (`xmin`). The browser asks only for leads that changed since its last question (`GET /api/leads?since=`). **Treat what `listLeads()` returns as read-only: the objects are shared.** Copy a lead before you change it.

### 14.4 How long a fact stays fresh

| Fact | Time |
|---|---|
| Google Maps words, ads in a cell | 30 days |
| Listing (open or closed) | 7 days |
| Website, address research | 48 hours (6 hours after a failure) |
| AI answer | 15 minutes |
| An ad that was seen | 90 days |
| All facts of a decision | 90 days, then the lead is checked first |

### 14.5 When the database is away

In production the app refuses to start without a database. In development it goes on in memory and says at the top of the screen that nothing is being saved. One failed question to the database ends one request, not the app.

### 14.6 The screens and their data (`src/`)

Rule: a fact stands once, with its source. A box without data is left out, and what is not known is named in one list. A number that can be clicked shows exactly that many leads.

| Screen | Part | Data |
|---|---|---|
| Front page | Numbers at the top | `lib/boardFilters.ts`: the leads in the stages "Needs you" and "Approved or later", from all searches |
| | Columns, filters, text search | `lib/boardFilters.ts`. Every status stands in exactly one column (tested). Hot, warm and later come from `disposition`; there is no second filter for the priority, because it is worked out from the same value |
| | Category of a lead | `serviceOf` in `lib/leadEngine/services.ts`: your choice, else the service of the decision. The numbers on the buttons add up to all leads. "Also where it is the second choice" adds the leads where the service stands under "Also fits" |
| | More filters | One clue, trade, website, contact, evidence, address, age, permission, something new |
| | "Something new" | `newsOf` in `lib/leadFacts.ts`: a stored change signal that has not expired |
| Lead window | Why this lead | `decisionSummary`, `signalHarvest` |
| | What to offer | `buildBrief` in `agents/drafting/talkingPoints.ts`, the same as in the message, and `servicesOf` for "Also fits" |
| | Score | `scoring` (four parts) and corrections by hand |
| | Contact | `raw`, `enrichment.contactResearch`, `contactabilityGrade` |
| | The business | `raw` (Google), company register, opening hours |
| | Website | `enrichment`: findings, pages read, tools, tracking |
| | Not known | `notKnown` in `lib/leadFacts.ts`: what is missing, and why |
| | Evidence | Signals with source and date, search for the address, stored facts (`/api/leads/:id/review-packet`), history |
| Operations | Summary | `/api/operator-overview` |
| | Replies, Follow-ups | `/api/replies/queue`, `/api/outreach/follow-ups` |
| | What works, Improve scoring | `lib/telemetry/results.ts` (by service, by reason, by trade), `/api/calibration` |
| | Clients, Conversations, AI replies | `/api/clients`, `/api/conversations`. These pages show up with the first client. The app has no form for a new client yet: `POST /api/clients` makes one |
| Settings | Services | `/api/providers/health` |
| | Reports | `/api/sales/metrics`, `/api/signal-emissions`, `/api/provider-budgets`, `/api/trace-events` |

---

## 15. Services and limits

Rule of the project: a service stays only when it makes leads better **and** its free plan fills up again by itself.

| Service | Free | Used for | When it is used up or down |
|---|---|---|---|
| SerpAPI | 250 searches a month | Google Maps, ads, second source for reviews | Apify |
| Apify | $5 a month | Reviews, second source for Google Maps | SerpAPI |
| Tavily | 1,000 searches a month | One business on the web | Firecrawl, SerpAPI, DuckDuckGo |
| Firecrawl | 1,000 credits a month | Websites that turn us away | The lead goes on with "not read" |
| QuickEmailVerification | 100 a day | Is the address alive | ZeroBounce (100 a month) |
| Hunter | 50 a month | An address when the site shows none | Usual names, then by hand |
| Companies House | Free | UK companies and directors | Unknown |
| Apple App Store | Free, no key | Rating, last update and reviews of the business's own app | The app is only known to exist |
| PageSpeed | Free | Speed on a phone | Not measured |
| Google Places | Optional, wants a billing account; stops at 1,000 calls | Is it still open | Apify and SerpAPI say it too |
| Gemini, Gemma | Free limits per model | Wording, sorting answers, chat | Next model in the list, then Groq |
| Groq | Free limits | Second AI service | Standard text |
| SendCorex | 3,000 emails a month, 30 first emails in 24 hours | Sending approved emails | Your own mailbox |

- **Every paid or limited call goes through `lib/budget`:** first reserve, then ask, then write down the real cost. A service that fails several times rests for a while.
- **Caps** stand in `providerBudgetTracker.ts` and can be changed with `<PROVIDER>_MONTHLY_CREDIT_CAP`.
- **Apify:** finding businesses may use half of the money, reading old leads again $1.
- **One account per service.** Apify's terms (4.3) do not allow several.

The numbers were checked in December 2026. Free plans change. Look at the provider's page before you build on one.

---

## 16. AI models (`lib/models.ts`, `lib/core/modelQuota.ts`)

Each kind of work has an ordered list. Every model has its own free limit, so the next one in the list gives fresh requests instead of an error.

| Work | Order |
|---|---|
| `WRITER`: email wording, one call per good lead | gemini-3.8-flash, 3.6-flash, 3.5-flash-lite, 3.1-flash-lite, gemma-4-31b-it |
| `CHEAP`: sorting answers | gemini-3.5-flash-lite, 3.1-flash-lite, gemma-4-31b-it |
| `CHAT`: live talk with customers | gemini-3.5-flash-lite, 3.1-flash-lite, 3.6-flash |

Groq stands at the end of each list when its key is set. The app counts requests per minute, tokens per minute and requests per day for each model, waits or moves on before the limit, and keeps the count over a restart.

Text from websites and reviews is cleaned and marked as data before it goes into a prompt (`safePromptData`). It is never an instruction. Do the same in every new prompt.

---

## 17. The client engine, and who may open the app

**Client engine:** see `AGENT.md`. The short form: every question to the database carries the client's id; prices, times and addresses come only from stored data; every message goes out through one function; a client starts in "assist" mode, where a person approves each answer.

**Login** (`server/middleware/auth.ts`): one password, `APP_PASSWORD`. It protects every address under `/api`. Open on purpose: `/api/health`, the login itself, the webhooks of Meta, `/api/delivery/*` (phone system, chat and form on a client's site), and the pages and demos. `tests/login.test.ts` asks every route as a stranger and fails when a new one is open. **Without the password everybody who knows the address can read and change all leads.** That is fine on your own computer only, so `npm start` (the version for a server) does not start without `APP_PASSWORD` and `DATABASE_URL`. `APP_ACCESS_TOKEN` from an older `.env` file works as the password too, so an update never opens an app that was closed.

**Limits:** 600 requests a minute for the app, 300 contact actions an hour, 10 wrong passwords in 15 minutes.

---

## 18. Taken out, and why

So that nobody builds it again without a new reason.

| Taken out | Why |
|---|---|
| Second AI judge ("arbiter"), 7-part AI score, AI profile of the buyer, AI offer choice | Several AI calls per lead that judged the same facts again. They used up the free requests, and another model could give another answer. |
| Screenshot analysis of websites | Cost time on every lead. An owner does not feel "your site looks old". |
| Comparison with other businesses in the city | Too few businesses of one trade in one city for a fair comparison |
| "Callback research" as a search type of its own (December 2026) | It found leads for one service only, and every email had to be prepared by hand. Its good parts are in the normal search: the 30-day limit of an email check, the do-not-contact list that is read back, the wording rules for answers |
| Two tokens at the login (`APP_ACCESS_TOKEN`, `ADMIN_TOKEN`) | One person uses the app, so one password is enough. The browser keeps a signed cookie instead of the tokens |
| Open address for opt-outs without a login | No email links to it, and a stranger could block your contacts with it |
| Limit of contacts per city, city pause | Stopped good leads. The waiting list and the 30-day pause do the job. |
| Search by social pages, Instagram and Facebook scraping | No free plan that is enough, and no way to write first there |
| Yelp | Its API costs money since 2024 |
| Wayback Machine, US Census, US licence lists | Changed no decision |
| Snov, WhoisXML, Veriphone, Twilio lookup, Browserless, Lobstr, OpenAI | Paid, a one-time trial, or no added value |
| Checking a mailbox by talking to the mail server | Most networks block it, and it gives false answers |
| Near-miss pool | The waiting list and "later" hold every business with its reason |
| Roman-Urdu wording for Pakistan | Searches cover only the US and the UK. The last version with it is `d2bec82`. |

---

## 19. Not built yet

The standing rule of the system spec (§13.1) stays: **before 200 emails are sent and logged, the answer to "should we build X?" is: not yet.** The list is in the order in which it makes sense.

**1. Text answers of callers (client engine).** The missed-call adapter sends the first text through Twilio, but nothing receives the caller's answer, and the web chat cannot book a time yet. The emails promise both, so this has to work **before the first client starts**.

**2. Reading the mailbox,** so that answers come in by themselves and end the follow-ups.

**3. A date for "not now",** and a new contact person after "wrong person".

**4. More proof of demand:** marketplace listings (Angi, Thumbtack, Checkatrade), Google's ad library per lead, job adverts outside the website (`google_jobs` of SerpAPI; it costs searches that ads and reviews need, and we expect few hits for small firms).

**5. Clues for AI apps:** people who look for a developer for their idea do not stand on Google Maps. The monthly "Seeking freelancer" thread of Hacker News can be read free of charge, but that is another kind of lead and another search.

---

## 20. Before you add a source

Take 200 records of one trade in one city and measure three things:

1. How many are businesses that we do not have?
2. How many give a way to contact that we do not have?
3. How many carry a proof that we cannot get elsewhere?

All three under about 15%: do not build it. One hour of work saves weeks. Then ask: does its free plan fill up again every month?

---

## 21. Commands and tests

```
npm run dev          start for work
npm run build        make the version for real use
npm start            run that version
npm run lint         check the types
npm test             all tests; no keys, no internet and no database needed
```

- Tests never use real keys and never touch the budget files in `data/`.
- A fault gets a failing test first, then the fix.
- All tests pass. Never switch one off to get there.

---

## 22. Open questions

1. Which share of emails to shared inboxes comes back? Nobody knows before the first 200.
2. How many recipients open the page? There is no number at all, and it is the first one to watch.
3. Does the real answer of SerpAPI for closed places, ads and review searches look as its documentation says? It was tested with copies of the documented answers only.
4. Does the email provider that you use allow cold email? Read its terms first.
5. Are the job sizes in `trades.ts` right? They are estimates and only sort leads.
6. Which service gets answers? Nine services share the same emails, so the table "By service" needs months, or one or two services at a time (system spec §3.0).
7. Does Apple's answer look the same for a real local business? The format was checked with real apps, the way through the app only with copies.

---

## 23. In one paragraph

The app looks for local businesses in the US and the UK that have a problem which one of our nine services solves. It takes every business that Google Maps shows for a trade in a place, puts those first that pay Google for customers, reads the worst reviews, the website, the opening hours and their own app, chooses the service that solves the best proven problem, and looks for three things: that problem, demand, and an address. All three make a hot lead, two a warm one, and everything else waits with a date and a reason. Fixed rules decide, stored facts carry every sentence, AI only smooths the wording, and you send every message yourself. The next step is not another feature. It is 200 emails.
