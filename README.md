# Prospera

Finds local businesses in the US and the UK that have a problem you can solve, says which of your nine services solves it, and writes the first email. You check it, and it goes out when you say so.

```
trade + city ─► businesses on Google Maps ─► who pays Google for customers comes first
                                                       │
     ┌─────────────────────────────────────────────────┘
     ▼
 reviews · website · app · opening hours · company register
     ▼
 which service solves the best proven problem?
     ▼
 a problem?  demand?  an email address?
     ▼
 all three: hot, 4 emails │ two: warm, 1 email or words for a call │ else: later, with a date
     ▼
 you approve ─► you send ─► follow-ups on day 3, 8 and 15 ─► answers ─► client
```

Fixed rules decide, and every sentence stands on a stored fact. AI only makes the wording sound natural.

**One lead, one service.** The services, their prices and the clues for each stand in `lib/leadEngine/services.ts`, as on swarmforge.agency. Change them there when the website changes. The board has a filter for each service, and you can choose another one on a lead.

The same app also runs the first of these services: a chat that answers a client's customers, booking, and a text after a missed call. One part of that is missing: the app cannot receive the caller's answer to the text yet (`PROSPERA_TECHNICAL_SPEC.md` §19).

## Start

You need Node 22 and PostgreSQL with pgvector. `docker compose up -d` starts such a database on your computer.

To move that database to Neon: create a project there with PostgreSQL 16, put its address into `.env` as `NEON_DATABASE_URL`, stop the app and run `npm run copy-to-neon`. It makes a backup file, copies everything, compares every row and only reads the database in Docker.

```bash
npm install
npx playwright install chromium
cp .env.example .env
npm run dev
```

Then open http://localhost:3000. Before the first start, fill in `DATABASE_URL`, `CHANNEL_CRED_KEY` and `GEMINI_API_KEY` in `.env`. Each line in that file says what it is for. The app creates its tables by itself.

**Settings > Services** in the app shows what works and what is missing.

## Which keys first

Every service here has a free plan that fills up again by itself. One account for each is enough.

| Key | What you get | Free |
|---|---|---|
| `SERPAPI_KEY` | Businesses on Google Maps, and who pays Google for ads | 250 searches a month |
| `APIFY_API_TOKEN` | Google reviews, where the best reason to write comes from | $5 a month |
| `TAVILY_API_KEY` | Owner, email and social pages of one business | 1,000 searches a month |
| `QUICKEMAILVERIFICATION_API_KEY` | Checks that an address exists | 100 a day |
| `FIRECRAWL_API_KEY` | Websites that turn us away | 1,000 credits a month |
| `HUNTER_API_KEY` | An address when the website shows none | 50 a month |
| `COMPANIES_HOUSE_API_KEY` | UK only: is it a registered company | free |
| `PAGESPEED_API_KEY`, `GROQ_API_KEY` | Speed on a phone, second AI service | free |

Together that is enough for about 200 first emails a month. (Calculated, not measured.)

## A normal day

1. **Replies:** answer who wrote, and record every answer. An answer ends the follow-ups.
2. **Pages and demos:** who opened your page?
3. **Follow-ups:** press **Send email**. Or copy the text, send it yourself and press **I sent it**.
4. **New emails:** approve, then press **Send email**. Or send it yourself and press **Mark as sent**.
5. **Find leads** when too few are ready. The next search for the same trade and city starts with the businesses that are waiting.

## Sending emails from the app

Each message says who you are and ends with your name and `https://swarmforge.agency`. To change either, see `lib/leadEngine/sender.ts`. When the app starts after an update, unsent texts that you did not approve or change get the new words.

Without a key you send every email from your own mailbox. With SendCorex (free: 3,000 emails a month) the app sends the one that you click. Nothing goes out by itself.

1. In SendCorex: confirm a domain, best an own part of it like `mail.your-company.com`. Create a sender on it that is called exactly `Your Name from Your Company`. Create a key that may send emails, with `feedback:read`, `contact:read` and `logs:read`.
2. In `.env`: `SENDCOREX_API_KEY`, `SENDCOREX_FROM_EMAIL`, `SENDCOREX_REPLY_TO`, `OUTREACH_SENDER_MODE="hybrid"`, your name, your company and your postal address. Restart the app.
3. Press **Settings > Send me a test**. With a test key SendCorex checks everything and delivers nothing. With the live key the email arrives in your own mailbox. Only then write to a business.

A new address starts slowly, or its emails land in the spam folder: 5 emails in 24 hours, later up to 25. The app stops for a week after a spam complaint or too many dead addresses. It never sends to guessed addresses and personal mailboxes like Gmail, because SendCorex does not allow that. Those you send yourself.

The app does not see answers, because they go to your mailbox. Record them on the Replies page, so that nobody gets a follow-up after an answer.

**Operations > Sent emails** shows what became of every email: arrived, answered, came back or marked as spam. "Arrived" can also mean the spam folder. Nobody can see that from outside, so send yourself a test now and then.

## Before others can open the app

1. Set `APP_PASSWORD`. Without it, everybody who knows the address can read and change your leads. `npm start` refuses to start without it.
2. Set `PUBLIC_BASE_URL` to the public address. Only then do hot leads get a page and a demo.
3. `npm run build`, then `npm start`.

A hosted database with a free plan counts what is read and how long it is awake. The app asks its database every minute, so stop the app when you do not work, or use the local database.

## Updating a copy that you already use

1. Make a copy of your database, and keep your `.env` file. The app adds what is missing to the database at the next start.
2. **Never change `CHANNEL_CRED_KEY`.** The saved access keys of your clients cannot be read without it.
3. Get the new version:

```bash
git checkout main
git pull
npm install
npm run dev
```

4. `APP_PASSWORD` takes the place of `APP_ACCESS_TOKEN` and `ADMIN_TOKEN`. The old `APP_ACCESS_TOKEN` still works as the password. New settings stand in `.env.example`, and **Settings > Services** shows what is missing.

## Checks

```bash
npm run lint
npm test
```

The tests need no keys, no internet and no database.

## Documents

| File | Answers |
|---|---|
| `PROSPERA_SYSTEM_SPEC.md` | What do we sell, to whom, and why? Start with §0.1. |
| `PROSPERA_TECHNICAL_SPEC.md` | How does the app work, with which numbers? |
| `docs/PROOF_PLAYBOOK.md` | Pages and demos for hot leads |
| `docs/CALIBRATION.md` | How the app learns from answers |
| `AGENT.md` | The chat and booking engine for clients |
| `PROSPERA_AUDIT_CONTEXT.md` | An audit from August 2026, for the history |
