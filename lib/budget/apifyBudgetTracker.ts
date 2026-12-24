import fs from 'fs';
import { dataFile } from '../core/dataFile';
import { logger } from '../core/logger';

const budgetFile = () => dataFile('apify_budget.json');
const RESERVATION_TTL_MS = 2 * 60 * 60 * 1000;

/** What the money is for: finding businesses, reading their reviews, reading new reviews of saved leads. */
export type ApifyBudgetBucket = 'maps_discovery' | 'lead_reviews' | 'review_monitoring';

export const ALL_APIFY_BUCKETS: ApifyBudgetBucket[] = ['maps_discovery', 'lead_reviews', 'review_monitoring'];

type AccountUsage = { used: number; reserved: number };
type BucketUsage = { used: number; reserved: number };
type Reservation = {
  account: string;
  amount: number;
  bucket?: ApifyBudgetBucket;
  createdAt: number;
};

type BudgetData = {
  [month: string]: {
    accounts: Record<string, AccountUsage>;
    buckets?: Record<string, BucketUsage>;
    reservations: Record<string, Reservation>;
    unattributed?: number;
  };
};

const sleepSync = (milliseconds: number) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, milliseconds);

function monthKey(): string {
  const now = new Date();
  return `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, '0')}`;
}

/** The accounts with a token, in the order in which they are used. The plain APIFY_API_TOKEN is the first account. */
export function getApifyAccountTokens(): Array<{ name: string; token: string }> {
  const read = (key: string) => {
    const token = process.env[key]?.trim() || '';
    return /^(?:YOUR|MY)_/i.test(token) ? '' : token;
  };
  return Array.from({ length: 20 }, (_, index) => `name${index + 1}`)
    .map((name) => ({ name, token: read(`APIFY_${name.toUpperCase()}_API_TOKEN`) || (name === 'name1' ? read('APIFY_API_TOKEN') || read('APIFY_TOKEN') : '') }))
    .filter((account) => account.token);
}

const configuredAccountNames = () => getApifyAccountTokens().map((account) => account.name);

function accountCap(account: string): number {
  const override = Number(process.env[`APIFY_${account.toUpperCase()}_MONTHLY_BUDGET_USD`]);
  if (Number.isFinite(override) && override > 0) return override;
  const defaultCap = Number(process.env.APIFY_ACCOUNT_MONTHLY_BUDGET_USD || '5');
  return Number.isFinite(defaultCap) && defaultCap > 0 ? defaultCap : 5;
}

export function getBucketMonthlyCap(bucket: ApifyBudgetBucket): number {
  const [setting, share] = ({
    // Businesses are cheap to find elsewhere. Their reviews are what this money is needed for.
    maps_discovery: ['APIFY_MAPS_DISCOVERY_MONTHLY_BUDGET_USD', getMonthlyBudgetCap() / 2],
    lead_reviews: ['APIFY_LEAD_REVIEWS_MONTHLY_BUDGET_USD', getMonthlyBudgetCap()],
    // Checking old leads again must not use up what new ones need.
    review_monitoring: ['APIFY_REVIEW_MONITORING_MONTHLY_BUDGET_USD', 1],
  } as const)[bucket];
  const override = Number(process.env[setting]);
  return override > 0 ? override : share;
}

function readRaw(): Record<string, any> {
  try {
    return fs.existsSync(budgetFile()) ? JSON.parse(fs.readFileSync(budgetFile(), 'utf8')) || {} : {};
  } catch (err: any) {
    logger.warn({ err: err?.message || String(err) }, '[ApifyBudgetTracker] Could not read ledger');
    return {};
  }
}

