import { HarvestedSignal, TemporalTrigger, LeadRecord, ContactabilityRung } from '../../src/types';

/**
 * Temporal Change-to-Signal Bridge (§5.4, §20.3)
 * Converts active, unexpired temporal triggers into harvested change signals
 * with deterministic 45-day freshness decay.
 */

export function calculateTriggerFreshness(detectedAt: string): number {
  const parsed = Date.parse(detectedAt);
  if (Number.isNaN(parsed)) return 1.0;
  const daysSinceDetected = Math.max(0, (Date.now() - parsed) / 86400000);
  const freshness = 1 - daysSinceDetected / 45;
  // Freshness floor of 0.2, max 1.0
  return Number(Math.max(0.2, Math.min(1.0, freshness)).toFixed(4));
}

export function isTriggerActiveAndUnexpired(trigger: TemporalTrigger): boolean {
  if (trigger.status !== 'active') return false;
  if (trigger.expiresAt) {
    const expiresParsed = Date.parse(trigger.expiresAt);
    if (!Number.isNaN(expiresParsed) && Date.now() > expiresParsed) {
      return false;
    }
  }
  return true;
}

export function getChangeSignalBaseWeightAndKind(triggerType: string, triggerValue?: unknown): {
  kind: 'change';
  baseWeight: number;
} {
  switch (triggerType) {
    case 'rating_declined':
      return { kind: 'change', baseWeight: 35 };
    case 'review_count_rose':
      return { kind: 'change', baseWeight: 20 };
    case 'new_review_complaint_theme': {
      const theme = (triggerValue as any)?.theme || (triggerValue as any)?.currentValue?.theme;
      if (theme === 'customer_reported_unreachable' || theme === 'unanswered_phone') {
        return { kind: 'change', baseWeight: 45 };
      }
      return { kind: 'change', baseWeight: 40 };
    }
    case 'meta_ad_campaign_started':
      return { kind: 'change', baseWeight: 40 };
    case 'meta_ad_campaign_stopped':
      return { kind: 'change', baseWeight: 30 };
    case 'website_became_unreachable':
    case 'website_recently_disappeared':
      return { kind: 'change', baseWeight: 45 };
    case 'booking_system_removed':
    case 'booking_path_became_broken':
    case 'inquiry_form_became_broken':
      return { kind: 'change', baseWeight: 35 };
    case 'inquiry_path_mobile_degraded':
      return { kind: 'change', baseWeight: 30 };
    case 'booking_path_recovered':
    case 'inquiry_form_recovered':
      return { kind: 'change', baseWeight: 15 };
    case 'website_redesigned':
    case 'website_quality_declined':
      return { kind: 'change', baseWeight: 25 };
    case 'new_negative_review':
    case 'review_complaint_theme_increased':
      return { kind: 'change', baseWeight: 40 };
    case 'review_volume_increased':
    case 'ads_appeared':
    case 'ad_activity_increased':
      return { kind: 'change', baseWeight: 30 };
    default:
      return { kind: 'change', baseWeight: 25 };
  }
}

/**
 * Converts active, unexpired temporal triggers into HarvestedSignal rows.
 * Idempotent: produces at most one signal row per unique trigger ID.
 */
export function triggersToSignals(triggers: TemporalTrigger[] = []): HarvestedSignal[] {
  const signals: HarvestedSignal[] = [];
  const seenTriggerIds = new Set<string>();

  for (const trigger of triggers) {
    if (!trigger || !trigger.id) continue;
    if (seenTriggerIds.has(trigger.id)) continue;
    seenTriggerIds.add(trigger.id);

    if (!isTriggerActiveAndUnexpired(trigger)) continue;

    const freshness = calculateTriggerFreshness(trigger.detectedAt);
    const { kind, baseWeight } = getChangeSignalBaseWeightAndKind(trigger.type, trigger.currentValue);
    const effectiveWeight = Math.max(1, Math.round(baseWeight * freshness));

    const prevStr = trigger.previousValue !== undefined ? JSON.stringify(trigger.previousValue) : 'none';
    const currStr = trigger.currentValue !== undefined ? JSON.stringify(trigger.currentValue) : 'detected';

    signals.push({
      kind,
      type: trigger.type,
      strength: freshness >= 0.7 ? 'strong' : freshness >= 0.4 ? 'medium' : 'weak',
      weight: effectiveWeight,
      detail: `Temporal change detected: ${trigger.type.replace(/_/g, ' ')} (${prevStr} -> ${currStr}, freshness ${(freshness * 100).toFixed(0)}%)`,
      value: {
        triggerId: trigger.id,
        leadId: trigger.leadId,
        identityId: trigger.identityId,
        previousValue: trigger.previousValue,
        currentValue: trigger.currentValue,
        freshness,
        rawEvidence: trigger.evidence,
      },
      triggerId: trigger.id,
      previousValue: trigger.previousValue,
      currentValue: trigger.currentValue,
      expiresAt: trigger.expiresAt,
      freshness,
      source: 'temporal_change',
      sourceUrl: null,
      observedAt: trigger.detectedAt || new Date().toISOString(),
      corroborated: trigger.confidence >= 0.8,
    });
  }

  return signals;
}

