import assert from 'node:assert/strict';
import { plainMessages, runDraftingAgent } from '../agents/drafting/pipeline';
import { buildBrief } from '../agents/drafting/talkingPoints';
import { firstScore } from '../agents/finder/firstScore';
import { findAdvertisers, markAdvertisers } from '../agents/finder/googleAds';
import { fromApify } from '../agents/finder/placeMapping';
import { getProviderUsage } from '../lib/budget/providerBudgetTracker';
import { LLMClient } from '../lib/core/llmClient';
import { decideLead } from '../lib/leadEngine/leadDecision';
import { readPlace } from '../lib/leadEngine/place';
import { harvestSignals } from '../lib/signals/signalHarvester';
import { detectGoogleAds } from '../lib/signals/websiteSignals';
import { openCell } from '../orchestrator/foundBusinesses';
import { db } from '../server/db/database';
import { analyzeReviewIntelligence } from '../server/services/reviews/reviewIntelligence';
import type { GoogleAdvertiser, RunRecord } from '../src/types';
import { mapsRow, withProviders } from './placeSearch.test';

type Row = Record<string, unknown>;
const DAY = 86_400_000;
const SERP = { SERPAPI_KEY: 'serp_test_key' };
const AUSTIN = readPlace('Austin, TX, United States', 'United States');
const LEEDS = readPlace('Leeds', 'United Kingdom');
const NOW = new Date().toISOString();

const business = (n: number, extra: Row = {}) => fromApify(mapsRow(n, extra), {
  term: 'plumber', place: AUSTIN, category: 'plumber', observation: { sourceKind: 'google_maps', provider: 'apify', observedAt: NOW },
})!;

/** Answers each engine of SerpAPI, and shows what was asked. */
export async function withSerpApi<T>(answers: Record<string, (query: URLSearchParams) => unknown>, run: (asked: URLSearchParams[]) => Promise<T>): Promise<T> {
  const before = globalThis.fetch;
  const asked: URLSearchParams[] = [];
  globalThis.fetch = (async (input: any) => {
    const { host, searchParams } = new URL(String(input));
    assert.equal(host, 'serpapi.com', `unexpected request to ${host}`);
    asked.push(searchParams);
    const answer = answers[searchParams.get('engine')!]?.(searchParams) ?? { error: 'Unsupported engine.' };
    return answer instanceof Response ? answer : Response.json(answer);
  }) as any;
  try { return await run(asked); } finally { globalThis.fetch = before; }
}

// The rows are written the way the provider documents them.
const RESULTS = {
  search_metadata: { google_url: 'https://www.google.com/search?q=plumber+Austin%2C+TX' },
  local_ads: {
    title: 'Sponsored Plumbers | Austin', link: 'https://www.google.com/localservices/prolist?src=1', serpapi_link: 'https://serpapi.com/search.json?data_cid=6745062158417646970&engine=google_local_services&hl=en&q=plumber',
    ads: [{ position: 1, title: 'Lone Star Plumbing 1 - Austin', rating: 4.4, rating_count: 87, type: 'Plumbers', phone: '+15129990001', years_in_business: '27+ years in business' }],
  },
  ads: [
    { position: 1, title: '24/7 Plumbers Near You', link: 'https://www.googleadservices.com/pagead/aclk?sa=L', displayed_link: 'https://www.lonestar2.example.com › austin', source: 'Lone Star 2' },
    { position: 2, title: 'Compare Plumbers', link: 'https://www.angi.com/companylist/us/tx/austin/plumbing.htm', displayed_link: 'https://www.angi.com' },
  ],
};
const EVERYONE = {
  search_information: { google_local_services_url: 'https://www.google.com/localservices/prolist?ssta=1' },
  local_ads: [
    { title: 'Lone Star Plumbing 3', rating: 4.9, reviews: 12, phone: '+15125551003', badge: 'GOOGLE GUARANTEED', type: 'Plumber' },
    { title: 'Not Checked Plumbing', rating: 4.4, reviews: 87, phone: '+15125551004', type: 'Plumber' },
  ],
};

