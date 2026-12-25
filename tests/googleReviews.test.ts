import assert from 'node:assert/strict';
import { apifyBudgetTracker } from '../lib/budget/apifyBudgetTracker';
import { getProviderUsage } from '../lib/budget/providerBudgetTracker';
import { addGoogleReviews, lookDeeper } from '../lib/reviews/googleReviews';
import { analyzeReviewIntelligence } from '../server/services/reviews/reviewIntelligence';
import type { PublicReviewSnippet, RawLeadData } from '../src/types';
import { withSerpApi } from './googleAds.test';
import { withMapsRows, withProviders } from './placeSearch.test';

const SERP = { SERPAPI_KEY: 'serp_test_key' };
const APIFY = { APIFY_API_TOKEN: 'apify_test_token', APIFY_POLL_MS: '1' };
const place = (letter: string, extra: Partial<RawLeadData> = {}) => ({
  placeId: `ChIJ${letter.repeat(23)}`, name: `Firm ${letter}`, address: '', phone: '', city: 'Austin', rating: 4.2, userRatingsTotal: 140, ...extra,
}) as RawLeadData;
const texts = (lead: RawLeadData) => (lead.publicReviewSnippets || []).map((review) => review.text);

/** A row the way SerpAPI documents it. */
const row = (id: string, text: string, rating: number, extra: Record<string, unknown> = {}) => ({
  link: `https://www.google.com/maps/reviews/${id}`, rating, date: '2 weeks ago', iso_date: '2026-12-10T08:00:00Z', source: 'Google', review_id: id,
  user: { name: 'A Customer' }, snippet: `${text.slice(0, 40)} ...`, extracted_snippet: { original: text }, ...extra,
});

/** Without Apify, one free search reads the worst reviews of one new business. */
async function readsWithoutApify() {
  const answer = {
    place_info: { title: 'Firm a', rating: 4.1, reviews: 151 },
    reviews: [
      row('r1', 'I left three voicemails and nobody ever called me back about the leak in my kitchen.', 1),
      row('r2', 'Overpriced.', 2, { extracted_snippet: undefined, snippet: 'Overpriced.', response: { snippet: 'We are sorry to hear that.' } }),
      row('r3', 'Room was fine.', 1, { source: 'Trip.com' }), { rating: 1, source: 'Google' }, null, 'x',
    ],
  };
  await withProviders(SERP, () => withSerpApi({ google_maps_reviews: () => answer }, async (asked) => {
    const [first, second, top] = [place('a'), place('b'), place('c', { rating: 5, userRatingsTotal: 20 })];
    assert.deepEqual(await addGoogleReviews([first, second, top], 'lowest'), { added: 4, costUsd: 0 });
    assert.deepEqual(asked.map((query) => [query.get('place_id'), query.get('sort_by')]), [[first.placeId, 'ratingLow'], [second.placeId, 'ratingLow']], 'a perfect rating has no bad review to find');
    assert.equal(getProviderUsage('serpapi'), 2);
    assert.deepEqual(texts(first).sort(), ['I left three voicemails and nobody ever called me back about the leak in my kitchen.', 'Overpriced.'], 'the whole text, and only reviews on Google');
    assert.deepEqual([first.rating, first.userRatingsTotal, first.reviewMonitoring?.sample, first.reviewMonitoring?.newReviews], [4.1, 151, 'lowest', 2]);
    const review = first.publicReviewSnippets!.find((item) => item.reviewId === 'r2')!;
    assert.deepEqual([review.rating, review.publishedAt, review.ownerResponse, review.source], [2, '2026-12-10T08:00:00Z', 'We are sorry to hear that.', 'serpapi_google_maps']);
    assert.ok(!JSON.stringify(first).includes('A Customer'), 'the name of the reviewer is not kept');
    // Looking again at old leads would use up the searches of the month.
    await assert.rejects(addGoogleReviews([first], 'newest'), /APIFY_API_TOKEN/);
    assert.equal(asked.length, 2);
  }));
}

