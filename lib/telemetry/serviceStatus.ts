import fs from 'node:fs';
import { chromium } from 'playwright';
import { getApifyAccountTokens, getBucketBudgetSnapshot, getBudgetSnapshot as getApifyMoney, getMonthlyBudgetCap } from '../budget/apifyBudgetTracker';
import { getProviderBudgetSnapshot, isProviderConfigured, MeteredProvider } from '../budget/providerBudgetTracker';
import { getProviderCircuitSnapshot, GuardedProvider } from '../budget/providerCircuitBreaker';
import { limitsForModel, modelQuota } from '../core/modelQuota';
import { configuredSender, publicBaseUrl } from '../leadEngine/sender';
import { configuredKey, getModelChain, ModelTier } from '../models';
import { appPassword } from '../../server/middleware/auth';
import { companiesHouseKey } from '../../server/services/externalSources/companiesHouse';

export type ServiceState = 'ready' | 'paused' | 'used_up' | 'not_set' | 'not_installed';
export interface ServiceStep { name: string; state: ServiceState; detail: string | null }
export interface ServiceGroup { job: string; steps: ServiceStep[] }

const TIERS: Array<[ModelTier, string]> = [['WRITER', 'Writing drafts'], ['CHEAP', 'Sorting replies']];

/** Playwright ships without its browser; without the download no page can be opened. */
function localBrowserInstalled(): boolean {
  const full = chromium.executablePath();
  const shellFolder = full.replace(/([\\/])chromium-(\d+)[\\/].*$/, '$1chromium_headless_shell-$2');
  return fs.existsSync(full) || (shellFolder !== full && fs.existsSync(shellFolder));
}