function normalize(raw: Record<string, any>): BudgetData {
  const normalized: BudgetData = {};
  for (const [month, value] of Object.entries(raw)) {
    if (typeof value === 'number') {
      // Previous versions stored an aggregate number. Preserve it as
      // unattributed instead of falsely assigning it to an account.
      normalized[month] = {
        accounts: {},
        buckets: Object.fromEntries(ALL_APIFY_BUCKETS.map((b) => [b, { used: 0, reserved: 0 }])),
        reservations: {},
        unattributed: Number(value) || 0,
      };
      continue;
    }
    const rawBuckets = value?.buckets || {};
    const normalizedBuckets: Record<string, BucketUsage> = {};
    // Older months can hold a purpose that the app no longer has. That money was spent, so it stays in the file.
    for (const b of new Set([...ALL_APIFY_BUCKETS, ...Object.keys(rawBuckets)])) {
      normalizedBuckets[b] = {
        used: Number(rawBuckets[b]?.used || 0),
        reserved: Number(rawBuckets[b]?.reserved || 0),
      };
    }

    normalized[month] = {
      accounts: Object.fromEntries(
        Object.entries(value?.accounts || {}).map(([name, usage]: [string, any]) => [
          name,
          { used: Number(usage?.used || 0), reserved: Number(usage?.reserved || 0) },
        ])
      ),
      buckets: normalizedBuckets,
      reservations: Object.fromEntries(
        Object.entries(value?.reservations || {}).map(([id, reservation]: [string, any]) => [
          id,
          {
            account: String(reservation.account),
            amount: Number(reservation.amount || 0),
            bucket: reservation.bucket ? (String(reservation.bucket) as ApifyBudgetBucket) : undefined,
            createdAt: Number(reservation.createdAt || 0),
          },
        ])
      ),
      unattributed: Number(value?.unattributed || 0),
    };
  }
  return normalized;
}

function ensureMonth(data: BudgetData): BudgetData[string] {
  const key = monthKey();
  data[key] ||= {
    accounts: {},
    buckets: Object.fromEntries(ALL_APIFY_BUCKETS.map((b) => [b, { used: 0, reserved: 0 }])),
    reservations: {},
    unattributed: 0,
  };
  data[key].accounts ||= {};
  data[key].buckets ||= Object.fromEntries(ALL_APIFY_BUCKETS.map((b) => [b, { used: 0, reserved: 0 }]));
  for (const b of ALL_APIFY_BUCKETS) {
    data[key].buckets![b] ||= { used: 0, reserved: 0 };
  }
  data[key].reservations ||= {};
  return data[key];
}

function pruneReservations(month: BudgetData[string]): void {
  const cutoff = Date.now() - RESERVATION_TTL_MS;
  for (const [id, reservation] of Object.entries(month.reservations)) {
    if (reservation.createdAt >= cutoff) continue;
    const usage = month.accounts[reservation.account] || { used: 0, reserved: 0 };
    usage.reserved = Math.max(0, Number((usage.reserved - reservation.amount).toFixed(6)));
    month.accounts[reservation.account] = usage;

    if (reservation.bucket && month.buckets?.[reservation.bucket]) {
      const bUsage = month.buckets[reservation.bucket]!;
      bUsage.reserved = Math.max(0, Number((bUsage.reserved - reservation.amount).toFixed(6)));
      month.buckets[reservation.bucket] = bUsage;
    }

    delete month.reservations[id];
    logger.warn({ id, account: reservation.account, bucket: reservation.bucket }, '[ApifyBudgetTracker] Removed stale reservation');
  }
}

