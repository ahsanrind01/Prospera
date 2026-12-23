import fs from 'node:fs';
import { chromium } from 'playwright';
import { getApifyAccountTokens } from '../budget/apifyClient';
import { getProviderBudgetSnapshot, isProviderConfigured, MeteredProvider } from '../budget/providerBudgetTracker';
import { getProviderCircuitSnapshot, GuardedProvider } from '../budget/providerCircuitBreaker';
import { limitsForModel, modelQuota } from '../core/modelQuota';
import { configuredKey, getModelChain, ModelTier } from '../models';

export type ServiceState = 'ready' | 'paused' | 'used_up' | 'not_set' | 'not_installed';
export interface ServiceStep { name: string; state: ServiceState; detail: string | null }
export interface ServiceGroup { job: string; steps: ServiceStep[] }

const TIERS: Array<[ModelTier, string]> = [['SMART', 'Scoring leads'], ['CHEAP', 'Reading and sorting'], ['WRITER', 'Writing drafts']];

/**
 * When every AI model a lead needs is out until much later, the time the first
 * one comes back; otherwise null. Short per-minute waits do not count.
 */
export function aiUnavailableUntil(): string | null {
  if (!configuredKey(process.env.GEMINI_API_KEY)) return null;
  const models = modelQuota.status(getModelChain('SMART').map((choice) => choice.model));
  const soon = Date.now() + 10 * 60_000;
  const returns = models.map((row) => (row.state === 'ready' || !row.readyAt ? 0 : Date.parse(row.readyAt)));
  if (returns.some((at) => at < soon)) return null;
  return new Date(Math.min(...returns)).toISOString();
}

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

  const screenshots: ServiceStep[] = [
    localBrowserInstalled() ? { name: 'Built-in browser', state: 'ready', detail: 'free' } : { name: 'Built-in browser', state: 'not_installed', detail: null },
     step('Browserless', 'browserless'),
  ];
  if ((process.env.SCREENSHOT_PROVIDER || '').toLowerCase() === 'browserless') screenshots.reverse();

  const services: ServiceGroup[] = [
    ...aiGroups,
    { job: 'Finding businesses', steps: [{ name: 'Apify Google Maps', state: getApifyAccountTokens().length ? 'ready' : 'not_set', detail: null }, step('Tavily', 'tavily'), step('Firecrawl', 'firecrawl'), step('SerpAPI', 'serpapi'), step('DuckDuckGo', 'duckduckgo')] },
    { job: 'Looking up one business', steps: [step('SerpAPI', 'serpapi'), step('Firecrawl', 'firecrawl'), step('Tavily', 'tavily'), step('DuckDuckGo', 'duckduckgo')] },
    { job: 'Finding an email', steps: [{ name: 'Their website', state: 'ready', detail: 'free' }, { name: 'Web search', state: 'ready', detail: 'one search per lead' }, step('Hunter', 'hunter')] },
    { job: 'Checking an email', steps: [{ name: 'Mail server test', state: 'ready', detail: 'free' }, step('QuickEmailVerification', 'quickemailverification'), step('ZeroBounce', 'zerobounce')] },
    { job: 'Checking a phone number', steps: [{ name: 'Built-in number plan', state: 'ready', detail: 'free' }] },
    { job: 'Website screenshots', steps: screenshots },
    { job: 'Website speed', steps: [step('Google PageSpeed', 'pagespeed')] },
    { job: 'Open or closed', steps: [step('Google Places', 'places')] },
  ];

  const warnings: string[] = [];
  if (!localBrowserInstalled()) {
    warnings.push('The built-in browser is not installed, so live form checks and free screenshots do not run. On the server, run: npx playwright install chromium');
  }
  const smart = process.env.MODEL_SMART?.trim();
  if (smart && limitsForModel(smart).rpd <= 50) {
    warnings.push(`MODEL_SMART is set to ${smart}, which allows about ${limitsForModel(smart).rpd} requests a day. Scoring will switch models after a few leads, so scores will not be comparable. Remove MODEL_SMART from .env.`);
  }
  const rpmCeiling = Number(process.env.GEMINI_RPM_LIMIT);
  const volumeRpm = limitsForModel(getModelChain('CHEAP')[0].model).rpm;
  if (rpmCeiling > 0 && rpmCeiling <= volumeRpm) {
    warnings.push(`GEMINI_RPM_LIMIT=${rpmCeiling} slows every model down. Each model now has its own limit, so this line can be removed from .env.`);
  }
  if (process.env.APIFY_META_ADS_ENABLED === 'true' && !process.env.APIFY_META_ADS_ACTOR_ID?.trim()) {
    warnings.push('Meta ads lookup is on, but APIFY_META_ADS_ACTOR_ID is empty, so it never runs.');
  }
  if (configuredKey(process.env.LOBSTR_API_KEY) && !Object.keys(process.env).some((key) => /^LOBSTR_\w+_SQUID_ID$/.test(key) && process.env[key]?.trim())) {
    warnings.push('LOBSTR_API_KEY is set, but no LOBSTR_…_SQUID_ID is, so Lobstr never runs.');
  }
  return { services, warnings };
}
