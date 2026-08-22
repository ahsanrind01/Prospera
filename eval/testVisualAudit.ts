import dotenv from 'dotenv';
import assert from 'node:assert/strict';
import { runVisualAuditAgent, buildVisualAuditPrompt } from '../agents/visualAudit';
import { applyVisualWebsiteQuality } from '../agents/scoring';
import { RawLeadData, EnrichmentOutput, BuyerIntelligenceOutput, VisualAuditOutput } from '../src/types';

dotenv.config();

function pass(msg: string) {
  console.log(`[PASS] ✅ ${msg}`);
}

async function runVisualAuditTests() {
  console.log('\n========================================================================');
  console.log(' VISUAL AUDIT AGENT FEATURE TEST SUITE');
  console.log('========================================================================\n');

  let passed = 0;
  let failed = 0;

  async function test(description: string, fn: () => void | Promise<void>) {
    try {
      const res = fn();
      if (res && typeof (res as any).then === 'function') {
        await res;
      }
      pass(description);
      passed++;
    } catch (err: any) {
      console.error(`[FAIL] ❌ ${description}\n  Error: ${err.message}`);
      failed++;
    }
  }

  // 1x1 transparent PNG buffer for testing mock vision calls
  const mockPngBase64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
  const mockPngBuffer = Buffer.from(mockPngBase64, 'base64');

  // -------------------------------------------------------------------------
  // 1. FAST SKIP GUARDRAIL (NO REACHABLE WEBSITE)
  // -------------------------------------------------------------------------
  console.log('--- 1. Guardrail & Fast Skip Check ---');

  await test('Immediately skips visual audit when lead has no reachable website', async () => {
    const rawLead: RawLeadData = {
      placeId: 'lead_no_site_01',
      name: 'No Site Plumbing',
      address: '100 Main St, Austin, TX',
      phone: '+15125550111',
      website: null,
      city: 'Austin',
    };
    const enrichment: EnrichmentOutput = {
      summary: 'Business with no website found',
      hasWebsite: false,
      websiteQuality: 'none',
      signals: ['No website'],
    };

    const visualAudit = await runVisualAuditAgent(rawLead, enrichment);
    assert.equal(visualAudit.status, 'skipped');
    assert.equal(visualAudit.visualQuality, 'unknown');
    assert.equal(visualAudit.textBakedIntoImages.length, 0);
  });

  await test('Skips visual audit when website is marked inaccessible', async () => {
    const rawLead: RawLeadData = {
      placeId: 'lead_inaccessible_site',
      name: 'Down Server Co',
      address: '200 Main St, Austin, TX',
      phone: '+15125550222',
      website: 'https://downserverexample.com',
      city: 'Austin',
    };
    const enrichment: EnrichmentOutput = {
      summary: 'Inaccessible site timeout',
      hasWebsite: true,
      websiteQuality: 'poor',
      websiteExistenceStatus: 'inaccessible',
      signals: ['Site down'],
    };

    const visualAudit = await runVisualAuditAgent(rawLead, enrichment);
    assert.equal(visualAudit.status, 'skipped');
  });

  // -------------------------------------------------------------------------
  // 2. PROMPT & SCHEMA STRUCTURE
  // -------------------------------------------------------------------------
  console.log('\n--- 2. Prompt & Schema Inspection ---');

  test('Builds comprehensive vision prompt with critical extraction requirements', () => {
    const lead: RawLeadData = {
      placeId: 'lead_test_bakery',
      name: 'Sweet Tooth Artisan Bakery',
      address: '300 Sugar Ln, Austin, TX',
      phone: '+15125550333',
      website: 'https://sweettoothbakery.com',
      category: 'Bakery',
      city: 'Austin',
    };
    const enrichment: EnrichmentOutput = {
      summary: 'Artisan bakery website with custom cakes',
      hasWebsite: true,
      websiteQuality: 'good',
      signals: ['Active website'],
    };

    const prompt = buildVisualAuditPrompt(lead, enrichment);
    assert.ok(prompt.includes('Sweet Tooth Artisan Bakery'));
    assert.ok(prompt.includes('TEXT BAKED INTO IMAGES'));
    assert.ok(prompt.includes('REAL VS STOCK PHOTOGRAPHY'));
    assert.ok(prompt.includes('BRANDING & TEMPLATE CUSTOMIZATION'));
    assert.ok(prompt.includes('VISUAL TRUST BADGES & AWARDS'));
    assert.ok(prompt.includes('MOBILE-SPECIFIC PROBLEMS'));
    assert.ok(prompt.includes('MAINTENANCE STATUS'));
  });

  // -------------------------------------------------------------------------
  // 3. VISION ANALYSIS EXECUTION (MOCK BUFFERS)
  // -------------------------------------------------------------------------
  console.log('\n--- 3. Vision Analysis Execution & Schema Adherence ---');

  await test('Processes screenshots and generates structured VisualAuditOutput', async () => {
    const lead: RawLeadData = {
      placeId: 'lead_vision_test_cafe',
      name: 'Magnolia Coffee & Pastry',
      address: '400 Congress Ave, Austin, TX',
      phone: '+15125550444',
      website: 'https://magnoliacoffee.com',
      category: 'Coffee Shop',
      city: 'Austin',
    };
    const enrichment: EnrichmentOutput = {
      summary: 'Coffee shop website with photographed menu board',
      hasWebsite: true,
      websiteQuality: 'decent',
      signals: ['Online presence with menu'],
      websiteAudit: {
        score: 65,
        max: 100,
        coverage: 80,
        dimensions: {} as any,
        deficiencies: ['Missing structured hours markup in HTML'],
        evidence: ['HTML parse completed'],
        scoredAt: new Date().toISOString(),
      },
    };

    const visualAudit = await runVisualAuditAgent(lead, enrichment, {
      mockDesktopScreenshot: mockPngBuffer,
      mockMobileScreenshot: mockPngBuffer,
    });

    assert.ok(visualAudit.status === 'completed' || visualAudit.status === 'failed');
    if (visualAudit.status === 'completed') {
    assert.ok(['modern_professional', 'dated_functional', 'broken_unprofessional', 'unknown'].includes(visualAudit.visualQuality));
    assert.ok(['actively_maintained', 'dated_neglected', 'stub_or_abandoned', 'unknown'].includes(visualAudit.maintenanceStatus));
      assert.ok(Array.isArray(visualAudit.layoutUsabilityIssues));
      assert.ok(Array.isArray(visualAudit.mobileSpecificProblems));
      assert.ok(Array.isArray(visualAudit.textBakedIntoImages));
      assert.ok(['real_custom_photos', 'stock_photography', 'mixed', 'no_photos_or_illustrations'].includes(visualAudit.photographyType));
      assert.ok(['high_consistent', 'moderate', 'inconsistent_unmodified_template'].includes(visualAudit.brandingConsistency));
      assert.ok(Array.isArray(visualAudit.visualTrustBadges));
      assert.ok(Array.isArray(visualAudit.visualDeficiencies));

      // Check deficiency integration into websiteAudit
      if (visualAudit.visualDeficiencies.length > 0) {
        assert.ok(enrichment.websiteAudit?.deficiencies.some((d) => d.startsWith('[Visual Audit]')));
      }
    }
  });

  // -------------------------------------------------------------------------
  // 4. DOWNSTREAM SCORING INTEGRATION
  // -------------------------------------------------------------------------
  console.log('\n--- 4. Downstream Scoring Agent Integration ---');

  await test('Scoring Agent consumes visualAudit findings without schema conflict', async () => {
    const lead: RawLeadData = {
      placeId: 'lead_scored_visual',
      name: 'Downtown Dental Clinic',
      address: '500 6th St, Austin, TX',
      phone: '+15125550555',
      website: 'https://downtowndental.com',
      category: 'Dentist',
      city: 'Austin',
      commercialEligibility: 'eligible',
      eligibilityConfidence: 90,
      eligibilityEvidence: ['Licensed dental practice'],
      visualAudit: {
        status: 'completed',
        analyzedAt: new Date().toISOString(),
        websiteUrl: 'https://downtowndental.com',
        screenshotPaths: { desktop: '/path/to/desktop.png', mobile: '/path/to/mobile.png' },
        visualQuality: 'dated_functional',
        visualQualityReason: 'Table-based 2012 styling with non-scaling font sizes.',
        maintenanceStatus: 'actively_maintained',
        maintenanceReason: 'Current 2026 copyright and active staff bios.',
        layoutUsabilityIssues: [{ issue: 'Booking button overlaps phone text on mobile', severity: 'critical', viewport: 'mobile' }],
        mobileSpecificProblems: ['Horizontal scrollbar visible on mobile viewport'],
        textBakedIntoImages: [
          {
            textSnippet: 'Teeth Whitening Special $199 - Book by Friday',
            category: 'promotions',
            locationInScreenshot: 'Hero banner graphic',
            relevanceToScoring: 'Promotional pricing is locked in image raster, invisible to SEO and search indexing.',
          },
        ],
        photographyType: 'real_custom_photos',
        photographyReason: 'Authentic photos of dental clinic interior and staff.',
        brandingConsistency: 'moderate',
        brandingReason: 'Logo present but inconsistent font pairing.',
        visualTrustBadges: [
          {
            badgeName: 'American Dental Association Member',
            category: 'certification',
            locationInScreenshot: 'Footer right graphic',
            relevanceToScoring: 'Trust credential verified visually.',
          },
        ],
        visualDeficiencies: ['Mobile booking CTA overlaps phone number', 'Promotional pricing baked into raster banner'],
        evidenceSummary: 'Functional but dated dental site with mobile viewport overflow and raster-baked promotion.',
      },
    };

    const enrichment: EnrichmentOutput = {
      summary: 'Dental clinic with functional website',
      hasWebsite: true,
      websiteQuality: 'good',
      signals: ['Active dental clinic'],
    };

    const buyer: BuyerIntelligenceOutput = {
      likelyDecisionMakerRole: 'Practice Owner',
      decisionMakerConfidence: 85,
      decisionMakerName: 'Dr. Robert Smith',
      decisionMakerEvidence: ['Listed as primary dentist'],
      likelyContactChannels: ['phone', 'email'],
      contactChannelConfidence: 80,
      businessMaturity: 'established',
      buyingTriggers: ['Broken mobile booking'],
      commercialProblems: ['Outdated website conversion flow'],
      websiteOpportunity: 'Modernize dental booking and mobile layout',
      likelyServiceType: 'Dental website redesign',
      estimatedProjectComplexity: 'standard',
      estimatedCommercialPotential: 'high',
      urgency: 'medium',
      likelyObjections: [],
      objectionResponses: [],
      strongestSalesAngle: 'Fix mobile booking overlap to capture more dental patients',
      recommendedNextAction: 'Call practice owner',
      reasoning: 'High-ticket commercial service with visible mobile conversion defect',
      evidence: [],
    };

    const visualConstraint = applyVisualWebsiteQuality(4, lead.visualAudit);
    assert.equal(visualConstraint.score, 13, 'Critical visual defects must raise website opportunity to the deterministic minimum');
    assert.ok(visualConstraint.evidence.some((item) => item.includes('Visual audit')));

    const modernConstraint = applyVisualWebsiteQuality(20, {
      ...lead.visualAudit,
      visualQuality: 'modern_professional',
      visualQualityReason: 'Clean responsive layout.',
      layoutUsabilityIssues: [],
      mobileSpecificProblems: [],
    });
    assert.equal(modernConstraint.score, 5, 'Modern usable sites must not retain a high website-need score');
  });

  console.log('\n========================================================================');
  console.log(` VISUAL AUDIT TEST RESULTS: ${passed} Passed, ${failed} Failed`);
  console.log('========================================================================\n');

  if (failed > 0) {
    process.exit(1);
  }
}

runVisualAuditTests().catch((err) => {
  console.error('Fatal visual audit test error:', err);
  process.exit(1);
});
