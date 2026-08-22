import fs from 'fs';
import path from 'path';
import { logger } from './logger';

const BUDGET_FILE_PATH = path.join(process.cwd(), 'data', 'apify_budget.json');
const LOCK_FILE_PATH = `${BUDGET_FILE_PATH}.lock`;
const ACCOUNT_NAMES = ['ahsan', 'ehsan', 'shani', 'hammad', 'sadaf', 'ehtasham', 'shami', 'sadaf2', 'sadaf3'] as const;
const RESERVATION_TTL_MS = 2 * 60 * 60 * 1000;

type AccountUsage = { used: number; reserved: number };
type BudgetData = { [month: string]: { accounts: Record<string, AccountUsage>; reservations: Record<string, { account: string; amount: number; createdAt: number }>; unattributed?: number } };

const sleepSync = (milliseconds: number) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, milliseconds);

function monthKey(): string {
  const now = new Date();
  return `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, '0')}`;
}

function usableToken(value: string | undefined): boolean {
  return Boolean(value && value.trim() && !/^YOUR_|^MY_|^your_|^my_/i.test(value.trim()));
}

function configuredAccountNames(): string[] {
  return ACCOUNT_NAMES.filter((name) => usableToken(process.env[`APIFY_${name.toUpperCase()}_API_TOKEN`])).map(String);
}

function accountCap(account: string): number {
  const override = Number(process.env[`APIFY_${account.toUpperCase()}_MONTHLY_BUDGET_USD`]);
  if (Number.isFinite(override) && override > 0) return override;
  const defaultCap = Number(process.env.APIFY_ACCOUNT_MONTHLY_BUDGET_USD || '5');
  return Number.isFinite(defaultCap) && defaultCap > 0 ? defaultCap : 5;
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
      normalized[month] = { accounts: {}, reservations: {}, unattributed: Number(value) || 0 };
      continue;
    }
    normalized[month] = {
      accounts: Object.fromEntries(Object.entries(value?.accounts || {}).map(([name, usage]: [string, any]) => [name, { used: Number(usage?.used || 0), reserved: Number(usage?.reserved || 0) }])),
      reservations: Object.fromEntries(Object.entries(value?.reservations || {}).map(([id, reservation]: [string, any]) => [id, { account: String(reservation.account), amount: Number(reservation.amount || 0), createdAt: Number(reservation.createdAt || 0) }])),
      unattributed: Number(value?.unattributed || 0),
    };
  }
  return normalized;
}

function ensureMonth(data: BudgetData): BudgetData[string] {
  const key = monthKey();
  data[key] ||= { accounts: {}, reservations: {}, unattributed: 0 };
  data[key].accounts ||= {};
  data[key].reservations ||= {};
  return data[key];
}

