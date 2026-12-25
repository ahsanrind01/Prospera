import assert from 'node:assert/strict';
import dns from 'node:dns/promises';
import { LLMClient } from '../lib/core/llmClient';
import { openCell, searchedPlaces } from '../orchestrator/foundBusinesses';
import { runOrchestration } from '../orchestrator/pipeline';
import { db } from '../server/db/database';
import type { RawLeadData, RunRecord } from '../src/types';
import { mapsRow, withMapsRows, withProviders } from './placeSearch.test';

type Row = Record<string, unknown>;
const DAY = 86_400_000;
const APIFY = { APIFY_API_TOKEN: 'apify_test_token', APIFY_POLL_MS: '1' };
const active = async () => {};

let count = 0;
async function newRun(category: string, city: string, limit = 4): Promise<RunRecord> {
  const run: RunRecord = {
    id: `run_found_${++count}`, category, city, country: 'United States', mode: 'reviews', limit, status: 'completed',
    totalLeadsFound: 0, leadsProcessed: 0, startedAt: new Date().toISOString(),
  };
  return db.createRun(run);
}

/** Rows of one town. Each town has its own ids, so the cases do not touch each other. */
const town = (letter: string, city: string) => (n: number, extra: Row = {}): Row => mapsRow(n, {
  title: `${city} Plumbing ${n}`, placeId: `ChIJ${`${letter}${String(n).padStart(3, '0')}`.padEnd(23, letter)}`, city, address: `${n} Oak St, ${city}, TX 78701`,
  phone: null, phoneUnformatted: `+1${letter.charCodeAt(0) + 200}555${String(1000 + n)}`, website: `https://www.${city.toLowerCase().replace(/\W/g, '')}${n}.example.com/`, ...extra,
});
const isReviewRun = (input: Row) => Array.isArray(input.placeIds);
const complaint = (placeId: unknown) => ({
  inputPlaceId: placeId, reviewId: `r_${placeId}`, text: 'Called three times and nobody picked up.', stars: 1, publishedAtDate: new Date(Date.now() - 20 * DAY).toISOString(),
  totalScore: 4.3, reviewsCount: 120, permanentlyClosed: false, temporarilyClosed: false,
});
/** The provider answers a search with these rows, and a question for reviews with one complaint for each place. */
const provider = (rows: (term: string) => Row[]) => ({
  rows: (input: Row) => (isReviewRun(input) ? (input.placeIds as string[]).map(complaint) : rows(String((input.searchStringsArray as string[])[0]))), cost: 0.05,
});
const terms = (inputs: Row[]) => inputs.filter((input) => !isReviewRun(input)).map((input) => (input.searchStringsArray as string[])[0]);
const names = (round: RawLeadData[]) => round.map((raw) => raw.name);

async function keepsEverything() {
  const row = town('a', 'Waco');
  const rows = Array.from({ length: 30 }, (_, n) => row(n, { reviewsCount: n < 5 ? 160 : 4, totalScore: n < 5 ? 4.1 : 5 }));
  rows.splice(3, 0, row(90, { title: 'Waco Police', categoryName: 'Police station' }), row(91, { permanentlyClosed: true }), row(92, { countryCode: 'CA' }));
  const run = await newRun('plumber', 'Waco, TX');
  await withProviders(APIFY, () => withMapsRows(provider(() => rows), async ({ inputs }) => {
    const cell = openCell(run, active);
    const first = await cell.next(8);
    assert.deepEqual(names(first).slice(0, 5).sort(), [0, 1, 2, 3, 4].map((n) => `Waco Plumbing ${n}`), 'the likeliest clients come first');
    assert.equal(first.length, 8);
    assert.equal(await cell.waiting(), 30, 'found businesses are kept, and only real clients are');
    assert.deepEqual([inputs.length, isReviewRun(inputs[1]), (inputs[1].placeIds as string[]).length], [2, true, 5], 'reviews are bought for this round only, and not where no bad review can exist');
    assert.equal(first[0].publicReviewSnippets![0].text, 'Called three times and nobody picked up.');
    assert.deepEqual([cell.report.returned, cell.report.problems], [33, []]);
    const costs = await db.listCosts(run.id);
    assert.deepEqual(costs.map((cost) => [cost.stage, cost.provider, cost.amountUsd]), [['finder', 'apify', 0.05], ['finder', 'apify', 0.05]], 'both purchases are in the cost list');

    // The app stops here and starts again: nothing is paid for twice.
    const again = openCell(run, active);
    assert.deepEqual(names(await again.next(8)), names(first));
    assert.equal(inputs.length, 2);

    for (const raw of first) assert.equal(await again.workOn(raw, async () => 'done'), 'done');
    const second = await again.next(8);
    assert.equal(names(second).filter((name) => names(first).includes(name)).length, 0, 'a finished business does not come back');
    assert.equal(inputs.length, 2, 'nobody of them can have a bad review, so nothing is bought');

    // A later search for the same thing, written in another way, starts with what waits.
    const later = openCell(await newRun('Plumber ', 'waco, texas, United States'), active);
    assert.deepEqual(names(await later.next(8)), names(second));
    assert.deepEqual([inputs.length, later.report.returned], [2, 0]);
    const [place] = (await searchedPlaces()).filter((item) => item.place === 'Waco, TX');
    assert.deepEqual([place.category, place.waiting, place.checked], ['plumber', 22, 8]);
  }));
}

