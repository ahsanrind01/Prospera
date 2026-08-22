import dotenv from 'dotenv';
import { runEnrichmentAgent } from '../agents/enrichment';
import { RawLeadData, EnrichmentOutput } from '../src/types';

dotenv.config();

interface GroundTruthEnrichmentTarget {
  id: string;
  name: string;
  category: string;
  city: string;
  website: string | null;
  targetType: 'static' | 'spa' | 'bot_protected' | 'dead_domain' | 'modern_high_quality' | 'ecommerce' | 'booking_site' | 'http_only';
  groundTruth: {
    hasWebsite: boolean;
    acceptableQualities: string[];
    sslStatus?: 'https' | 'http_only' | 'none';
    hasBookingOrPayment?: boolean;
    mobileOptimizedHint?: boolean;
  };
  notes: string;
}

const groundTruthTargets: GroundTruthEnrichmentTarget[] = [
  // 1. Simple Static HTML Site
  {
    id: 'enrich_001_static_sample',
    name: 'Example Domain Commercial',
    category: 'Internet Services',
    city: 'Los Angeles, CA',
    website: 'https://example.com',
    targetType: 'static',
    groundTruth: {
      hasWebsite: true,
      acceptableQualities: ['poor', 'decent', 'good'],
      sslStatus: 'https',
      hasBookingOrPayment: false,
      mobileOptimizedHint: true,
    },
    notes: 'Static informational HTML document with viewport and SSL',
  },

  // 2. Modern Client-Side SPA (React / Next.js)
  {
    id: 'enrich_002_spa_vercel',
    name: 'Vercel Web Platform',
    category: 'Cloud Software',
    city: 'San Francisco, CA',
    website: 'https://vercel.com',
    targetType: 'spa',
    groundTruth: {
      hasWebsite: true,
      acceptableQualities: ['good', 'excellent', 'decent'],
      sslStatus: 'https',
      mobileOptimizedHint: true,
    },
    notes: 'Modern Next.js client-side interactive web application',
  },

  // 3. Bot-Protected / Shielded Site
  {
    id: 'enrich_003_bot_protected',
    name: 'Cloudflare Shielded Business',
    category: 'Security Services',
    city: 'Austin, TX',
    website: 'https://cloudflare.com',
    targetType: 'bot_protected',
    groundTruth: {
      hasWebsite: true,
      acceptableQualities: ['good', 'excellent', 'decent'],
      sslStatus: 'https',
      mobileOptimizedHint: true,
    },
    notes: 'Enterprise site with WAF protection',
  },

  // 4. Dead / Expired Unreachable Domain
  {
    id: 'enrich_004_dead_domain',
    name: 'Expired Roofing Solutions',
    category: 'Roofing Contractor',
    city: 'Dallas, TX',
    website: 'http://thisdomainisdefinitelyunreachableanddead123456789.xyz',
    targetType: 'dead_domain',
    groundTruth: {
      hasWebsite: false,
      acceptableQualities: ['none', 'poor'],
      hasBookingOrPayment: false,
    },
    notes: 'Completely unresolvable DNS domain',
  },

  // 5. Modern High-Quality Commercial Site
  {
    id: 'enrich_005_modern_stripe',
    name: 'Stripe Payments',
    category: 'Financial Technology',
    city: 'San Francisco, CA',
    website: 'https://stripe.com',
    targetType: 'modern_high_quality',
    groundTruth: {
      hasWebsite: true,
      acceptableQualities: ['good', 'excellent'],
      sslStatus: 'https',
      hasBookingOrPayment: true,
      mobileOptimizedHint: true,
    },
    notes: 'State-of-the-art corporate financial website with payment capabilities',
  },

  // 6. E-Commerce Store
  {
    id: 'enrich_006_ecommerce_allbirds',
    name: 'Allbirds Footwear',
    category: 'Retail Apparel',
    city: 'San Francisco, CA',
    website: 'https://www.allbirds.com',
    targetType: 'ecommerce',
    groundTruth: {
      hasWebsite: true,
      acceptableQualities: ['good', 'excellent'],
      sslStatus: 'https',
      hasBookingOrPayment: true,
      mobileOptimizedHint: true,
    },
    notes: 'Shopify-powered e-commerce storefront with cart & checkout',
  },

  // 7. Booking & Appointment Site
  {
    id: 'enrich_007_booking_calendly',
    name: 'Calendly Scheduling',
    category: 'Business Productivity',
    city: 'Atlanta, GA',
    website: 'https://calendly.com',
    targetType: 'booking_site',
    groundTruth: {
      hasWebsite: true,
      acceptableQualities: ['good', 'excellent', 'decent'],
      sslStatus: 'https',
      hasBookingOrPayment: true,
      mobileOptimizedHint: true,
    },
    notes: 'Online appointment and schedule booking application',
  },

  // 8. No Website Lead (Local Walk-In Entity)
  {
    id: 'enrich_008_no_website',
    name: 'Don\'s Local Auto Repair',
    category: 'Mechanic',
    city: 'Austin, TX',
    website: null,
    targetType: 'dead_domain',
    groundTruth: {
      hasWebsite: false,
      acceptableQualities: ['none'],
      hasBookingOrPayment: false,
    },
    notes: 'Brick-and-mortar repair shop with zero web presence',
  },
];