async function asksTwoQuestions() {
  await withProviders(SERP, () => withSerpApi({ google: () => RESULTS, google_local_services: () => EVERYONE }, async (asked) => {
    const { advertisers, problem } = await findAdvertisers('plumber', AUSTIN);
    assert.deepEqual([problem, asked.length, getProviderUsage('serpapi')], [null, 2, 2]);
    assert.deepEqual(['q', 'location', 'gl'].map((name) => asked[0].get(name)), ['plumber Austin, TX', 'Austin, Texas, United States', 'us']);
    assert.deepEqual(['engine', 'q', 'data_cid'].map((name) => asked[1].get(name)), ['google_local_services', 'plumber', '6745062158417646970']);
    assert.deepEqual(advertisers.map((ad) => [ad.kind, ad.name || ad.host]), [
      ['local_services', 'Lone Star Plumbing 3'], ['local_services', 'Lone Star Plumbing 1 - Austin'], ['search', 'Lone Star 2'], ['search', 'Compare Plumbers'],
    ], 'without the badge a business is listed there, but may not pay');

    const found = [1, 2, 3, 4].map((n) => business(n));
    assert.equal(markAdvertisers(found, advertisers, { term: 'plumber', place: AUSTIN, observedAt: NOW }), 3);
    assert.deepEqual(found.map((raw) => raw.googleAds?.kind), ['local_services', 'search', 'local_services', undefined]);
    assert.match(found[0].googleAds!.detail, /Local Services Ads for "plumber" in Austin, TX/);
    assert.equal(found[2].googleAds!.sourceUrl, 'https://www.google.com/localservices/prolist?ssta=1', 'you can look at the proof');
    assert.ok(firstScore(found[2]) > firstScore(found[1]) && firstScore(found[1]) > firstScore(found[3]), 'who pays for each call comes first');
  }));
}

async function readsOtherAnswers() {
  // An older form of the box: a heading without "Sponsored", and a badge for each business that pays.
  const older = { local_ads: { title: '40+ plumbers nearby', ads: [{ title: 'Paying Plumbing', badge: 'GOOGLE GUARANTEED' }, { title: 'Listed Plumbing' }] } };
  await withProviders(SERP, () => withSerpApi({ google: () => older }, async (asked) => {
    assert.deepEqual((await findAdvertisers('plumber', AUSTIN)).advertisers.map((ad) => ad.name), ['Paying Plumbing']);
    assert.equal(asked.length, 1, 'without an address there is no second question');
  }));
  // In the UK the box mixes ads with others, and the full list does not exist.
  const british = { local_ads: { ...RESULTS.local_ads, title: undefined, badge: 'some of them are ads', ads: [{ title: 'Leeds Plumbing' }] }, ads: [{ title: 'Leeds Drains', link: 'https://leedsdrains.example.co.uk/' }] };
  await withProviders(SERP, () => withSerpApi({ google: () => british }, async (asked) => {
    assert.deepEqual((await findAdvertisers('plumber', LEEDS)).advertisers.map((ad) => ad.host), ['leedsdrains.example.co.uk']);
    assert.deepEqual([asked.length, asked[0].get('gl'), asked[0].get('location')], [1, 'uk', 'Leeds, United Kingdom']);
  }));
  // A town that the provider does not know: the words are enough, and the refused question is free.
  await withProviders(SERP, () => withSerpApi({
    google: (query) => (query.has('location') ? Response.json({ error: 'Unsupported `Austin, Texas, United States` location - location parameter.' }, { status: 400 }) : { ads: RESULTS.ads }),
  }, async (asked) => {
    const { advertisers, problem } = await findAdvertisers('plumber', AUSTIN);
    assert.deepEqual([advertisers.length, problem, asked.length, getProviderUsage('serpapi')], [2, null, 2, 1]);
  }));
  // Whatever else comes back, it breaks nothing.
  for (const strange of [{}, { ads: 'none', local_ads: [] }, { ads: [null, 4, {}], local_ads: { title: 5, ads: { a: 1 }, serpapi_link: 'x' } }, []]) {
    await withProviders(SERP, () => withSerpApi({ google: () => strange }, async () => assert.deepEqual(await findAdvertisers('plumber', AUSTIN), { advertisers: [], problem: null })));
  }
  // The second question can fail. The first answer is kept, and the user hears about it.
  await withProviders(SERP, () => withSerpApi({ google: () => RESULTS, google_local_services: () => new Response('{}', { status: 500 }) }, async () => {
    const { advertisers, problem } = await findAdvertisers('plumber', AUSTIN);
    assert.deepEqual([advertisers.length, Boolean(problem)], [3, true]);
  }));
  // The last searches of the month belong to single leads.
  await withProviders({ ...SERP, SERPAPI_MONTHLY_CREDIT_CAP: '100' }, () => withSerpApi({}, async (asked) => {
    assert.match((await findAdvertisers('plumber', AUSTIN)).problem!, /last 100 free searches/);
    assert.equal(asked.length, 0);
  }));
  await withProviders({}, async () => assert.match((await findAdvertisers('plumber', AUSTIN)).problem!, /SERPAPI_KEY/));
}