function saveAtomic(data: BudgetData): void {
  const temporary = `${budgetFile()}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(temporary, JSON.stringify(data, null, 2), 'utf8');
  fs.renameSync(temporary, budgetFile());
}

function withLedgerLock<T>(operation: (data: BudgetData, month: BudgetData[string]) => T): T {
  const lock = `${budgetFile()}.lock`;
  let descriptor: number | null = null;
  for (let attempt = 0; attempt < 200; attempt += 1) {
    try {
      descriptor = fs.openSync(lock, 'wx');
      break;
    } catch (err: any) {
      if (err?.code !== 'EEXIST') throw err;
      try {
        if (Date.now() - fs.statSync(lock).mtimeMs > RESERVATION_TTL_MS) fs.unlinkSync(lock);
      } catch { /* another process owns or removed the lock */ }
      sleepSync(10);
    }
  }
  if (descriptor === null) throw new Error('Apify budget ledger lock could not be acquired');
  try {
    const data = normalize(readRaw());
    const month = ensureMonth(data);
    pruneReservations(month);
    const result = operation(data, month);
    saveAtomic(data);
    return result;
  } finally {
    try { fs.closeSync(descriptor); } catch { /* already closed */ }
    try { fs.unlinkSync(lock); } catch { /* lock already removed */ }
  }
}

function usageFor(month: BudgetData[string], account: string): AccountUsage {
  return month.accounts[account] || { used: 0, reserved: 0 };
}

export function getAccountBudgetSnapshot() {
  const raw = normalize(readRaw());
  const month = raw[monthKey()] || { accounts: {}, reservations: {}, unattributed: 0 };
  const unattributed = month.unattributed || 0;
  return {
    accounts: configuredAccountNames().map((account) => {
      const usage = usageFor(month, account);
      const cap = accountCap(account);
      return {
        provider: 'apify',
        account,
        used: Number(usage.used.toFixed(6)),
        cap,
        // Unattributed/legacy spend belongs to the aggregate ledger, not to
        // every individual account. Charging it here duplicated the spend.
        remaining: Math.max(0, Number((cap - usage.used - usage.reserved).toFixed(6))),
        reserved: Number(usage.reserved.toFixed(6)),
      };
    }),
    unattributed: Number(unattributed.toFixed(6)),
  };
}

export function getBucketBudgetSnapshot(): Array<{
  bucket: ApifyBudgetBucket;
  used: number;
  cap: number;
  remaining: number;
  reserved: number;
}> {
  const raw = normalize(readRaw());
  const month = raw[monthKey()] || { accounts: {}, buckets: {}, reservations: {}, unattributed: 0 };
  return ALL_APIFY_BUCKETS.map((bucket) => {
    const usage = month.buckets?.[bucket] || { used: 0, reserved: 0 };
    const cap = getBucketMonthlyCap(bucket);
    return {
      bucket,
      used: Number(usage.used.toFixed(6)),
      cap,
      remaining: Math.max(0, Number((cap - usage.used - usage.reserved).toFixed(6))),
      reserved: Number(usage.reserved.toFixed(6)),
    };
  });
}

export function getCurrentMonthSpend(): number {
  const raw = normalize(readRaw());
  const month = raw[monthKey()] || { accounts: {}, unattributed: 0 };
  const accounts = (month.accounts || {}) as Record<string, AccountUsage>;
  const accountSpend = Object.values(accounts).reduce((sum, usage) => sum + Number(usage.used || 0), 0);
  return Number((accountSpend + Number(month.unattributed || 0)).toFixed(6));
}

export function getReservedSpend(account?: string): number {
  return Number(getAccountBudgetSnapshot().accounts.filter((item) => !account || item.account === account).reduce((sum, item) => sum + item.reserved, 0).toFixed(6));
}

/** Reserve against one named account and optionally a specific budget bucket. */
export function tryReserve(account: string, amountUsd: number, bucket?: ApifyBudgetBucket): string | null {
  if (!configuredAccountNames().includes(account) || amountUsd <= 0) return null;
  return withLedgerLock((_data, month) => {
    // 1. Check bucket limit if bucket specified
    if (bucket) {
      month.buckets ||= {} as any;
      month.buckets![bucket] ||= { used: 0, reserved: 0 };
      const bucketUsage = month.buckets![bucket]!;
      const bucketCap = getBucketMonthlyCap(bucket);
      if (bucketUsage.used + bucketUsage.reserved + amountUsd > bucketCap) {
        logger.warn({ bucket, used: bucketUsage.used, reserved: bucketUsage.reserved, amountUsd, cap: bucketCap }, '[ApifyBudgetTracker] Bucket cap reached');
        return null;
      }
    }

    // 2. Check account limit
    const usage = usageFor(month, account);
    const cap = accountCap(account);
    // Legacy/unattributed spend is checked once by the aggregate cap below,
    // never against each account individually.
    if (usage.used + usage.reserved + amountUsd > cap) {
      return null;
    }

    // 3. Check aggregate total limit
    const aggregateUsed = Object.values(month.accounts).reduce((sum, item) => sum + item.used + item.reserved, 0) + (month.unattributed || 0);
    if (aggregateUsed + amountUsd > getMonthlyBudgetCap()) {
      return null;
    }

    // All limits pass; record reservation atomically
    const id = `apify_${account}_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    usage.reserved = Number((usage.reserved + amountUsd).toFixed(6));
    month.accounts[account] = usage;

    if (bucket) {
      const bUsage = month.buckets![bucket]!;
      bUsage.reserved = Number((bUsage.reserved + amountUsd).toFixed(6));
      month.buckets![bucket] = bUsage;
    }

    month.reservations[id] = { account, amount: amountUsd, bucket, createdAt: Date.now() };
    return id;
  });
}

