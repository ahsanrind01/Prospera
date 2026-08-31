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

/** Parses Google-style absolute or relative review timestamps into age in days. */
export function ageDaysFromTimestamp(value?: string | null): number | null {
  if (!value) return null;
  const normalized = value.trim().replace(/^(edited|updated)\s+/i, '');
  const absolute = Date.parse(normalized);
  if (Number.isFinite(absolute)) return Math.max(0, Math.floor((Date.now() - absolute) / 86400000));
  const relative = normalized.toLowerCase().match(/^(\d+|a|an)\s+(year|month|week|day|hour)s?\s+ago$/);
  if (!relative) return null;
  const amount = relative[1] === 'a' || relative[1] === 'an' ? 1 : Number(relative[1]);
  const days: Record<string, number> = { year: 365, month: 30, week: 7, day: 1, hour: 1 / 24 };
  return Math.max(0, Math.floor(amount * days[relative[2]]));
}
