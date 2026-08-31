import {
  isIgnoredEmail,
  isRealEmailTld,
  isArtifactEmail,
} from '../agents/enrichment/featureParser';
import { detectWafChallenge } from '../agents/visualAudit/wafDetection';
import {
  calculatePainEvidence,
  determineContactabilityRung,
  calculateIdentityConfidence,
  matchingPainSignals,
} from '../lib/leadEngine/fourDimensionRouter';
import {
  assessSalesRepEmail,
  annotateContactRouteForSalesRep,
} from '../lib/leadEngine/salesRepEmailFilter';
import { evaluateReviewSampleGate } from '../agents/scoring/lib/scoringGuardrails';
import { reconcileLeadState } from '../orchestrator/leadStateReconciler';

let passed = 0;
let failed = 0;
function expect(label: string, actual: unknown, expected: unknown): void {
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  console.log(`${ok ? 'PASS' : 'FAIL'} ${label} | got=${JSON.stringify(actual)} want=${JSON.stringify(expected)}`);
  if (ok) passed++; else failed++;
}

// FIX 1: email extractor
expect('FIX1 artifact: frame-*@mhtml.blink', isIgnoredEmail('frame-096ac6195c08bdde61da371de8632864@mhtml.blink'), true);
expect('FIX1 artifact: cid:', isIgnoredEmail('cid:image.png@example.com'), true);
expect('FIX1 real: gmail', isIgnoredEmail('foo@gmail.com') === false, true);
expect('FIX1 real: business domain co.uk', isIgnoredEmail('hello@acme.co.uk') === false, true);
expect('FIX1 .blink TLD', isRealEmailTld('blink'), false);
expect('FIX1 .com TLD', isRealEmailTld('com'), true);
expect('FIX1 hex id pattern', isIgnoredEmail('abcdef0123456789abcdef0123456789@example.com'), true);

// FIX 2: WAF detection
expect('FIX2 cloudflare challenge', detectWafChallenge('Checking your browser before accessing acme.com. Ray ID: 8a1b2c3d4e5f6789').blocked, true);
expect('FIX2 perimeterx', detectWafChallenge('PerimeterX bot mitigation in effect').blocked, true);
expect('FIX2 akamai', detectWafChallenge('Akamai Bot Manager challenge').blocked, true);
expect('FIX2 datadome', detectWafChallenge('Datadome anti-bot protection').blocked, true);
expect('FIX2 normal page', detectWafChallenge('Welcome to Acme Realty, your trusted Denver home partner.').blocked, false);
expect('FIX2 empty', detectWafChallenge('').blocked, false);

// FIX 3: VOIP downgrades
const phoneRoutes: any = [
  { type: 'phone', value: '+13038202489', confidence: 'verified', metadata: { lineType: 'voip' } },
  { type: 'email', value: 'info@acme.com', confidence: 'likely', source: '', lastCheckedAt: new Date().toISOString() },
];
const rung1 = determineContactabilityRung(phoneRoutes);
expect('FIX3 voip phone → not C1/C2', rung1 !== 'C1' && rung1 !== 'C2', true);
const normalRoutes: any = [
  { type: 'phone', value: '+13038202489', confidence: 'verified', metadata: { lineType: 'landline' } },
  { type: 'email', value: 'info@acme.com', confidence: 'likely', source: '', lastCheckedAt: new Date().toISOString() },
];
const rung2 = determineContactabilityRung(normalRoutes);
expect('FIX3 landline phone → at least C2', rung2 === 'C1' || rung2 === 'C2', true);

// FIX 4: pain evidence
const harvested: any = [
  { kind: 'pain', type: 'ads_to_weak_landing', strength: 'strong', weight: 40, detail: 'ads to weak landing', observedAt: new Date().toISOString(), source: 'local_html', corroborated: false },
];
const pain = calculatePainEvidence({ websiteOpportunity: 15, buyingIntentTiming: 8 } as any, 0, harvested);
expect('FIX4 pain score honours harvested ≥40', (pain ?? 0) >= 40, true);
const matches = matchingPainSignals(harvested, ['unanswered_negative_reviews', 'customer_reported_unreachable']);
expect('FIX4 mode-pain-gate match excludes ads_to_weak for reviews mode', matches.length, 0);

