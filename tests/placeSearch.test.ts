import assert from 'node:assert/strict';
import fs from 'node:fs';
import { ApifyClient } from 'apify-client';
import { firstScore } from '../agents/finder/firstScore';
import { leftOutReason } from '../agents/finder/hardFacts';
import { fromApify, fromSerpApi } from '../agents/finder/placeMapping';
import { searchPlaces } from '../agents/finder/placeSearch';
import { apifyBudgetTracker } from '../lib/budget/apifyBudgetTracker';
import { getProviderUsage } from '../lib/budget/providerBudgetTracker';
import { resetProviderCircuits } from '../lib/budget/providerCircuitBreaker';
import { dataFile } from '../lib/core/dataFile';
import { LLMClient } from '../lib/core/llmClient';
import { readPlace } from '../lib/leadEngine/place';
import type { RawLeadData } from '../src/types';

type Row = Record<string, unknown>;

const AUSTIN = readPlace('Austin, TX, United States', 'United States');
const found = (term = 'plumber', place = AUSTIN) => ({
  term, place, category: term,
  observation: { sourceKind: 'google_maps' as const, provider: 'apify' as const, observedAt: '2026-12-20T10:00:00.000Z' },
});

/** A row the way the provider documents it. */
export const mapsRow = (n: number, extra: Row = {}): Row => ({
  title: `Lone Star Plumbing ${n}`, placeId: `ChIJ${String(n).padStart(23, 'x')}`, categoryName: 'Plumber', categories: ['Plumber', 'Drainage service'],
  address: `${n} Oak St, Austin, TX 78701`, street: `${n} Oak St`, city: 'Austin', state: 'Texas', postalCode: '78701', countryCode: 'US',
  phone: `(512) 555-${String(1000 + n)}`, phoneUnformatted: `+1512555${String(1000 + n)}`, website: `https://www.lonestar${n}.example.com/?utm_source=google`,
  location: { lat: 30.26, lng: -97.74 }, totalScore: 4.4, reviewsCount: 87, permanentlyClosed: false, temporarilyClosed: false, isAdvertisement: false,
  openingHours: [{ day: 'Monday', hours: '8 AM to 5 PM' }], url: 'https://www.google.com/maps/place/1', scrapedAt: '2026-12-20T10:00:00.000Z', ...extra,
});

/** Stands in for the Google Maps actor. `status` is asked again and again, like the real provider. */
export async function withMapsRows<T>(
  answer: { rows: (input: Row) => unknown[]; status?: () => string; start?: () => never; cost?: number },
  run: (seen: { inputs: Row[]; aborted: string[] }) => Promise<T>,
): Promise<T> {
  const provider = ApifyClient.prototype as any;
  const { actor, dataset, run: runClient } = provider;
  const seen = { inputs: [] as Row[], aborted: [] as string[] };
  const state = () => ({ id: `run_${seen.inputs.length}`, status: seen.aborted.length ? 'ABORTED' : answer.status?.() || 'SUCCEEDED', defaultDatasetId: `data_${seen.inputs.length}`, usageTotalUsd: answer.cost ?? 0.02 });
  provider.actor = () => ({ start: async (input: Row) => { answer.start?.(); seen.inputs.push(input); return state(); } });
  provider.run = () => ({ get: async () => state(), abort: async () => { seen.aborted.push('x'); return state(); } });
  provider.dataset = () => ({ listItems: async () => ({ items: answer.rows(seen.inputs[seen.inputs.length - 1]) }) });
  try { return await run(seen); } finally { Object.assign(provider, { actor, dataset, run: runClient }); }
}

