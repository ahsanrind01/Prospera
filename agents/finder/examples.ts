import type { SearchPlace } from '../../lib/leadEngine/place';
import type { RawLeadData } from '../../src/types';
import { fromApify } from './placeMapping';

const DAY_MS = 24 * 60 * 60 * 1000;
const daysAgo = (days: number) => new Date(Date.now() - days * DAY_MS).toISOString();

/** Invented businesses, to look at the app without any key (APIFY_USE_MOCKS=true). Each is marked as a sample, and none can be contacted. */
export function exampleBusinesses(term: string, place: SearchPlace, category: string): RawLeadData[] {
  const observedAt = new Date().toISOString();
  const phone = (n: number) => (place.country === 'GB' ? `+4416149601${n}` : `+15125550${n}`);
  const examples = [
    { name: 'Sample North', rating: 4.1, reviews: 143, website: 'https://sample-north.example', review: 'Called three times and nobody picked up. Went with another company in the end.' },
    { name: 'Sample River', rating: 4.4, reviews: 61, website: null, review: 'Good work, but I waited two weeks for somebody to call me back.' },
    { name: 'Sample Hill', rating: 4.8, reviews: 212, website: 'https://sample-hill.example', review: null },
    { name: 'Sample Park', rating: 5, reviews: 7, website: null, review: null },
  ];
  return examples.map((example, index) => {
    const raw = fromApify({
      title: `${example.name} (sample)`, placeId: `sample_${index}_${place.label}_${term}`.toLowerCase().replace(/[^a-z0-9]+/g, '_'), categoryName: category,
      address: `${index + 1} Sample Street, ${place.city}`, city: place.city, countryCode: place.country, phone: phone(150 + index), website: example.website,
      totalScore: example.rating, reviewsCount: example.reviews, permanentlyClosed: false,
      openingHours: ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'].map((day, n) => ({ day, hours: n < 5 ? '9 AM to 5 PM' : 'Closed' })),
    }, { term, place, category, observation: { sourceKind: 'google_maps', provider: null, observedAt } })!;
    return {
      ...raw, isSynthetic: true,
      publicReviewSnippets: example.review ? [{ text: example.review, reviewId: `${raw.placeId}_1`, rating: 1, publishedAt: daysAgo(20), ownerResponse: null, collectedAt: observedAt, sourceUrl: null, source: 'apify_google_maps' as const }] : undefined,
    };
  });
}