function pruneReservations(month: BudgetData[string]): void {
  const cutoff = Date.now() - RESERVATION_TTL_MS;
  for (const [id, reservation] of Object.entries(month.reservations)) {
    if (reservation.createdAt >= cutoff) continue;
    const usage = month.accounts[reservation.account] || { used: 0, reserved: 0 };
    usage.reserved = Math.max(0, usage.reserved - reservation.amount);
    month.accounts[reservation.account] = usage;
    delete month.reservations[id];
    logger.warn({ id, account: reservation.account }, '[ApifyBudgetTracker] Removed stale reservation');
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
  return { accounts: configuredAccountNames().map((account) => { const usage = usageFor(month, account); const cap = accountCap(account); return { provider: 'apify', account, used: usage.used, cap, remaining: Math.max(0, cap - usage.used - usage.reserved - unattributed), reserved: usage.reserved }; }), unattributed };
}

export function getCurrentMonthSpend(): number {
  const snapshot = getAccountBudgetSnapshot();
  return Number((snapshot.accounts.reduce((sum, account) => sum + account.used, 0) + snapshot.unattributed).toFixed(6));
}

export function getReservedSpend(account?: string): number {
  return Number(getAccountBudgetSnapshot().accounts.filter((item) => !account || item.account === account).reduce((sum, item) => sum + item.reserved, 0).toFixed(6));
}

export function hasAccountBudgetRemaining(account: string, amountUsd: number): boolean {
  const entry = getAccountBudgetSnapshot().accounts.find((item) => item.account === account);
  const unattributed = getAccountBudgetSnapshot().unattributed;
  return Boolean(entry && amountUsd > 0 && entry.used + entry.reserved + amountUsd + unattributed <= entry.cap);
}

/** Reserve against one named account, never against the combined account pool. */
export function tryReserve(account: string, amountUsd: number): string | null {
  if (!configuredAccountNames().includes(account) || amountUsd <= 0) return null;
  return withLedgerLock((_data, month) => {
    const usage = usageFor(month, account);
    const cap = accountCap(account);
    // Legacy aggregate spend cannot be safely assigned to one account. Treat
    // it as a conservative hold against every account until reconciled.
    if (usage.used + usage.reserved + amountUsd + (month.unattributed || 0) > cap) return null;
    const aggregateUsed = Object.values(month.accounts).reduce((sum, item) => sum + item.used + item.reserved, 0) + (month.unattributed || 0);
    if (aggregateUsed + amountUsd > getMonthlyBudgetCap()) return null;
    const id = `apify_${account}_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    usage.reserved = Number((usage.reserved + amountUsd).toFixed(6));
    month.accounts[account] = usage;
    month.reservations[id] = { account, amount: amountUsd, createdAt: Date.now() };
    return id;
  });
}

export function settleReservation(reservationId: string | null, actualAmountUsd = 0): void {
  if (!reservationId) return;
  withLedgerLock((_data, month) => {
    const reservation = month.reservations[reservationId];
    if (!reservation) return;
    const usage = usageFor(month, reservation.account);
    usage.reserved = Math.max(0, usage.reserved - reservation.amount);
    usage.used = Number((usage.used + Math.max(0, actualAmountUsd)).toFixed(6));
    month.accounts[reservation.account] = usage;
    delete month.reservations[reservationId];
    logger.info({ account: reservation.account, added: actualAmountUsd, used: usage.used, cap: accountCap(reservation.account) }, '[ApifyBudgetTracker] Recorded account-attributed spend');
  });
}

/** Compatibility path for optional legacy callers; unattributed spend is visible. */
export function recordSpend(amountUsd: number, account?: string): void {
  if (amountUsd <= 0) return;
  if (account) {
    withLedgerLock((_data, month) => {
      const usage = usageFor(month, account);
      usage.used = Number((usage.used + amountUsd).toFixed(6));
      month.accounts[account] = usage;
    });
    logger.info({ account, amountUsd }, '[ApifyBudgetTracker] Recorded direct account-attributed spend');
    return;
  }
  withLedgerLock((_data, month) => { month.unattributed = Number(((month.unattributed || 0) + amountUsd).toFixed(6)); });
  logger.warn({ amountUsd }, '[ApifyBudgetTracker] Recorded unattributed spend; caller should provide account');
}

export function estimateCost(maxResults: number): number { return maxResults * 0.005; }

export function getMonthlyBudgetCap(): number {
  const explicit = Number(process.env.APIFY_MONTHLY_BUDGET_USD);
  return Number.isFinite(explicit) && explicit > 0 ? explicit : configuredAccountNames().reduce((sum, account) => sum + accountCap(account), 0);
}

export function hasBudgetRemaining(estimatedCostUsd = 0): boolean { return getCurrentMonthSpend() + estimatedCostUsd <= getMonthlyBudgetCap(); }

export function getBudgetSnapshot() {
  const accountSnapshot = getAccountBudgetSnapshot();
  const used = getCurrentMonthSpend();
  const reserved = accountSnapshot.accounts.reduce((sum, account) => sum + account.reserved, 0);
  return { provider: 'apify', used, cap: getMonthlyBudgetCap(), remaining: Math.max(0, getMonthlyBudgetCap() - used - reserved), reserved, accounts: accountSnapshot.accounts, unattributed: accountSnapshot.unattributed };
}

export const hasbudgetRemaining = hasBudgetRemaining;
export const apifyBudgetTracker = { getCurrentMonthSpend, recordSpend, estimateCost, hasBudgetRemaining, hasbudgetRemaining, tryReserve, hasAccountBudgetRemaining, getReservedSpend, getMonthlyBudgetCap, getBudgetSnapshot, getAccountBudgetSnapshot, settleReservation };
