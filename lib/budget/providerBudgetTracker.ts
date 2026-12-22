import fs from 'node:fs';
import path from 'node:path';
import { logger } from '../core/logger';

export type MeteredProvider = 'tavily' | 'firecrawl' | 'serpapi' | 'hunter' | 'snov' | 'zerobounce' | 'twilio' | 'veriphone' | 'lobstr' | 'places' | 'pagespeed' | 'whoisxml' | 'browserless';

type BudgetFile = Record<string, Partial<Record<MeteredProvider, number>>>;

const FILE = path.join(process.cwd(), 'data', 'provider_budget.json');
const reservations = new Map<string, { provider: MeteredProvider; units: number }>();

function monthKey(): string {
  const now = new Date();
  return `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, '0')}`;
}

function cap(provider: MeteredProvider): number {
  const defaults: Record<MeteredProvider, number> = {
    tavily: 1000,
    firecrawl: 1000,
    serpapi: 250,
    browserless: 1000,
    // These are optional final-mile providers. A key is still required, and
    // the lead score gate in contactResearch.ts prevents broad usage.
    hunter: 50,
    snov: 100,
    zerobounce: 100,
    twilio: 100,
    veriphone: 1000,
    lobstr: 100,
    // New signal-harvest external providers. Ceilings are monthly call counts
    // sized conservatively so the free allowances (Places 1,000 calls a month, PSI free tier,
    // WhoisXML free tier) cannot be overrun. Override with *_MONTHLY_CREDIT_CAP.
    places: 1000,
    pagespeed: 10000,
    whoisxml: 500,
  };
  const envName = `${provider.toUpperCase()}_MONTHLY_CREDIT_CAP`;
  const parsed = Number(process.env[envName]);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : defaults[provider];
}

function read(): BudgetFile {
  try {
    return fs.existsSync(FILE) ? JSON.parse(fs.readFileSync(FILE, 'utf8')) || {} : {};
  } catch (err: any) {
    logger.warn({ err: err?.message || String(err) }, '[ProviderBudget] Could not read budget file');
    return {};
  }
}

function write(data: BudgetFile): void {
  try {
    fs.mkdirSync(path.dirname(FILE), { recursive: true });
    fs.writeFileSync(FILE, JSON.stringify(data, null, 2), 'utf8');
  } catch (err: any) {
    logger.error({ err: err?.message || String(err) }, '[ProviderBudget] Could not persist budget file');
  }
}

function isUsableToken(value: string | undefined): boolean {
  return Boolean(value && value.trim() && !/^YOUR_|^MY_|^your_|^my_/i.test(value.trim()));
}

export function isProviderConfigured(provider: MeteredProvider): boolean {
  if (provider === 'tavily' && process.env.TAVILY_ENABLED === 'false') return false;
  if (provider === 'firecrawl' && process.env.FIRECRAWL_ENABLED === 'false') return false;
  if (provider === 'browserless') {
    const keys = [
      'BROWSERLESS_API_KEY',
      'BROWSERLESS_API_TOKEN',
      ...Array.from({ length: 20 }, (_, i) => `BROWSERLESS_NAME${i + 1}_API_TOKEN`),
      ...Array.from({ length: 20 }, (_, i) => `BROWSERLESS_API_KEY_${i + 1}`),
    ];
    return keys.some((k) => isUsableToken(process.env[k]));
  }

  // These need two values; one alone cannot make a request.
  const has = (...names: string[]) => names.some((name) => isUsableToken(process.env[name]));
  if (provider === 'snov') return has('SNOV_API_USER_ID', 'SNOV_API_KEY') && has('SNOV_API_SECRET', 'SNOV_USER_SECRET');
  if (provider === 'twilio') return has('TWILIO_ACCOUNT_SID') && has('TWILIO_AUTH_TOKEN');
  if (provider === 'pagespeed') return has('PAGESPEED_API_KEY') || (process.env.PAGESPEED_INSIGHTS_ENABLED === 'true' && has('PAGESPEED_INSIGHTS_API_KEY'));

  const envMap: Record<Exclude<MeteredProvider, 'browserless' | 'snov' | 'twilio' | 'pagespeed'>, string[]> = {
    tavily: ['TAVILY_API_KEY'],
    firecrawl: ['FIRECRAWL_API_KEY'],
    serpapi: ['SERPAPI_KEY', 'SERPAPI_API_KEY'],
    hunter: ['HUNTER_API_KEY'],
    zerobounce: ['ZEROBOUNCE_API_KEY'],
    veriphone: ['VERIPHONE_API_KEY'],
    lobstr: ['LOBSTR_API_KEY'],
    places: ['GOOGLE_PLACES_API_KEY', 'GOOGLE_MAPS_API_KEY'],
    whoisxml: ['WHOISXML_API_KEY'],
  };

  const keys = (envMap as any)[provider] || [];
  return keys.some((k: string) => isUsableToken(process.env[k]));
}

export function getProviderUsage(provider: MeteredProvider): number {
  return Number(read()[monthKey()]?.[provider] || 0);
}

export function getProviderBudgetSnapshot(includeAll = false) {
  const allProviders: MeteredProvider[] = [
    'tavily',
    'firecrawl',
    'serpapi',
    'browserless',
    'pagespeed',
    'hunter',
    'snov',
    'zerobounce',
    'twilio',
    'veriphone',
    'lobstr',
    'places',
    'whoisxml',
  ];

  // In testing or when explicit, include all. In standard usage, filter out unconfigured phantom providers.
  const activeProviders = includeAll || process.env.NODE_ENV === 'test'
    ? allProviders
    : allProviders.filter((p) => isProviderConfigured(p) || getProviderUsage(p) > 0 || getReservedUnits(p) > 0);

  return activeProviders.map((provider) => ({
    provider,
    used: getProviderUsage(provider),
    cap: cap(provider),
    remaining: Math.max(0, cap(provider) - getProviderUsage(provider) - getReservedUnits(provider)),
    reserved: getReservedUnits(provider),
    configured: isProviderConfigured(provider),
  }));
}

export function getReservedUnits(provider?: MeteredProvider): number {
  let total = 0;
  for (const reservation of reservations.values()) {
    if (!provider || reservation.provider === provider) total += reservation.units;
  }
  return Number(total.toFixed(3));
}

export function tryReserve(provider: MeteredProvider, units: number): string | null {
  const requested = Math.max(0, Number(units) || 0);
  if (!requested || getProviderUsage(provider) + getReservedUnits(provider) + requested > cap(provider)) return null;
  const id = `${provider}_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  reservations.set(id, { provider, units: requested });
  return id;
}

export function settleReservation(id: string | null, actualUnits?: number): void {
  if (!id) return;
  const reservation = reservations.get(id);
  if (!reservation) return;
  reservations.delete(id);
  const units = Math.max(0, Number(actualUnits ?? reservation.units) || 0);
  if (!units) return;
  const data = read();
  const key = monthKey();
  data[key] ||= {};
  data[key][reservation.provider] = Number(((data[key][reservation.provider] || 0) + units).toFixed(3));
  write(data);
  logger.info({ provider: reservation.provider, units, used: data[key][reservation.provider], cap: cap(reservation.provider) }, '[ProviderBudget] Usage recorded');
}

export function canSpend(provider: MeteredProvider, units: number): boolean {
  return getProviderUsage(provider) + getReservedUnits(provider) + units <= cap(provider);
}
