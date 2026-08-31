import assert from 'node:assert/strict';
import { getBrowserlessAccounts } from '../lib/budget/browserlessClient';

export async function testBrowserlessClient() {
  console.log('\n--- Running [Browserless Multi-Account Discovery & Failover Tests] ---');

  // Test 1: Empty environment returns empty array
  const origEnv = { ...process.env };
  try {
    for (let i = 1; i <= 20; i++) {
      delete process.env[`BROWSERLESS_NAME${i}_API_TOKEN`];
      delete process.env[`BROWSERLESS_API_KEY_${i}`];
      delete process.env[`BROWSERLESS_API_TOKEN_${i}`];
    }
    delete process.env.BROWSERLESS_API_KEY;
    delete process.env.BROWSERLESS_API_TOKEN;

    const noAccounts = getBrowserlessAccounts();
    assert.equal(noAccounts.length, 0, 'Should find 0 accounts when no keys set');

    // Test 2: Discovers indexed tokens up to 20
    process.env.BROWSERLESS_NAME1_API_TOKEN = 'token_account_1';
    process.env.BROWSERLESS_NAME2_API_TOKEN = 'token_account_2';
    process.env.BROWSERLESS_NAME5_API_TOKEN = 'token_account_5';
    process.env.BROWSERLESS_NAME20_API_TOKEN = 'token_account_20';

    const accounts = getBrowserlessAccounts();
    assert.equal(accounts.length, 4, 'Should discover exactly 4 configured accounts');
    assert.equal(accounts[0].accountName, 'name1');
    assert.equal(accounts[0].token, 'token_account_1');
    assert.equal(accounts[1].accountName, 'name2');
    assert.equal(accounts[1].token, 'token_account_2');
    assert.equal(accounts[2].accountName, 'name5');
    assert.equal(accounts[2].token, 'token_account_5');
    assert.equal(accounts[3].accountName, 'name20');
    assert.equal(accounts[3].token, 'token_account_20');

    // Test 3: Filters out placeholder tokens like YOUR_API_KEY
    process.env.BROWSERLESS_NAME3_API_TOKEN = 'YOUR_BROWSERLESS_API_KEY';
    process.env.BROWSERLESS_NAME4_API_TOKEN = '   ';
    const cleanAccounts = getBrowserlessAccounts();
    assert.equal(cleanAccounts.length, 4, 'Should ignore placeholder or empty tokens');

    console.log('✅ All Browserless account discovery and 20-key pool tests passed.');
  } finally {
    process.env = origEnv;
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  testBrowserlessClient().catch((err) => {
    console.error('Test failed:', err);
    process.exit(1);
  });
}
