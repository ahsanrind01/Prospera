import { runGoogleReviewsRefresh } from '../lib/budget/apifyClient';
import { normalizeReview } from '../agents/enrichment';
import {
  ArbiterOutput,
  BuyerIntelligenceOutput,
  CompetitiveContext,
  ConversionTier,
  LeadTruthClaim,
  PublicReviewSnippet,
  RawLeadData,
  ScoringBreakdown,
  ScoringOutput,
} from '../src/types';
import { REJECT_BELOW_SCORE, TIER_S_MIN, TIER_A_MIN, TIER_B_MIN, TIER_S_MIN_EVIDENCE } from './types';
import { db } from '../server/db/database';
import { decideReviewAcquisition, reviewCacheExpiry } from '../lib/reviews/reviewAcquisitionPolicy';
import { minimumReviewsForConclusion } from '../server/services/reviews/reviewIntelligence';

export function reviewRowMatchesLead(row: Record<string, unknown>, lead: RawLeadData): boolean {
  const placeId = String(row.placeDataId || row.placeId || row.place_id || '').trim();
  if (placeId && placeId === String(lead.placeId || '')) return true;
  const rowUrl = String(row.placeUrl || row.googleMapsUrl || row.url || '').toLowerCase();
  if (rowUrl && lead.googleMapsUrl) {
    if (rowUrl === lead.googleMapsUrl.toLowerCase()) return true;
    const rowPlaceId = rowUrl.match(/[?&](?:query_place_id|place_id)=([^&]+)/i)?.[1];
    const leadPlaceId = lead.googleMapsUrl.match(/[?&](?:query_place_id|place_id)=([^&]+)/i)?.[1];
    if (rowPlaceId && leadPlaceId && decodeURIComponent(rowPlaceId) === decodeURIComponent(leadPlaceId)) return true;
  }
  const title = String(row.placeTitle || row.businessName || row.name || '').trim().toLowerCase();
  const leadName = lead.name.trim().toLowerCase();
  const address = String(row.address || row.placeAddress || '').toLowerCase();
  if (!title || !address.includes((lead.city || '').toLowerCase())) return false;
  if (title === leadName) return true;
  const tokens = (value: string) => value.split(/[^a-z0-9\u0600-\u06ff]+/i).filter((token) => token.length >= 3);
  const leadTokens = new Set(tokens(leadName));
  const overlap = tokens(title).filter((token) => leadTokens.has(token)).length;
  return overlap >= Math.min(3, Math.max(2, leadTokens.size));
}

export function invalidScoringEvidenceIds(scoring: ScoringOutput, truthClaims: LeadTruthClaim[]): string[] {
  const valid = new Set(truthClaims.map((claim) => claim.id));
  const submitted = [
    ...(Array.isArray(scoring.truthClaimIds) ? scoring.truthClaimIds : []),
    ...Object.values(scoring.breakdown || {}).flatMap((dimension) => Array.isArray(dimension.evidenceClaimIds) ? dimension.evidenceClaimIds : []),
  ].map(String);
  return Array.from(new Set(submitted.filter((id) => id && !valid.has(id))));
}

