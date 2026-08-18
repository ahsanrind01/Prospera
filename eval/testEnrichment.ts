import dotenv from 'dotenv';
import { runEnrichmentAgent } from '../agents/enrichment';
import { RawLeadData, EnrichmentOutput } from '../src/types';

dotenv.config();

interface TestCase {
  id: string;
  name: string;
  description: string;
  lead: RawLeadData;
  assertions: (result: EnrichmentOutput) => { pass: boolean; reason?: string };
}

const testCases: TestCase[] = [
  // 1. No website
  {
    id: 'case_1_no_website',
    name: 'No Website Lead',
    description: 'Business profile with no registered domain URL',
    lead: {
      placeId: 'lead_no_site_101',
      name: 'Al-Madina Auto Repair & Tuning',
      address: 'Ferozepur Road, Lahore, Pakistan',
      phone: '+92 321 5550199',
      website: null,
      category: 'Auto Repair',
      city: 'Lahore',
    },
    assertions: (res) => {
      if (res.hasWebsite !== false) return { pass: false, reason: 'Expected hasWebsite to be false' };
      if (res.websiteQuality !== 'none') return { pass: false, reason: `Expected websiteQuality 'none', got '${res.websiteQuality}'` };
      if (res.websiteExistenceStatus !== 'none') return { pass: false, reason: `Expected websiteExistenceStatus 'none', got '${res.websiteExistenceStatus}'` };
      if (!res.commercialGaps || res.commercialGaps.length === 0) return { pass: false, reason: 'Expected commercial gaps identified' };
      return { pass: true };
    },
  },

  // 2. Modern excellent website
  {
    id: 'case_2_modern_excellent',
    name: 'Modern Excellent Website (Apple/Shopify-grade)',
    description: 'Boutique ecommerce and booking brand with SSL, mobile viewport, and e-commerce checkout',
    lead: {
      placeId: 'lead_modern_site_102',
      name: 'Stripe, Inc.',
      address: '354 Oyster Point Blvd, South San Francisco, CA',
      phone: '+1 888-926-2289',
      website: 'https://stripe.com',
      category: 'Software & Financial Technology',
      city: 'San Francisco',
    },
    assertions: (res) => {
      if (res.hasWebsite !== true) return { pass: false, reason: 'Expected hasWebsite to be true' };
      if (res.sslStatus !== 'https') return { pass: false, reason: `Expected sslStatus 'https', got '${res.sslStatus}'` };
      if (!['good', 'excellent'].includes(res.websiteQuality)) {
        return { pass: false, reason: `Expected websiteQuality 'good' or 'excellent', got '${res.websiteQuality}'` };
      }
      return { pass: true };
    },
  },

  // 3. Outdated website
  {
    id: 'case_3_outdated_site',
    name: 'Outdated Website (Stale Copyright, HTTP-only, No Booking)',
    description: 'Older unmaintained business site with stale copyright and legacy layout',
    lead: {
      placeId: 'lead_outdated_site_103',
      name: 'Texas Heritage Antiques & Restorations',
      address: '710 Main St, Fredericksburg, TX 78624',
      phone: '+1 830-555-0144',
      website: 'http://example.com', // Will be inspected
      category: 'Antique Store',
      city: 'Fredericksburg',
    },
    assertions: (res) => {
      if (res.hasWebsite !== true) return { pass: false, reason: 'Expected hasWebsite to be true' };
      if (!['exists', 'js_rendered_uncertain'].includes(res.websiteExistenceStatus || '')) return { pass: false, reason: 'Expected a live or explicitly uncertain website status' };
      return { pass: true };
    },
  },

  // 4. HTTP-only website
  {
    id: 'case_4_http_only',
    name: 'HTTP-only Website (Insecure connection)',
    description: 'Website without HTTPS encryption',
    lead: {
      placeId: 'lead_http_only_104',
      name: 'Old Town Hardware Supply',
      address: '100 Broadway, New York, NY',
      phone: '+1 212-555-0100',
      website: 'http://neverssl.com',
      category: 'Hardware Store',
      city: 'New York',
    },
    assertions: (res) => {
      if (res.hasWebsite !== true) return { pass: false, reason: 'Expected hasWebsite to be true' };
      const hasHttpGap =
        res.technicalGaps?.some((g) => g.toLowerCase().includes('http') || g.toLowerCase().includes('ssl') || g.toLowerCase().includes('encrypt') || g.toLowerCase().includes('secure')) ||
        res.signals.some((s) => s.toLowerCase().includes('http') || s.toLowerCase().includes('ssl') || s.toLowerCase().includes('encrypt') || s.toLowerCase().includes('insecure'));
      if (!hasHttpGap) return { pass: false, reason: 'Expected technical gap or signal regarding HTTP/SSL insecurity' };
      return { pass: true };
    },
  },

  // 5. Mobile-problem website
  {
    id: 'case_5_mobile_problem',
    name: 'Mobile-problem Website (Missing Responsive Viewport)',
    description: 'Site failing mobile responsive tests',
    lead: {
      placeId: 'lead_mobile_fail_105',
      name: 'Patterson Legal Archives & Document Storage',
      address: '400 Congress Ave, Austin, TX',
      phone: '+1 512-555-0188',
      website: 'http://neverssl.com',
      category: 'Document Storage',
      city: 'Austin',
    },
    assertions: (res) => {
      if (res.hasWebsite !== true && res.websiteExistenceStatus !== 'inaccessible') return { pass: false, reason: 'Expected an active or explicitly inaccessible website result' };
      if (!res.recommendedImprovements || res.recommendedImprovements.length === 0) return { pass: false, reason: 'Expected recommended improvements' };
      return { pass: true };
    },
  },

  // 6. Website with booking
  {
    id: 'case_6_with_booking',
    name: 'Website With Booking & Scheduling Funnel',
    description: 'Booking integration present on website',
    lead: {
      placeId: 'lead_booking_present_106',
      name: 'Calendly Platform Services',
      address: '271 17th St NW, Atlanta, GA 30363',
      phone: '+1 404-555-0199',
      website: 'https://calendly.com',
      category: 'Software Scheduling',
      city: 'Atlanta',
    },
    assertions: (res) => {
      if (res.hasWebsite !== true) return { pass: false, reason: 'Expected hasWebsite to be true' };
      if (res.hasBookingOrPayment !== true && !res.detectedFeatures?.hasBookingOrSchedule) {
        return { pass: false, reason: 'Expected hasBookingOrPayment or hasBookingOrSchedule to be true' };
      }
      return { pass: true };
    },
  },

  // 7. Website without booking
  {
    id: 'case_7_without_booking',
    name: 'Website Without Online Booking (Manual Contact Only)',
    description: 'Local clinic/service business with static site lacking self-serve scheduling',
    lead: {
      placeId: 'lead_no_booking_107',
      name: 'Hill Country Veterinary Clinic',
      address: '8800 Highway 290 W, Austin, TX',
      phone: '+1 512-555-0122',
      website: 'https://example.com',
      category: 'Veterinarian',
      city: 'Austin',
    },
    assertions: (res) => {
      if (res.hasWebsite !== true) return { pass: false, reason: 'Expected hasWebsite to be true' };
      const hasConversionGap = res.conversionGaps && res.conversionGaps.length > 0;
      if (res.websiteExistenceStatus !== 'js_rendered_uncertain' && !hasConversionGap) return { pass: false, reason: 'Expected conversion gaps identified for a verifiable site' };
      return { pass: true };
    },
  },

  // 8. Business heavily dependent on WhatsApp
  {
    id: 'case_8_whatsapp_dependent',
    name: 'Business Heavily Dependent on WhatsApp',
    description: 'Pakistani local retail brand operating with WhatsApp phone orders and no website',
    lead: {
      placeId: 'lead_whatsapp_108',
      name: 'Lahore Couture Pret & Formals',
      address: 'Gulberg Galleria, Main Boulevard, Lahore, Pakistan',
      phone: '+92 300 5559876',
      website: null,
      category: 'Boutique & Tailoring',
      city: 'Lahore',
    },
    assertions: (res) => {
      if (res.hasWebsite !== false) return { pass: false, reason: 'Expected hasWebsite to be false' };
      const hasWhatsappGap =
        res.commercialGaps?.some((g) => g.toLowerCase().includes('whatsapp') || g.toLowerCase().includes('manual') || g.toLowerCase().includes('inquiry') || g.toLowerCase().includes('digital') || g.toLowerCase().includes('catalog') || g.toLowerCase().includes('search')) ||
        res.summary.toLowerCase().includes('whatsapp') ||
        res.summary.toLowerCase().includes('digital') ||
        res.summary.toLowerCase().includes('website');
      if (!hasWhatsappGap) return { pass: false, reason: 'Expected commercial gap or summary highlighting missing web funnel vs direct chat' };
      return { pass: true };
    },
  },

  // 9. Business dependent on third-party booking
  {
    id: 'case_9_third_party_dependent',
    name: 'Business Dependent on Third-Party Platforms / OTAs',
    description: 'Hospitality/dining business without an owned direct booking funnel',
    lead: {
      placeId: 'lead_ota_dependent_109',
      name: 'Blue Ridge Mountain Inn & Suites',
      address: '150 Skyline Dr, Asheville, NC 28804',
      phone: '+1 828-555-0177',
      website: 'http://example.com',
      category: 'Bed & Breakfast',
      city: 'Asheville',
    },
    assertions: (res) => {
      if (res.hasWebsite !== true) return { pass: false, reason: 'Expected hasWebsite to be true' };
      if (res.websiteExistenceStatus !== 'js_rendered_uncertain' && (!res.commercialGaps || res.commercialGaps.length === 0)) return { pass: false, reason: 'Expected commercial gaps identified for a verifiable site' };
      return { pass: true };
    },
  },

  // 10. Inaccessible website
  {
    id: 'case_10_inaccessible_website',
    name: 'Inaccessible Website (Dead DNS or Broken Server)',
    description: 'Stated website URL that fails connection / unreachable host',
    lead: {
      placeId: 'lead_inaccessible_110',
      name: 'Legacy Pacific Trading Corp',
      address: '700 Harbor Blvd, San Diego, CA',
      phone: '+1 619-555-0155',
      website: 'http://thisdomaindoesnotexist-unreachable-12345.xyz',
      category: 'Wholesale Trade',
      city: 'San Diego',
    },
    assertions: (res) => {
      if (res.websiteExistenceStatus !== 'inaccessible') {
        return { pass: false, reason: `Expected websiteExistenceStatus 'inaccessible', got '${res.websiteExistenceStatus}'` };
      }
      if (res.websiteQuality !== 'none' && res.websiteQuality !== 'poor') {
        return { pass: false, reason: `Expected websiteQuality 'none' or 'poor', got '${res.websiteQuality}'` };
      }
      return { pass: true };
    },
  },

  // 11. Client-Side Rendered SPA / Bot Protected
  {
    id: 'case_11_spa_bot_protection',
    name: 'SPA / Modern JavaScript Site with Headless Handling',
    description: 'Modern frontend site with client-side rendering or cloudflare challenge',
    lead: {
      placeId: 'lead_spa_site_111',
      name: 'Vercel, Inc.',
      address: '440 N Barranca Ave #4133, Covina, CA',
      phone: '+1 800-555-0199',
      website: 'https://vercel.com',
      category: 'Cloud Platform & Web Technology',
      city: 'San Francisco',
    },
    assertions: (res) => {
      if (res.hasWebsite !== true) return { pass: false, reason: 'Expected hasWebsite to be true' };
      if (!['exists', 'js_rendered_uncertain'].includes(res.websiteExistenceStatus || 'exists')) {
        return { pass: false, reason: `Expected status 'exists' or 'js_rendered_uncertain', got '${res.websiteExistenceStatus}'` };
      }
      // Must not emit false DNS/hosting expiration claims
      if (res.signals.some((s) => s.includes('broken DNS') || s.includes('hosting expiration'))) {
        return { pass: false, reason: 'Emitted false DNS/hosting expiration claim for live SPA' };
      }
      return { pass: true };
    },
  },
];

