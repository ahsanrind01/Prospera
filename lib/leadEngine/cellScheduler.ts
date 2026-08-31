import { createHash } from 'node:crypto';
import { DiscoveryCell } from '../../src/types';
import { db } from '../../server/db/database';

/**
 * Discovery Cells & Market Saturation Scheduler (§7.1, §17)
 *
 * Partitions lead acquisition into deterministic geographic/category cells
 * (category × city × country) to prevent market fatigue, enforce a configurable
 * cooldown, and enforce a 90-day per-market outreach cap (default 250).
 */

export function computeCellId(category: string, city: string, country = ''): string {
  const normCat = category.trim().toLowerCase();
  const normCity = city.trim().toLowerCase();
  const normCountry = (country || '').trim().toUpperCase();
  return createHash('sha256')
    .update(`${normCat}:${normCity}:${normCountry}`)
    .digest('hex')
    .slice(0, 32);
}

export async function getOrCreateCell(
  category: string,
  city: string,
  country = ''
): Promise<DiscoveryCell> {
  const cellId = computeCellId(category, city, country);
  const existing = await db.getDiscoveryCell(cellId);
  if (existing) return existing;

  const now = new Date().toISOString();
  const newCell: DiscoveryCell = {
    id: cellId,
    category: category.trim().toLowerCase(),
    city: city.trim().toLowerCase(),
    country: (country || '').trim().toUpperCase(),
    estimatedSupply: Math.max(1, Number(process.env.CELL_ESTIMATED_SUPPLY || 250)),
    exhausted: false,
    lastRunAt: null,
    nextEligibleAt: null,
    totalLeadsDiscovered: 0,
    totalContacted: 0,
    cooldownDays: Math.max(1, Number(process.env.CELL_COOLDOWN_DAYS || 14)),
    marketCap90d: Math.max(1, Number(process.env.MARKET_MAX_RECENT_OUTREACH || 250)),
    createdAt: now,
    updatedAt: now,
  };

  return await db.saveDiscoveryCell(newCell);
}

export async function checkCellEligibility(
  category: string,
  city: string,
  country = ''
): Promise<{
  eligible: boolean;
  reason?: 'cell_exhausted' | 'cell_in_cooldown' | 'market_cap_reached';
  cell: DiscoveryCell;
  nextEligibleAt?: string | null;
}> {
  const cell = await getOrCreateCell(category, city, country);

  if (cell.exhausted) {
    return {
      eligible: false,
      reason: 'cell_exhausted',
      cell,
    };
  }

  if (cell.nextEligibleAt) {
    const nextParsed = Date.parse(cell.nextEligibleAt);
    if (!Number.isNaN(nextParsed) && Date.now() < nextParsed) {
      return {
        eligible: false,
        reason: 'cell_in_cooldown',
        cell,
        nextEligibleAt: cell.nextEligibleAt,
      };
    }
  }

  if (cell.totalContacted >= cell.marketCap90d) {
    return {
      eligible: false,
      reason: 'market_cap_reached',
      cell,
    };
  }

  return {
    eligible: true,
    cell,
  };
}

export async function recordCellRun(
  categoryOrCellId: string,
  newlyDiscovered: number,
  newlyContacted = 0,
  city?: string,
  country = ''
): Promise<DiscoveryCell | null> {
  let cell: DiscoveryCell | null = null;
  if (city) {
    cell = await getOrCreateCell(categoryOrCellId, city, country);
  } else {
    cell = await db.getDiscoveryCell(categoryOrCellId);
  }
  if (!cell) return null;

  const now = new Date();
  const nextEligibleAt = new Date(now.getTime() + cell.cooldownDays * 86400000).toISOString();
  const updatedTotalDiscovered = cell.totalLeadsDiscovered + Math.max(0, newlyDiscovered);
  const updatedTotalContacted = cell.totalContacted + Math.max(0, newlyContacted);

  // If repeat searches yield 0 leads and we already discovered a substantial set, mark exhausted
  const exhausted = cell.totalLeadsDiscovered >= cell.estimatedSupply && newlyDiscovered === 0;

  const updatedCell: DiscoveryCell = {
    ...cell,
    lastRunAt: now.toISOString(),
    nextEligibleAt,
    totalLeadsDiscovered: updatedTotalDiscovered,
    totalContacted: updatedTotalContacted,
    walkCount: (cell.walkCount || 0) + 1,
    outreach90d: updatedTotalContacted,
    exhausted: cell.exhausted || exhausted,
    updatedAt: now.toISOString(),
  };

  return await db.saveDiscoveryCell(updatedCell);
}