/** The email says "you advertise". Said to the wrong owner it is false, so a doubt means no mark. */
function marksOnlyTheRightOnes() {
  const ad = (extra: Partial<GoogleAdvertiser>): GoogleAdvertiser => ({ kind: 'local_services', name: '', host: '', phone: null, rating: null, reviews: null, sourceUrl: null, ...extra });
  const kinds = (found: ReturnType<typeof business>[], ads: GoogleAdvertiser[]) => {
    markAdvertisers(found, ads, { term: 'plumber', place: AUSTIN, observedAt: NOW });
    return found.map((raw) => raw.googleAds?.kind || null);
  };
  assert.deepEqual(kinds([business(1, { title: 'Radiant Plumbing & Air Conditioning', totalScore: 4.8, reviewsCount: 17240 }), business(2)], [ad({ name: 'Radiant Plumbing', rating: 4.8, reviews: 17000 })]), ['local_services', null], 'a short name with the same reviews');
  assert.deepEqual(kinds([business(1, { title: 'Radiant Plumbing & Air Conditioning', totalScore: 4.8, reviewsCount: 240 })], [ad({ name: 'Radiant Plumbing', rating: 4.8, reviews: 17000 })]), [null], 'a similar name alone is not enough');
  assert.deepEqual(kinds([business(1, { title: 'ABC Plumbing' }), business(2, { title: 'ABC Plumbing LLC' })], [ad({ name: 'ABC Plumbing' })]), [null, null], 'two owners with one name');
  const branches = { title: 'ABC Plumbing', website: 'https://abcplumbing.example.com/' };
  assert.deepEqual(kinds([business(1, branches), business(2, branches)], [ad({ name: 'ABC Plumbing' })]), ['local_services', 'local_services'], 'one owner with two places');
  assert.deepEqual(kinds([business(1, { website: 'https://www.facebook.com/one' }), business(2, { website: null })], [ad({ kind: 'search', name: 'x', host: 'facebook.com' })]), [null, null]);
  assert.deepEqual(kinds([business(1)], [ad({ name: 'Lone Star Plumbing 1' }), ad({ kind: 'search', name: 'x', host: 'lonestar1.example.com' })]), ['local_services'], 'the stronger fact stays, in any order');
}