async function oneOwnerOneLead() {
  const row = town('b', 'Tyler');
  const run = await newRun('plumber', 'Tyler, TX');
  const lead = async (id: string, raw: Partial<RawLeadData>) => {
    const now = new Date().toISOString();
    await db.createLead({ id, runId: run.id, status: 'sent', raw: { name: 'Known', address: '', city: 'Tyler', country: 'United States', phone: '', website: null, ...raw } as RawLeadData, createdAt: now, updatedAt: now });
  };
  await lead('known_place', { placeId: String(row(1).placeId) });
  await lead('known_phone', { placeId: 'web_1', phone: `(298) 555-${1002}` });
  await lead('known_site', { placeId: 'web_2', website: 'https://tyler3.example.com/contact' });
  await lead('same_name', { placeId: 'web_3', name: 'Tyler Plumbing 4', website: 'https://www.facebook.com/tyler5' });
  const rows = [row(1), row(2), row(3), row(4), row(5, { website: 'https://www.facebook.com/tyler5' }), row(6), row(7, { phoneUnformatted: row(6).phoneUnformatted })];
  await withProviders(APIFY, () => withMapsRows(provider(() => rows), async () => {
    const cell = openCell(run, active);
    const round = await cell.next(8);
    assert.deepEqual(names(round).sort(), ['Tyler Plumbing 4', 'Tyler Plumbing 5', 'Tyler Plumbing 6'], 'the same name or the same platform is not the same business');
    assert.equal(cell.report.alreadyKnown, 3, 'the same place, phone or own website is');
    assert.equal(round.some((raw) => raw.possibleDuplicateUnresolved), false, 'and nobody has to answer a question about it');
    assert.equal(await cell.waiting(), 4, 'the second listing with one phone number waits until the first one is done');
  }));
}

async function searchesAgain() {
  const row = town('c', 'Laredo');
  const other = { categoryName: 'Water heater repair service' };
  const answers: Record<string, Row[]> = {
    plumber: [...Array.from({ length: 6 }, (_, n) => row(n)), row(6, other), row(7, other), row(8, { categoryName: 'Hardware store' }), row(9, { categoryName: 'Hardware store' })],
    'water heater repair service': [row(6, other), row(20, other), row(21, other)],
  };
  await withProviders(APIFY, () => withMapsRows(provider((term) => answers[term] || []), async ({ inputs }) => {
    const work = async (cell: ReturnType<typeof openCell>, wanted: number) => {
      const round = await cell.next(wanted);
      for (const raw of round) await cell.workOn(raw, async () => 'done');
      return round.length;
    };
    const cell = openCell(await newRun('plumber', 'Laredo, TX'), active);
    assert.equal(await work(cell, 8), 8);
    assert.deepEqual(terms(inputs), ['plumber'], 'enough waits, so nothing is searched');
    assert.equal(await work(cell, 8), 4, 'the two that were left and two new ones');
    assert.deepEqual(terms(inputs), ['plumber', 'water heater repair service'], 'the next search uses another word for the same trade');
    assert.equal(await work(cell, 8), 0);

    const next = openCell(await newRun('plumber', 'Laredo, TX'), active);
    assert.equal(await work(next, 8), 0);
    assert.equal(terms(inputs).length, 2, 'the same words are not paid for again after a few days');
    const at = Date.parse((await searchedPlaces()).find((item) => item.place === 'Laredo, TX')!.searchAgainAt!);
    assert.ok(at > Date.now() + 29 * DAY && at < Date.now() + 31 * DAY, 'the user can see from when it makes sense again');

    const { now } = Date;
    Date.now = () => now() + 32 * DAY;
    try {
      answers.plumber.push(row(40));
      assert.equal(await work(openCell(await newRun('plumber', 'Laredo, TX'), active), 8), 1, 'a month later only the new one is worked on');
    } finally { Date.now = now; }
  }));
}

