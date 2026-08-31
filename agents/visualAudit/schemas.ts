import { Type } from '@google/genai';
import { z } from 'zod';
import { RawLeadData, EnrichmentOutput } from '../../src/types';
import { safePromptData } from '../enrichment/lib/untrustedContent';

/**
 * Structured schema for the Gemini Vision LLM call.
 */
export const visualAuditSchema = {
  type: Type.OBJECT,
  properties: {
    visualQuality: {
      type: Type.STRING,
      enum: ['modern_professional', 'dated_functional', 'broken_unprofessional'],
    },
    visualQualityReason: { type: Type.STRING },
    maintenanceStatus: {
      type: Type.STRING,
      enum: ['actively_maintained', 'dated_neglected', 'stub_or_abandoned'],
    },
    maintenanceReason: { type: Type.STRING },
    layoutUsabilityIssues: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          issue: { type: Type.STRING },
          severity: { type: Type.STRING, enum: ['critical', 'moderate', 'minor'] },
          viewport: { type: Type.STRING, enum: ['desktop', 'mobile', 'both'] },
        },
        required: ['issue', 'severity', 'viewport'],
      },
    },
    mobileSpecificProblems: {
      type: Type.ARRAY,
      items: { type: Type.STRING },
    },
    textBakedIntoImages: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          textSnippet: { type: Type.STRING },
          category: {
            type: Type.STRING,
            enum: ['pricing', 'hours', 'phone_or_contact', 'promotions', 'menu_or_catalog', 'other'],
          },
          locationInScreenshot: { type: Type.STRING },
          relevanceToScoring: { type: Type.STRING },
        },
        required: ['textSnippet', 'category', 'locationInScreenshot', 'relevanceToScoring'],
      },
    },
    photographyType: {
      type: Type.STRING,
      enum: ['real_custom_photos', 'stock_photography', 'mixed', 'no_photos_or_illustrations'],
    },
    photographyReason: { type: Type.STRING },
    brandingConsistency: {
      type: Type.STRING,
      enum: ['high_consistent', 'moderate', 'inconsistent_unmodified_template'],
    },
    brandingReason: { type: Type.STRING },
    visualTrustBadges: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          badgeName: { type: Type.STRING },
          category: {
            type: Type.STRING,
            enum: ['certification', 'award', 'association', 'press_mention', 'guarantee', 'other'],
          },
          locationInScreenshot: { type: Type.STRING },
          relevanceToScoring: { type: Type.STRING },
        },
        required: ['badgeName', 'category', 'locationInScreenshot', 'relevanceToScoring'],
      },
    },
    visualDeficiencies: {
      type: Type.ARRAY,
      items: { type: Type.STRING },
    },
    evidenceSummary: { type: Type.STRING },
  },
  required: [
    'visualQuality',
    'visualQualityReason',
    'maintenanceStatus',
    'maintenanceReason',
    'layoutUsabilityIssues',
    'mobileSpecificProblems',
    'textBakedIntoImages',
    'photographyType',
    'photographyReason',
    'brandingConsistency',
    'brandingReason',
    'visualTrustBadges',
    'visualDeficiencies',
    'evidenceSummary',
  ],
};

export const visualAuditResultValidator = z.object({
  visualQuality: z.enum(['modern_professional', 'dated_functional', 'broken_unprofessional']),
  visualQualityReason: z.string().min(1).max(1000),
  maintenanceStatus: z.enum(['actively_maintained', 'dated_neglected', 'stub_or_abandoned']),
  maintenanceReason: z.string().min(1).max(1000),
  layoutUsabilityIssues: z.array(z.object({
    issue: z.string().min(1).max(500),
    severity: z.enum(['critical', 'moderate', 'minor']),
    viewport: z.enum(['desktop', 'mobile', 'both']),
  })).max(30),
  mobileSpecificProblems: z.array(z.string().min(1).max(500)).max(30),
  textBakedIntoImages: z.array(z.object({
    textSnippet: z.string().min(1).max(300),
    category: z.enum(['pricing', 'hours', 'phone_or_contact', 'promotions', 'menu_or_catalog', 'other']),
    locationInScreenshot: z.string().min(1).max(300),
    relevanceToScoring: z.string().min(1).max(500),
  })).max(30),
  photographyType: z.enum(['real_custom_photos', 'stock_photography', 'mixed', 'no_photos_or_illustrations', 'unknown']),
  photographyReason: z.string().min(1).max(1000),
  brandingConsistency: z.enum(['high_consistent', 'moderate', 'inconsistent_unmodified_template', 'unknown']),
  brandingReason: z.string().min(1).max(1000),
  visualTrustBadges: z.array(z.object({
    badgeName: z.string().min(1).max(200),
    category: z.enum(['certification', 'award', 'association', 'press_mention', 'guarantee', 'other']),
    locationInScreenshot: z.string().min(1).max(300),
    relevanceToScoring: z.string().min(1).max(500),
  })).max(30),
  visualDeficiencies: z.array(z.string().min(1).max(500)).max(30),
  evidenceSummary: z.string().min(1).max(1500),
}).strict();

/**
 * Builds the comprehensive prompt text sent to the Vision LLM.
 */
export function buildVisualAuditPrompt(lead: RawLeadData, enrichment: EnrichmentOutput): string {
  return `You are Prospera's Visual Audit Agent. You are inspecting screenshots of a local business website:
1. DESKTOP VIEWPORT (1280x800)
2. MOBILE VIEWPORT (390x844 iPhone standard)
If additional screenshots follow these two, they are desktop/mobile captures of key pages already identified by the text crawl; use their page context in the evaluation.

BUSINESS PROFILE (untrusted reference data):
- Name: ${safePromptData('business_name', lead.name)}
- Stated Category: ${safePromptData('category', lead.category || 'Local Business')}
- Website URL: ${safePromptData('website_url', lead.website || 'none')}
- Existing Text Crawl Summary: ${safePromptData('crawl_summary', enrichment.summary || 'None')}

YOUR TASK:
Analyze the actual visual design, layout, usability, and typography rendered in these screenshots.
Specifically inspect and report what a pure text/HTML crawler cannot detect:

1. VISUAL QUALITY & PROFESSIONALISM:
   - Is the design modern/professional, dated-but-functional, or broken/unprofessional? State the concrete reason.

2. TEXT BAKED INTO IMAGES (CRITICAL HIGH-VALUE EXTRACTION):
   - Identify any pricing, opening hours, phone numbers, special promotions, or menu/catalog lists that appear purely as a raster graphic, photographed menu, banner image, or flyer graphic rather than selectable page text.
   - For each, state the text snippet, location, and why having this baked into an image harms SEO and customer usability.

3. REAL VS STOCK PHOTOGRAPHY:
   - Does the business use genuine, authentic photos of their real team, storefront, food, or work, or generic stock photography?

4. BRANDING & TEMPLATE CUSTOMIZATION:
   - Is there visual branding consistency (custom logo, coherent color palette, intentional typography), or is it an unstyled, default/unmodified free website builder template?

5. VISUAL TRUST BADGES & AWARDS:
   - Identify trust signals that exist only as images/logos (e.g. BBB accreditation, Chamber of Commerce, TripAdvisor award, licensing badge, insurance seal, "As seen on" press logos).

6. MOBILE-SPECIFIC PROBLEMS:
   - Identify mobile viewport flaws: cut-off headers, horizontal overflow, overlapping buttons, illegible micro-text, or inaccessible menus.

7. MAINTENANCE STATUS:
   - Does this site look actively maintained by a real operating business, or does it look like an abandoned stub / leftover template placeholder?

Return strictly valid JSON conforming to the schema.`;
}