/** Runs with only these provider settings, and puts the money ledger and the settings back afterwards. */
export async function withProviders<T>(settings: Record<string, string>, run: () => Promise<T>): Promise<T> {
  const env = { ...process.env };
  const files = ['apify_budget.json', 'provider_budget.json'].map((name) => dataFile(name)).map((file) => ({ file, before: fs.existsSync(file) ? fs.readFileSync(file) : null }));
  for (const key of Object.keys(process.env)) if (/^(APIFY_|SERPAPI)/.test(key)) delete process.env[key];
  Object.assign(process.env, settings);
  for (const { file } of files) fs.rmSync(file, { force: true });
  resetProviderCircuits();
  try { return await run(); } finally {
    for (const { file, before } of files) if (before) fs.writeFileSync(file, before); else fs.rmSync(file, { force: true });
    for (const key of Object.keys(process.env)) if (!(key in env)) delete process.env[key];
    Object.assign(process.env, env);
    resetProviderCircuits();
  }
}

const LOCAL_BUSINESSES: Array<[name: string, category: string, searched: string]> = [
  ["Courtney's Salon", 'Hair salon', 'salon'], ['Federal Way Plumbing', 'Plumber', 'plumber'], ['College Park Plumbing', 'Plumber', 'plumber'],
  ['Airport Locksmith', 'Locksmith', 'locksmith'], ['University Dental Care', 'Dentist', 'dentist'], ['Memorial Drive Garage Doors', 'Garage door supplier', 'garage doors'],
  ['Army Navy Plumbing', 'Plumber', 'plumber'], ['High Society Barbers', 'Barber shop', 'barber'], ['Marketplace Tree Service', 'Tree service', 'tree service'],
  ['Golden Chain Locksmith', 'Locksmith', 'locksmith'], ['Smith & Sons', 'Electrical installation service', 'electrician'], ['Rapid Rooter', 'Drainage service', 'plumber'],
  ['Hill Country Roofing', 'Roofing contractor', 'roofer'], ['Green Acres', 'Lawn care service', 'landscaper'], ['Little Oaks', 'Day care center', 'childcare'],
  ['City of Angels Plumbing', 'Plumber', 'plumber'], ['Bark & Bath', 'Dog groomer', 'pet grooming'], ['City of Angels Escape Rooms', 'Escape room center', 'escape room'],
  ['State of the Art Movers', 'Relocation agency', 'movers'], ['Lincoln High Roofing', 'Roofing contractor', 'roofer'], ['The Library', 'Cocktail bar', 'bar'],
];