/** Which services do which job, in the order they are tried, and whether each can work now. */
export function getServiceStatus(): { services: ServiceGroup[]; warnings: string[] } {
  const paused = new Map(getProviderCircuitSnapshot().filter((row) => row.phase === 'open' && Number(row.openedUntil) > Date.now()).map((row) => [row.provider, row]));
  const budgets = new Map(getProviderBudgetSnapshot(true).map((row) => [row.provider, row]));
  const step = (name: string, provider: GuardedProvider): ServiceStep => {
    if (provider !== 'duckduckgo' && !isProviderConfigured(provider)) return { name, state: 'not_set', detail: null };
    const pause = paused.get(provider);
    if (pause) return { name, state: 'paused', detail: pause.reason };
    const budget = provider === 'duckduckgo' ? undefined : budgets.get(provider as MeteredProvider);
    if (!budget) return { name, state: 'ready', detail: 'free' };
    const detail = `${budget.used} of ${budget.cap} this month`;
    return { name, state: budget.used >= budget.cap ? 'used_up' : 'ready', detail };
  };

  const aiGroups: ServiceGroup[] = TIERS.map(([tier, job]) => ({
    job,
    steps: getModelChain(tier).map((choice) => {
      const ready = choice.provider !== 'gemini' || configuredKey(process.env.GEMINI_API_KEY);
      const [row] = modelQuota.status([choice.model]);
      const detail = row.state === 'ready' || row.state === 'used_up'
        ? row.dailyLimit ? `${row.usedToday} of ${row.dailyLimit} today` : `${row.usedToday} today`
        : row.reason;
      return { name: choice.model, state: ready ? row.state : 'not_set', detail: ready ? detail : null };
    }),
  }));

  const browser: ServiceStep = localBrowserInstalled() ? { name: 'Built-in browser', state: 'ready', detail: 'free' } : { name: 'Built-in browser', state: 'not_installed', detail: null };

  /** The free Apify credit is shared by its jobs. A job can also have a limit of its own. */
  const apify = (name: string, bucket: 'maps_discovery' | 'lead_reviews'): ServiceStep => {
    if (!getApifyAccountTokens().length) return { name, state: 'not_set', detail: null };
    const money = getApifyMoney();
    const left = Math.min(money.remaining, getBucketBudgetSnapshot().find((row) => row.bucket === bucket)!.remaining);
    return { name, state: left > 0 ? 'ready' : 'used_up', detail: `$${money.used.toFixed(2)} of $${money.cap.toFixed(2)} this month` };
  };

  const services: ServiceGroup[] = [
    { job: 'Finding businesses', steps: [step('SerpAPI (Google Maps)', 'serpapi'), apify('Apify Google Maps', 'maps_discovery')] },
    { job: 'Seeing who pays Google', steps: [step('SerpAPI (Google ads)', 'serpapi')] },
    { job: 'Reading their reviews', steps: [apify('Apify Google reviews', 'lead_reviews'), step('SerpAPI (Google reviews)', 'serpapi')] },
    { job: 'Reading a website', steps: [browser, { name: 'Plain request', state: 'ready', detail: 'free' }, step('Firecrawl', 'firecrawl')] },
    { job: 'Looking up one business', steps: [step('Tavily', 'tavily'), step('Firecrawl', 'firecrawl'), step('SerpAPI', 'serpapi'), step('DuckDuckGo', 'duckduckgo')] },
    { job: 'Finding an email', steps: [{ name: 'Their website', state: 'ready', detail: 'free' }, { name: 'Web search', state: 'ready', detail: 'one search per lead' }, step('Hunter', 'hunter')] },
    { job: 'Checking an email', steps: [{ name: 'Mail server test', state: 'ready', detail: 'free' }, step('QuickEmailVerification', 'quickemailverification'), step('ZeroBounce', 'zerobounce')] },
    { job: 'Checking a phone number', steps: [{ name: 'Built-in number plan', state: 'ready', detail: 'free' }] },
    { job: 'Company and director (UK)', steps: [companiesHouseKey() ? { name: 'Companies House', state: 'ready', detail: 'free' } : { name: 'Companies House', state: 'not_set', detail: null }] },
    { job: 'Looking up their app', steps: [{ name: 'App Store list from Apple', state: 'ready', detail: 'free' }] },
    { job: 'Website speed', steps: [step('Google PageSpeed', 'pagespeed')] },
    { job: 'Open or closed', steps: [step('Google Places', 'places')] },
    ...aiGroups,
  ];

  const warnings: string[] = [];
  if (!localBrowserInstalled()) {
    warnings.push('The built-in browser is not installed, so forms are not tried out and websites that need a browser are not read. On the server, run: npx playwright install chromium');
  }
  if (!isProviderConfigured('serpapi') && !getApifyAccountTokens().length) {
    warnings.push('No service can search Google Maps yet, so no business can be found. Add SERPAPI_KEY (250 free searches every month) or APIFY_API_TOKEN ($5 free every month) to .env.');
  } else if (!getApifyAccountTokens().length) {
    warnings.push('Without APIFY_API_TOKEN the reviews of each business cost one of the 250 free SerpAPI searches, so a month ends early. Apify adds $5 free every month.');
  } else if (!isProviderConfigured('serpapi')) {
    warnings.push('Without SERPAPI_KEY the app cannot see who pays Google for ads or calls. Those businesses have a budget, so they are the best ones to write to. SerpAPI gives 250 free searches every month.');
  }
  if (configuredSender().mode === 'not_configured') {
    warnings.push('Your name is missing, so no message can be approved. Set OUTREACH_SENDER_MODE and OUTREACH_PERSONAL_NAME or OUTREACH_AGENCY_NAME in .env.');
  }
  if (!process.env.OUTREACH_POSTAL_ADDRESS?.trim()) {
    warnings.push('Your postal address is missing. US law asks for one in every commercial email. Set OUTREACH_POSTAL_ADDRESS in .env.');
  }
  if (publicBaseUrl() && !appPassword()) {
    warnings.push('The address in PUBLIC_BASE_URL is public and the app has no password, so anybody who finds it can read and change your leads. Set APP_PASSWORD in .env.');
  }
  const rpmCeiling = Number(process.env.GEMINI_RPM_LIMIT);
  const volumeRpm = limitsForModel(getModelChain('CHEAP')[0].model).rpm;
  if (rpmCeiling > 0 && rpmCeiling <= volumeRpm) {
    warnings.push(`GEMINI_RPM_LIMIT=${rpmCeiling} slows every model down. Each model now has its own limit, so this line can be removed from .env.`);
  }
  // Both stood in an older .env.example with a value that now does harm.
  const atOnce = Number(process.env.PIPELINE_LEAD_CONCURRENCY);
  if (atOnce > 0 && atOnce < 4) {
    warnings.push(`PIPELINE_LEAD_CONCURRENCY=${atOnce} makes every search slow. Remove this line from .env, and 8 businesses are researched at the same time.`);
  }
  const findingLimit = Number(process.env.APIFY_MAPS_DISCOVERY_MONTHLY_BUDGET_USD);
  if (getApifyAccountTokens().length && findingLimit >= getMonthlyBudgetCap()) {
    warnings.push(`APIFY_MAPS_DISCOVERY_MONTHLY_BUDGET_USD=${findingLimit} lets the search for businesses use up your whole Apify credit, and then no reviews can be read. Remove this line from .env.`);
  }
  return { services, warnings };
}