/** From the search to the score and to the words of the email. */
async function reachesScoreAndEmail() {
  const paid = (days: number) => ({ kind: 'local_services' as const, detail: 'Listed there.', sourceUrl: 'https://www.google.com/localservices/prolist', observedAt: new Date(Date.now() - days * DAY).toISOString() });
  const complaint = { text: 'Called three times and nobody picked up.', rating: 1, reviewId: 'r1', publishedAt: new Date(Date.now() - 20 * DAY).toISOString(), source: 'serpapi_google_maps' as const };
  const lead = { ...business(1), publicReviewSnippets: [complaint] };
  const check = async (raw: typeof lead) => {
    const enrichment = { websiteStatus: 'working', signals: [], reviewIntelligence: analyzeReviewIntelligence(raw) } as any;
    const harvest = await harvestSignals({ runId: 'run_ads', leadId: 'lead_ads', mode: 'reviews', raw, enrichment });
    return { signals: harvest.signals, score: decideLead({ raw, enrichment, harvest }).score, brief: buildBrief(raw, harvest.signals) };
  };
  const without = await check(lead);
  const advertiser = await check({ ...lead, googleAds: paid(3) });
  const long = await check({ ...lead, googleAds: paid(120) });
  assert.ok(advertiser.score > without.score, `${advertiser.score} is more than ${without.score}`);
  assert.match(advertiser.brief.points[0].fact, /nobody picked up/);
  assert.match(advertiser.brief.demand!, /Local Services Ads.*miss.*20 seconds/);
  // The AI may say it too: the number and the name are facts, not inventions.
  const { generate } = LLMClient;
  (LLMClient as any).generate = async () => ({ subject: 'the calls you pay for', messages: plainMessages(advertiser.brief, { kind: 'sequence' }).map((message) => message.text) });
  try {
    const written = await runDraftingAgent({ raw: lead, signals: advertiser.signals, kind: 'sequence' });
    assert.match(written.languageNotes!, /^Written by AI/);
    assert.match(written.message, /20 seconds/);
  } finally { LLMClient.generate = generate; }
  assert.deepEqual([long.score, long.brief.demand], [without.score, without.brief.demand], 'an ad from four months ago may be over');
  assert.deepEqual(detectGoogleAds({ ...lead, googleAds: { ...paid(1), kind: 'maps' } }).map((signal) => [signal.type, signal.source]), [['google_ads_active', 'apify_maps']]);
}

/** One question a month for one trade in one place, whatever else is searched there. */
async function asksOncePerPlace() {
  const local = (n: number, type = 'Plumber') => ({
    title: `Temple Plumbing ${n}`, place_id: `ChIJ${String(n).padStart(23, 't')}`, type, types: [type], rating: 5, reviews: 9, address: `${n} Oak St, Temple, TX 76501`, country: 'United States',
    phone: `(254) 555-${1000 + n}`, website: `https://temple${n}.example.com/`,
  });
  const heater = 'Water heater repair service';
  const shown: Record<string, unknown[]> = {
    'plumber in Temple, TX': [local(1), local(2), local(3), local(4), local(5), local(6, heater), local(7, heater)],
    [`${heater.toLowerCase()} in Temple, TX`]: [local(8, heater)],
  };
  let runs = 0;
  const newRun = () => db.createRun({
    id: `run_ads_${++runs}`, category: 'plumber', city: 'Temple, TX', country: 'United States', mode: 'reviews', limit: 4, status: 'completed', totalLeadsFound: 0, leadsProcessed: 0, startedAt: NOW,
  } as RunRecord);
  const pays = (n: number) => ({ title: `Temple Plumbing ${n}`, badge: 'GOOGLE GUARANTEED', phone: `+1254555${1000 + n}` });
  await withProviders(SERP, () => withSerpApi({
    google_maps: (query) => ({ local_results: shown[query.get('q')!] || [] }),
    google: () => ({ local_ads: { title: 'Sponsored Plumbers', ads: [pays(5), pays(8)] } }),
  }, async (asked) => {
    const engines = () => asked.map((query) => query.get('engine'));
    const active = async () => {};
    const first = await openCell(await newRun(), active).next(4);
    assert.equal(first[0].name, 'Temple Plumbing 5', 'the one that pays comes first');
    assert.deepEqual(engines(), ['google_maps', 'google']);
    const second = await openCell(await newRun(), active).next(8);
    assert.deepEqual(engines(), ['google_maps', 'google', 'google_maps'], 'the answer from before is used');
    assert.deepEqual(second.filter((raw) => raw.googleAds).map((raw) => raw.name).sort(), ['Temple Plumbing 5', 'Temple Plumbing 8']);
  }));
}

/** Who pays Google to be found loses money with each missed call, so we look at them first. */
export async function testGoogleAds() {
  await asksTwoQuestions();
  await readsOtherAnswers();
  marksOnlyTheRightOnes();
  await reachesScoreAndEmail();
  await asksOncePerPlace();
}
