import { validateCategoryRelevance, mapCategoryToGeoapify } from '../agents/finder';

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

  const dentalTaxonomy = await mapCategoryToGeoapify('dentists');
  console.log(`Mapped "dentists" taxonomy: "${dentalTaxonomy}"\n`);

  // Test 1: Real dental clinic matching category taxonomy
  const t1 = validateCategoryRelevance(
    ['healthcare', 'healthcare.dentist', 'healthcare.clinic'],
    dentalTaxonomy,
    'Lahore Dental Care',
    'dentists'
  );
  assert(t1.isMatch && !t1.isDisqualified && !t1.isUnverified, 'Legitimate dental clinic matches taxonomy');

  // Test 2: Lahore City Museum (museum category + name)
  const t2 = validateCategoryRelevance(
    ['tourism', 'tourism.sights', 'tourism.museum'],
    dentalTaxonomy,
    'Lahore City Museum',
    'dentists'
  );
  assert(t2.isDisqualified && !t2.isMatch, 'Lahore City Museum is strictly disqualified from dentists search', t2.reason);

  // Test 3: Corvit Lahore / University (education category + name)
  const t3 = validateCategoryRelevance(
    ['education', 'education.university'],
    dentalTaxonomy,
    'Corvit Lahore',
    'dentists'
  );
  assert(t3.isDisqualified && !t3.isMatch, 'Corvit University is strictly disqualified from dentists search', t3.reason);

  // Test 4: Army Museum Lahore (name term "museum" + "army")
  const t4 = validateCategoryRelevance(
    ['tourism.museum'],
    dentalTaxonomy,
    'Army Museum Lahore',
    'dentists'
  );
  assert(t4.isDisqualified, 'Army Museum Lahore is strictly disqualified', t4.reason);

  // Test 5: Generic commercial fallback candidate (unverified)
  const t5 = validateCategoryRelevance(
    ['commercial', 'building'],
    dentalTaxonomy,
    'Smile Center',
    'dentists'
  );
  assert(!t5.isDisqualified && t5.isUnverified, 'Generic commercial building without taxonomy is flagged unverified', t5.reason);

  // Test 6: Restaurant search properly matches cafe/bakery/restaurant
  const cafeTaxonomy = await mapCategoryToGeoapify('Artisan Bakery');
  const t6 = validateCategoryRelevance(
    ['catering', 'catering.bakery'],
    cafeTaxonomy,
    'Grand Central Bakery',
    'Artisan Bakery'
  );
  assert(t6.isMatch && !t6.isDisqualified, 'Artisan bakery matches catering taxonomy');

  // Test 7: Government/Embassy entity in plumbing search
  const plumbTaxonomy = await mapCategoryToGeoapify('Plumber');
  const t7 = validateCategoryRelevance(
    ['administrative'],
    plumbTaxonomy,
    'Embassy of France',
    'Plumber'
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
