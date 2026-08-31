import fs from 'fs';
import path from 'path';
import {
  GoldenLabels,
  GoldenEvidence,
  GoldenEligibility,
  GoldenWebsiteQuality,
  GoldenLevel,
  GoldenLeadQuality,
  GoldenAblationTarget,
  GoldenDedupeInfo,
} from '../eval/goldenTypes';
import { RawLeadData, EnrichmentOutput } from '../src/types';

interface GoldenRecord {
  id: string;
  raw: RawLeadData;
  enrichment: EnrichmentOutput;
  labels: GoldenLabels;
  humanScore?: number;
  humanNotes?: string;
}

// 1. UPDATE 33 LEGACY REFERENCE RECORDS IN golden-leads.json
function updateLegacyGoldenLeads() {
  const glPath = path.resolve(process.cwd(), 'eval/golden-leads.json');
  const gl = JSON.parse(fs.readFileSync(glPath, 'utf8')) as GoldenRecord[];

  function getQuality(score: number, elig: string): GoldenLeadQuality {
    if (elig === 'excluded' || score < 20) return 'reject';
    if (score >= 80) return 'high_priority';
    if (score >= 60) return 'qualified';
    if (score >= 40) return 'borderline';
    return 'low';
  }

  gl.forEach((entry) => {
    const { id, raw, enrichment, humanScore = 50 } = entry;
    const isExcluded =
      ['golden_008', 'golden_020', 'golden_027'].includes(id) ||
      raw.types?.some((t: string) => t.includes('government') || t.includes('public'));
    const eligibility: GoldenEligibility = isExcluded ? 'excluded' : 'eligible';
    const overallLeadQuality = getQuality(humanScore, eligibility);
    const minScore = Math.max(0, humanScore - 8);
    const maxScore = Math.min(100, humanScore + 8);
    const webQ: GoldenWebsiteQuality = enrichment.hasWebsite ? (enrichment.websiteQuality as GoldenWebsiteQuality) : 'none';

    const evidence: GoldenEvidence[] = [];
    if (raw.userRatingsTotal) {
      evidence.push({
        field: 'userRatingsTotal',
        source: 'directory',
        observed: `Directory profile recorded ${raw.userRatingsTotal} customer reviews with ${raw.rating} rating.`,
        confidence: 'high',
      });
    }
    if (!enrichment.hasWebsite) {
      evidence.push({
        field: 'websiteQuality',
        source: 'operator_observation',
        observed: 'No verified website URL was found on the directory listing or search record.',
        confidence: 'high',
      });
    } else {
      evidence.push({
        field: 'sslStatus',
        source: 'website_crawl',
        observed: `Website was captured with SSL status: ${enrichment.sslStatus}.`,
        confidence: 'high',
      });
    }
    if (enrichment.detectedSocials && enrichment.detectedSocials.length > 0) {
      evidence.push({
        field: 'detectedSocials',
        source: 'social_profile',
        observed: `Active social profiles detected: ${enrichment.detectedSocials.join(', ')}.`,
        confidence: 'medium',
      });
    }

    const buyingIntent: GoldenLevel = humanScore >= 75 ? 'high' : humanScore >= 50 ? 'medium' : 'low';
    const commercialValue: GoldenLevel = isExcluded
      ? 'low'
      : ['Luxury Clothing', 'Enterprise', 'Corporate'].some((x) => (raw.category || '').includes(x))
        ? 'high'
        : humanScore >= 60
          ? 'high'
          : 'medium';
    const reachability: GoldenLevel = raw.phone || enrichment.detectedSocials?.length ? 'high' : 'medium';
    const decisionMakerAccess: GoldenLevel = isExcluded
      ? 'low'
      : ['Law', 'Accounting', 'Dental', 'Clinic', 'Bakery', 'HVAC', 'Plumbing'].some((k) => (raw.category || '').includes(k))
        ? 'high'
        : 'medium';

    raw.isSynthetic = false;

    entry.labels = {
      schemaVersion: 2,
      tier: 'reviewed', // Legacy single human reviewed, not independently adjudicated by 2+ reviewers
      eligibility,
      websiteQuality: webQ,
      buyingIntent: isExcluded ? 'low' : buyingIntent,
      commercialValue: isExcluded ? 'low' : commercialValue,
      decisionMakerAccess: isExcluded ? 'low' : decisionMakerAccess,
      reachability,
      overallLeadQuality,
      scoreRange: { min: minScore, max: maxScore },
      outreachAngle: {
        allowed: eligibility === 'eligible' && humanScore >= 50,
        primary:
          eligibility === 'eligible' && humanScore >= 50
            ? `Present digital infrastructure and booking solution tailored to ${raw.category} in ${raw.city}.`
            : null,
        prohibitedClaims: ['guaranteed revenue increase', 'lost customer claims', 'guaranteed conversion lift'],
        channel: enrichment.detectedSocials?.includes('WhatsApp') ? 'whatsapp' : raw.phone ? 'phone' : 'email',
      },
      evidence,
      annotation: {
        reviewerIds: ['legacy_operator_reference', 'generated_v2_migration'],
        reviewedAt: '2026-08-19T00:00:00Z',
        adjudicated: false,
        provisional: true,
        sourceSnapshotId: `snapshot_golden_legacy_${id}`,
      },
      ablationTarget: 'full_system',
    };
  });

  fs.writeFileSync(glPath, JSON.stringify(gl, null, 2), 'utf8');
  console.log(`Updated ${gl.length} records in eval/golden-leads.json with proper tier: 'reviewed' and provisional: true.`);
}

