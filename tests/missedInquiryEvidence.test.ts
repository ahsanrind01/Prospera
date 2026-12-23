import { strict as assert } from 'node:assert';
import { analyzeReviewIntelligence, buildDigitalPainOpportunity } from '../server/services/reviews/reviewIntelligence';
import { detectReviewSignals } from '../lib/signals/reviewSignals';
import { PublicReviewSnippet, RawLeadData } from '../src/types';

const lead: RawLeadData = {
  name: 'Evidence Plumbing', category: 'Plumber', address: '100 Main St', phone: '+13055550100',
  website: 'https://evidence.example', placeId: 'evidence-place', userRatingsTotal: 100,
};

export async function testMissedInquiryEvidence() {
  const thinReviews: PublicReviewSnippet[] = [
    { text: 'Nobody answers the phone and my voicemail was never returned.', rating: 1, publishedAt: '2026-08-20T10:00:00Z', reviewId: 'thin-1' },
    { text: 'Whenever I call they respond quickly and do excellent work.', rating: 5, publishedAt: '2026-08-21T10:00:00Z', reviewId: 'thin-2' },
  ];
  const thin = analyzeReviewIntelligence(lead, thinReviews)!;
  assert.equal(thin.coverageStatus, 'thin');
  assert.equal(thin.themes.find((theme) => theme.theme === 'customer_reported_unreachable')?.count, 1);
  // One explicit complaint is a public fact, so it counts even in a small sample, with a capped score.
  assert.ok(buildDigitalPainOpportunity(thin)!.score <= 60);
  assert.equal(detectReviewSignals({ enrichment: { hasWebsite: true, websiteQuality: 'decent', signals: [], summary: '', reviewIntelligence: thin }, place: null, cohort: { available: false, cohortLabel: '', cohortSize: 0, websitePresenceRate: null, phonePresenceRate: null, reputationRate: null, leadWebsitePresence: true, leadPhonePresence: true, leadHasMeaningfulReputation: false, comparisonEvidence: [], observedAt: new Date().toISOString() }, reviewSnippets: thinReviews }).some((signal) => signal.type === 'customer_reported_unreachable'), true);

  const sufficientReviews: PublicReviewSnippet[] = Array.from({ length: 20 }, (_, index) => ({
    text: index < 2 ? 'Nobody answers the phone and my voicemail was never returned.' : 'Professional, prompt plumbing service.',
    rating: index < 2 ? 1 : 5,
    publishedAt: `2026-08-${String(1 + index).padStart(2, '0')}T10:00:00Z`,
    reviewId: `sufficient-${index}`,
  }));
  const sufficient = analyzeReviewIntelligence(lead, sufficientReviews)!;
  assert.equal(sufficient.coverageStatus, 'sufficient');
  assert.equal(detectReviewSignals({ enrichment: { hasWebsite: true, websiteQuality: 'decent', signals: [], summary: '', reviewIntelligence: sufficient }, place: null, cohort: { available: false, cohortLabel: '', cohortSize: 0, websitePresenceRate: null, phonePresenceRate: null, reputationRate: null, leadWebsitePresence: true, leadPhonePresence: true, leadHasMeaningfulReputation: false, comparisonEvidence: [], observedAt: new Date().toISOString() }, reviewSnippets: sufficientReviews }).some((signal) => signal.type === 'customer_reported_unreachable'), true);
}
