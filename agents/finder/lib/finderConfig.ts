/** Runtime-tunable discovery thresholds. Keep provider and scoring knobs in
 * one place so a production calibration does not require hunting through the
 * finder implementation. Values are read when requested, which also keeps
 * tests that set environment variables after module loading deterministic. */
export function getFinderThresholds() {
  return {
    minPrequalificationScore: process.env.PILOT_VALIDATION_MODE === 'true' ? 0 : Number(process.env.FINDER_MIN_PREQUALIFICATION_SCORE || 35),
    socialEnrichmentScore: Number(process.env.FINDER_SOCIAL_ENRICHMENT_SCORE || 55),
    socialPriorityScore: Number(process.env.FINDER_SOCIAL_PRIORITY_SCORE || 75),
    recentBusinessDays: Number(process.env.FINDER_RECENT_BUSINESS_DAYS || 180),
    establishedBusinessDays: Number(process.env.FINDER_ESTABLISHED_BUSINESS_DAYS || 730),
    cityRadiusKm: Math.max(5, Number(process.env.FINDER_MAX_CITY_RADIUS_KM || 35)),
    geoSearchRadiiMeters: [
      Math.max(5_000, Number(process.env.FINDER_GEO_RADIUS_PRIMARY_METERS || 15_000)),
      Math.max(5_000, Number(process.env.FINDER_GEO_RADIUS_SECONDARY_METERS || 30_000)),
    ],
  };
}