export async function collectInitialReviewEvidence(
  leads: RawLeadData[],
  onProgress: (message: string, data?: Record<string, unknown>) => void,
  options?: { localRunId?: string; shouldCancel?: () => Promise<boolean> }
): Promise<RawLeadData[]> {
  if (process.env.APIFY_INITIAL_REVIEW_ENABLED === 'false') return leads;
  const maxLeads = leads.length; // Ensure all discovered leads get review text, not just a sample
  const configuredMaxReviews = Math.max(1, Math.min(50, Number(process.env.APIFY_INITIAL_REVIEW_MAX_REVIEWS || 25)));
  // Review text is decision evidence, not a reward reserved for high
  // prequalification scores. Every discovered lead with a Maps URL is eligible
  // for the initial bounded sample before gating.
  const selected = leads.filter((lead) => Boolean(lead.googleMapsUrl)).slice(0, maxLeads);
  if (!selected.length) return leads;
  // The actor limit is shared by this batch, so size it for the largest
  // selected review corpus. Otherwise a 25-review default can never satisfy
  // the 30/50-review evidence targets for medium and high-volume businesses.
  const requiredBatchSample = Math.max(...selected.map((lead) => Math.min(50, minimumReviewsForConclusion(lead.userRatingsTotal || 0))));
  const maxReviews = Math.max(configuredMaxReviews, requiredBatchSample);
  const cached = new Map<string, Awaited<ReturnType<typeof db.getReviewCache>>>();
  for (const lead of selected) cached.set(lead.placeId || lead.googleMapsUrl!, await db.getReviewCache(lead.placeId || lead.googleMapsUrl!));
  const toFetch = selected.filter((lead) => decideReviewAcquisition(lead, cached.get(lead.placeId || lead.googleMapsUrl!) || null).tier !== 'cached');
  onProgress(`Review policy: ${selected.length} candidate(s), ${selected.length - toFetch.length} served from cache and ${toFetch.length} require a sampled refresh (up to ${maxReviews} review(s) each).`, { provider: 'apify_google_reviews', purpose: 'initial_prequalification', candidates: selected.length, cached: selected.length - toFetch.length, refreshCandidates: toFetch.length, maxReviews });
  if (!toFetch.length) return leads.map((lead) => {
    const cache = cached.get(lead.placeId || lead.googleMapsUrl!);
    return cache?.reviews?.length ? { ...lead, publicReviewSnippets: cache.reviews, reviewMonitoring: { ...(lead.reviewMonitoring || {}), status: 'active', provider: 'apify', acquisitionTier: 'cached', lastCheckedAt: cache.fetchedAt, nextCheckAt: cache.expiresAt, reviewsAnalyzed: cache.reviews.length, newReviews: 0, rating: cache.rating, reviewCount: cache.reviewCount, latestReviewAt: cache.latestReviewAt, lastRunId: cache.lastRunId } } : { ...lead, reviewMonitoring: { ...(lead.reviewMonitoring || {}), status: 'skipped', provider: null, acquisitionTier: 'metadata', reviewsAnalyzed: (lead.publicReviewSnippets || []).length, newReviews: 0, rating: lead.rating, reviewCount: lead.userRatingsTotal, error: null } };
  });
  try {
    const refreshed = await runGoogleReviewsRefresh(toFetch.map((lead) => lead.googleMapsUrl!).filter(Boolean), onProgress, {
      maxReviews,
      purpose: 'initial_prequalification',
      localRunId: options?.localRunId,
      shouldCancel: options?.shouldCancel,
    });
    const collectedAt = new Date().toISOString();
    const byLead = new Map(selected.map((lead) => [lead.placeId || lead.name, [...(cached.get(lead.placeId || lead.googleMapsUrl!)?.reviews || [])] as PublicReviewSnippet[]]));
    for (const row of refreshed.results) {
      const lead = selected.find((candidate) => reviewRowMatchesLead(row, candidate));
      if (!lead) continue;
      const review = normalizeReview(row, lead.googleMapsUrl || '', collectedAt);
      if (review) byLead.get(lead.placeId || lead.name)!.push(review);
    }
    const fetchedAt = new Date().toISOString();
    for (const lead of toFetch) {
      const reviews = Array.from(new Map((byLead.get(lead.placeId || lead.name) || []).map((review) => [review.reviewId || review.textHash || review.text, review])).values()).slice(-100);
      await db.upsertReviewCache({ cacheKey: lead.placeId || lead.googleMapsUrl!, placeId: lead.placeId, placeUrl: lead.googleMapsUrl!, reviews, rating: lead.rating, reviewCount: lead.userRatingsTotal, latestReviewAt: reviews.map((review) => review.publishedAt).filter(Boolean).sort().slice(-1)[0] || null, fetchedAt, expiresAt: reviewCacheExpiry(null), lastRunId: refreshed.provenance.runId, provider: 'apify_google_maps' });
    }
    const matchedLeadCount = Array.from(byLead.values()).filter((reviews) => reviews.length > 0).length;
    onProgress(`Review refresh returned ${refreshed.results.length} row(s); matched ${matchedLeadCount}/${selected.length} lead(s) to review text.`, { provider: 'apify_google_reviews', purpose: 'initial_prequalification', returnedRows: refreshed.results.length, matchedLeads: matchedLeadCount, unmatchedLeads: selected.length - matchedLeadCount });
    return leads.map((lead) => {
      const reviews = byLead.get(lead.placeId || lead.name) || [];
      if (!reviews.length) return { ...lead, reviewMonitoring: { ...(lead.reviewMonitoring || {}), status: 'skipped', provider: null, acquisitionTier: 'metadata', reviewsAnalyzed: (lead.publicReviewSnippets || []).length, newReviews: 0, rating: lead.rating, reviewCount: lead.userRatingsTotal, error: null } };
      const merged = Array.from(new Map([...(lead.publicReviewSnippets || []), ...reviews].map((review) => [review.reviewId || review.textHash || review.text, review])).values()).slice(-100);
      return { ...lead, publicReviewSnippets: merged, reviewMonitoring: { ...(lead.reviewMonitoring || {}), status: 'active', provider: 'apify', acquisitionTier: toFetch.some((candidate) => candidate.placeId === lead.placeId) ? 'sample' : 'cached', lastCheckedAt: fetchedAt, nextCheckAt: reviewCacheExpiry(null), reviewsAnalyzed: merged.length, newReviews: 0, rating: lead.rating, reviewCount: lead.userRatingsTotal, latestReviewAt: merged.map((review) => review.publishedAt).filter(Boolean).sort().slice(-1)[0] || null, lastRunId: refreshed.provenance.runId } };
    });
  } catch (error: any) {
    onProgress(`Initial review collection failed; continuing without review text: ${error?.message || String(error)}`, { provider: 'apify_google_reviews', purpose: 'initial_prequalification', status: 'failed' });
    return leads;
  }
}