/** Contactability rank ordering for lead sorting: C1 (best) -> C2 -> C3 -> C4 -> C5 -> C0 */
const RUNG_RANK: Record<string, number> = {
  C1: 0,
  C2: 1,
  C3: 2,
  C4: 3,
  C5: 4,
  C0: 5,
};

const DISPOSITION_RANK: Record<string, number> = {
  hot: 0,
  warm: 1,
  nurture: 2,
  reject: 3,
};

/**
 * Sorts leads according to technical spec §5.4 & §11:
 * 1. Disposition first (HOT -> WARM -> NURTURE -> REJECT)
 * 2. Freshest change signal (max freshness desc)
 * 3. Pain evidence (painScore / painEvidence desc)
 * 4. Contactability ladder (C1 -> C2 -> C3 -> C4 -> C5 -> C0)
 */
export function sortLeadsByPriorityAndFreshness(leads: LeadRecord[]): LeadRecord[] {
  return [...leads].sort((a, b) => {
    // 1. Disposition
    const dispA = DISPOSITION_RANK[a.disposition || 'nurture'] ?? 2;
    const dispB = DISPOSITION_RANK[b.disposition || 'nurture'] ?? 2;
    if (dispA !== dispB) return dispA - dispB;

    // 2. Freshest change signal
    const maxFreshnessA = (a.signalHarvest?.signals || [])
      .filter((s) => s.kind === 'change' || s.freshness !== undefined)
      .reduce((max, s) => Math.max(max, s.freshness || 0), 0);
    const maxFreshnessB = (b.signalHarvest?.signals || [])
      .filter((s) => s.kind === 'change' || s.freshness !== undefined)
      .reduce((max, s) => Math.max(max, s.freshness || 0), 0);
    if (Math.abs(maxFreshnessA - maxFreshnessB) > 0.05) {
      return maxFreshnessB - maxFreshnessA;
    }

    // 3. Pain evidence
    const painA = a.painEvidence ?? a.painScore ?? a.signalHarvest?.painScore ?? 0;
    const painB = b.painEvidence ?? b.painScore ?? b.signalHarvest?.painScore ?? 0;
    if (painA !== painB) return painB - painA;

    // 4. Contactability
    const rungA = RUNG_RANK[a.contactability || a.contactabilityGrade || 'C0'] ?? 5;
    const rungB = RUNG_RANK[b.contactability || b.contactabilityGrade || 'C0'] ?? 5;
    if (rungA !== rungB) return rungA - rungB;

    // Tie-breaker: final score
    return (b.finalScore || 0) - (a.finalScore || 0);
  });
}

/**
 * Re-entry evaluation: a fresh, active change trigger promotes a Nurture lead
 * into Warm or Hot review path.
 */
export function evaluateNurtureReEntry(
  lead: LeadRecord,
  activeTriggers: TemporalTrigger[]
): {
  shouldReEnter: boolean;
  targetDisposition: 'hot' | 'warm';
  reason: string;
} | null {
  if (lead.disposition !== 'nurture') return null;

  const validTriggers = activeTriggers.filter(isTriggerActiveAndUnexpired);
  if (validTriggers.length === 0) return null;

  const signals = triggersToSignals(validTriggers);
  const highestFreshness = Math.max(...signals.map((s) => s.freshness || 0));
  const hasStrongPainTrigger = signals.some((s) =>
    ['rating_declined', 'website_became_unreachable', 'website_recently_disappeared', 'new_review_complaint_theme', 'new_negative_review', 'review_complaint_theme_increased'].includes(s.type)
  );

  const contactGrade = lead.contactability || lead.contactabilityGrade || 'C0';
  const hasUsableRoute = contactGrade === 'C1' || contactGrade === 'C2' || contactGrade === 'C3';

  if (highestFreshness >= 0.6 && hasStrongPainTrigger && hasUsableRoute) {
    return {
      shouldReEnter: true,
      targetDisposition: 'hot',
      reason: `Fresh temporal pain trigger (${signals.map((s) => s.type).join(', ')}) promoted lead from Nurture to Hot`,
    };
  }

  if (signals.length > 0 && hasUsableRoute) {
    return {
      shouldReEnter: true,
      targetDisposition: 'warm',
      reason: `Active temporal change trigger (${signals.map((s) => s.type).join(', ')}) re-entered lead from Nurture to Warm`,
    };
  }

  return null;
}
