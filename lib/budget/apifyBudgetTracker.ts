import fs from 'fs';
import path from 'path';
import { logger } from '../core/logger';

const BUDGET_FILE_PATH = path.join(process.cwd(), 'data', 'apify_budget.json');
const LOCK_FILE_PATH = `${BUDGET_FILE_PATH}.lock`;
const ACCOUNT_NAMES = Array.from({ length: 20 }, (_, index) => 'name' + (index + 1)) as string[];
const RESERVATION_TTL_MS = 2 * 60 * 60 * 1000;

export type ApifyBudgetBucket =
  | 'maps_discovery'
  | 'meta_ads'
  | 'review_monitoring'
  | 'experiment_sampling';

export const ALL_APIFY_BUCKETS: ApifyBudgetBucket[] = [
  'maps_discovery',
  'meta_ads',
  'review_monitoring',
  'experiment_sampling',
];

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
    metaLookupsCount?: number;
    cacheHits?: number;
    cacheMisses?: number;
    experimentSampledCount?: number;
    skippedReasons?: Record<string, number>;
  };
};

const sleepSync = (milliseconds: number) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, milliseconds);

function monthKey(): string {
  const now = new Date();
  return `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, '0')}`;
}

function usableToken(value: string | undefined): boolean {
  return Boolean(value && value.trim() && !/^YOUR_|^MY_|^your_|^my_/i.test(value.trim()));
}

function configuredAccountNames(): string[] {
  const configured = ACCOUNT_NAMES.filter((name) => usableToken(process.env[`APIFY_${name.toUpperCase()}_API_TOKEN`])).map(String);
  if (usableToken(process.env.APIFY_API_TOKEN) || usableToken(process.env.APIFY_TOKEN)) {
    if (!configured.includes('name1')) configured.unshift('name1');
  }

  // Only live credentials define the failover chain. Historical ledger rows
  // must not turn an old/deleted account into a configured account in the UI.
  if (configured.length > 0) return configured;
  if (process.env.NODE_ENV === 'test' || process.env.APIFY_USE_MOCKS === 'true') {
    return ['name1', 'name2'];
  }
  return [];
}

function accountCap(account: string): number {
  const override = Number(process.env[`APIFY_${account.toUpperCase()}_MONTHLY_BUDGET_USD`]);
  if (Number.isFinite(override) && override > 0) return override;
  const defaultCap = Number(process.env.APIFY_ACCOUNT_MONTHLY_BUDGET_USD || '5');
  return Number.isFinite(defaultCap) && defaultCap > 0 ? defaultCap : 5;
}

export function getBucketMonthlyCap(bucket: ApifyBudgetBucket): number {
  const envMap: Record<ApifyBudgetBucket, string> = {
    maps_discovery: 'APIFY_MAPS_DISCOVERY_MONTHLY_BUDGET_USD',
    meta_ads: 'APIFY_META_ADS_MONTHLY_BUDGET_USD',
    review_monitoring: 'APIFY_REVIEW_MONITORING_MONTHLY_BUDGET_USD',
    experiment_sampling: 'APIFY_EXPERIMENT_SAMPLING_MONTHLY_BUDGET_USD',
  };
  const defaultCaps: Record<ApifyBudgetBucket, number> = {
    maps_discovery: 20,
    meta_ads: 10,
    // Re-checks of old leads must not use up what new searches need.
    review_monitoring: 1,
    experiment_sampling: 5,
  };
  const override = Number(process.env[envMap[bucket]]);
  if (Number.isFinite(override) && override > 0) return override;
  return defaultCaps[bucket];
}