/** The app stopped after it had bought reviews, and a later search shows the same businesses again. */
async function keepsPaidReviews() {
  const row = town('g', 'Plano');
  const other = { categoryName: 'Water heater repair service' };
  const answers: Record<string, Row[]> = {
    plumber: [...Array.from({ length: 6 }, (_, n) => row(n)), row(6, other), row(7, other)],
    'water heater repair service': [row(6, { ...other, totalScore: 4.2 }), row(7, other), row(20, other)],
  };
  await withProviders(APIFY, () => withMapsRows(provider((term) => answers[term] || []), async ({ inputs }) => {
    assert.equal((await openCell(await newRun('plumber', 'Plano, TX'), active).next(8)).length, 8);
    const round = await openCell(await newRun('plumber', 'Plano, TX'), active).next(12);
    assert.deepEqual([round.length, terms(inputs).length], [9, 2]);
    assert.deepEqual(inputs.filter(isReviewRun).map((input) => (input.placeIds as string[]).length), [8, 1], 'only the new one needs reviews');
    const again = round.find((raw) => raw.placeId === row(6).placeId)!;
    assert.deepEqual([again.rating, again.publicReviewSnippets?.length], [4.2, 1], 'it has the newer facts and the reviews from before');
  }));
}

async function sharesWithOthers() {
  const row = town('d', 'Odessa');
  await withProviders(APIFY, () => withMapsRows(provider(() => [row(1), row(2), row(3)]), async () => {
    const cell = openCell(await newRun('plumber', 'Odessa, TX'), active);
    const [first, second, third] = await cell.next(3);
    // Another search works on the first one, and finished the second one a moment ago.
    assert.ok(await db.claimLeadStage(first.placeId, 'full_pipeline', 'somebody else', 60_000));
    await db.finishFoundBusiness(second.placeId);
    let worked = 0;
    const work = async () => { worked++; return 'done'; };
    assert.deepEqual([await cell.workOn(first, work), await cell.workOn(second, work), await cell.workOn(third, work), worked], [null, null, 'done', 1]);
    assert.deepEqual([names(await cell.next(3)), await cell.waiting()], [[], 1], 'this run leaves it to the other one, and it is not lost');
    // Work that breaks off leaves the business where it was.
    await db.releaseLeadStage(first.placeId, 'full_pipeline', 'somebody else');
    const later = openCell(await newRun('plumber', 'Odessa, TX'), active);
    const [again] = await later.next(3);
    await assert.rejects(later.workOn(again, async () => { throw new Error('cancelled'); }), /cancelled/);
    assert.equal(await later.waiting(), 1);
  }));
}

async function saysWhatIsMissing() {
  await withProviders({}, async () => {
    const cell = openCell(await newRun('plumber', 'Lubbock, TX'), active);
    assert.deepEqual(await cell.next(4), []);
    assert.match(cell.report.problems.join(' '), /SERPAPI_KEY.*APIFY_API_TOKEN/);
    assert.equal((await searchedPlaces()).some((item) => item.place === 'Lubbock, TX'), false, 'a search that did not happen is not noted');
  });
  const row = town('e', 'Abilene');
  let calls = 0;
  await withProviders(APIFY, () => withMapsRows({ rows: () => [row(1), row(2)], start: (() => { if (++calls === 2) throw new Error('Monthly usage hard limit exceeded'); }) as () => never }, async () => {
    const cell = openCell(await newRun('plumber', 'Abilene, TX'), active);
    assert.equal((await cell.next(2)).length, 2, 'without reviews the search goes on with what Google Maps shows');
    assert.match(cell.report.problems.join(' '), /reviews.*Monthly usage hard limit exceeded/i);
  }));
}

