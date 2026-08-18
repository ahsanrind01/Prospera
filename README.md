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
   APIFY_API_TOKEN="apify_api_..."
   APIFY_GOOGLE_MAPS_ACTOR_ID="compass/crawler-google-places"
   APIFY_MONTHLY_BUDGET_USD="5"
   APIFY_MAX_RESULTS_PER_SEARCH="15"
   APIFY_MAX_QUERIES_PER_CATEGORY="1"
   APIFY_ALLOW_BACKFILL="false"
   FINDER_MIN_PREQUALIFICATION_SCORE="35"
   ```

### Budget Guard & Fallback Behavior
- **`APIFY_MONTHLY_BUDGET_USD`**: Controls the maximum USD spent per calendar month (default: `$5`). Prospera tracks accumulated spend in `data/apify_budget.json` and will automatically stop calling Apify before budget is exceeded.
- **Geoapify Automatic Fallback**: If `APIFY_API_TOKEN` is unset, monthly budget is exhausted, or an Apify run encounters an error, Prospera automatically and seamlessly falls back to Geoapify Places search. The pipeline continues working with reduced data quality (no ratings/hours/review counts).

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
