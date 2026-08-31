import dotenv from 'dotenv';
import { runFinderAgent } from '../agents/finder';
import { RawLeadData } from '../src/types';
import { normalizeName } from '../lib/leadEngine/dedupe';

dotenv.config();

interface FinderPrecisionScenario {
  id: string;
  category: string;
  city: string;
  limit: number;
  expectedKnownBusinesses: string[];
  disallowedEntities?: string[];
  description: string;
}

const testScenarios: FinderPrecisionScenario[] = [
  {
    id: 'finder_001_austin_dental',
    category: 'Cosmetic Dentistry',
    city: 'Austin, TX',
    limit: 3,
    expectedKnownBusinesses: ['Austin Dental Spa', 'Swish Dental', 'Austin City Dental', 'Avery Ranch Dental'],
    description: 'High-ticket cosmetic & family dental practices in Austin',
  },
  {
    id: 'finder_002_denver_roofing',
    category: 'Commercial Roofing Contractor',
    city: 'Denver, CO',
    limit: 3,
    expectedKnownBusinesses: ['Denver Roofers', 'Interstate Roofing', 'Premier Roofing Company', 'Colorado Roofing Association'],
    description: 'Commercial and residential roofing contractors in Denver Metro',
  },
  {
    id: 'finder_003_chicago_pizza',
    category: 'Artisan Pizzeria',
    city: 'Chicago, IL',
    limit: 3,
    expectedKnownBusinesses: ['Lou Malnatis', 'Giordanos', 'Pequods Pizza', 'Ginos East', 'Spacca Napoli'],
    description: 'Local and regional artisan pizza restaurants in Chicago',
  },
  {
    id: 'finder_004_miami_legal',
    category: 'Corporate Law Firm',
    city: 'Miami, FL',
    limit: 3,
    expectedKnownBusinesses: ['Bilzin Sumberg', 'Greenberg Traurig', 'Akerman LLP', 'Shutts Bowen'],
    description: 'Corporate and business legal practices in Miami',
  },
  {
    id: 'finder_005_seattle_coffee',
    category: 'Specialty Coffee Roaster',
    city: 'Seattle, WA',
    limit: 3,
    expectedKnownBusinesses: ['Victrola Coffee', 'Caffe Vita', 'Espresso Vivace', 'Stumptown Coffee', 'Monorail Espresso'],
    description: 'Local independent specialty roasters in Seattle',
  },
  {
    id: 'finder_006_austin_plumbing',
    category: 'Emergency Plumbing Repair',
    city: 'Austin, TX',
    limit: 3,
    expectedKnownBusinesses: ['Radiant Plumbing', 'Clarke Kent Plumbing', 'Stan\'s Heating Air Plumbing', 'Fox Service Company'],
    description: 'Local residential & emergency plumbing providers in Austin',
  },
  {
    id: 'finder_007_san_diego_salon',
    category: 'Hair Salon and Spa',
    city: 'San Diego, CA',
    limit: 3,
    expectedKnownBusinesses: ['Dizgrazi Salon', 'Gila Rut Aveda Salon', 'Bespoke Hair', 'Jet Rhys Salon'],
    description: 'Independent beauty and hair styling studios in San Diego',
  },
  {
    id: 'finder_008_phoenix_auto',
    category: 'Auto Repair & Transmission',
    city: 'Phoenix, AZ',
    limit: 3,
    expectedKnownBusinesses: ['Babbitt Motor Werks', 'Sun Devil Auto', 'Curt\'s Auto Repair', 'Virginia Auto Service'],
    description: 'Automotive maintenance and mechanical repair shops in Phoenix',
  },
  {
    id: 'finder_009_portland_bakery',
    category: 'Artisan Sourdough Bakery',
    city: 'Portland, OR',
    limit: 3,
    expectedKnownBusinesses: ['Ken\'s Artisan Bakery', 'Grand Central Bakery', 'Tabor Bread', 'Little T American Baker'],
    description: 'Artisan bread and pastry bakeries in Portland',
  },
  {
    id: 'finder_010_dallas_accounting',
    category: 'CPA & Tax Advisory',
    city: 'Dallas, TX',
    limit: 3,
    expectedKnownBusinesses: ['TravisWolff', 'Whitley Penn', 'Montgomery Coscia Greilich', 'Lane Gorman Trubitt'],
    description: 'Certified public accountant firms in Dallas',
  },
  {
    id: 'finder_011_nashville_hotel',
    category: 'Boutique Hotel',
    city: 'Nashville, TN',
    limit: 3,
    expectedKnownBusinesses: ['The Hermitage Hotel', 'Noelle Nashville', 'Bobby Hotel', 'Urban Cowboy'],
    description: 'Independent boutique hotels in Nashville',
  },
  {
    id: 'finder_012_austin_gym',
    category: 'CrossFit & Strength Gym',
    city: 'Austin, TX',
    limit: 3,
    expectedKnownBusinesses: ['CrossFit Central', 'Dane\'s Body Shop', 'Austin Simply Fit', 'Onnit Gym'],
    description: 'Fitness training facilities and gym studios in Austin',
  },
  {
    id: 'finder_013_lahore_dentists',
    category: 'Dentists',
    city: 'Lahore, Pakistan',
    limit: 3,
    expectedKnownBusinesses: ['Dental', 'Clinic', 'Dentist', 'Smile', 'Care'],
    disallowedEntities: ['Lahore City Museum', 'Army Museum Lahore', 'Corvit Lahore', 'Museum', 'University', 'College', 'Polytechnic'],
    description: 'Dental clinics in Lahore (low OSM density market; test for zero museums/universities/false positives)',
  },
];