export function attachCompetitiveContext(leads: RawLeadData[], category: string, city: string): RawLeadData[] {
  const cohort = leads.filter((lead) => (lead.category || category).toLowerCase() === category.toLowerCase() && (lead.city || city).toLowerCase() === city.toLowerCase());
  const cohortSize = cohort.length;
  const rate = (values: boolean[]) => values.length ? Math.round((values.filter(Boolean).length / values.length) * 100) : null;
  const websiteRate = rate(cohort.map((lead) => Boolean(lead.website)));
  const phoneRate = rate(cohort.map((lead) => Boolean(lead.phone)));
  const reputationRate = rate(cohort.map((lead) => Boolean((lead.userRatingsTotal || 0) >= 25 || (lead.rating || 0) >= 4)));
  const observedAt = new Date().toISOString();
  return leads.map((lead) => {
    const leadHasReputation = Boolean((lead.userRatingsTotal || 0) >= 25 || (lead.rating || 0) >= 4);
    return {
      ...lead,
      competitiveContext: {
        cohortLabel: `${category} businesses in ${city}`,
        cohortSize,
        websitePresenceRate: websiteRate,
        phonePresenceRate: phoneRate,
        reputationRate,
        leadWebsitePresence: Boolean(lead.website),
        leadPhonePresence: Boolean(lead.phone),
        leadHasMeaningfulReputation: leadHasReputation,
        comparisonEvidence: [
          `${websiteRate ?? 0}% of ${cohortSize} same-run peers had a listed website`,
          `${phoneRate ?? 0}% of same-run peers had a listed phone number`,
          `${reputationRate ?? 0}% of same-run peers had at least 25 reviews or a 4.0+ rating`,
        ],
        observedAt,
      } satisfies CompetitiveContext,
    };
  });
}

