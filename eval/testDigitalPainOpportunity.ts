import { analyzeReviewIntelligence, buildDigitalPainOpportunity } from '../server/services/reviews/reviewIntelligence';
import { RawLeadData, ConversionOpportunity } from '../src/types';

const lead: RawLeadData = {
  placeId: 'pain_test', name: 'ABC Dental', address: '1 Main St', city: 'Austin', category: 'Dentist', phone: '+1 555-555-0100', website: 'https://abc.example', rating: 4.7, userRatingsTotal: 1200,
  publicReviewSnippets: [
    { text: 'Could not book an appointment online and nobody answered the phone.', source: 'apify_google_maps' },
    { text: 'The booking process was difficult and the phone never answered.', source: 'apify_google_maps' },
    { text: 'I had to call three times because nobody answered.', source: 'apify_google_maps' },
  ],
};
const reviews = analyzeReviewIntelligence(lead);
const opportunities: ConversionOpportunity[] = [{ type: 'online_booking', title: 'Online appointment system', severity: 'high', confidence: 0.9, evidence: ['No booking detected'], recommendedSolution: 'Booking integration', outreachAngle: 'Make booking easier' }];
const pain = buildDigitalPainOpportunity(reviews, { score: 42, max: 100, coverage: 80, dimensions: {} as any, deficiencies: [], evidence: [], scoredAt: new Date().toISOString() }, opportunities);
if (!pain) throw new Error('Digital pain score was not produced');
if (pain.score < 40 || pain.score > 60) throw new Error(`Repeated complaints in a small sample should score 40 to 60, got ${pain.score}`);
if (!pain.signals.some((signal) => signal.theme === 'booking_friction')) throw new Error('Booking pain signal missing');
if (!pain.signals.some((signal) => signal.theme === 'customer_reported_unreachable')) throw new Error('Phone pain signal missing');
console.log(`Digital pain opportunity tests passed (${pain.score}/100).`);
