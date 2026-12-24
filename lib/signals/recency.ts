/**
 * R7/W9 — Recency weighting for pain signals.
 *
 * Only `change` signals previously carried freshness decay. Structural and
 * review-derived pain scored identically whether the evidence was fresh or two
 * years stale, so acting-now leads were not prioritized. This module provides a
 * single, conservative freshness curve so every pain signal can carry a
 * `freshness` multiplier that the cluster scorer applies.
 *
 * Curve: full weight (1.0) up to a grace window, then linear decay to a floor
 * so old-but-real evidence is never zeroed (absence of proof ≠ proof of
 * absence). The floor keeps a stale structural fact meaningful while ranking
 * fresh evidence higher.
 */

export const FRESHNESS_FLOOR = 0.4;

export interface FreshnessOptions {
  /** Days within which the signal is treated as fully fresh (1.0). */
  graceDays?: number;
  /** Days after grace at which decay reaches the floor. */
  decayDays?: number;
  /** Minimum multiplier; never decays below this. */
  floor?: number;
}

/** Maps an age in days to a freshness multiplier in [floor, 1]. */
export function freshnessForAgeDays(
  ageDays: number | null | undefined,
  options: FreshnessOptions = {}
): number {
  const { graceDays = 90, decayDays = 540, floor = FRESHNESS_FLOOR } = options;
  // Unknown age → treat as fresh; we never penalize for missing dates (Law 2).
  if (ageDays === null || ageDays === undefined || !Number.isFinite(ageDays)) return 1;
  if (ageDays <= graceDays) return 1;
  const decayProgress = Math.min(1, (ageDays - graceDays) / decayDays);
  return Math.max(floor, 1 - decayProgress * (1 - floor));
}

const DAY = 86_400_000;
const UNIT_DAYS: Record<string, number> = { year: 365, month: 30, week: 7, day: 1, hour: 1 / 24 };

/**
 * When a review was written, as a time stamp. A phrase like "2 weeks ago" was
 * right on the day when it was read, so it counts from that day.
 */
export function writtenAt(value?: string | null, readAt?: string | null): number | null {
  const text = (value || '').trim().replace(/^(?:edited|updated)\s+/i, '');
  const phrase = text.match(/^(\d+|an?)\s+(year|month|week|day|hour)s?\s+ago$/i);
  if (!phrase) {
    const exact = Date.parse(text);
    return Number.isFinite(exact) ? exact : null;
  }
  const read = Date.parse(readAt || '');
  return (Number.isFinite(read) ? read : Date.now()) - (Number(phrase[1]) || 1) * UNIT_DAYS[phrase[2].toLowerCase()] * DAY;
}

/** How many days ago that was. */
export function ageDaysFromTimestamp(value?: string | null, readAt?: string | null): number | null {
  const time = writtenAt(value, readAt);
  return time === null ? null : Math.max(0, Math.floor((Date.now() - time) / DAY));
}
