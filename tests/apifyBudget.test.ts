import assert from 'node:assert/strict';
import fs from 'node:fs';
import { dataFile } from '../lib/core/dataFile';
import { ALL_APIFY_BUCKETS, apifyBudgetTracker, getApifyAccountTokens, getBucketMonthlyCap } from '../lib/budget/apifyBudgetTracker';

/** The free $5 a month per account must not run out unseen, and one purpose must not eat another's share. */
export async function testApifyBudget() {
  const originalEnv = { ...process.env };
  const file = dataFile('apify_budget.json');
  const before = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null;
  const bucket = (name: string) => apifyBudgetTracker.getBucketBudgetSnapshot().find((row) => row.bucket === name)!;
  try {
    for (const key of Object.keys(process.env)) if (/^APIFY_/.test(key)) delete process.env[key];
    process.env.APIFY_NAME1_API_TOKEN = 'test-token';
    if (before !== null) fs.unlinkSync(file);

    assert.deepEqual(ALL_APIFY_BUCKETS, ['maps_discovery', 'lead_reviews', 'review_monitoring']);
    assert.equal(apifyBudgetTracker.getMonthlyBudgetCap(), 5, 'one free account is $5 a month');

    // A reservation counts at once; only the real price stays after the run.
    const search = apifyBudgetTracker.tryReserve('name1', 0.05, 'maps_discovery');
    assert.ok(search);
    assert.equal(bucket('maps_discovery').reserved, 0.05);
    apifyBudgetTracker.settleReservation(search, 0.02);
    assert.equal(bucket('maps_discovery').reserved, 0);
    assert.equal(bucket('maps_discovery').used, 0.02);

    // Re-checks have used up their share; a new search still works.
    assert.equal(apifyBudgetTracker.tryReserve('name1', getBucketMonthlyCap('review_monitoring') + 0.01, 'review_monitoring'), null);
    const second = apifyBudgetTracker.tryReserve('name1', 0.01, 'maps_discovery');
    assert.ok(second);
    apifyBudgetTracker.settleReservation(second, 0);

    // Finding businesses may take half of the money. The other half is for their reviews, which prove the reason to write.
    assert.equal(getBucketMonthlyCap('maps_discovery'), 2.5);
    assert.equal(apifyBudgetTracker.tryReserve('name1', 2.49, 'maps_discovery'), null);
    const reviews = apifyBudgetTracker.tryReserve('name1', 4.5, 'lead_reviews');
    assert.ok(reviews);

    // The account limit counts for every purpose together.
    assert.equal(apifyBudgetTracker.tryReserve('name1', 0.6, 'maps_discovery'), null);
    apifyBudgetTracker.settleReservation(reviews, 0);

    // A second name for the same setting. The budget and the client must agree about which accounts exist.
    delete process.env.APIFY_NAME1_API_TOKEN;
    process.env.APIFY_API_TOKEN = 'plain-token';
    assert.deepEqual(getApifyAccountTokens(), [{ name: 'name1', token: 'plain-token' }]);
    assert.equal(apifyBudgetTracker.getMonthlyBudgetCap(), 5);
    process.env.APIFY_API_TOKEN = 'YOUR_APIFY_TOKEN';
    assert.deepEqual(getApifyAccountTokens(), [], 'the text of the example file is no token');
    process.env.APIFY_API_TOKEN = 'plain-token';

    // Money spent for a purpose that the app no longer has stays in the file.
    const month = new Date().toISOString().slice(0, 7);
    fs.writeFileSync(file, JSON.stringify({ [month]: { accounts: { name1: { used: 2.01, reserved: 0 } }, buckets: { meta_ads: { used: 2.01, reserved: 0 } }, reservations: {}, metaLookupsCount: 134 } }));
    const third = apifyBudgetTracker.tryReserve('name1', 0.01, 'maps_discovery');
    apifyBudgetTracker.settleReservation(third, 0.01);
    const saved = JSON.parse(fs.readFileSync(file, 'utf8'))[month];
    assert.equal(saved.buckets.meta_ads.used, 2.01);
    assert.equal(saved.accounts.name1.used, 2.02);
    console.log('✅ Apify budget per account and purpose verified.');
  } finally {
    if (before !== null) fs.writeFileSync(file, before);
    else if (fs.existsSync(file)) fs.unlinkSync(file);
    for (const key of Object.keys(process.env)) if (!(key in originalEnv)) delete process.env[key];
    Object.assign(process.env, originalEnv);
  }
}
