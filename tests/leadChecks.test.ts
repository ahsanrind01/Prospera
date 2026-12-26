import assert from 'node:assert/strict';
import { ApifyClient } from 'apify-client';
import { bestLeadsFirst } from '../lib/leadEngine/leadOrder';
import { nextCheckAt } from '../lib/leadEngine/nextCheck';
import { addGoogleReviews, readReview } from '../lib/reviews/googleReviews';
import { findChanges } from '../lib/signals/changeSignals';
import { ageDaysFromTimestamp, writtenAt } from '../lib/signals/recency';
import { analyzeReviewIntelligence } from '../server/services/reviews/reviewIntelligence';
import type { EnrichmentOutput, LeadRecord, PublicReviewSnippet, RawLeadData } from '../src/types';

const DAY = 86_400_000;
const daysAgo = (days: number) => new Date(Date.now() - days * DAY).toISOString();
const PLACE = 'ChIJ' + 'a'.repeat(23);
const OTHER_PLACE = 'ChIJ' + 'b'.repeat(23);
const place = (placeId: string, extra: Partial<RawLeadData> = {}) => ({ placeId, name: 'Smith Tree Care', address: '', phone: '', city: 'Dallas', ...extra }) as RawLeadData;

/** Stands in for the review provider. Returns what was asked, and answers with the rows. */
export async function withReviewRows<T>(rows: () => Array<Record<string, unknown>>, run: (asked: Array<Record<string, any>>) => Promise<T>): Promise<T> {
  const provider = ApifyClient.prototype as any;
  const { actor, dataset } = provider;
  const token = process.env.APIFY_NAME1_API_TOKEN;
  const asked: Array<Record<string, any>> = [];
  process.env.APIFY_NAME1_API_TOKEN = 'apify_test_token';
  provider.actor = () => ({ start: async (input: Record<string, any>) => { asked.push(input); return { id: 'run_1', status: 'SUCCEEDED', defaultDatasetId: 'data_1', usageTotalUsd: 0.006 }; } });
  provider.dataset = () => ({ listItems: async () => ({ items: rows() }) });
  try { return await run(asked); } finally {
    Object.assign(provider, { actor, dataset });
    if (token === undefined) delete process.env.APIFY_NAME1_API_TOKEN;
    else process.env.APIFY_NAME1_API_TOKEN = token;
  }
}