export function settleReservation(reservationId: string | null, actualAmountUsd = 0): void {
  if (!reservationId) return;
  withLedgerLock((_data, month) => {
    const reservation = month.reservations[reservationId];
    if (!reservation) return;

    // Account settlement
    const usage = usageFor(month, reservation.account);
    usage.reserved = Math.max(0, Number((usage.reserved - reservation.amount).toFixed(6)));
    usage.used = Number((usage.used + Math.max(0, actualAmountUsd)).toFixed(6));
    month.accounts[reservation.account] = usage;

    // Bucket settlement
    if (reservation.bucket && month.buckets?.[reservation.bucket]) {
      const bUsage = month.buckets[reservation.bucket]!;
      bUsage.reserved = Math.max(0, Number((bUsage.reserved - reservation.amount).toFixed(6)));
      bUsage.used = Number((bUsage.used + Math.max(0, actualAmountUsd)).toFixed(6));
      month.buckets[reservation.bucket] = bUsage;
    }

    delete month.reservations[reservationId];
    logger.info(
      {
        account: reservation.account,
        bucket: reservation.bucket,
        added: actualAmountUsd,
        used: usage.used,
        cap: accountCap(reservation.account),
      },
      '[ApifyBudgetTracker] Settled reservation spend'
    );
  });
}

/** List price of one row on the free plan, in dollars. */
const PRICE_USD = { place: 0.004, review: 0.0006 };

export const estimateActorCost = (row: keyof typeof PRICE_USD, count: number) => Number((Math.max(1, count) * PRICE_USD[row]).toFixed(6));

/** Legacy backwards-compatible estimateCost wrapper */
export function estimateCost(maxResults: number): number {
  return estimateActorCost('place', maxResults);
}

export function getMonthlyBudgetCap(): number {
  const explicit = Number(process.env.APIFY_MONTHLY_BUDGET_USD);
  return Number.isFinite(explicit) && explicit > 0 ? explicit : configuredAccountNames().reduce((sum, account) => sum + accountCap(account), 0);
}

export function getBudgetSnapshot() {
  const accountSnapshot = getAccountBudgetSnapshot();
  const bucketSnapshot = getBucketBudgetSnapshot();
  const used = getCurrentMonthSpend();
  const raw = normalize(readRaw());
  const month = raw[monthKey()] || { accounts: {}, unattributed: 0 };
  const accounts = (month.accounts || {}) as Record<string, AccountUsage>;
  const reserved = Object.values(accounts).reduce((sum, usage) => sum + Number(usage.reserved || 0), 0);
  const configured = new Set(accountSnapshot.accounts.map((account) => account.account));
  const inactiveAccountSpend = Object.entries(accounts)
    .filter(([account]) => !configured.has(account))
    .reduce((sum, [, usage]) => sum + Number(usage.used || 0), 0);
  const inactiveAccounts = Object.entries(accounts)
    .filter(([account]) => !configured.has(account))
    .map(([account, usage]) => ({
      account,
      used: Number(Number(usage.used || 0).toFixed(6)),
      reserved: Number(Number(usage.reserved || 0).toFixed(6)),
    }))
    .sort((a, b) => a.account.localeCompare(b.account, undefined, { numeric: true }));
  return {
    provider: 'apify',
    used,
    cap: getMonthlyBudgetCap(),
    remaining: Math.max(0, Number((getMonthlyBudgetCap() - used - reserved).toFixed(6))),
    reserved: Number(reserved.toFixed(6)),
    accounts: accountSnapshot.accounts,
    buckets: bucketSnapshot,
    unattributed: accountSnapshot.unattributed,
    inactiveAccountSpend: Number(inactiveAccountSpend.toFixed(6)),
    inactiveAccounts,
  };
}

export const apifyBudgetTracker = {
  getCurrentMonthSpend,
  estimateCost,
  estimateActorCost,
  tryReserve,
  getReservedSpend,
  getMonthlyBudgetCap,
  getBucketMonthlyCap,
  getBudgetSnapshot,
  getBucketBudgetSnapshot,
  getAccountBudgetSnapshot,
  settleReservation,
};
