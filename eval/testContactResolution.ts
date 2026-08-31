import assert from 'node:assert/strict';
import { assessContactVerification } from '../agents/enrichment/lib/contactVerification';
import { runContactStrategyAgent } from '../agents/contactStrategy';
import { BuyerIntelligenceOutput, EnrichmentOutput, RawLeadData } from '../src/types';

const buyer: BuyerIntelligenceOutput = {
  likelyDecisionMakerRole: 'owner or manager',
  decisionMakerConfidence: 45,
  decisionMakerEvidence: [],
  likelyContactChannels: ['phone'],
  contactChannelConfidence: 60,
  businessMaturity: 'established',
  buyingTriggers: [],
  commercialProblems: ['The website makes enquiries difficult.'],
  likelyServiceType: 'website_redesign',
  websiteOpportunity: 'Improve enquiry conversion.',
  estimatedProjectComplexity: 'standard',
  estimatedCommercialPotential: 'medium',
  urgency: 'medium',
  strongestSalesAngle: 'Make it easier for customers to enquire.',
  recommendedNextAction: 'manual_contact',
  likelyObjections: [],
  objectionResponses: [],
  reasoning: 'A local business with a visible phone route.',
  evidence: [],
};

const baseLead: RawLeadData = {
  placeId: 'contact-resolution-test',
  name: 'Example Local Business',
  address: 'Main Road, Lahore, Pakistan',
  city: 'Lahore',
  phone: '0321 5550199',
  website: 'https://example.test',
  category: 'Retail',
};

const baseEnrichment: EnrichmentOutput = {
  hasWebsite: true,
  websiteQuality: 'poor',
  signals: ['No clear enquiry path'],
  summary: 'A basic business website.',
  detectedFeatures: { hasWhatsAppCta: false, hasContactForm: false } as any,
};

const normalized = assessContactVerification(baseLead, baseEnrichment);
assert.equal(normalized.phoneNormalized, '+923215550199');
assert.equal(normalized.phoneCountry, '92');
assert.equal(normalized.phoneLineType, 'unknown');
assert.equal(normalized.hasActuallyVerifiedPath, false);

const ambiguousLead = { ...baseLead, address: 'Central district', city: 'Unknown City', phone: '0321 5550199' };
const ambiguous = assessContactVerification(ambiguousLead, baseEnrichment);
assert.equal(ambiguous.phoneNormalized, null);
assert.equal(ambiguous.phoneCountry, null);

const phoneStrategy = await runContactStrategyAgent(baseLead, baseEnrichment, buyer, { score: 70, reasoning: 'Strong website opportunity.', evidenceConfidence: 80 } as any);
assert.equal(phoneStrategy.recommendedChannel, 'phone');
assert.equal(phoneStrategy.draftingChannel, null);
assert.equal(phoneStrategy.decision, 'contact');
assert.ok(phoneStrategy.risks.some((risk) => /whatsapp/i.test(risk)));

const emailEnrichment = { ...baseEnrichment, detectedEmail: 'hello@example.test' };
const emailStrategy = await runContactStrategyAgent(baseLead, emailEnrichment, buyer, { score: 70, reasoning: 'Strong website opportunity.', evidenceConfidence: 80 } as any);
assert.equal(emailStrategy.recommendedChannel, 'email');
assert.equal(emailStrategy.draftingChannel, 'email');

console.log('Contact resolution checks passed');