interface ScenarioEvalReport {
  id: string;
  category: string;
  city: string;
  returnedCount: number;
  validCount: number;
  precision: number;
  knownRecallCount: number;
  knownRecallRate: number;
  leadsSummary: { name: string; address: string; source: string; isValid: boolean; rejectReason?: string; categoryUnverified?: boolean }[];
}

function evaluateLeadPrecision(
  lead: RawLeadData,
  category: string,
  city: string,
  disallowedEntities: string[] = []
): { isValid: boolean; rejectReason?: string } {
  if (!lead.name || lead.name.trim().length < 2) {
    return { isValid: false, rejectReason: 'Missing or empty business name' };
  }

  const norm = normalizeName(lead.name);
  const rejectSubstrings = [
    'yelp',
    'yellowpages',
    'angi',
    'bbb',
    'tripadvisor',
    'chamberofcommerce',
    'cityof',
    'departmentof',
    'wikipedia',
  ];
  if (rejectSubstrings.some((sub) => norm.includes(sub))) {
    return { isValid: false, rejectReason: 'Directory or municipal entity instead of single local business' };
  }

  // Check explicit disallowed entities (e.g. museums or universities leaking into dentist searches)
  for (const disallowed of disallowedEntities) {
    const normDisallowed = normalizeName(disallowed);
    if (norm.includes(normDisallowed) || normDisallowed.includes(norm)) {
      return { isValid: false, rejectReason: `Disallowed entity match: "${disallowed}" in "${lead.name}"` };
    }
  }

  // Category contradiction check: if searching dentists/clinics/trades, reject obvious landmarks/universities/museums
  const lowerCat = category.toLowerCase();
  const lowerName = lead.name.toLowerCase();
  const conflictingTerms = ['museum', 'university', 'polytechnic', 'embassy', 'consulate', 'police station', 'cantonment', 'airport'];
  for (const term of conflictingTerms) {
    if (lowerName.includes(term) && !lowerCat.includes(term)) {
      return { isValid: false, rejectReason: `Conflicting non-commercial entity term "${term}" in business name "${lead.name}"` };
    }
  }

  // Check location alignment
  const cityKey = city.split(',')[0].trim().toLowerCase();
  const addressLower = (lead.address || '').toLowerCase();
  const leadCityLower = (lead.city || '').toLowerCase();

  const requestedParts = city.split(',').map((part) => part.trim().toLowerCase()).filter(Boolean);
  const isCityMatch = requestedParts.some((part) => leadCityLower.includes(part) || addressLower.includes(part));
  if (!isCityMatch) {
    return { isValid: false, rejectReason: `Address "${lead.address}" outside target market "${city}"` };
  }

  return { isValid: true };
}