function readRaw(): Record<string, any> {
  try {
    return fs.existsSync(BUDGET_FILE_PATH) ? JSON.parse(fs.readFileSync(BUDGET_FILE_PATH, 'utf8')) || {} : {};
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
        metaLookupsCount: 0,
        cacheHits: 0,
        cacheMisses: 0,
        experimentSampledCount: 0,
        skippedReasons: {},
      };
      continue;
    }
    const rawBuckets = value?.buckets || {};
    const normalizedBuckets: Record<string, BucketUsage> = {};
    for (const b of ALL_APIFY_BUCKETS) {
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
      metaLookupsCount: Number(value?.metaLookupsCount || 0),
      cacheHits: Number(value?.cacheHits || 0),
      cacheMisses: Number(value?.cacheMisses || 0),
      experimentSampledCount: Number(value?.experimentSampledCount || 0),
      skippedReasons: typeof value?.skippedReasons === 'object' && value?.skippedReasons !== null ? value.skippedReasons : {},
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
    metaLookupsCount: 0,
    cacheHits: 0,
    cacheMisses: 0,
    experimentSampledCount: 0,
    skippedReasons: {},
  };
  data[key].accounts ||= {};
  data[key].buckets ||= Object.fromEntries(ALL_APIFY_BUCKETS.map((b) => [b, { used: 0, reserved: 0 }]));
  for (const b of ALL_APIFY_BUCKETS) {
    data[key].buckets![b] ||= { used: 0, reserved: 0 };
  }
  data[key].reservations ||= {};
  data[key].skippedReasons ||= {};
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
  fs.mkdirSync(path.dirname(BUDGET_FILE_PATH), { recursive: true });
  const temporary = `${BUDGET_FILE_PATH}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(temporary, JSON.stringify(data, null, 2), 'utf8');
  fs.renameSync(temporary, BUDGET_FILE_PATH);
}

function withLedgerLock<T>(operation: (data: BudgetData, month: BudgetData[string]) => T): T {
  fs.mkdirSync(path.dirname(BUDGET_FILE_PATH), { recursive: true });
  let descriptor: number | null = null;
  for (let attempt = 0; attempt < 200; attempt += 1) {
    try {
      descriptor = fs.openSync(LOCK_FILE_PATH, 'wx');
      break;
    } catch (err: any) {
      if (err?.code !== 'EEXIST') throw err;
      try {
        if (Date.now() - fs.statSync(LOCK_FILE_PATH).mtimeMs > RESERVATION_TTL_MS) fs.unlinkSync(LOCK_FILE_PATH);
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
    try { fs.unlinkSync(LOCK_FILE_PATH); } catch { /* lock already removed */ }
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

export function hasAccountBudgetRemaining(account: string, amountUsd: number, bucket?: ApifyBudgetBucket): boolean {
  const entry = getAccountBudgetSnapshot().accounts.find((item) => item.account === account);
  // Unattributed legacy spend is accounted for once by the aggregate cap. It
  // must not be charged against every account, otherwise failover decisions
  // disagree with the per-account figures shown in the dashboard.
  if (!entry || amountUsd <= 0 || entry.used + entry.reserved + amountUsd > entry.cap) {
    return false;
  }
  if (bucket && !hasBucketBudgetRemaining(bucket, amountUsd)) {
    return false;
  }
  return true;
}

export function hasBucketBudgetRemaining(bucket: ApifyBudgetBucket, amountUsd: number): boolean {
  if (amountUsd <= 0) return true;
  const snapshot = getBucketBudgetSnapshot();
  const entry = snapshot.find((b) => b.bucket === bucket);
  if (!entry) return false;
  return entry.used + entry.reserved + amountUsd <= entry.cap;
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

/** Compatibility path for optional legacy callers; unattributed spend is visible. */
export function recordSpend(amountUsd: number, account?: string, bucket?: ApifyBudgetBucket): void {
  if (amountUsd <= 0) return;
  if (account) {
    withLedgerLock((_data, month) => {
      const usage = usageFor(month, account);
      usage.used = Number((usage.used + amountUsd).toFixed(6));
      month.accounts[account] = usage;

      if (bucket && month.buckets?.[bucket]) {
        const bUsage = month.buckets[bucket]!;
        bUsage.used = Number((bUsage.used + amountUsd).toFixed(6));
        month.buckets[bucket] = bUsage;
      }
    });
    logger.info({ account, bucket, amountUsd }, '[ApifyBudgetTracker] Recorded direct account-attributed spend');
    return;
  }
  withLedgerLock((_data, month) => {
    month.unattributed = Number(((month.unattributed || 0) + amountUsd).toFixed(6));
  });
  logger.warn({ amountUsd }, '[ApifyBudgetTracker] Recorded unattributed spend; caller should provide account');
}

/** Conservative actor-specific cost estimation */
export function estimateActorCost(actorType: 'maps' | 'meta_ads' | 'reviews', count: number): number {
  const safeCount = Math.max(1, count || 1);
  switch (actorType) {
    case 'maps':
      return Number((safeCount * 0.005).toFixed(4));
    case 'meta_ads': {
      // Meta Ads actors have provider-specific pricing. Reserve the configured
      // per-run ceiling rather than inventing a per-result price that may be
      // lower than the real actor charge.
      const reservation = Number(
        process.env.APIFY_META_ADS_RESERVATION_USD ||
        process.env.APIFY_META_ADS_MAX_CHARGE_USD ||
        '0.05'
      );
      return Number((Number.isFinite(reservation) && reservation > 0 ? reservation : 0.05).toFixed(4));
    }
    case 'reviews':
      return Number((safeCount * 0.0006).toFixed(6));
    default:
      return Number((safeCount * 0.005).toFixed(4));
  }
}

/** Legacy backwards-compatible estimateCost wrapper */
export function estimateCost(maxResults: number): number {
  return estimateActorCost('maps', maxResults);
}

export function getMonthlyBudgetCap(): number {
  const explicit = Number(process.env.APIFY_MONTHLY_BUDGET_USD);
  return Number.isFinite(explicit) && explicit > 0 ? explicit : configuredAccountNames().reduce((sum, account) => sum + accountCap(account), 0);
}

export function hasBudgetRemaining(estimatedCostUsd = 0): boolean {
  return getCurrentMonthSpend() + estimatedCostUsd <= getMonthlyBudgetCap();
}

export function recordMetaLookupTelemetry(data: {
  cacheHit?: boolean;
  skippedReason?: string;
  experimentSampled?: boolean;
}): void {
  try {
    withLedgerLock((_data, month) => {
      month.metaLookupsCount = (month.metaLookupsCount || 0) + 1;
      if (data.cacheHit) {
        month.cacheHits = (month.cacheHits || 0) + 1;
      } else {
        month.cacheMisses = (month.cacheMisses || 0) + 1;
      }
      if (data.experimentSampled) {
        month.experimentSampledCount = (month.experimentSampledCount || 0) + 1;
      }
      if (data.skippedReason) {
        month.skippedReasons ||= {};
        month.skippedReasons[data.skippedReason] = (month.skippedReasons[data.skippedReason] || 0) + 1;
      }
    });
  } catch (err: any) {
    logger.warn({ err: err?.message || String(err) }, '[ApifyBudgetTracker] Failed to record meta lookup telemetry');
  }
}

export function getMetaLookupsStats() {
  const raw = normalize(readRaw());
  const month = raw[monthKey()] || {
    accounts: {},
    buckets: Object.fromEntries(ALL_APIFY_BUCKETS.map((b) => [b, { used: 0, reserved: 0 }])),
    reservations: {},
    unattributed: 0,
    metaLookupsCount: 0,
    cacheHits: 0,
    cacheMisses: 0,
    experimentSampledCount: 0,
    skippedReasons: {},
  };
  const metaLookupsCount = month.metaLookupsCount || 0;
  const cacheHits = month.cacheHits || 0;
  const cacheMisses = month.cacheMisses || 0;
  const totalLookups = cacheHits + cacheMisses;
  const cacheHitRate = totalLookups > 0 ? Number((cacheHits / totalLookups).toFixed(4)) : 0;
  return {
    metaLookupsCount,
    cacheHits,
    cacheMisses,
    cacheHitRate,
    experimentSampledCount: month.experimentSampledCount || 0,
    skippedReasons: month.skippedReasons || {},
  };
}

export function getBudgetSnapshot() {
  const accountSnapshot = getAccountBudgetSnapshot();
  const bucketSnapshot = getBucketBudgetSnapshot();
  const metaStats = getMetaLookupsStats();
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
    metaLookups: metaStats,
  };
}

export const hasbudgetRemaining = hasBudgetRemaining;
export const apifyBudgetTracker = {
  getCurrentMonthSpend,
  recordSpend,
  estimateCost,
  estimateActorCost,
  hasBudgetRemaining,
  hasbudgetRemaining,
  tryReserve,
  hasAccountBudgetRemaining,
  hasBucketBudgetRemaining,
  getReservedSpend,
  getMonthlyBudgetCap,
  getBucketMonthlyCap,
  getBudgetSnapshot,
  getBucketBudgetSnapshot,
  getAccountBudgetSnapshot,
  settleReservation,
  recordMetaLookupTelemetry,
  getMetaLookupsStats,
};