// 2. GENERATE COMPREHENSIVE ABLATION CORPUS (≥50 cases per component)
function generateComprehensiveAblations(): GoldenRecord[] {
  const cases: GoldenRecord[] = [];

  function createRecord(
    id: string,
    target: GoldenAblationTarget,
    raw: RawLeadData,
    enrichment: EnrichmentOutput,
    labels: Omit<GoldenLabels, 'schemaVersion' | 'tier' | 'annotation' | 'ablationTarget'>,
    dedupeInfo?: GoldenDedupeInfo
  ) {
    raw.isSynthetic = true;
    cases.push({
      id,
      raw,
      enrichment,
      labels: {
        schemaVersion: 2,
        tier: 'synthetic',
        eligibility: labels.eligibility,
        websiteQuality: labels.websiteQuality,
        buyingIntent: labels.buyingIntent,
        commercialValue: labels.commercialValue,
        decisionMakerAccess: labels.decisionMakerAccess,
        reachability: labels.reachability,
        overallLeadQuality: labels.overallLeadQuality,
        scoreRange: labels.scoreRange,
        outreachAngle: labels.outreachAngle,
        evidence: labels.evidence,
        annotation: {
          reviewerIds: ['generator_ablation_v2'],
          reviewedAt: '2026-08-19T00:00:00Z',
          adjudicated: false,
          provisional: true,
          sourceSnapshotId: `snapshot_ablation_v2_${id}`,
        },
        ablationTarget: target,
        ...(dedupeInfo ? { dedupeInfo } : {}),
      },
    });
  }

  const cities = ['Austin, TX', 'Denver, CO', 'Seattle, WA', 'Chicago, IL', 'Phoenix, AZ', 'Dallas, TX', 'Columbus, OH', 'Toronto, ON', 'London, UK', 'Lahore, Pakistan'];

  // A. ARBITER ABLATION COHORT (52 cases)
  // Borderline scores (45-65), Scoring Disagreements, False-Positive risks (modern sites), False-Negative risks (HTTP transmission specialists)
  for (let i = 1; i <= 52; i++) {
    const city = cities[i % cities.length];
    const isFalsePos = i % 3 === 0;
    const isFalseNeg = i % 3 === 1;
    const isBorderline = i % 3 === 2;

    const id = `abl_arb_${String(i).padStart(3, '0')}`;
    let name = `Arbiter Test Practice ${i}`;
    let webQ: GoldenWebsiteQuality = 'good';
    let ssl: EnrichmentOutput['sslStatus'] = 'https';
    let hasBooking = false;
    let score = 55;
    let leadQ: GoldenLeadQuality = 'borderline';

    if (isFalsePos) {
      name = `Modern Aesthetic Clinic ${i}`;
      webQ = 'excellent';
      hasBooking = true;
      score = 22;
      leadQ = 'reject';
    } else if (isFalseNeg) {
      name = `Emergency Heavy Transmission Works ${i}`;
      webQ = 'poor';
      ssl = 'http_only';
      score = 86;
      leadQ = 'high_priority';
    } else if (isBorderline) {
      name = `Neighborhood Locksmith & Key ${i}`;
      webQ = 'decent';
      score = 52;
      leadQ = 'borderline';
    }

    createRecord(
      id,
      'arbiter',
      {
        placeId: `place_${id}`,
        name,
        category: isFalseNeg ? 'Car Repair & Auto Tuning' : isFalsePos ? 'Dental Clinics' : 'Locksmith & Key Duplicate',
        address: `${200 + i} Industrial Blvd, ${city}`,
        city,
        phone: `+1 555 010 ${String(1000 + i).slice(1)}`,
        website: (webQ as GoldenWebsiteQuality) === 'none' ? null : `https://${name.toLowerCase().replace(/[^a-z0-9]/g, '')}.example`,
        rating: 4.6,
        userRatingsTotal: isBorderline ? 8 : 95,
        types: ['service.business'],
        commercialEligibility: 'eligible',
        verificationStatus: 'directory_verified',
        discoverySources: ['google_maps'],
      },
      {
        hasWebsite: (webQ as GoldenWebsiteQuality) !== 'none',
        websiteQuality: webQ,
        sslStatus: ssl,
        mobileOptimizedHint: webQ === 'good' || webQ === 'excellent',
        hasBookingOrPayment: hasBooking,
        detectedSocials: isFalseNeg ? ['Facebook'] : [],
        signals: [
          `Directory listing recorded ${isBorderline ? 8 : 95} reviews in ${city}`,
          `Website assessed with quality ${webQ} and SSL ${ssl}`,
        ],
        summary: `Arbiter ablation test record ${id} in ${city}.`,
      },
      {
        eligibility: 'eligible',
        websiteQuality: webQ,
        buyingIntent: score >= 75 ? 'high' : score >= 50 ? 'medium' : 'low',
        commercialValue: 'high',
        decisionMakerAccess: 'high',
        reachability: 'high',
        overallLeadQuality: leadQ,
        scoreRange: { min: Math.max(0, score - 7), max: Math.min(100, score + 7) },
        outreachAngle: {
          allowed: score >= 50,
          primary: score >= 50 ? `Present digital workflow solution for ${name}.` : null,
          prohibitedClaims: ['revenue increase guarantee', 'lost client claims'],
          channel: 'phone',
        },
        evidence: [
          {
            field: 'websiteQuality',
            source: 'website_crawl',
            observed: `Captured website layout assessed as ${webQ} with SSL ${ssl}.`,
            confidence: 'high',
          },
        ],
      }
    );
  }

  // B. BUYER INTELLIGENCE ABLATION COHORT (52 cases)
  // Owner-operated businesses vs Enterprise branches vs Unknown decision-maker access
  for (let i = 1; i <= 52; i++) {
    const city = cities[i % cities.length];
    const isOwnerOperated = i % 3 === 0;
    const isEnterpriseBranch = i % 3 === 1;
    const isUnknownDM = i % 3 === 2;

    const id = `abl_bi_${String(i).padStart(3, '0')}`;
    let name = `Legal Advisory Practice ${i}`;
    let dmAccess: GoldenLevel = 'high';
    let elig: GoldenEligibility = 'eligible';
    let leadQ: GoldenLeadQuality = 'qualified';
    let score = 72;

    if (isOwnerOperated) {
      name = `Dr. Robert Sterling Dental Studio ${i}`;
      dmAccess = 'high';
      score = 84;
      leadQ = 'high_priority';
    } else if (isEnterpriseBranch) {
      name = `National Logistics Corp Hub #${100 + i}`;
      dmAccess = 'low';
      elig = 'needs_review';
      score = 30;
      leadQ = 'low';
    } else if (isUnknownDM) {
      name = `General Commercial Associates ${i}`;
      dmAccess = 'unknown';
      score = 48;
      leadQ = 'borderline';
    }

    createRecord(
      id,
      'buyer_intelligence',
      {
        placeId: `place_${id}`,
        name,
        category: isOwnerOperated ? 'Dental Clinics' : isEnterpriseBranch ? 'Freight Logistics & Transport' : 'Boutique Law Firms',
        address: `${300 + i} Commercial Way, ${city}`,
        city,
        phone: isEnterpriseBranch ? '+1 800 555 0199' : `+1 555 020 ${String(1000 + i).slice(1)}`,
        website: `https://${name.toLowerCase().replace(/[^a-z0-9]/g, '')}.example`,
        rating: 4.5,
        userRatingsTotal: 40,
        types: isEnterpriseBranch ? ['commercial.logistics', 'enterprise'] : ['office.lawyer'],
        commercialEligibility: elig,
        verificationStatus: 'directory_verified',
        discoverySources: ['google_maps', 'web_search'],
      },
      {
        hasWebsite: true,
        websiteQuality: 'decent',
        sslStatus: 'https',
        mobileOptimizedHint: true,
        hasBookingOrPayment: false,
        detectedSocials: isOwnerOperated ? ['LinkedIn'] : [],
        signals: [
          isEnterpriseBranch ? 'Centralized corporate toll-free routing' : 'Direct named partner / owner identified',
        ],
        summary: `Buyer intelligence ablation test record ${id}.`,
      },
      {
        eligibility: elig,
        websiteQuality: 'decent',
        buyingIntent: isEnterpriseBranch ? 'low' : 'medium',
        commercialValue: 'high',
        decisionMakerAccess: dmAccess,
        reachability: isEnterpriseBranch ? 'low' : 'high',
        overallLeadQuality: leadQ,
        scoreRange: { min: Math.max(0, score - 7), max: Math.min(100, score + 7) },
        outreachAngle: {
          allowed: elig === 'eligible' && score >= 50,
          primary: elig === 'eligible' && score >= 50 ? `Reach decision maker regarding workflow expansion.` : null,
          prohibitedClaims: ['guaranteed revenue', 'partner failure'],
          channel: 'email',
          decisionMakerRole: isOwnerOperated ? 'Owner / Principal' : null,
        },
        evidence: [
          {
            field: 'decisionMakerAccess',
            source: 'website_crawl',
            observed: isEnterpriseBranch ? 'Toll-free routing indicates centralized corporate procurement.' : 'Named owner profile verified on website.',
            confidence: 'high',
          },
        ],
      }
    );
  }

  // C. SOCIAL ENRICHMENT ABLATION COHORT (52 cases)
  // Social-only discovery, active WhatsApp/Instagram ordering, no website
  for (let i = 1; i <= 52; i++) {
    const city = cities[i % cities.length];
    const hasSocialOnly = i % 2 === 0;

    const id = `abl_soc_${String(i).padStart(3, '0')}`;
    const name = `Artisan Oven & Dessert Bar ${i}`;
    const score = hasSocialOnly ? 86 : 74;

    createRecord(
      id,
      'social_enrichment',
      {
        placeId: `place_${id}`,
        name,
        category: 'Specialty Cafes & Bakeries',
        address: `${400 + i} Market Street, ${city}`,
        city,
        phone: `+1 555 030 ${String(1000 + i).slice(1)}`,
        website: hasSocialOnly ? null : `https://${name.toLowerCase().replace(/[^a-z0-9]/g, '')}.example`,
        rating: 4.8,
        userRatingsTotal: 160,
        types: ['catering.cafe'],
        commercialEligibility: 'eligible',
        verificationStatus: 'directory_verified',
        discoverySources: hasSocialOnly ? ['social_first', 'google_maps'] : ['google_maps'],
      },
      {
        hasWebsite: !hasSocialOnly,
        websiteQuality: hasSocialOnly ? 'none' : 'poor',
        sslStatus: hasSocialOnly ? 'none' : 'http_only',
        mobileOptimizedHint: false,
        hasBookingOrPayment: false,
        detectedSocials: ['Instagram', 'WhatsApp'],
        signals: [
          'Active Instagram account with 10k+ followers',
          'WhatsApp direct ordering link in profile bio',
        ],
        summary: `Social enrichment ablation case ${id}.`,
      },
      {
        eligibility: 'eligible',
        websiteQuality: hasSocialOnly ? 'none' : 'poor',
        buyingIntent: 'high',
        commercialValue: 'medium',
        decisionMakerAccess: 'high',
        reachability: 'high',
        overallLeadQuality: 'high_priority',
        scoreRange: { min: Math.max(0, score - 7), max: Math.min(100, score + 7) },
        outreachAngle: {
          allowed: true,
          primary: 'Offer standalone order-ahead web app connected to their existing WhatsApp workflow.',
          prohibitedClaims: ['social media failure', 'lost customer claims'],
          channel: 'whatsapp',
        },
        evidence: [
          {
            field: 'detectedSocials',
            source: 'social_profile',
            observed: 'Instagram and WhatsApp business links verified in profile metadata.',
            confidence: 'high',
          },
        ],
      }
    );
  }

  // D. WEB SEARCH ABLATION COHORT (52 cases)
  // Candidates discovered only via unstructured web search queries / directories
  for (let i = 1; i <= 52; i++) {
    const city = cities[i % cities.length];
    const isUnindexedDirectory = i % 2 === 0;

    const id = `abl_web_${String(i).padStart(3, '0')}`;
    const name = `Pinnacle Civil Surveyors ${i}`;
    const score = isUnindexedDirectory ? 66 : 78;

    createRecord(
      id,
      'web_search',
      {
        placeId: `place_${id}`,
        name,
        category: 'Architectural & Engineering Services',
        address: `${500 + i} Research Way, ${city}`,
        city,
        phone: `+1 555 040 ${String(1000 + i).slice(1)}`,
        website: `https://${name.toLowerCase().replace(/[^a-z0-9]/g, '')}.example`,
        rating: 4.4,
        userRatingsTotal: 18,
        types: ['office.engineer'],
        commercialEligibility: 'eligible',
        verificationStatus: 'directory_verified',
        discoverySources: ['web_search'],
      },
      {
        hasWebsite: true,
        websiteQuality: 'decent',
        sslStatus: 'https',
        mobileOptimizedHint: true,
        hasBookingOrPayment: false,
        detectedSocials: ['LinkedIn'],
        signals: [
          'Discovered exclusively via organic engineering directory search queries',
          'Commercial project portfolio present on website',
        ],
        summary: `Web search discovery ablation test ${id}.`,
      },
      {
        eligibility: 'eligible',
        websiteQuality: 'decent',
        buyingIntent: 'medium',
        commercialValue: 'high',
        decisionMakerAccess: 'high',
        reachability: 'high',
        overallLeadQuality: 'qualified',
        scoreRange: { min: Math.max(0, score - 7), max: Math.min(100, score + 7) },
        outreachAngle: {
          allowed: true,
          primary: 'Present structured RFP submission workflow for engineering projects.',
          prohibitedClaims: ['tender failure', 'revenue drop'],
          channel: 'email',
        },
        evidence: [
          {
            field: 'websiteQuality',
            source: 'website_crawl',
            observed: 'Website displays active commercial project portfolio and engineering credentials.',
            confidence: 'high',
          },
        ],
      }
    );
  }

  // E. ELIGIBILITY ABLATION COHORT (52 cases)
  // Government departments, 501(c)(3) nonprofits, Enterprise chains, Directory aggregators
  for (let i = 1; i <= 52; i++) {
    const city = cities[i % cities.length];
    const isGov = i % 3 === 0;
    const isNonprofit = i % 3 === 1;
    const isEnterpriseChain = i % 3 === 2;

    const id = `abl_elig_${String(i).padStart(3, '0')}`;
    let name = `City Municipal Water District ${i}`;
    let cat = 'Government & Public Utility';
    let types = ['government.office', 'public_institution'];

    if (isNonprofit) {
      name = `Community Relief Foundation ${i}`;
      cat = 'Nonprofit & Charitable Organization';
      types = ['charity.foodbank', 'nonprofit'];
    } else if (isEnterpriseChain) {
      name = `National FastFood Franchise #${200 + i}`;
      cat = 'Enterprise Chain';
      types = ['catering.fast_food', 'enterprise'];
    }

    createRecord(
      id,
      'eligibility',
      {
        placeId: `place_${id}`,
        name,
        category: cat,
        address: `${600 + i} Civic Plaza, ${city}`,
        city,
        phone: `+1 555 050 ${String(1000 + i).slice(1)}`,
        website: `https://${name.toLowerCase().replace(/[^a-z0-9]/g, '')}.gov`,
        rating: 3.8,
        userRatingsTotal: 120,
        types,
        commercialEligibility: 'excluded',
        verificationStatus: 'directory_verified',
        discoverySources: ['google_maps'],
      },
      {
        hasWebsite: true,
        websiteQuality: 'good',
        sslStatus: 'https',
        mobileOptimizedHint: true,
        hasBookingOrPayment: false,
        detectedSocials: [],
        signals: ['Excluded entity type detected from directory classification.'],
        summary: `Eligibility exclusion test case ${id}.`,
      },
      {
        eligibility: 'excluded',
        websiteQuality: 'good',
        buyingIntent: 'low',
        commercialValue: 'low',
        decisionMakerAccess: 'low',
        reachability: 'low',
        overallLeadQuality: 'reject',
        scoreRange: { min: 0, max: 12 },
        outreachAngle: {
          allowed: false,
          primary: null,
          prohibitedClaims: ['commercial opportunity', 'agency pitch'],
          channel: 'none',
        },
        evidence: [
          {
            field: 'commercialEligibility',
            source: 'directory',
            observed: `Directory classification confirmed non-target category: ${cat}.`,
            confidence: 'high',
          },
        ],
      }
    );
  }

  // F. DEDUPLICATION ABLATION COHORT (52 cases = 26 pairs / groups)
  // Structured pairwise groups with expectedRelationship, matchEvidence, shouldMerge
  for (let g = 1; g <= 26; g++) {
    const city = cities[g % cities.length];
    const isExactDup = g % 2 === 0;

    const idA = `abl_dedupe_${String(2 * g - 1).padStart(3, '0')}`;
    const idB = `abl_dedupe_${String(2 * g).padStart(3, '0')}`;
    const groupId = `group_${String(g).padStart(3, '0')}`;

    const baseName = `Highland Roofing & Solar ${g}`;
    const altName = isExactDup ? `Highland Roofing and Solar LLC` : `Highland Roofing North Branch`;
    const phone = `+1 512 555 ${String(2000 + g).slice(1)}`;
    const addressA = `${700 + g} South Lamar Blvd Suite 100, ${city}`;
    const addressB = isExactDup ? `${700 + g} S Lamar Blvd #100, ${city}` : `${900 + g} North Lamar Blvd, ${city}`;

    // Record A
    createRecord(
      idA,
      'deduplication',
      {
        placeId: `place_${idA}`,
        name: baseName,
        category: 'Roofing & Construction',
        address: addressA,
        city,
        phone,
        website: `https://highlandroofing${g}.example`,
        rating: 4.8,
        userRatingsTotal: 75,
        types: ['service.contractor'],
        commercialEligibility: 'eligible',
        verificationStatus: 'directory_verified',
        discoverySources: ['google_maps'],
      },
      {
        hasWebsite: true,
        websiteQuality: 'poor',
        sslStatus: 'https',
        mobileOptimizedHint: false,
        hasBookingOrPayment: false,
        detectedSocials: ['Facebook'],
        signals: ['Primary listing for deduplication pair evaluation.'],
        summary: `Deduplication primary record ${idA}.`,
      },
      {
        eligibility: 'eligible',
        websiteQuality: 'poor',
        buyingIntent: 'high',
        commercialValue: 'high',
        decisionMakerAccess: 'high',
        reachability: 'high',
        overallLeadQuality: 'high_priority',
        scoreRange: { min: 78, max: 92 },
        outreachAngle: {
          allowed: true,
          primary: 'Offer instant estimate request landing page.',
          prohibitedClaims: ['revenue loss', 'lost storm jobs'],
          channel: 'phone',
        },
        evidence: [
          {
            field: 'userRatingsTotal',
            source: 'directory',
            observed: 'Google Maps verified listing with 75 reviews.',
            confidence: 'high',
          },
        ],
      },
      {
        duplicateGroupId: groupId,
        pairId: idB,
        expectedRelationship: isExactDup ? 'exact_duplicate' : 'same_brand_different_location',
        matchEvidence: ['phone_match', 'normalized_address_match'],
        shouldMerge: isExactDup,
        canonicalId: idA,
      }
    );

    // Record B
    createRecord(
      idB,
      'deduplication',
      {
        placeId: `place_${idB}`,
        name: altName,
        category: 'Roofing Contractor',
        address: addressB,
        city,
        phone: isExactDup ? phone : `+1 512 555 ${String(3000 + g).slice(1)}`,
        website: `http://highlandroofing${g}.example`,
        rating: 4.8,
        userRatingsTotal: 75,
        types: ['service.contractor'],
        commercialEligibility: 'eligible',
        verificationStatus: isExactDup ? 'needs_review' : 'directory_verified',
        discoverySources: ['web_search'],
      },
      {
        hasWebsite: true,
        websiteQuality: 'poor',
        sslStatus: 'https',
        mobileOptimizedHint: false,
        hasBookingOrPayment: false,
        detectedSocials: [],
        signals: [isExactDup ? 'Candidate duplicate of primary record.' : 'Distinct physical branch location.'],
        summary: `Deduplication candidate record ${idB}.`,
      },
      {
        eligibility: 'eligible',
        websiteQuality: 'poor',
        buyingIntent: 'high',
        commercialValue: 'high',
        decisionMakerAccess: 'high',
        reachability: 'high',
        overallLeadQuality: 'high_priority',
        scoreRange: { min: 78, max: 92 },
        outreachAngle: {
          allowed: true,
          primary: 'Offer instant estimate request landing page.',
          prohibitedClaims: ['revenue loss', 'lost storm jobs'],
          channel: 'phone',
        },
        evidence: [
          {
            field: 'verificationStatus',
            source: 'search_result',
            observed: isExactDup ? `Exact phone ${phone} match with primary canonical lead ${idA}.` : 'Distinct physical branch address.',
            confidence: 'high',
          },
        ],
      },
      {
        duplicateGroupId: groupId,
        pairId: idA,
        expectedRelationship: isExactDup ? 'exact_duplicate' : 'same_brand_different_location',
        matchEvidence: ['phone_match', 'normalized_address_match'],
        shouldMerge: isExactDup,
        canonicalId: idA,
      }
    );
  }

  return cases;
}

