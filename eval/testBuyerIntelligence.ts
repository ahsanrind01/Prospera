import dotenv from 'dotenv';
import { runBuyerIntelligenceAgent } from '../agents/buyerIntelligence';
import { RawLeadData, EnrichmentOutput, BuyerIntelligenceOutput } from '../src/types';

dotenv.config();

interface TestCase {
  id: string;
  name: string;
  description: string;
  lead: RawLeadData;
  enrichment: EnrichmentOutput;
  assertions: (result: BuyerIntelligenceOutput) => { pass: boolean; reason?: string };
}

const testCases: TestCase[] = [
  // 1. Strong no-website business
  {
    id: 'case_1_strong_no_website',
    name: 'Strong No-Website Business (High Popularity Clinic)',
    description: 'Highly rated physical medical/aesthetic clinic with 200+ reviews and active walk-in volume, but zero website.',
    lead: {
      placeId: 'place_austin_dental_pro',
      name: 'Apex Family Dental & Orthodontics',
      address: '4500 South Congress Ave, Austin, TX 78745',
      phone: '+1 512-555-0199',
      website: null,
      rating: 4.8,
      userRatingsTotal: 215,
      category: 'Dental Clinic',
      city: 'Austin',
    },
    enrichment: {
      hasWebsite: false,
      websiteExistenceStatus: 'none',
      websiteQuality: 'none',
      signals: [
        'No official domain registered in directory listing',
        'Physical clinic with strong directory review base (4.8 stars from 215 patients)',
        'Direct phone line active during standard business hours',
      ],
      summary: 'Apex Family Dental has strong organic local reputation and 215 reviews but zero web presence. Lead with: missing digital appointment booking funnel and zero owned search presence.',
      detectedSocials: ['Instagram', 'Facebook'],
      detectedEmail: null,
      sslStatus: 'none',
      mobileOptimizedHint: false,
    },
    assertions: (res) => {
      const hasTrigger = res.buyingTriggers.some((t) => t.toLowerCase().includes('no_website') || t.toLowerCase().includes('no website') || t.toLowerCase().includes('booking') || t.toLowerCase().includes('reputation'));
      const validRole = res.likelyDecisionMakerRole !== null && res.likelyDecisionMakerRole.length > 0;
      const validPotential = ['high', 'very_high', 'medium'].includes(res.estimatedCommercialPotential);
      if (!hasTrigger) return { pass: false, reason: 'Expected buying trigger related to no website or booking' };
      if (!validRole) return { pass: false, reason: 'Expected identified decision maker role' };
      if (!validPotential) return { pass: false, reason: `Expected high/very_high potential, got ${res.estimatedCommercialPotential}` };
      return { pass: true };
    },
  },

  // 2. Outdated website business
  {
    id: 'case_2_outdated_website',
    name: 'Outdated Website Business (Stale 2017 Copyright, HTTP only, No Booking)',
    description: 'Active commercial HVAC contractor with established commercial clients but a broken, unmaintained 2017 website.',
    lead: {
      placeId: 'place_dallas_hvac',
      name: 'Lone Star Climate Solutions',
      address: '1200 Industrial Blvd, Dallas, TX 75207',
      phone: '+1 214-555-0344',
      website: 'http://lonestarclimatesolutions.com',
      estimatedPopularity: 68,
      category: 'HVAC Contractor',
      city: 'Dallas',
    },
    enrichment: {
      hasWebsite: true,
      websiteQuality: 'poor',
      sslStatus: 'http_only',
      mobileOptimizedHint: false,
      staleYearDetected: 2017,
      hasBookingOrPayment: false,
      detectedSocials: [],
      detectedEmail: 'service@lonestarclimatesolutions.com',
      signals: [
        'Lacks HTTPS encryption (insecure HTTP warning in Chrome)',
        'Missing responsive meta viewport tag (broken on mobile devices)',
        'Stale copyright footer from 2017 indicates unmaintained site',
        'No emergency quote request or dispatch scheduling form',
      ],
      summary: 'Lone Star Climate Solutions maintains an outdated, unencrypted website with a 2017 copyright and broken mobile rendering. Lead with: browser security warning and mobile lead loss for emergency service calls.',
    },
    assertions: (res) => {
      const hasOutdatedTrigger = res.buyingTriggers.some((t) => t.toLowerCase().includes('outdated') || t.toLowerCase().includes('mobile') || t.toLowerCase().includes('website') || t.toLowerCase().includes('booking'));
      const hasCommercialProblem = res.commercialProblems.length > 0;
      if (!hasOutdatedTrigger) return { pass: false, reason: 'Expected trigger for outdated website or poor mobile experience' };
      if (!hasCommercialProblem) return { pass: false, reason: 'Expected commercial problems identified' };
      return { pass: true };
    },
  },

  // 3. Excellent website business
  {
    id: 'case_3_excellent_website',
    name: 'Excellent Website Business (Modern Shopify/Next.js Store)',
    description: 'High-end boutique with state-of-the-art responsive website, instant online checkout, and SSL.',
    lead: {
      placeId: 'place_ny_soho_boutique',
      name: 'Luxe Atelier NYC',
      address: '482 Broome St, New York, NY 10013',
      phone: '+1 212-555-0182',
      website: 'https://luxenewyork.com',
      rating: 4.9,
      userRatingsTotal: 84,
      category: 'Boutique',
      city: 'New York',
    },
    enrichment: {
      hasWebsite: true,
      websiteQuality: 'good',
      sslStatus: 'https',
      mobileOptimizedHint: true,
      hasBookingOrPayment: true,
      detectedSocials: ['Instagram', 'TikTok'],
      detectedEmail: 'concierge@luxenewyork.com',
      signals: [
        'Modern, mobile-first responsive design with fast load speed',
        'Integrated Shopify e-commerce checkout with Apple Pay',
        'Active SSL certificate and 2026 copyright notice',
      ],
      summary: 'Luxe Atelier NYC has a modern, fully functional e-commerce storefront with integrated payment workflows. Lead with: minimal need for standard website rebuild; only bespoke growth marketing or custom apps apply.',
    },
    assertions: (res) => {
      const urgencyIsLow = res.urgency === 'low' || res.urgency === 'unknown';
      const potentialIsReasonable = res.estimatedCommercialPotential !== undefined;
      if (!urgencyIsLow) return { pass: false, reason: `Expected low urgency for already modern site, got ${res.urgency}` };
      if (!potentialIsReasonable) return { pass: false, reason: 'Missing commercial potential assessment' };
      return { pass: true };
    },
  },

  // 4. Government / Non-target organization
  {
    id: 'case_4_government_org',
    name: 'Government / Public Department (Non-Target Entity)',
    description: 'Municipal district court or water authority that procures exclusively through municipal government RFP tenders.',
    lead: {
      placeId: 'place_travis_county_court',
      name: 'Travis County Municipal Court & Clerk',
      address: '1000 Guadalupe St, Austin, TX 78701',
      phone: '+1 512-555-0100',
      website: 'https://traviscountygov.org/courts',
      category: 'Government Office',
      city: 'Austin',
    },
    enrichment: {
      hasWebsite: true,
      websiteQuality: 'decent',
      sslStatus: 'https',
      mobileOptimizedHint: true,
      signals: [
        'Official government municipal website on county domain',
        'Formal public service listings and case search portal',
      ],
      summary: 'Travis County Municipal Court is a municipal public agency operating under county government IT infrastructure. Lead with: non-commercial public body subject to public procurement rules.',
    },
    assertions: (res) => {
      const isLowCommercial = res.estimatedCommercialPotential === 'low';
      const notesPublic = res.reasoning.toLowerCase().includes('government') ||
        res.reasoning.toLowerCase().includes('public') ||
        res.reasoning.toLowerCase().includes('tender') ||
        res.reasoning.toLowerCase().includes('procurement') ||
        res.reasoning.toLowerCase().includes('agency') ||
        res.reasoning.toLowerCase().includes('municipal') ||
        res.strongestSalesAngle.toLowerCase().includes('government') ||
        res.strongestSalesAngle.toLowerCase().includes('tender') ||
        res.strongestSalesAngle.toLowerCase().includes('public');

      if (!isLowCommercial) return { pass: false, reason: `Expected low commercial potential for government entity, got ${res.estimatedCommercialPotential}` };
      if (!notesPublic) return { pass: false, reason: 'Expected reasoning or sales angle to recognize government/public sector constraints' };
      return { pass: true };
    },
  },

  // 5. Low-quality business
  {
    id: 'case_5_low_quality_dormant',
    name: 'Low-Quality / Dormant Business (Unverified, Invalid Phone, No Reviews)',
    description: 'Vague directory placeholder with disconnected number, no website, and zero customer signals.',
    lead: {
      placeId: 'place_unverified_trading',
      name: 'Quick Star General Trading',
      address: 'Corner of 4th & Main, Springfield, IL',
      phone: '000-000-0000',
      website: null,
      category: 'Trading',
      city: 'Springfield',
    },
    enrichment: {
      hasWebsite: false,
      websiteQuality: 'none',
      signals: [
        'No website URL registered in directory',
        'Phone number appears invalid or placeholder',
        'Zero ratings, reviews, or social presence discovered',
      ],
      summary: 'Quick Star General Trading appears to be a dormant or unverified directory stub without confirmed operations. Lead with: reachability and verification risks.',
    },
    assertions: (res) => {
      const channelConfLow = res.contactChannelConfidence <= 60;
      const isLowOrMedium = ['low', 'medium'].includes(res.estimatedCommercialPotential);
      if (!channelConfLow) return { pass: false, reason: `Expected contactChannelConfidence <= 60 for invalid phone, got ${res.contactChannelConfidence}` };
      if (!isLowOrMedium) return { pass: false, reason: `Expected low or medium potential for dormant entity, got ${res.estimatedCommercialPotential}` };
      return { pass: true };
    },
  },

  // 6. Business with strong social presence
  {
    id: 'case_6_strong_socials',
    name: 'Business with Strong Social Presence (Active Instagram/TikTok, No Website)',
    description: 'High-engagement dessert shop in Lahore, Pakistan with thousands of Instagram fans, order taking over WhatsApp, but no official website.',
    lead: {
      placeId: 'place_lahore_artisanal_bakes',
      name: 'Velvet Crumbs Artisanal Bakery',
      address: 'Gulberg III, Lahore, Punjab, Pakistan',
      phone: '+92 300 5551234',
      website: null,
      rating: 4.7,
      userRatingsTotal: 180,
      category: 'Bakery & Dessert Lounge',
      city: 'Lahore',
    },
    enrichment: {
      hasWebsite: false,
      websiteQuality: 'none',
      detectedSocials: ['Instagram', 'TikTok', 'WhatsApp'],
      signals: [
        'No official website domain registered',
        'Active social following on Instagram and TikTok with high customer comments',
        'Relies exclusively on WhatsApp direct messaging and phone calls for orders and inquiries',
      ],
      summary: 'Velvet Crumbs has a vibrant customer base and strong Instagram presence in Gulberg, Lahore, but lacks a centralized digital menu and order capture site. Lead with: automated WhatsApp menu ordering and eliminating DM friction.',
    },
    assertions: (res) => {
      const hasSocialOrWhatsApp = res.buyingTriggers.some((t) => t.toLowerCase().includes('social') || t.toLowerCase().includes('whatsapp') || t.toLowerCase().includes('ordering') || t.toLowerCase().includes('website'));
      const channelsIncludeWhatsApp = res.likelyContactChannels.some((c) => c.toLowerCase().includes('whatsapp') || c.toLowerCase().includes('phone'));
      if (!hasSocialOrWhatsApp) return { pass: false, reason: 'Expected buying trigger for social/WhatsApp/ordering dependency' };
      if (!channelsIncludeWhatsApp) return { pass: false, reason: 'Expected WhatsApp/Phone in likely contact channels' };
      return { pass: true };
    },
  },

  // 7. Business where decision maker is unknown
  {
    id: 'case_7_decision_maker_unknown',
    name: 'Business Where Decision Maker Is Unknown (Generic Directory Listing)',
    description: 'Medium local enterprise where executive management names are unlisted in public directories.',
    lead: {
      placeId: 'place_generic_distribution',
      name: 'Midwest Regional Logistics & Freight',
      address: '7700 Distribution Way, Columbus, OH 43228',
      phone: '+1 614-555-0988',
      website: 'http://midwestlogisticsfreight.com',
      category: 'Logistics Service',
      city: 'Columbus',
    },
    enrichment: {
      hasWebsite: true,
      websiteQuality: 'poor',
      sslStatus: 'http_only',
      mobileOptimizedHint: false,
      signals: [
        'Generic company website without executive leadership team page',
        'Insecure HTTP only connection',
      ],
      summary: 'Midwest Regional Logistics operates a basic corporate site with no executive directory listed. Lead with: security upgrade and quote calculator.',
    },
    assertions: (res) => {
      // Must not fabricate a specific personal human name (like "John Smith")
      const evidenceMentionsInferenceOrUnverified = res.decisionMakerEvidence.some((e) =>
        e.toLowerCase().includes('inferred') ||
        e.toLowerCase().includes('not directly') ||
        e.toLowerCase().includes('category') ||
        e.toLowerCase().includes('unverified') ||
        e.toLowerCase().includes('generic') ||
        e.toLowerCase().includes('role')
      );
      if (!evidenceMentionsInferenceOrUnverified) {
        return { pass: false, reason: 'Expected decisionMakerEvidence to state role is inferred or name unverified rather than hallucinated' };
      }
      return { pass: true };
    },
  },
];

