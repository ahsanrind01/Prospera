import fs from 'node:fs';
import path from 'node:path';
import { logger } from './logger';

export type MeteredProvider = 'tavily' | 'firecrawl' | 'serpapi' | 'hunter' | 'snov' | 'zerobounce' | 'twilio' | 'veriphone' | 'lobstr' | 'places' | 'pagespeed' | 'whoisxml';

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
    // These are optional final-mile providers. A key is still required, and
    // the lead score gate in contactResearch.ts prevents broad usage.
    hunter: 100,
    snov: 100,
    zerobounce: 100,
    twilio: 100,
    veriphone: 100,
    lobstr: 100,
    // New signal-harvest external providers. Ceilings are monthly call counts
    // sized conservatively so the free credits (Places ~$200/mo, PSI free tier,
    // WhoisXML free tier) cannot be overrun. Override with *_MONTHLY_CREDIT_CAP.
    places: 5000,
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

export function getProviderUsage(provider: MeteredProvider): number {
  return Number(read()[monthKey()]?.[provider] || 0);
}

export function getProviderBudgetSnapshot() {
  return (['tavily', 'firecrawl', 'serpapi', 'hunter', 'snov', 'zerobounce', 'twilio', 'veriphone', 'lobstr', 'places', 'pagespeed', 'whoisxml'] as MeteredProvider[]).map((provider) => ({
    provider,
    used: getProviderUsage(provider),
    cap: cap(provider),
    remaining: Math.max(0, cap(provider) - getProviderUsage(provider) - getReservedUnits(provider)),
    reserved: getReservedUnits(provider),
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