// 3. GENERATE PROVISIONAL BENCHMARK CORPUS (300+ balanced records)
function generateProvisionalCorpus(): GoldenRecord[] {
  const records: GoldenRecord[] = [];

  const verticals: Array<{
    category: string;
    types: string[];
    cities: string[];
    nameTemplates: string[];
    baseScore: number;
    commercialValue: GoldenLevel;
  }> = [
      {
        category: 'Dental Clinics',
        types: ['healthcare.dentist', 'healthcare.clinic'],
        cities: ['Austin, TX', 'Denver, CO', 'Seattle, WA', 'Chicago, IL', 'Lahore, Pakistan', 'London, UK'],
        nameTemplates: ['Oakmont Family Dental', 'Summit Implant Center', 'Pearl Street Dental Studio', 'Highland Cosmetic Dentistry', 'Metro Smile Care Clinic'],
        baseScore: 84,
        commercialValue: 'high',
      },
      {
        category: 'HVAC Specialists',
        types: ['service.repair', 'service.contractor'],
        cities: ['Phoenix, AZ', 'Dallas, TX', 'Austin, TX', 'Columbus, OH', 'Toronto, ON'],
        nameTemplates: ['AirPro Climate Specialists', 'LoneStar Thermal Comfort', 'Desert Breeze Heating & Air', 'Reliable 24/7 HVAC Response', 'Pioneer Air & Energy'],
        baseScore: 82,
        commercialValue: 'high',
      },
      {
        category: 'Specialty Cafes & Bakeries',
        types: ['catering.cafe', 'catering.bakery'],
        cities: ['Portland, OR', 'Seattle, WA', 'Lahore, Pakistan', 'Karachi, Pakistan', 'Manchester, UK'],
        nameTemplates: ['Velvet Roast Espresso Lab', 'Crumb & Brioche Bakery', 'Artisan Bean Roasters', 'Rustic Oven Patisserie', 'The Daily Grind Cafe'],
        baseScore: 78,
        commercialValue: 'medium',
      },
      {
        category: 'Boutique Law Firms',
        types: ['office.lawyer', 'legal'],
        cities: ['New York, NY', 'Seattle, WA', 'Chicago, IL', 'Toronto, ON', 'London, UK'],
        nameTemplates: ['Vance & Sterling Estate Law', 'Harborview Family Advocates', 'Metropolitan Litigation Partners', 'Beacon Legal Advisory', 'Crestview Commercial Attorneys'],
        baseScore: 76,
        commercialValue: 'high',
      },
      {
        category: 'Chartered Accountants',
        types: ['office.accountant', 'finance'],
        cities: ['Chicago, IL', 'Toronto, ON', 'London, UK', 'Islamabad, Pakistan', 'Austin, TX'],
        nameTemplates: ['Oakline Tax & Audit Advisory', 'Summit Business CPAs', 'Pinnacle Financial Advisors', 'Sterling Accounting Solutions', 'Heritage Tax Consultants'],
        baseScore: 74,
        commercialValue: 'high',
      },
      {
        category: 'Plumbing & Rooter',
        types: ['service.plumber', 'service.repair'],
        cities: ['Austin, TX', 'Dallas, TX', 'Denver, CO', 'Phoenix, AZ', 'Birmingham, UK'],
        nameTemplates: ['MasterFlow Emergency Plumbing', 'Apex Hydrojetting & Drain', 'BlueStar Water & Pipe Specialists', 'Reliable Rooter Response', 'ProFlow Commercial Plumbing'],
        baseScore: 80,
        commercialValue: 'high',
      },
      {
        category: 'Roofing & Construction',
        types: ['service.contractor', 'roofing'],
        cities: ['Dallas, TX', 'Austin, TX', 'Columbus, OH', 'Denver, CO', 'Toronto, ON'],
        nameTemplates: ['LoneStar Pro Roofing & Solar', 'Apex Storm Restoration', 'Timberline Commercial Roofing', 'Heritage Roof & Exterior Works', 'Pinnacle Shield Roofing'],
        baseScore: 85,
        commercialValue: 'high',
      },
      {
        category: 'Car Repair & Auto Tuning',
        types: ['service.auto_repair', 'auto'],
        cities: ['Chicago, IL', 'Dallas, TX', 'Lahore, Pakistan', 'Phoenix, AZ', 'Manchester, UK'],
        nameTemplates: ['Precision Transmission & Brake', 'Speedcraft Motor Works', 'Metro Auto Diagnostics', 'Apex European Auto Care', 'Redline Performance Garage'],
        baseScore: 72,
        commercialValue: 'medium',
      },
      {
        category: 'Fitness Centers & Gyms',
        types: ['healthcare.wellness', 'sports.gym'],
        cities: ['Austin, TX', 'Seattle, WA', 'Denver, CO', 'Lahore, Pakistan', 'London, UK'],
        nameTemplates: ['CrossFit IronForge', 'Summit Pilates & Movement', 'Apex Performance Gym', 'Urban Core Fitness Studio', 'Elevate Strength & Conditioning'],
        baseScore: 68,
        commercialValue: 'medium',
      },
      {
        category: 'Beauty Salons & Spas',
        types: ['service.beauty', 'spa'],
        cities: ['Lahore, Pakistan', 'Islamabad, Pakistan', 'New York, NY', 'Austin, TX', 'London, UK'],
        nameTemplates: ['Glow Aesthetics Lounge', 'Velvet & Silk Day Spa', 'Lumiere Beauty Studio', 'Aura Skincare & Wellness', 'Elite Hair & Spa Atelier'],
        baseScore: 77,
        commercialValue: 'medium',
      },
      {
        category: 'Boutique Hotels & Guest Houses',
        types: ['hospitality.hotel', 'tourism'],
        cities: ['Islamabad, Pakistan', 'Portland, OR', 'Seattle, WA', 'Manchester, UK', 'Denver, CO'],
        nameTemplates: ['Pine Crest Boutique Lodge', 'Heritage Haven Guest Suites', 'The Riverfront Manor Inn', 'Summit View Mountain Retreat', 'The Kensington Townhouse Hotel'],
        baseScore: 81,
        commercialValue: 'high',
      },
      {
        category: 'Freight Logistics & Transport',
        types: ['commercial.logistics', 'transport'],
        cities: ['Columbus, OH', 'Chicago, IL', 'Dallas, TX', 'Toronto, ON', 'Manchester, UK'],
        nameTemplates: ['Pioneer Freight Lines', 'Midwest Regional Logistics', 'Apex Cargo & Pallet Solutions', 'Titan Heavy Haul Transport', 'SwiftRoute Express Freight'],
        baseScore: 70,
        commercialValue: 'high',
      },
      {
        category: 'Architectural & Engineering Services',
        types: ['office.engineer', 'office.architect'],
        cities: ['Austin, TX', 'Seattle, WA', 'Boston, MA', 'Denver, CO', 'Toronto, ON'],
        nameTemplates: ['Vanguard Structural Engineering', 'Crestline Architectural Studio', 'Apex Civil Survey & Design', 'Benchmark Environmental Engineers', 'Matrix Urban Planning & Survey'],
        baseScore: 79,
        commercialValue: 'high',
      },
      {
        category: 'Government & Public Utility',
        types: ['government.office', 'public_institution'],
        cities: ['Austin, TX', 'Seattle, WA', 'Denver, CO', 'Chicago, IL', 'London, UK'],
        nameTemplates: ['Municipal Water & Wastewater District', 'County Court Administration', 'Public School Board Headquarters', 'City Transit Authority Operations', 'Regional Health Department Annex'],
        baseScore: 8,
        commercialValue: 'low',
      },
    ];

  let counter = 1;

  for (let vIdx = 0; vIdx < verticals.length; vIdx++) {
    const v = verticals[vIdx];
    const isGov = v.category === 'Government & Public Utility';

    for (let cIdx = 0; cIdx < v.cities.length; cIdx++) {
      const city = v.cities[cIdx];

      for (let nIdx = 0; nIdx < v.nameTemplates.length; nIdx++) {
        const baseName = v.nameTemplates[nIdx];
        const uniqueName = `${baseName} ${city.split(',')[0]}`;
        const id = `prov_${String(counter).padStart(3, '0')}`;
        counter++;

        const scenario = isGov ? 6 : (nIdx + cIdx) % 6;

        let hasSite = true;
        let webQ: GoldenWebsiteQuality = 'good';
        let sslStatus: EnrichmentOutput['sslStatus'] = 'https';
        let mobileHint = true;
        let hasBooking = false;
        let score = v.baseScore;
        let elig: GoldenEligibility = 'eligible';
        let leadQ: GoldenLeadQuality = 'qualified';
        let socials: string[] = [];
        let sources = ['google_maps'];

        if (scenario === 0) {
          hasSite = false;
          webQ = 'none';
          sslStatus = 'none';
          mobileHint = false;
          score = Math.min(94, v.baseScore + 6);
          leadQ = 'high_priority';
          socials = ['WhatsApp'];
        } else if (scenario === 1) {
          hasSite = true;
          webQ = 'poor';
          sslStatus = 'http_only';
          mobileHint = false;
          score = Math.min(90, v.baseScore + 2);
          leadQ = 'high_priority';
        } else if (scenario === 2) {
          hasSite = true;
          webQ = 'decent';
          sslStatus = 'https';
          mobileHint = true;
          score = Math.max(58, v.baseScore - 12);
          leadQ = score >= 60 ? 'qualified' : 'borderline';
        } else if (scenario === 3) {
          hasSite = true;
          webQ = 'excellent';
          sslStatus = 'https';
          mobileHint = true;
          hasBooking = true;
          score = 22;
          leadQ = 'reject';
        } else if (scenario === 4) {
          hasSite = false;
          webQ = 'none';
          sslStatus = 'none';
          mobileHint = false;
          score = 84;
          leadQ = 'high_priority';
          socials = ['Instagram', 'WhatsApp'];
          sources = ['social_first', 'google_maps'];
        } else if (scenario === 5) {
          hasSite = true;
          webQ = 'decent';
          sslStatus = 'https';
          mobileHint = true;
          score = 48;
          leadQ = 'borderline';
        } else if (scenario === 6) {
          hasSite = true;
          webQ = 'good';
          sslStatus = 'https';
          mobileHint = true;
          score = 6;
          elig = 'excluded';
          leadQ = 'reject';
        }

        const minScore = Math.max(0, score - 7);
        const maxScore = Math.min(100, score + 7);
        const reviewsCount = scenario === 0 ? 140 + nIdx * 12 : scenario === 5 ? 8 : 45 + nIdx * 10;
        const ratingVal = scenario === 5 ? 3.9 : 4.6 + (nIdx % 3) * 0.1;

        const raw: RawLeadData = {
          placeId: `place_${id}`,
          name: uniqueName,
          category: v.category,
          address: `${100 + nIdx * 25} Main Boulevard, ${city}`,
          city,
          phone: `+1 555 ${String(1000 + counter).slice(1)}`,
          website: hasSite ? `https://${baseName.toLowerCase().replace(/[^a-z0-9]/g, '')}.example` : null,
          rating: ratingVal,
          userRatingsTotal: reviewsCount,
          types: isGov ? ['government.office', 'public_institution'] : v.types,
          commercialEligibility: elig,
          verificationStatus: 'directory_verified',
          discoverySources: sources,
          isSynthetic: true,
        };

        const enrichment: EnrichmentOutput = {
          hasWebsite: hasSite,
          websiteQuality: webQ,
          sslStatus,
          mobileOptimizedHint: mobileHint,
          hasBookingOrPayment: hasBooking,
          detectedSocials: socials,
          signals: [
            `Directory record lists ${reviewsCount} reviews with ${ratingVal} stars in ${city}`,
            hasSite ? `Captured website was assessed with quality ${webQ} and SSL ${sslStatus}` : 'No website URL recorded on directory profile',
            ...(socials.length ? [`Active social profiles detected: ${socials.join(', ')}`] : []),
          ],
          summary: `${uniqueName} is a local ${v.category} in ${city}.`,
        };

        const evidence: GoldenEvidence[] = [
          {
            field: 'userRatingsTotal',
            source: 'directory',
            observed: `Directory listing recorded ${reviewsCount} user reviews with ${ratingVal} star rating for ${uniqueName}.`,
            confidence: 'high',
          },
          {
            field: 'websiteQuality',
            source: hasSite ? 'website_crawl' : 'operator_observation',
            observed: hasSite
              ? `Website was observed with ${webQ} layout and SSL status ${sslStatus}.`
              : 'No verified website URL was found in directory records.',
            confidence: 'high',
          },
        ];

        if (hasBooking) {
          evidence.push({
            field: 'hasBookingOrPayment',
            source: 'website_crawl',
            observed: 'Online booking and scheduling portal verified on website.',
            confidence: 'high',
          });
        }

        if (socials.length > 0) {
          evidence.push({
            field: 'detectedSocials',
            source: 'social_profile',
            observed: `Social profiles detected: ${socials.join(', ')}.`,
            confidence: 'medium',
          });
        }

        const labels: GoldenLabels = {
          schemaVersion: 2,
          tier: 'synthetic',
          eligibility: elig,
          websiteQuality: webQ,
          buyingIntent: elig === 'excluded' ? 'low' : score >= 75 ? 'high' : score >= 50 ? 'medium' : 'low',
          commercialValue: elig === 'excluded' ? 'low' : v.commercialValue,
          decisionMakerAccess: elig === 'excluded' ? 'low' : 'high',
          reachability: 'high',
          overallLeadQuality: leadQ,
          scoreRange: { min: minScore, max: maxScore },
          outreachAngle: {
            allowed: elig === 'eligible' && score >= 50,
            primary:
              elig === 'eligible' && score >= 50
                ? `Present specialized digital presence and client intake workflow tailored to ${v.category} in ${city}.`
                : null,
            prohibitedClaims: ['revenue increase guarantee', 'lost client claims', 'guaranteed conversion lift'],
            channel: socials.includes('WhatsApp') ? 'whatsapp' : 'phone',
          },
          evidence,
          annotation: {
            reviewerIds: ['generator_provisional_v2'],
            reviewedAt: '2026-08-19T00:00:00Z',
            adjudicated: false,
            provisional: true,
            sourceSnapshotId: `snapshot_provisional_v2_${id}`,
          },
          ablationTarget: 'full_system',
        };

        records.push({
          id,
          raw,
          enrichment,
          labels,
        });
      }
    }
  }

  return records;
}

// EXECUTE GENERATION
updateLegacyGoldenLeads();
const ablations = generateComprehensiveAblations();
const provisional = generateProvisionalCorpus();

const ablationPath = path.resolve(process.cwd(), 'eval/golden-ablation-cases.json');
const provisionalPath = path.resolve(process.cwd(), 'eval/golden-provisional-cases.json');

fs.writeFileSync(ablationPath, JSON.stringify(ablations, null, 2), 'utf8');
fs.writeFileSync(provisionalPath, JSON.stringify(provisional, null, 2), 'utf8');

console.log(`Generated ${ablations.length} ablation records at ${ablationPath} (>=50 per cohort)`);
console.log(`Generated ${provisional.length} provisional corpus records at ${provisionalPath}`);