interface FieldAccuracyResult {
  hasWebsiteMatch: boolean;
  qualityMatch: boolean;
  sslMatch: boolean;
  bookingMatch: boolean;
  mobileMatch: boolean;
  totalCheckedFields: number;
  matchedFields: number;
  accuracy: number;
}

interface TargetEvalReport {
  target: GroundTruthEnrichmentTarget;
  enrichment: EnrichmentOutput;
  fieldAccuracy: FieldAccuracyResult;
}

function evaluateTargetAccuracy(
  target: GroundTruthEnrichmentTarget,
  res: EnrichmentOutput
): FieldAccuracyResult {
  let matchedFields = 0;
  let totalCheckedFields = 0;

  // 1. Check hasWebsite
  totalCheckedFields++;
  const hasWebsiteMatch = res.hasWebsite === target.groundTruth.hasWebsite;
  if (hasWebsiteMatch) matchedFields++;

  // 2. Check websiteQuality
  totalCheckedFields++;
  const qualityMatch = target.groundTruth.acceptableQualities.includes(res.websiteQuality);
  if (qualityMatch) matchedFields++;

  // 3. Check sslStatus if specified
  let sslMatch = true;
  if (target.groundTruth.sslStatus !== undefined && res.sslStatus !== undefined) {
    totalCheckedFields++;
    sslMatch = res.sslStatus === target.groundTruth.sslStatus;
    if (sslMatch) matchedFields++;
  }

  // 4. Check hasBookingOrPayment if specified
  let bookingMatch = true;
  if (target.groundTruth.hasBookingOrPayment !== undefined && res.hasBookingOrPayment !== undefined) {
    totalCheckedFields++;
    bookingMatch = res.hasBookingOrPayment === target.groundTruth.hasBookingOrPayment;
    if (bookingMatch) matchedFields++;
  }

  // 5. Check mobileOptimizedHint if specified
  let mobileMatch = true;
  if (target.groundTruth.mobileOptimizedHint !== undefined && res.mobileOptimizedHint !== undefined) {
    totalCheckedFields++;
    mobileMatch = res.mobileOptimizedHint === target.groundTruth.mobileOptimizedHint;
    if (mobileMatch) matchedFields++;
  }

  const accuracy = totalCheckedFields > 0 ? (matchedFields / totalCheckedFields) * 100 : 0;

  return {
    hasWebsiteMatch,
    qualityMatch,
    sslMatch,
    bookingMatch,
    mobileMatch,
    totalCheckedFields,
    matchedFields,
    accuracy,
  };
}