export function evidenceIdsForDimension(claims: LeadTruthClaim[], dimension: keyof ScoringBreakdown): string[] {
  const predicates: Record<keyof ScoringBreakdown, string[]> = {
    websiteOpportunity: ['website_existence', 'website_quality', 'website_audit_score', 'booking_capability', 'mobile_optimization', 'ssl_status', 'conversion_opportunities'],
    commercialValue: ['business_category', 'review_intelligence', 'customer_pain_opportunity', 'conversion_opportunities'],
    abilityToPay: ['review_intelligence', 'marketing_instrumentation', 'hiring_signal', 'business_category'],
    buyingIntentTiming: ['customer_intent_signals', 'customer_pain_opportunity', 'review_intelligence', 'detected_social_platforms'],
    reachability: ['phone_number', 'email_address', 'official_website', 'detected_social_platforms'],
    decisionMakerAccess: [],
    serviceFit: ['business_category', 'commercial_eligibility'],
  };
  return claims.filter((claim) => predicates[dimension].includes(claim.predicate)).map((claim) => claim.id);
}

export function evidenceIdsForText(text: string, claims: LeadTruthClaim[]): string[] {
  const words = new Set(String(text || '').toLowerCase().match(/[a-z0-9]{4,}/g) || []);
  if (!words.size) return [];
  return claims.filter((claim) => {
    const claimWords = new Set(`${claim.predicate} ${claim.observation} ${JSON.stringify(claim.value)}`.toLowerCase().match(/[a-z0-9]{4,}/g) || []);
    let overlap = 0;
    for (const word of words) if (claimWords.has(word)) overlap++;
    return overlap >= 2;
  }).map((claim) => claim.id);
}

export function attachBuyerClaimEvidence(buyer: BuyerIntelligenceOutput, claims: LeadTruthClaim[]): void {
  buyer.claimEvidenceIds = {
    commercialProblems: evidenceIdsForText(buyer.commercialProblems.join(' '), claims),
    websiteOpportunity: evidenceIdsForText(buyer.websiteOpportunity, claims),
    strongestSalesAngle: evidenceIdsForText(buyer.strongestSalesAngle, claims),
    likelyObjections: evidenceIdsForText(buyer.likelyObjections.join(' '), claims),
    objectionResponses: evidenceIdsForText(buyer.objectionResponses.join(' '), claims),
    recommendedNextAction: evidenceIdsForText(buyer.recommendedNextAction, claims),
  };
}

/**
 * Final ordering signal for the human queue. This is intentionally separate
 * from opportunity score: a large opportunity with weak evidence or no clear
 * buyer should not outrank a slightly smaller but reachable opportunity.
 */
export function computeSalesValueScore(
  finalScore: number,
  evidenceConfidence: number,
  decisionMakerConfidence: number,
  hasVerifiedContact: boolean
): number {
  const score =
    finalScore * 0.65 +
    evidenceConfidence * 0.2 +
    decisionMakerConfidence * 0.1 +
    (hasVerifiedContact ? 5 : 0);
  return Math.max(0, Math.min(100, Math.round(score)));
}

export function computeTier(
  score: number,
  evidenceConfidence: number = 50,
  minViableScore: number = REJECT_BELOW_SCORE
): ConversionTier | null {
  if (score < minViableScore) return null;
  if (score >= TIER_S_MIN) {
    return evidenceConfidence >= TIER_S_MIN_EVIDENCE ? 'S' : 'A';
  }
  if (score >= TIER_A_MIN) return 'A';
  if (score >= TIER_B_MIN) return 'B';
  return 'C';
}

export function adjustEvidenceConfidenceAfterArbitration(baseConfidence: number, arbiter: Pick<ArbiterOutput, 'agrees' | 'arithmeticMismatch' | 'flags' | 'reasoning'>): number {
  if (arbiter.agrees || arbiter.arithmeticMismatch) return Math.max(0, Math.min(100, baseConfidence));
  const arbitrationText = [...(arbiter.flags || []), arbiter.reasoning || ''].join(' ');
  const evidenceConcern = /unsupported|uncorroborated|without .*evidence|evidence (?:gap|warning|integrity)|unverified|over.?scor(?:e|ed).*evidence/i.test(arbitrationText);
  return evidenceConcern ? Math.min(Math.max(0, baseConfidence), 40) : Math.max(0, Math.min(100, baseConfidence));
}