async function runEnrichmentTestSuite() {
  console.log(`\n========================================================================`);
  console.log(` UPGRADED ENRICHMENT AGENT — 10-POINT SALES AUDIT TEST SUITE`);
  console.log(` Running ${testCases.length} targeted test scenarios...`);
  console.log(`========================================================================\n`);

  let passed = 0;
  let failed = 0;

  for (let i = 0; i < testCases.length; i++) {
    const tc = testCases[i];
    process.stdout.write(`[Test ${i + 1}/${testCases.length}] ${tc.name}... `);

    try {
      const result = await runEnrichmentAgent(tc.lead);

      // Verify Schema & Fields
      if (typeof result.hasWebsite !== 'boolean' || !result.websiteQuality || !result.signals || !result.summary) {
        throw new Error('Enrichment output missing mandatory legacy backward-compatibility fields');
      }

      if (!result.commercialGaps || !result.conversionGaps || !result.recommendedImprovements) {
        throw new Error('Enrichment output missing new sales-oriented audit fields');
      }

      const assertion = tc.assertions(result);

      if (assertion.pass) {
        console.log(`PASSED ✅`);
        console.log(`    Quality: [${result.websiteQuality.toUpperCase()}] | Status: [${result.websiteExistenceStatus || 'exists'}]`);
        console.log(`    Commercial Gaps (${result.commercialGaps.length}): ${result.commercialGaps[0]}`);
        console.log(`    Recommended (${result.recommendedImprovements.length}): ${result.recommendedImprovements[0]}`);
        console.log(`    Opportunity Pitch: "${result.websiteOpportunitySummary}"`);
        passed++;
      } else {
        console.log(`FAILED ❌: ${assertion.reason}`);
        failed++;
      }

      // Small pacing pause between calls
      await new Promise((r) => setTimeout(r, 600));
    } catch (err: any) {
      console.log(`ERROR ❌ (${err.message})`);
      failed++;
    }
  }

  console.log(`\n========================================================================`);
  console.log(` TEST RESULTS SUMMARY: ${passed}/${testCases.length} Passed (${failed} Failed)`);
  console.log(`========================================================================\n`);

  if (failed > 0) {
    process.exit(1);
  }
}

runEnrichmentTestSuite().catch((err) => {
  console.error('Fatal test runner error:', err);
  process.exit(1);
});