/** The whole way: search, work in rounds, stop at the wanted number, keep the rest. */
async function wholeRun() {
  const env = { ...process.env };
  const { generate } = LLMClient;
  const { lookup } = dns;
  const fetchBefore = globalThis.fetch;
  (dns as any).lookup = async () => { throw Object.assign(new Error('not found'), { code: 'ENOTFOUND' }); };
  (LLMClient as any).generate = async () => { throw new Error('the AI is not available'); };
  globalThis.fetch = (async () => new Response('not found', { status: 404 })) as any;
  for (const key of Object.keys(process.env)) if (/^(FIRECRAWL|TAVILY|SERPAPI|HUNTER|QUICKEMAIL|ZEROBOUNCE|GOOGLE_|COMPANIES_HOUSE|PUBLIC_BASE_URL|PAGESPEED)/.test(key)) delete process.env[key];
  const finished = async (id: string): Promise<RunRecord> => {
    for (let tries = 0; tries < 600; tries++) {
      const run = await db.getRun(id);
      if (run && run.status !== 'running') return run;
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    throw new Error('the run does not end');
  };
  const lastWords = async (id: string) => (await db.listEvents(id, 500)).filter((event) => event.agent === 'human_gate' && event.status === 'completed').pop()?.message || '';

  const row = town('f', 'Denton');
  try {
    await withProviders(APIFY, () => withMapsRows(provider(() => Array.from({ length: 20 }, (_, n) => row(n, { website: null, reviewsCount: 120, totalScore: 4.3 }))), async ({ inputs }) => {
      // The browser sends the same key each time that the user starts the same search.
      const search = () => runOrchestration({ category: 'plumber', city: 'Denton, TX', country: 'United States', limit: 3, idempotencyKey: 'run:plumber:Denton, TX:United States:3:' });
      const { id } = await search();
      assert.equal((await search()).id, id, 'a double click starts one search');
      const run = await finished(id);
      assert.equal(run.status, 'completed', run.error || '');
      assert.ok(run.contactReadyCount! + run.manualReadyCount! >= 3, `enough good leads: ${JSON.stringify(run)}`);
      assert.deepEqual([run.rawCandidatesDiscovered, run.totalLeadsFound], [20, 6], 'twenty found, and only the first round worked on');
      assert.match(await lastWords(run.id), /14 more businesses/, 'the user hears what is kept');
      assert.equal((await db.listLeads(run.id)).length, 6);

      const second = await finished((await search()).id);
      assert.notEqual(second.id, id, 'the same search again goes on with the businesses that wait');
      assert.deepEqual([terms(inputs).length, second.rawCandidatesDiscovered, second.totalLeadsFound], [1, 0, 6], 'the second run costs no search');
      const all = (await db.listLeads()).filter((lead) => lead.raw.city === 'Denton');
      assert.equal(new Set(all.map((lead) => lead.raw.placeId)).size, 12);
    }));
    await withProviders({}, async () => {
      const run = await finished((await runOrchestration({ category: 'plumber', city: 'El Paso, TX', country: 'United States', limit: 3 })).id);
      assert.equal(run.status, 'failed', 'a search that could not happen is no finished search');
      assert.match(run.error!, /SERPAPI_KEY/);
    });
  } finally {
    globalThis.fetch = fetchBefore;
    LLMClient.generate = generate;
    Object.assign(dns, { lookup });
    for (const key of Object.keys(process.env)) if (!(key in env)) delete process.env[key];
    Object.assign(process.env, env);
  }
}

/** Every business that a search finds is used once, the best ones first, and paid for once. */
export async function testFoundBusinesses() {
  await keepsEverything();
  await oneOwnerOneLead();
  await searchesAgain();
  await keepsPaidReviews();
  await sharesWithOthers();
  await saysWhatIsMissing();
  await wholeRun();
}