async function stepsInAndSaysWhatFailed() {
  const refused = { rows: () => [], start: (() => { throw new Error('Monthly usage hard limit exceeded'); }) as () => never };
  await withProviders({ ...SERP, ...APIFY }, () => withMapsRows(refused, () => withSerpApi({ google_maps_reviews: () => ({ reviews: [row('r1', 'They never answer the phone.', 1)] }) }, async () => {
    const lead = place('a');
    const said: string[] = [];
    assert.equal((await addGoogleReviews([lead], 'lowest', { onProgress: (text) => said.push(text) })).added, 1);
    assert.match(said.join(' '), /Monthly usage hard limit exceeded.*SerpAPI/);
    assert.equal(apifyBudgetTracker.getCurrentMonthSpend(), 0);
  })));
  // Both fail: the reasons of both are there, and the businesses that worked keep their reviews.
  await withProviders({ ...SERP, SERPAPI_MONTHLY_CREDIT_CAP: '1' }, () => withSerpApi({ google_maps_reviews: () => ({ reviews: [row('r1', 'They never answer the phone.', 1)] }) }, async () => {
    const [first, second] = [place('a'), place('b')];
    await assert.rejects(addGoogleReviews([first, second], 'lowest'), /APIFY_API_TOKEN.*SerpAPI read 1 of 2.*used up/);
    assert.deepEqual([texts(first).length, Boolean(second.reviewMonitoring)], [1, false]);
  }));
  await withProviders({}, async () => assert.rejects(addGoogleReviews([place('a')], 'lowest'), /APIFY_API_TOKEN/));
}

/** Ten bad reviews can hide the eleventh, and the eleventh can be the reason to write. */
async function looksDeeper() {
  const bad = (n: number, extra: Partial<PublicReviewSnippet> = {}): PublicReviewSnippet => ({ text: `Bad work number ${n}, the pipe leaked again.`, rating: 1, reviewId: `bad_${n}`, publishedAt: '2026-11-01T00:00:00Z', ...extra });
  const ten = () => Array.from({ length: 10 }, (_, n) => bad(n));
  const leads = [
    place('a', { publicReviewSnippets: ten() }),
    place('b', { publicReviewSnippets: [...ten(), bad(11, { text: 'Called four times and nobody answered the phone.' })] }),
    place('c', { publicReviewSnippets: [...ten().slice(0, 9), bad(12, { text: 'Nice people.', rating: 4 })] }),
    place('d', { publicReviewSnippets: ten(), userRatingsTotal: 10 }),
    place('e'),
    // Another service solves this one, so no search is spent on calls.
    place('p', { publicReviewSnippets: [...ten(), bad(13, { text: 'They lost my paperwork twice.' })] }),
  ];
  const deeper = {
    reviews: [
      row('new_1', 'I had to call five times before someone picked up, then nobody showed up.', 2),
      row('new_2', 'Great people, just call them!', 5),
      row('other_id', 'Bad work number 3, the pipe leaked again!', 1),
    ],
  };
  await withProviders(SERP, () => withSerpApi({ google_maps_reviews: () => deeper }, async (asked) => {
    const { asked: count, found, problem } = await lookDeeper(leads);
    assert.deepEqual([count, asked.length, problem], [1, 1, null], 'only where more bad reviews can be, and where the reason is still missing');
    assert.deepEqual(['place_id', 'query', 'sort_by', 'num'].map((name) => asked[0].get(name)), [leads[0].placeId, 'call', 'ratingLow', '20']);
    assert.deepEqual(found, [leads[0]]);
    assert.deepEqual([texts(leads[0]).length, texts(leads[0])[0]], [11, 'I had to call five times before someone picked up, then nobody showed up.'], 'no praise, and no review twice');
    assert.equal(analyzeReviewIntelligence(leads[0]).themes.find((theme) => theme.theme === 'customer_reported_unreachable')?.count, 1);
  }));
  // A refusal changes nothing, and is not repeated for the others.
  const more = [place('f', { publicReviewSnippets: ten() }), place('g', { publicReviewSnippets: ten() })];
  await withProviders(SERP, () => withSerpApi({ google_maps_reviews: () => Response.json({ error: 'Unsupported value' }, { status: 400 }) }, async (asked) => {
    assert.deepEqual([await lookDeeper(more), asked.length], [{ asked: 0, found: [], problem: 'HTTP 400: Unsupported value' }, 1]);
  }));
  await withProviders({}, () => withSerpApi({}, async (asked) => {
    assert.deepEqual([(await lookDeeper(more)).problem, asked.length], ['SERPAPI_KEY is not set', 0]);
  }));
  assert.equal(texts(more[0]).length, 10);
}

/** Reviews are the proof that a business loses calls, so a second free source can read them too. */
export async function testGoogleReviews() {
  await readsWithoutApify();
  await stepsInAndSaysWhatFailed();
  await looksDeeper();
}