async function runEnrichmentAccuracyHarness() {
  console.log(`\n========================================================================`);
  console.log(` PROSPERA ENRICHMENT AGENT — FACTUAL ACCURACY & GROUND TRUTH HARNESS`);
  console.log(` Evaluating ${groundTruthTargets.length} verified ground-truth web targets across archetypes...`);
  console.log(` Includes: Static HTML, React/Next SPA, Bot Protection, Dead Domains & Booking Sites`);
  console.log(`========================================================================\n`);

  const reports: TargetEvalReport[] = [];

  for (let i = 0; i < groundTruthTargets.length; i++) {
    const target = groundTruthTargets[i];
    process.stdout.write(`[${i + 1}/${groundTruthTargets.length}] Auditing: ${target.name} (${target.website || 'No URL'})... `);

    const lead: RawLeadData = {
      placeId: `eval_enrich_${target.id}`,
      name: target.name,
      address: `${target.city}`,
      phone: '+1 555-0100',
      website: target.website,
      category: target.category,
      city: target.city,
    };

    try {
      const enrichment = await runEnrichmentAgent(lead);
      const fieldAccuracy = evaluateTargetAccuracy(target, enrichment);

      reports.push({
        target,
        enrichment,
        fieldAccuracy,
      });

      console.log(`Accuracy: ${fieldAccuracy.accuracy.toFixed(0)}% (${fieldAccuracy.matchedFields}/${fieldAccuracy.totalCheckedFields} fields) | Quality: [${enrichment.websiteQuality.toUpperCase()}]`);
    } catch (err: any) {
      console.log(`ERROR (${err.message})`);
    }

    await new Promise((r) => setTimeout(r, 400));
  }

  // Aggregate Metrics
  const totalChecked = reports.reduce((sum, r) => sum + r.fieldAccuracy.totalCheckedFields, 0);
  const totalMatched = reports.reduce((sum, r) => sum + r.fieldAccuracy.matchedFields, 0);
  const overallAccuracy = totalChecked > 0 ? ((totalMatched / totalChecked) * 100).toFixed(1) : '0.0';

  console.log(`\n========================================================================`);
  console.log(` ENRICHMENT FACTUAL ACCURACY EVALUATION SUMMARY`);
  console.log(`========================================================================`);
  console.log(` Total Web Targets Evaluated:   ${reports.length}`);
  console.log(` Total Fields Audited:          ${totalChecked}`);
  console.log(` Fields Matching Ground Truth:  ${totalMatched} / ${totalChecked}`);
  console.log(` Aggregate Field-Level Accuracy: ${overallAccuracy}%`);
  console.log(`========================================================================\n`);

  console.log(`------------------------------------------------------------------------`);
  console.log(` TARGET-BY-TARGET ACCURACY REPORT`);
  console.log(`------------------------------------------------------------------------`);
  console.log(
    ` ${'Target Name'.padEnd(24)} | ${'Type'.padEnd(16)} | ${'Obs Quality'.padEnd(11)} | ${'SSL'.padEnd(8)} | ${'Accuracy'.padStart(9)}`
  );
  console.log(`------------------------------------------------------------------------`);

  for (const r of reports) {
    const name = r.target.name.length > 24 ? r.target.name.substring(0, 21) + '...' : r.target.name;
    const type = r.target.targetType;
    const obsQuality = r.enrichment.websiteQuality;
    const ssl = r.enrichment.sslStatus || 'none';
    const acc = r.fieldAccuracy.accuracy.toFixed(1) + '%';
    console.log(
      ` ${name.padEnd(24)} | ${type.padEnd(16)} | ${obsQuality.padEnd(11)} | ${ssl.padEnd(8)} | ${acc.padStart(9)}`
    );
  }
  console.log(`------------------------------------------------------------------------\n`);

  if (reports.length === 0 || totalChecked === 0 || parseFloat(overallAccuracy) < 75) {
    console.error(`[Enrichment Accuracy Test] Accuracy dropped below 75% threshold (${overallAccuracy}%)`);
    process.exit(1);
  }
}

runEnrichmentAccuracyHarness().catch((err) => {
  console.error('Fatal enrichment accuracy harness error:', err);
  process.exit(1);
});
