import fs from 'fs';
import path from 'path';
import { logger } from './logger';

const BUDGET_FILE_PATH = path.join(process.cwd(), 'data', 'apify_budget.json');

function getCurrentMonthKey(): string {
  const now = new Date();
  const year = now.getFullYear();
  const month = String(now.getMonth() + 1).padStart(2, '0');
  return `${year}-${month}`;
}

function loadBudgetData(): Record<string, number> {
  try {
    if (fs.existsSync(BUDGET_FILE_PATH)) {
      const raw = fs.readFileSync(BUDGET_FILE_PATH, 'utf-8');
      return JSON.parse(raw) || {};
    }
  } catch (err: any) {
    logger.warn({ err: err.message }, '[ApifyBudgetTracker] Error reading budget file, using empty data');
  }
  return {};
}

function saveBudgetData(data: Record<string, number>): void {
  try {
    const dir = path.dirname(BUDGET_FILE_PATH);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
    fs.writeFileSync(BUDGET_FILE_PATH, JSON.stringify(data, null, 2), 'utf-8');
  } catch (err: any) {
    logger.error({ err: err.message }, '[ApifyBudgetTracker] Error saving budget file');
  }
}

/**
 * Reads accumulated USD spent this calendar month.
 */
export function getCurrentMonthSpend(): number {
  const data = loadBudgetData();
  const monthKey = getCurrentMonthKey();
  return data[monthKey] || 0;
}

/**
 * Adds to the current month's total spend in USD.
 */
export function recordSpend(amountUsd: number): void {
  if (amountUsd <= 0) return;
  const data = loadBudgetData();
  const monthKey = getCurrentMonthKey();
  const current = data[monthKey] || 0;
  data[monthKey] = Number((current + amountUsd).toFixed(6));
  saveBudgetData(data);
  logger.info(
    { monthKey, added: amountUsd, newTotal: data[monthKey] },
    '[ApifyBudgetTracker] Recorded Apify spend'
  );
}

/**
 * Rough cost estimate before running, using $5 per 1000 results baseline ($0.005 / result).
 */
export function estimateCost(maxResults: number): number {
  return maxResults * 0.005;
}

/**
 * Returns true only if currentMonthSpend + estimatedCostUsd <= APIFY_MONTHLY_BUDGET_USD.
 */
export function hasBudgetRemaining(estimatedCostUsd: number = 0): boolean {
  const budgetCap = parseFloat(process.env.APIFY_MONTHLY_BUDGET_USD || '5');
  const currentSpend = getCurrentMonthSpend();
  return currentSpend + estimatedCostUsd <= budgetCap;
}

// Lowercase 'b' alias matching prompt specification
export const hasbudgetRemaining = hasBudgetRemaining;

export const apifyBudgetTracker = {
  getCurrentMonthSpend,
  recordSpend,
  estimateCost,
  hasBudgetRemaining,
  hasbudgetRemaining,
};