async function runFinderPrecisionHarness() {
  console.log(`\n========================================================================`);
  console.log(` PROSPERA FINDER AGENT — PRECISION & DISCOVERY RECALL HARNESS`);
  console.log(` Running ${testScenarios.length} ground-truth search queries across US markets...`);
  console.log(` Sourcing: Apify Google Maps + Social Discovery + Organic Web Search`);
  console.log(`========================================================================\n`);

  const reports: ScenarioEvalReport[] = [];

  for (let i = 0; i < testScenarios.length; i++) {
    const sc = testScenarios[i];
    process.stdout.write(`[${i + 1}/${testScenarios.length}] Sourcing "${sc.category}" in ${sc.city}... `);

    try {
      const startTime = Date.now();
      const rawLeads = await runFinderAgent({
        category: sc.category,
        city: sc.city,
        country: sc.city.split(',').at(-1)?.trim() || 'United States',
        limit: sc.limit,
      });
      const durationMs = Date.now() - startTime;

      let validCount = 0;
      const leadsSummary: {
        name: string;
        address: string;
        source: string;
        isValid: boolean;
        rejectReason?: string;
        categoryUnverified?: boolean;
      }[] = [];

      for (const lead of rawLeads) {
        const check = evaluateLeadPrecision(lead, sc.category, sc.city, sc.disallowedEntities || []);
        if (check.isValid) validCount++;
        leadsSummary.push({
          name: lead.name,
          address: lead.address,
          source: lead.discoverySource || lead.socialDiscovery?.discoverySource || 'apify_google_maps',
          isValid: check.isValid,
          rejectReason: check.rejectReason,
          categoryUnverified: lead.categoryUnverified,
        });
      }

      const precision = rawLeads.length > 0 ? (validCount / rawLeads.length) * 100 : 0;

      // Check recall against known local businesses
      let knownRecallCount = 0;
      for (const known of sc.expectedKnownBusinesses) {
        const normKnown = normalizeName(known);
        if (rawLeads.some((l) => normalizeName(l.name).includes(normKnown) || normKnown.includes(normalizeName(l.name)))) {
          knownRecallCount++;
        }
      }
      const knownRecallRate = (knownRecallCount / sc.expectedKnownBusinesses.length) * 100;

      reports.push({
        id: sc.id,
        category: sc.category,
        city: sc.city,
        returnedCount: rawLeads.length,
        validCount,
        precision,
        knownRecallCount,
        knownRecallRate,
        leadsSummary,
      });

      console.log(`Done (${durationMs}ms) | Leads: ${rawLeads.length} | Prec: ${precision.toFixed(0)}% | Recall: ${knownRecallCount}/${sc.expectedKnownBusinesses.length}`);
    } catch (err: any) {
      console.log(`ERROR (${err.message})`);
      reports.push({
        id: sc.id,
        category: sc.category,
        city: sc.city,
        returnedCount: 0,
        validCount: 0,
        precision: 0,
        knownRecallCount: 0,
        knownRecallRate: 0,
        leadsSummary: [],
      });
    }

    // Pacing delay between queries
    await new Promise((r) => setTimeout(r, 400));
  }

  // Aggregate Metrics
  const totalLeadsReturned = reports.reduce((sum, r) => sum + r.returnedCount, 0);
  const totalValidLeads = reports.reduce((sum, r) => sum + r.validCount, 0);
  const avgPrecision = totalLeadsReturned > 0 ? ((totalValidLeads / totalLeadsReturned) * 100).toFixed(1) : '0.0';
  const totalExpected = testScenarios.reduce((sum, s) => sum + s.expectedKnownBusinesses.length, 0);
  const totalRecalled = reports.reduce((sum, r) => sum + r.knownRecallCount, 0);
  const avgRecall = totalExpected > 0 ? ((totalRecalled / totalExpected) * 100).toFixed(1) : '0.0';

  console.log(`\n========================================================================`);
  console.log(` FINDER PRECISION & RECALL EVALUATION SUMMARY`);
  console.log(`========================================================================`);
  console.log(` Total Scenarios Evaluated:     ${reports.length}`);
  console.log(` Total Candidate Leads Sourced: ${totalLeadsReturned}`);
  console.log(` Verified Real Businesses:     ${totalValidLeads} / ${totalLeadsReturned}`);
  console.log(` Macro Average Precision:       ${avgPrecision}%`);
  console.log(` Benchmark Known Entity Recall: ${totalRecalled} / ${totalExpected} (${avgRecall}%)`);
  console.log(`========================================================================\n`);

  console.log(`------------------------------------------------------------------------`);
  console.log(` SCENARIO-BY-SCENARIO BREAKDOWN TABLE`);
  console.log(`------------------------------------------------------------------------`);
  console.log(
    ` ${'Category'.padEnd(28)} | ${'Market'.padEnd(16)} | ${'Found'.padStart(5)} | ${'Valid'.padStart(5)} | ${'Precision'.padStart(9)} | Recall`
  );
  console.log(`------------------------------------------------------------------------`);
  for (const r of reports) {
    const cat = r.category.length > 28 ? r.category.substring(0, 25) + '...' : r.category;
    const market = r.city.length > 16 ? r.city.substring(0, 13) + '...' : r.city;
    console.log(
      ` ${cat.padEnd(28)} | ${market.padEnd(16)} | ${String(r.returnedCount).padStart(5)} | ${String(r.validCount).padStart(5)} | ${(r.precision.toFixed(1) + '%').padStart(9)} | ${r.knownRecallCount} hit(s)`
    );
  }
  console.log(`------------------------------------------------------------------------\n`);

  if (totalLeadsReturned === 0 || parseFloat(avgPrecision) < 70 || parseFloat(avgRecall) === 0) {
    console.error(`[Finder Precision Test] Precision dropped below 70% threshold (${avgPrecision}%)`);
    process.exit(1);
  }
}

runFinderPrecisionHarness().catch((err) => {
  console.error('Fatal finder precision harness error:', err);
  process.exit(1);
});