/** Reviews with their real dates, and what counts as "something changed". */
export async function testLeadChecks() {
  // 1. "2 weeks ago" was right on the day when it was read. A month later it means six weeks.
  assert.equal(ageDaysFromTimestamp('2 weeks ago', daysAgo(30)), 44);
  assert.equal(ageDaysFromTimestamp('Edited a month ago', daysAgo(0)), 30);
  assert.equal(ageDaysFromTimestamp(daysAgo(12)), 12);
  assert.equal(writtenAt('last summer'), null, 'an unknown date stays unknown');
  const old = readReview({ text: 'Nobody answers.', stars: 1, publishAt: '2 weeks ago', publishedAtDate: '2024-12-01T10:00:00.000Z', reviewId: 'r1' })!;
  assert.equal(old.publishedAt, '2024-12-01T10:00:00.000Z', 'the exact date wins over the phrase');
  assert.equal(readReview({ stars: 5, text: '' }), null, 'stars without words say nothing');

  // 2. One purchase for several businesses. Each gets its own reviews, once, and the figures of the listing.
  const known = readReview({ text: 'They never called back.', stars: 1, publishedAtDate: '2026-10-01T00:00:00.000Z', reviewId: 'known' })!;
  const first = place(PLACE, { publicReviewSnippets: [known], userRatingsTotal: 80 });
  const second = place(OTHER_PLACE);
  const skipped = [place('web_search_1'), place('ChIJ' + 'c'.repeat(23), { userRatingsTotal: 0 })];
  const rows = [
    { inputPlaceId: PLACE, reviewId: 'known', text: 'They never called back.', stars: 1, publishedAtDate: '2026-10-01T00:00:00.000Z' },
    { inputPlaceId: PLACE, reviewId: 'new', text: 'Left three messages, no reply.', stars: 2, publishedAtDate: '2026-12-01T00:00:00.000Z', name: 'A Customer', totalScore: 4.1, reviewsCount: 91 },
    { placeId: OTHER_PLACE, reviewId: 'z', text: 'Great crew.', stars: 5, publishedAtDate: '2026-12-02T00:00:00.000Z', permanentlyClosed: true, temporarilyClosed: false },
    { placeId: 'ChIJ' + 'd'.repeat(23), reviewId: 'x', text: 'A business that nobody asked for.', stars: 1 },
  ];
  await withReviewRows(() => rows, async (asked) => {
    assert.equal((await addGoogleReviews([first, second, ...skipped], 'lowest')).added, 2);
    assert.deepEqual(asked[0].placeIds, [PLACE, OTHER_PLACE], 'only places that the provider knows, and none without reviews');
    assert.deepEqual([asked[0].reviewsSort, asked[0].maxReviews, asked[0].personalData], ['lowestRanking', 10, false]);
    assert.deepEqual(first.publicReviewSnippets!.map((review) => review.reviewId), ['new', 'known']);
    assert.deepEqual([first.rating, first.userRatingsTotal, first.reviewMonitoring?.newReviews], [4.1, 91, 1]);
    assert.equal(second.businessStatus, 'CLOSED_PERMANENTLY');
    assert.ok(!JSON.stringify(first).includes('A Customer'), 'the name of the reviewer is not kept');
    await addGoogleReviews([first], 'newest', { since: '2026-12-02' });
    assert.deepEqual([asked[1].reviewsSort, asked[1].reviewsStartDate], ['newest', '2026-12-02'], 'a later check buys only what is new');
  });

  // 3. What is a change, and what only looks like one.
  const site = (extra: Partial<EnrichmentOutput> = {}) => ({ hasWebsite: true, websiteExistenceStatus: 'exists', signals: [], summary: '', ...extra }) as EnrichmentOutput;
  const changes = (before: Partial<RawLeadData>, after: Partial<RawLeadData>, was = site(), is = site()) => {
    const raw = place(PLACE, { website: 'https://smithtree.example.com', ...after });
    const reviewIntelligence = analyzeReviewIntelligence(raw);
    return findChanges('lead_1', { raw: place(PLACE, { website: 'https://smithtree.example.com', ...before }), enrichment: was, checkedAt: daysAgo(20) }, { raw, enrichment: { ...is, reviewIntelligence } }).map((change) => change.type);
  };
  const review = (text: string, rating: number, days: number): PublicReviewSnippet => ({ text, rating, publishedAt: daysAgo(days), reviewId: text });
  const same = { rating: 4.6, userRatingsTotal: 120 };
  assert.deepEqual(changes(same, same), [], 'the same facts are no change');
  assert.deepEqual(changes(same, { ...same, publicReviewSnippets: [review('Never late, always friendly. No problem at all!', 5, 3)] }), [], 'praise with "never" and "late" in it is praise');
  assert.deepEqual(changes(same, { ...same, publicReviewSnippets: [review('Called twice and nobody answered the phone.', 1, 200)] }), [], 'an old review that we see for the first time is not new');
  assert.deepEqual(changes(same, { ...same, publicReviewSnippets: [review('Called twice and nobody answered the phone.', 1, 3)] }).sort(), ['new_negative_review', 'new_review_complaint_theme'], 'one new complaint is enough');
  assert.deepEqual(changes(same, { ...same, publicReviewSnippets: [review('Called twice and nobody answered the phone.', 1, 3), review('I called and nobody picked up.', 1, 90)] }).sort(), ['new_negative_review', 'review_complaint_theme_increased']);
  assert.deepEqual(changes(same, { ...same, rating: 4.3 }), ['rating_declined']);
  assert.deepEqual(changes(same, { ...same, rating: 4.5 }), [], 'a tenth of a star moves by itself');
  assert.deepEqual(changes({}, { rating: 4.1 }), [], 'a figure that we did not know before is no change');
  assert.deepEqual(changes(same, same, site(), site({ websiteExistenceStatus: 'inaccessible', unreadReason: 'no_answer' } as any)), [], 'one time-out does not mean that the website is gone');
  assert.deepEqual(changes(same, same, site(), site({ websiteExistenceStatus: 'inaccessible', unreadReason: 'gone' } as any)), ['website_recently_disappeared']);
  assert.deepEqual(changes(same, same, site({ hiringSignal: false, adTags: { googleAds: false, metaPixel: false, tiktokPixel: false } } as any), site({ hiringSignal: true, adTags: { googleAds: true, metaPixel: false, tiktokPixel: false } } as any)).sort(), ['ads_appeared', 'new_hiring_signal']);
  assert.deepEqual(changes(same, same, site(), site({ hiringSignal: true } as any)), [], 'nobody looked for it the first time');

  // 4. When a lead is looked at again.
  const lead = (status: LeadRecord['status'], extra: Partial<LeadRecord> = {}) => ({
    id: 'x', runId: 'r', status, raw: place(PLACE), createdAt: daysAgo(3), updatedAt: daysAgo(3), signalHarvest: { harvestedAt: daysAgo(3) }, ...extra,
  }) as unknown as LeadRecord;
  const inDays = (record: LeadRecord) => { const at = nextCheckAt(record); return at === null ? null : Math.round((at - Date.now()) / DAY); };
  assert.equal(inDays(lead('awaiting_approval', { priority: 'P1' })), 4, 'the best leads after a week');
  assert.equal(inDays(lead('contacted', { priority: 'P3' })), 27);
  assert.equal(inDays(lead('nurture', { recheckAfter: new Date(Date.now() + 45 * DAY).toISOString() })), 45, 'the date that the decision gave');
  assert.equal(inDays(lead('enriching')), -2, 'work that was cut off is tried again after a day');
  assert.equal(inDays(lead('failed')), -2);
  for (const status of ['won', 'lost', 'rejected', 'not_interested', 'replied'] as const) assert.equal(inDays(lead(status)), null, status);
  assert.equal(inDays(lead('awaiting_approval', { isSynthetic: true })), null);
  // The app only searches in the US and the UK, so it spends no money on older leads from elsewhere, or on a hospital.
  const at = (extra: Partial<RawLeadData>) => inDays(lead('awaiting_approval', { priority: 'P1', raw: place(PLACE, extra) }));
  assert.equal(at({ country: 'United Arab Emirates', address: 'Al Wasl Rd, Dubai' }), null);
  assert.equal(at({ country: 'GB', address: '1 High St, Leeds LS1 4AP, UK' }), 4);
  assert.equal(at({ country: undefined, address: undefined }), 4, 'a country that we do not know is no reason to forget a lead');
  assert.equal(at({ country: 'GB', address: '1 High St, Leeds LS1 4AP, UK', website: 'https://www.leedsth.nhs.uk/' }), null);

  // 5. The best lead stands first. A fresh change decides only between equals.
  const ranked = bestLeadsFirst([
    lead('nurture', { id: 'later', disposition: 'nurture', finalScore: 90 }), lead('scored', { id: 'warm', disposition: 'warm', finalScore: 70 }),
    lead('scored', { id: 'hot low', disposition: 'hot', finalScore: 61 }), lead('scored', { id: 'hot high', disposition: 'hot', finalScore: 84 }),
  ] as LeadRecord[]).map((item) => item.id);
  assert.deepEqual(ranked, ['hot high', 'hot low', 'warm', 'later']);
}
