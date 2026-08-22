<div align="center">
<img width="1200" height="475" alt="GHBanner" src="https://ai.google.dev/static/site-assets/images/share-ais-513315318.png" />
</div>

# Run and deploy your AI Studio app

This contains everything you need to run your app locally.

View your app in AI Studio: https://ai.studio/apps/510837f7-791b-4658-baf7-be42965b288c

## Run Locally

**Prerequisites:**  Node.js


1. Install dependencies:
   `npm install`
2. Set the `GEMINI_API_KEY` in [.env](.env) to your Gemini API key
3. Run the app:
   `npm run dev`

## Lead Discovery Source & Apify Setup

Prospera uses **Apify's Google Maps Scraper** (`compass/crawler-google-places`) as its primary lead discovery engine. This returns real Google Maps data including verified business names, addresses, phone numbers, websites, star ratings, review counts, structured weekly opening hours, business status, price level, popular times, and thumbnails.

### Getting an Apify API Key
1. Sign up at [apify.com](https://apify.com) (no credit card required — includes $5/month free credit).
2. Go to **Settings -> API Tokens** and copy your token.
3. Add it to your `.env` file:
   ```env
   APIFY_AHSAN_API_TOKEN="apify_api_..."
   APIFY_EHSAN_API_TOKEN=""
   APIFY_SHANI_API_TOKEN=""
   APIFY_HAMMAD_API_TOKEN=""
   APIFY_SADAF_API_TOKEN=""
   APIFY_EHTASHAM_API_TOKEN=""
   APIFY_SHAMI_API_TOKEN=""
   APIFY_SADAF2_API_TOKEN=""
   APIFY_SADAF3_API_TOKEN=""
   APIFY_GOOGLE_MAPS_ACTOR_ID="compass/crawler-google-places"
   APIFY_GOOGLE_REVIEWS_ACTOR_ID="compass/google-maps-reviews-scraper"
   APIFY_ACCOUNT_MONTHLY_BUDGET_USD="5"
   APIFY_MONTHLY_BUDGET_USD=""
   APIFY_REVIEW_REFRESH_MAX_REVIEWS="25"
   APIFY_MAX_RESULTS_PER_SEARCH="15"
APIFY_MAX_QUERIES_PER_CATEGORY="3"
   APIFY_ALLOW_BACKFILL="false"
   FINDER_MIN_PREQUALIFICATION_SCORE="35"
   ```

### Budget Guard & Fallback Behavior
- **Named Apify account failover**: Google Maps searches try `ahsan`, `ehsan`, `shani`, `hammad`, `sadaf`, `ehtasham`, `shami`, `sadaf2`, and `sadaf3` in that order. The first account must be configured as `APIFY_AHSAN_API_TOKEN`; later accounts are optional. Failover is limited to authentication, quota/credit, rate-limit, and provider-start failures.
- **Apify budget**: usage is recorded per named account in `data/apify_budget.json`; `APIFY_ACCOUNT_MONTHLY_BUDGET_USD` defaults to `$5` per configured account, with optional overrides such as `APIFY_AHSAN_MONTHLY_BUDGET_USD`. `APIFY_MONTHLY_BUDGET_USD` remains an optional combined safety cap. Old aggregate ledger values are retained as unattributed legacy spend and conservatively reduce each account's available balance until reconciled.
- **Email discovery waterfall**: first-party website extraction runs first, then Snov.io domain search, then Hunter when configured. Snov uses `SNOV_API_USER_ID` and `SNOV_API_SECRET`; discovered addresses are evidence only until ZeroBounce or another verifier validates them.
- **Multi-Source Organic Discovery Fallback**: If no named Apify token is configured, every eligible account is individually budget-exhausted, or all named Apify accounts fail, Prospera automatically falls back to organic web search (Tavily/Firecrawl/SerpAPI) and social-first discovery (Instagram). The pipeline continues working seamlessly.

## Local Instagram Enrichment via Instaloader (Free Alternative)

Prospera supports optional local Instagram profile scraping via [Instaloader](https://instaloader.github.io/), a free, open-source Python tool. This allows you to enrich leads with verified Instagram follower counts, bios, and post dates without spending Apify credits.

### Installation & Setup

1. **Install Prerequisites**: Ensure Python 3 is installed, then install Instaloader:
   ```bash
   pip install instaloader
   ```
2. **Enable in Environment**: Set `INSTALOADER_ENABLED=true` in your `.env` file:
   ```env
   INSTALOADER_ENABLED="true"
   ```

   Prospera caches successful Instagram profile lookups for 7 days by default and limits local profile enrichment to the top five social candidates per discovery run. Configure `INSTALOADER_CACHE_DAYS`, `INSTALOADER_FAILURE_COOLDOWN_MINUTES`, `INSTALOADER_MIN_DELAY_MS`, and `INSTALOADER_MAX_PROFILES_PER_RUN` if needed.

### Anonymous Use vs. Session Login

- **Anonymous Mode (Default)**: If `INSTALOADER_SESSION_FILE` is left empty, Instaloader fetches public metadata anonymously. This works for light usage but can get rate-limited faster.
- **Session Login Mode (For Reliable Access)**: To use an authenticated session:
  1. Create a session file once via Instaloader's CLI login command:
     ```bash
     instaloader --login=<secondary_throwaway_account>
     ```
  2. Set `INSTALOADER_SESSION_FILE` in `.env` to the path of the saved session file (e.g., `~/.config/instaloader/session-<username>`).

> [!WARNING]
> **Account Safety Warning**: Always use a **secondary, throwaway Instagram account** when generating a session file for automated scraping. **NEVER** use a personal or primary business account, as Instagram automation can result in rate limits or action blocks on the logged-in account.