async function runTestSuite() {
  console.log(`\n========================================================================`);
  console.log(` BUYER INTELLIGENCE AGENT — COMPREHENSIVE TEST SUITE`);
  console.log(` Running ${testCases.length} targeted test scenarios...`);
  console.log(`========================================================================\n`);

  let passed = 0;
  let failed = 0;

  for (let i = 0; i < testCases.length; i++) {
    const tc = testCases[i];
    process.stdout.write(`[Test ${i + 1}/${testCases.length}] ${tc.name}... `);

    try {
      const result = await runBuyerIntelligenceAgent(tc.lead, tc.enrichment);

      // Verify Schema Completeness
      if (!result.strongestSalesAngle || !result.likelyDecisionMakerRole || !result.buyingTriggers || !result.commercialProblems) {
        throw new Error('BuyerIntelligence output missing mandatory top-level properties');
      }

      const assertion = tc.assertions(result);

      if (assertion.pass) {
        console.log(`PASSED ✅`);
        console.log(`    Role: [${result.likelyDecisionMakerRole}] (${result.decisionMakerConfidence}% conf)`);
        console.log(`    Maturity: [${result.businessMaturity}] | Potential: [${result.estimatedCommercialPotential}] | Urgency: [${result.urgency}]`);
        console.log(`    Triggers: ${result.buyingTriggers.slice(0, 3).join(', ')}`);
        console.log(`    Sales Angle: "${result.strongestSalesAngle}"`);
        console.log(`    Evidence Claims: ${result.evidence.length} claims verified`);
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

runTestSuite().catch((err) => {
  console.error('Fatal test runner error:', err);
  process.exit(1);
});
