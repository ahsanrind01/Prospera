/**
 * Deterministic weights for buying triggers.
 * These are opportunity signals, not proof of purchase intent.
 * Related symptoms are deliberately capped so one missing website cannot
 * masquerade as five independent urgent triggers.
 */
export const BUYING_TRIGGER_WEIGHTS: Record<string, number> = {
  no_website: 2,
  outdated_website: 2,
  poor_mobile_experience: 1,
  no_booking_or_ordering: 2,
  active_social_media: 1,
  heavy_dependence_on_whatsapp: 1,
  strong_reputation_weak_web: 3,
  high_value_service_category: 2,
  high_customer_pain_opportunity: 3,
  competitor_digital_disadvantage: 2,
};

export interface BuyingTriggerStrength {
  score: number;
  max: 10;
  level: 'low' | 'moderate' | 'strong';
  weightedTriggers: Array<{ trigger: string; weight: number }>;
}

export function calculateBuyingTriggerStrength(triggers: string[]): BuyingTriggerStrength {
  const unique = Array.from(new Set(triggers));
  const weightedTriggers = unique
    .map((trigger) => ({ trigger, weight: BUYING_TRIGGER_WEIGHTS[trigger] ?? (trigger.startsWith('conversion_opportunity:') ? 2 : trigger.startsWith('review_complaint:') ? 2 : 0) }))
    .filter((item) => item.weight > 0)
    .sort((a, b) => b.weight - a.weight || a.trigger.localeCompare(b.trigger));

  // no_website and outdated_website describe the same root problem.
  const hasNoWebsite = unique.includes('no_website');
  const hasOutdatedWebsite = unique.includes('outdated_website');
  const raw = weightedTriggers.reduce((sum, item) => sum + item.weight, 0);
  const deDuplicated = raw - (hasNoWebsite && hasOutdatedWebsite ? 2 : 0);
  const score = Math.min(10, Math.max(0, deDuplicated));

  return {
    score,
    max: 10,
    level: score >= 7 ? 'strong' : score >= 4 ? 'moderate' : 'low',
    weightedTriggers,
  };
}