// FIX 5: review-sample gate
const thinGate = evaluateReviewSampleGate({
  enrichment: { reviewIntelligence: { reviewCount: 100, analyzedReviewCount: 22, minimumReviewsForConclusion: 30 } } as any,
  painCorroborated: false,
});
expect('FIX5 thin sample is thin', thinGate.isThin, true);
expect('FIX5 thin sample → cap ≤ 55', thinGate.capScoreAt !== null && thinGate.capScoreAt <= 55, true);

const thickGate = evaluateReviewSampleGate({
  enrichment: { reviewIntelligence: { reviewCount: 200, analyzedReviewCount: 80, minimumReviewsForConclusion: 30 } } as any,
  painCorroborated: false,
});
expect('FIX5 thick sample is not thin', thickGate.isThin, false);

const thinButCorroborated = evaluateReviewSampleGate({
  enrichment: { reviewIntelligence: { reviewCount: 100, analyzedReviewCount: 22, minimumReviewsForConclusion: 30 } } as any,
  painCorroborated: true,
});
expect('FIX5 thin but pain corroborated is not thin', thinButCorroborated.isThin, false);

// FIX 6: state reconciler
const s1 = reconcileLeadState({ priority: 'P1', disposition: 'hot', finalScore: 80, contactability: 'C2', scoringComplete: true, hasActionableRoute: true, freshnessBlocked: false });
expect('FIX6 P1 hot C2 → awaiting_approval', s1.status, 'awaiting_approval');

const s2 = reconcileLeadState({ priority: 'P1', disposition: 'hot', finalScore: null, contactability: 'C2', scoringComplete: false, hasActionableRoute: true, freshnessBlocked: false });
expect('FIX6 scoring incomplete → verification_required, null score', s2.status === 'verification_required' && s2.derivedFinalScore === null, true);

const s3 = reconcileLeadState({ priority: 'P1', disposition: 'hot', finalScore: 75, contactability: 'C5', scoringComplete: true, hasActionableRoute: false, freshnessBlocked: false });
expect('FIX6 P1 + C5 → qualified_no_contact', s3.status, 'qualified_no_contact');

const s4 = reconcileLeadState({ priority: 'REJECT', disposition: 'reject', finalScore: 20, contactability: 'C0', scoringComplete: true, hasActionableRoute: false, freshnessBlocked: false });
expect('FIX6 REJECT → rejected', s4.status, 'rejected');

// FIX 7: sales-rep email filter
expect('FIX7 denverheather is sales-rep', assessSalesRepEmail('denverheather@kentwood.com').isLikelySalesRep, true);
expect('FIX7 info@acme.com is not sales-rep', assessSalesRepEmail('info@acme.com').isLikelySalesRep, false);
expect('FIX7 john.d@gmail.com is sales-rep', assessSalesRepEmail('john.d@gmail.com').isLikelySalesRep, true);
expect('FIX7 heather.smith@gmail.com flagged', assessSalesRepEmail('heather.smith@gmail.com').personalNameConfidence >= 50, true);

const annotated = annotateContactRouteForSalesRep({ type: 'email', value: 'denverheather@kentwood.com', confidence: 'verified', source: 'official_site', lastCheckedAt: new Date().toISOString() });
expect('FIX7 sales-rep route tagged and demoted-or-noted', annotated.source?.toString().includes('sales-rep') === true, true);

const annotatedStrong = annotateContactRouteForSalesRep({ type: 'email', value: 'heather.smith@gmail.com', confidence: 'verified', source: 'official_site', lastCheckedAt: new Date().toISOString() });
expect('FIX7 strong sales-rep route demoted', annotatedStrong.confidence !== 'verified', true);

const annotatedOk = annotateContactRouteForSalesRep({ type: 'email', value: 'info@acme.com', confidence: 'verified', source: 'official_site', lastCheckedAt: new Date().toISOString() });
expect('FIX7 role route preserved', annotatedOk.confidence === 'verified', true);

// FIX 8: identity
expect('FIX8 verified → ≥90', calculateIdentityConfidence({ name: 'X', category: 'Y', address: '123 St', website: 'https://x.com', phone: '+15555555555', placeId: 'p1', verificationStatus: 'directory_verified' } as any) >= 90, true);
expect('FIX8 unverified → ≤70', calculateIdentityConfidence({ name: 'X', category: 'Y', address: '123 St', website: 'https://x.com', phone: '+15555555555', placeId: 'p1', verificationStatus: 'needs_review' } as any) <= 70, true);

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed > 0 ? 1 : 0);
