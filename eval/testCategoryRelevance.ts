import { validateCategoryRelevance } from '../agents/finder';

async function runCategoryRelevanceTests() {
  console.log('====================================================');
  console.log(' PROSPERA CATEGORY RELEVANCE & FALSE-POSITIVE TESTS');
  console.log('====================================================\n');

  let passed = 0;
  let failed = 0;

  function assert(condition: boolean, testName: string, detail?: string) {
    if (condition) {
      console.log(`✅ PASS: ${testName}`);
      passed++;
    } else {
      console.error(`❌ FAIL: ${testName} - ${detail || ''}`);
      failed++;
    }
  }

  // Test 1: Real dental clinic matching category
  const t1 = validateCategoryRelevance(
    ['Dentist', 'Dental clinic'],
    'dentists',
    'Lahore Dental Care'
  );
  assert(t1.isMatch && !t1.isDisqualified && !t1.isUnverified, 'Legitimate dental clinic matches target category');

  // Test 2: Lahore City Museum (museum category + name)
  const t2 = validateCategoryRelevance(
    ['museum', 'tourist_attraction'],
    'dentists',
    'Lahore City Museum'
  );
  assert(t2.isDisqualified && !t2.isMatch, 'Lahore City Museum is strictly disqualified from dentists search', t2.reason);

  // Test 3: Corvit Lahore / University (education category + name)
  const t3 = validateCategoryRelevance(
    ['university', 'school'],
    'dentists',
    'Corvit Lahore'
  );
  assert(t3.isDisqualified && !t3.isMatch, 'Corvit University is strictly disqualified from dentists search', t3.reason);

  // Test 4: Army Museum Lahore (name term "museum" + "army")
  const t4 = validateCategoryRelevance(
    ['museum'],
    'dentists',
    'Army Museum Lahore'
  );
  assert(t4.isDisqualified, 'Army Museum Lahore is strictly disqualified', t4.reason);

  // Test 5: Generic commercial fallback candidate (unverified)
  const t5 = validateCategoryRelevance(
    ['commercial', 'building'],
    'dentists',
    'Smile Center'
  );
  assert(!t5.isDisqualified && t5.isUnverified, 'Generic commercial building without category match is flagged unverified', t5.reason);

  // Test 6: Restaurant search properly matches cafe/bakery/restaurant
  const t6 = validateCategoryRelevance(
    ['Bakery', 'Cafe'],
    'Artisan Bakery',
    'Grand Central Bakery'
  );
  assert(t6.isMatch && !t6.isDisqualified, 'Artisan bakery matches target category');

  // Test 7: Government/Embassy entity in plumbing search
  const t7 = validateCategoryRelevance(
    ['embassy', 'administrative'],
    'Plumber',
    'Embassy of France'
  );
  assert(t7.isDisqualified, 'Embassy is disqualified from plumber search', t7.reason);

  console.log('\n====================================================');
  console.log(`RESULTS: ${passed} passed, ${failed} failed`);
  console.log('====================================================');

  if (failed > 0) {
    process.exit(1);
  }
}

runCategoryRelevanceTests().catch((err) => {
  console.error('Fatal test error:', err);
  process.exit(1);
});