export async function testPlaceSearch() {
  // 1. The place is read once, for the search, for the country check and for the list of searched places.
  assert.deepEqual([AUSTIN.city, AUSTIN.state, AUSTIN.country, AUSTIN.label], ['Austin', 'Texas', 'US', 'Austin, TX']);
  assert.equal(readPlace('portland, oregon', 'usa').label, 'Portland, OR');
  assert.equal(readPlace('Austin, TX 78701').label, 'Austin, TX');
  assert.deepEqual([readPlace('Birmingham', 'United Kingdom').label, readPlace('Birmingham, AL').label], ['Birmingham, UK', 'Birmingham, AL']);
  assert.deepEqual([readPlace('Newport, Wales', 'UK').label, readPlace('Leeds, England').country], ['Newport, Wales, UK', 'GB']);
  assert.equal(readPlace('San Diego, CA, United States').country, 'US', 'CA is California, not Canada');

  // 2. A normal local business stays, whatever words are in its name or its category.
  for (const [name, category, searched] of LOCAL_BUSINESSES) {
    const raw = fromApify(mapsRow(1, { title: name, categoryName: category, categories: [category] }), found(searched))!;
    assert.equal(leftOutReason(raw, AUSTIN), null, `${name} (${category}) is a normal business`);
    assert.deepEqual([raw.category, raw.requestedCategory], [category, searched], "Google's own category is kept next to the searched one");
  }
  // 3. Only facts leave a business out.
  const leftOut = (extra: Row, place = AUSTIN) => leftOutReason(fromApify(mapsRow(1, extra), found('plumber', place))!, place);
  assert.match(leftOut({ permanentlyClosed: true })!, /closed for good/);
  assert.equal(leftOut({ temporarilyClosed: true }), null, 'a holiday is no reason to leave it out');
  assert.match(leftOut({ title: 'Austin Police Department', categoryName: 'Police station' })!, /public/);
  assert.match(leftOut({ title: 'Austin Water', categoryName: 'Water utility company' })!, /public/);
  assert.match(leftOut({ title: 'Public Defender Office', categoryName: 'Law firm', website: 'https://kingcounty.gov/depts/public-defense.aspx' })!, /public body \(kingcounty\.gov\)/);
  assert.equal(leftOut({ website: 'https://www.govplumbing.com' }), null);
  assert.match(leftOut({ title: 'Yellow Pages', categoryName: 'Advertising agency' })!, /directory/);
  assert.match(leftOut({ countryCode: 'CA', city: 'London', state: 'Ontario', address: '1 King St, London, ON N6A 1A1, Canada' }, readPlace('London', 'UK'))!, /not in the country/);
  for (const [address, city, state] of [['100 Main St, San Diego, CA 92101', 'San Diego', 'California'], ['5 King St, Wilmington, DE 19801', 'Wilmington', 'Delaware'], ['9 Ala Moana Blvd, Honolulu, HI 96813', 'Honolulu', 'Hawaii'], ['4 Broadway, Council Bluffs, IA 51501', 'Council Bluffs', 'Iowa']]) {
    assert.equal(leftOut({ address, city, state, countryCode: undefined }), null, `${address} is in the United States`);
  }

  // 4. What the rest of the app needs is there, and it says where it comes from.
  const full = fromApify(mapsRow(7, { bookingLinks: [{ name: 'booksy.com', url: 'https://booksy.com/lone-star' }], isAdvertisement: true }), found())!;
  assert.deepEqual([full.city, full.country, full.phone, full.website, full.rating, full.userRatingsTotal], ['Austin', 'United States', '+15125551007', 'https://www.lonestar7.example.com', 4.4, 87]);
  assert.deepEqual([full.businessStatus, full.verificationStatus, full.verificationReasons?.length || 0], ['OPERATIONAL', 'directory_verified', 0]);
  assert.equal(full.bookingLink, 'https://booksy.com/lone-star', 'we never write "no online booking" when Google shows a booking link');
  assert.match(full.googleAds!.detail, /advertise/i);
  assert.equal(full.sourceObservations![0].observedAt, '2026-12-20T10:00:00.000Z');
  assert.deepEqual([full.discoveryQuery, full.searchCityContext], ['plumber', 'Austin, TX']);
  const social = fromApify(mapsRow(8, { website: 'https://www.facebook.com/lonestar8' }), found())!;
  assert.deepEqual([social.website, social.socialLinks?.[0].platform], [null, 'facebook'], 'a Facebook page is no website');
  assert.equal(fromApify(mapsRow(9, { website: 'https://smithplumbing.wixsite.com/home' }), found())!.website, 'https://smithplumbing.wixsite.com/home', 'a free website is still a website');
  assert.equal(fromApify(mapsRow(10, { title: '' }), found()), null);
  assert.equal(fromApify(mapsRow(11, { title: 'Mr. Rooter Plumbing of Austin' }), found())!.procurementModel, 'franchise');
  assert.equal(full.procurementModel, undefined);

  // 5. The free fallback names the same facts differently.
  const serp = fromSerpApi({
    position: 1, title: 'Moss Side Plumbing', place_id: 'ChIJ' + 'm'.repeat(23), rating: 4.1, reviews: 52, type: 'Plumber', types: ['Plumber', 'Gas engineer'], address: '12 High St, Manchester M14 4AA',
    country: 'United Kingdom', open_state: 'Closed · Opens 8 AM Mon', operating_hours: { monday: '8 AM–5 PM', sunday: 'Closed' }, phone: '0161 496 0123', website: 'http://mossside.example.co.uk/', gps_coordinates: { latitude: 53.4, longitude: -2.2 },
  }, found('plumber', readPlace('Manchester', 'United Kingdom')))!;
  assert.deepEqual([serp.city, serp.country, serp.phone, serp.category, serp.userRatingsTotal], ['Manchester', 'United Kingdom', '+441614960123', 'Plumber', 52]);
  assert.deepEqual(serp.openingHours, [{ day: 'Monday', hours: '8 AM–5 PM' }, { day: 'Sunday', hours: 'Closed' }]);
  assert.equal(serp.businessStatus, undefined);
  assert.equal(fromSerpApi({ title: 'Gone', open_state: 'Permanently closed' }, found())!.businessStatus, 'CLOSED_PERMANENTLY');

  // 6. Who is worked on first: a trade where one job is worth a lot, with demand and unhappy customers.
  const score = (extra: Row, searched = 'plumber') => firstScore(fromApify(mapsRow(1, extra), found(searched))!);
  assert.ok(score({ categoryName: 'Water damage restoration service' }, 'water damage') > score({ categoryName: 'Barber shop' }, 'barber'));
  assert.ok(score({ reviewsCount: 140, totalScore: 4.1 }) > score({ reviewsCount: 3, totalScore: 5 }));
  assert.ok(score({}) > score({ website: null, phone: '', phoneUnformatted: '' }));
  assert.ok(score({}) > score({ title: 'Mr. Rooter Plumbing of Austin' }), 'a chain decides elsewhere');
  assert.ok(score({ isAdvertisement: true }) > score({}));
  assert.equal(score({ website: null, reviewsCount: 140 }), score({ reviewsCount: 140 }), 'a busy business without a website needs one, so it does not wait at the end');
  assert.ok(score({ website: null, reviewsCount: 3 }) < score({ reviewsCount: 3 }));

  const { generate } = LLMClient;
  const fetchBefore = globalThis.fetch;
  let aiCalls = 0;
  (LLMClient as any).generate = async () => { aiCalls++; throw new Error('the search needs no AI'); };
  globalThis.fetch = (async (url: any) => { throw new Error(`unexpected request to ${url}`); }) as any;
  const names = (result: { businesses: RawLeadData[] }) => result.businesses.map((raw) => raw.name);
  try {
    // 7. Apify: the place goes into its own fields, one bad row costs one row, and only the real price is booked.
    await withProviders({ APIFY_API_TOKEN: 'apify_test_token' }, async () => {
      const rows = [mapsRow(1), { title: 5, placeId: {} }, null, mapsRow(2, { address: null, website: null, totalScore: '4.5' })];
      await withMapsRows({ rows: () => rows, cost: 0.016 }, async (seen) => {
        const result = await searchPlaces({ term: 'plumber', place: AUSTIN });
        assert.deepEqual([names(result), result.source, result.complete], [['Lone Star Plumbing 1', 'Lone Star Plumbing 2'], 'apify', true]);
        assert.deepEqual([seen.inputs[0].searchStringsArray, seen.inputs[0].city, seen.inputs[0].state, seen.inputs[0].countryCode], [['plumber'], 'Austin', 'Texas', 'us']);
        assert.equal(seen.inputs[0].scrapePlaceDetailPage, false, 'the detail page costs extra and brings nothing that we use');
        assert.equal(result.costUsd, 0.016);
        assert.equal(apifyBudgetTracker.getCurrentMonthSpend(), 0.016);
      });

      // Without a hit the place is written into the words, the way a person would type it.
      await withMapsRows({ rows: (input) => (input.city ? [] : [mapsRow(3)]) }, async (seen) => {
        assert.deepEqual(names(await searchPlaces({ term: 'plumber', place: AUSTIN })), ['Lone Star Plumbing 3']);
        assert.deepEqual(seen.inputs[1].searchStringsArray, ['plumber in Austin, TX']);
      });

      // A slow search is stopped, and what it found until then is kept.
      process.env.APIFY_MAPS_WAIT_MS = '20';
      process.env.APIFY_POLL_MS = '5';
      await withMapsRows({ rows: () => [mapsRow(4)], status: () => 'RUNNING' }, async (seen) => {
        const result = await searchPlaces({ term: 'plumber', place: AUSTIN });
        assert.deepEqual([names(result), result.complete, seen.aborted.length], [['Lone Star Plumbing 4'], false, 1]);
      });

      // A search that never started costs nothing.
      const before = apifyBudgetTracker.getCurrentMonthSpend();
      await withMapsRows({ rows: () => [], start: () => { throw new Error('User was not found or authentication token is not valid (401)'); } }, async () => {
        const result = await searchPlaces({ term: 'plumber', place: AUSTIN });
        assert.deepEqual([result.businesses, result.source], [[], null]);
        assert.match(result.problems.join(' '), /Apify/);
        assert.equal(apifyBudgetTracker.getCurrentMonthSpend(), before);
      });
    });

    // 8. SerpAPI: 20 businesses for one free search, up to three pages. It goes first, because it is the cheaper one.
    await withProviders({ SERPAPI_KEY: 'serp_test', APIFY_API_TOKEN: 'apify_test_token' }, async () => {
      const asked: URL[] = [];
      globalThis.fetch = (async (input: any) => {
        const url = new URL(String(input));
        asked.push(url);
        const start = Number(url.searchParams.get('start'));
        const count = start < 40 ? 20 : 7;
        return Response.json({ local_results: Array.from({ length: count }, (_, i) => ({ title: `Firm ${start + i}`, place_id: `ChIJ${String(start + i).padStart(23, 'y')}`, type: 'Plumber', country: 'United States', address: '1 Oak St, Austin, TX 78701', phone: '(512) 555-0100' })), serpapi_pagination: count === 20 ? { next: 'x' } : {} });
      }) as any;
      await withMapsRows({ rows: () => [mapsRow(1)] }, async (seen) => {
        const result = await searchPlaces({ term: 'plumber', place: AUSTIN });
        assert.deepEqual([result.businesses.length, result.source, asked.length, seen.inputs.length], [47, 'serpapi', 3, 0]);
        assert.deepEqual([asked[0].searchParams.get('engine'), asked[0].searchParams.get('q'), asked[1].searchParams.get('start')], ['google_maps', 'plumber in Austin, TX', '20']);
        assert.equal(getProviderUsage('serpapi'), 3);
        // The last credits of the month stay for the ad check of single leads, so Apify takes over.
        process.env.SERPAPI_MONTHLY_CREDIT_CAP = '60';
        assert.equal((await searchPlaces({ term: 'plumber', place: AUSTIN })).source, 'apify');
      });
      // A refused key also leads to the next source.
      process.env.SERPAPI_MONTHLY_CREDIT_CAP = '250';
      globalThis.fetch = (async () => Response.json({ error: 'Invalid API key.' }, { status: 401 })) as any;
      await withMapsRows({ rows: () => [mapsRow(1)] }, async () => assert.equal((await searchPlaces({ term: 'plumber', place: AUSTIN })).source, 'apify'));
    });

    // 9. Without any key there is a clear answer, and never an invented business.
    await withProviders({}, async () => {
      const result = await searchPlaces({ term: 'plumber', place: AUSTIN });
      assert.deepEqual([result.businesses, result.source], [[], null]);
      assert.match(result.problems.join(' '), /SERPAPI_KEY/);
      assert.match(result.problems.join(' '), /APIFY_API_TOKEN/);
    });
    await withProviders({ APIFY_USE_MOCKS: 'true' }, async () => {
      const result = await searchPlaces({ term: 'plumber', place: AUSTIN });
      assert.ok(result.businesses.length > 0 && result.businesses.every((raw) => raw.isSynthetic), 'examples are marked as examples');
    });
    assert.equal(aiCalls, 0);
  } finally {
    (LLMClient as any).generate = generate;
    globalThis.fetch = fetchBefore;
  }
}
