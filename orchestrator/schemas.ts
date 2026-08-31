import { z } from 'zod';

export const enrichmentSchema = z.object({
  hasWebsite: z.boolean(),
  websiteQuality: z.enum(['none', 'poor', 'decent', 'good', 'excellent']),
  signals: z.array(z.string()).min(1),
  summary: z.string().min(5),
  commercialGaps: z.array(z.string()).optional(),
  conversionGaps: z.array(z.string()).optional(),
  trustGaps: z.array(z.string()).optional(),
  technicalGaps: z.array(z.string()).optional(),
  seoGaps: z.array(z.string()).optional(),
  recommendedImprovements: z.array(z.string()).optional(),
  websiteOpportunitySummary: z.string().optional(),
  promptInjectionDetected: z.boolean().optional(),
  securityWarnings: z.array(z.string()).optional(),
}).passthrough();

export const buyerIntelligenceSchema = z.object({
  likelyDecisionMakerRole: z.string().nullable().optional(),
  decisionMakerName: z.string().nullable().optional(),
  decisionMakerNameConfidence: z.number().min(0).max(100).optional(),
  decisionMakerConfidence: z.number().min(0).max(100),
  decisionMakerEvidence: z.array(z.string()),
  likelyContactChannels: z.array(z.string()).min(1),
  contactChannelConfidence: z.number().min(0).max(100),
  businessMaturity: z.enum(['new', 'growing', 'established', 'unknown']),
  buyingTriggers: z.array(z.string()),
  commercialProblems: z.array(z.string()).min(1),
  websiteOpportunity: z.string().min(5),
  likelyServiceType: z.string().min(3),
  estimatedProjectComplexity: z.enum(['simple', 'standard', 'advanced', 'unknown']),
  estimatedCommercialPotential: z.enum(['low', 'medium', 'high', 'very_high']),
  urgency: z.enum(['low', 'medium', 'high', 'unknown']),
  likelyObjections: z.array(z.string()).min(1),
  objectionResponses: z.array(z.string()).min(1),
  strongestSalesAngle: z.string().min(5),
  recommendedNextAction: z.string().min(5),
  reasoning: z.string().min(5),
  evidence: z
    .array(
      z.object({
        claim: z.string(),
        source: z.string(),
        confidence: z.enum(['low', 'medium', 'high']),
      })
    )
    .min(1),
}).passthrough();

export const scoringSchema = z.object({
  score: z.number().min(0).max(100),
  priority: z.enum(['P1', 'P2', 'P3', 'P4', 'REJECT']).optional(),
  evidenceConfidence: z.number().min(0).max(100).optional(),
  reasoning: z.string().min(5),
  websiteOpportunityScore: z.number().min(0).max(25),
  commercialValueScore: z.number().min(0).max(20),
  abilityToPayScore: z.number().min(0).max(15),
  buyingIntentTimingScore: z.number().min(0).max(15),
  directReachabilityScore: z.number().min(0).max(10),
  decisionMakerAccessScore: z.number().min(0).max(10),
  serviceFitScore: z.number().min(0).max(5),
}).passthrough();

export const arbiterSchema = z.object({
  agrees: z.boolean(),
  adjustedScore: z.number().nullable().optional(),
  adjustedPriority: z.enum(['P1', 'P2', 'P3', 'P4', 'REJECT']).optional(),
  flags: z.array(z.string()).optional(),
  reasoning: z.string().min(5),
}).passthrough();

export const contactStrategySchema = z.object({
  targetRole: z.string().min(1),
  targetIdentityConfidence: z.number().min(0).max(100),
  recommendedChannel: z.enum(['email', 'whatsapp', 'phone', 'instagram', 'facebook', 'linkedin', 'contact_form', 'website', 'avoid']),
  alternativeChannels: z.array(z.string()),
  channelConfidence: z.number().min(0).max(100),
  senderMode: z.enum(['personal', 'agency', 'hybrid', 'not_configured']),
  senderIdentity: z.string().min(1).optional(),
  approach: z.string().min(5),
  strongestAngle: z.string().min(1),
  reason: z.string().min(5),
  decision: z.enum(['contact', 'research_further', 'wait', 'avoid_outreach']),
  researchNeeded: z.array(z.string()),
  risks: z.array(z.string()),
  draftingChannel: z.enum(['email', 'whatsapp']).nullable().optional(),
  draftingAssetType: z.enum(['message_sequence', 'social_dm', 'contact_form_message', 'phone_script', 'research_task', 'none']).optional(),
}).passthrough();

export const touchSchema = z.object({
  subject: z.string().nullable(),
  message: z.string().min(5),
  delayDays: z.number().int().min(0),
});

export const draftingSchema = z.object({
  channel: z.enum(['whatsapp', 'email']),
  sequence: z
    .object({
      touch1: touchSchema,
      touch2: touchSchema,
      touch3: touchSchema,
    })
    .required(),
  subject: z.string().nullable().optional(),
  message: z.string().min(5).optional(),
  languageNotes: z.string().optional(),
});
