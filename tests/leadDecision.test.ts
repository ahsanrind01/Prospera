import assert from 'node:assert/strict';
import { contactGrade, buildContactRoutes } from '../lib/leadEngine/contactRoutes';
import { decideLead, decisionFields } from '../lib/leadEngine/leadDecision';
import { scoreSignals } from '../lib/signals/signalClusters';

const NOW = new Date('2026-12-23T12:00:00Z');
const daysAgo = (days: number) => new Date(NOW.getTime() - days * 86_400_000).toISOString();

const signal = (kind: 'pain' | 'money' | 'change' | 'engagement', type: string, weight: number, extra: object = {}): any =>
  ({ kind, type, weight, strength: 'strong', detail: type, source: 'apify_maps', observedAt: NOW.toISOString(), corroborated: false, ...extra });
const complaint = signal('pain', 'customer_reported_unreachable', 45, { freshness: 1, value: { topQuote: 'Called three times, nobody ever answered.' } });
const googleAds = signal('money', 'google_ads_pixel', 35);
const manyReviews = signal('money', 'high_review_volume', 30);
const callTracking = signal('money', 'call_tracking', 35);

const business = (extra: object = {}): any => ({
  placeId: 'p1', name: 'Smith Tree Care', category: 'Tree service', address: '12 Oak St, Dallas, TX 75201', city: 'Dallas', country: 'US',
  phone: '+12145550134', website: 'https://smithtree.com', rating: 4.4, userRatingsTotal: 150,
  verificationStatus: 'directory_verified', entityType: 'commercial_business', commercialEligibility: 'eligible', ...extra,
});
const site = (email: string | null = 'info@smithtree.com', extra: object = {}): any => ({
  hasWebsite: true, websiteQuality: 'decent', websiteExistenceStatus: 'exists', signals: [], summary: '', detectedEmail: email,
  reviewIntelligence: { analyzedReviewCount: 10, themes: [] }, ...extra,
});
const harvest = (signals: any[], at = NOW.toISOString()): any => ({ mode: 'reviews', signals, ...scoreSignals(signals), stagesCompleted: [], skipped: [], harvestedAt: at });
const checkedOn = (address: string, days = 1) => ({ contactVerification: { email: 'provider_verified', emailConfirmed: { address, at: daysAgo(days) } } });
const checked = checkedOn('mike@smithtree.com');
const decide = (raw: any, enrichment: any, signals: any[], minScore = 45) => decideLead({ raw, enrichment, harvest: harvest(signals), minScore, now: NOW });

export function testLeadDecision() {
  const seen: Array<ReturnType<typeof decide>> = [];
  const check = (...args: Parameters<typeof decide>) => {
    const result = decide(...args);
    seen.push(result);
    return result;
  };

  // The best lead: a customer says nobody answers, the business pays for ads, and the owner's address is checked.
  const best = check(business(checked), site('mike@smithtree.com'), [complaint, googleAds, manyReviews]);
  assert.equal(best.disposition, 'hot');
  assert.equal(best.nextStep, 'write_email');
  assert.equal(best.contactability, 'C1');
  assert.equal(best.topProblem?.type, 'customer_reported_unreachable');
  assert.ok(best.score >= 80, `best lead scored ${best.score}`);

  // A shared inbox is normal for a small firm, so it is still hot.
  const shared = check(business(), site(), [complaint, googleAds, manyReviews]);
  assert.equal(shared.contactability, 'C3');
  assert.equal(shared.disposition, 'hot');
  assert.ok(shared.score >= 60 && shared.score < best.score);

  // A modern website and a small review sample do not hide a real problem.
  const modern = check(business(checked), site('mike@smithtree.com', { websiteQuality: 'excellent', websiteAudit: { score: 96, coverage: 100 }, reviewIntelligence: { analyzedReviewCount: 3, coverageStatus: 'thin', themes: [] } }), [complaint, googleAds, manyReviews]);
  assert.equal(modern.disposition, 'hot');
  assert.ok(best.score - modern.score <= 2, `modern site cost ${best.score - modern.score} points`);

  // Names that only look like public offices.
  for (const name of ['Orange County Roofing', "Courtney's Tree Service", 'Ministry of Trees LLC']) {
    assert.equal(check(business({ name }), site(), [complaint, googleAds]).disposition, 'hot', name);
  }

  // One piece missing: still worth one short email, or one call.
  const noDemand = check(business({ userRatingsTotal: 12 }), site(), [complaint]);
  assert.deepEqual([noDemand.disposition, noDemand.nextStep], ['warm', 'write_email']);
  const noProblem = check(business(checked), site('mike@smithtree.com'), [callTracking, googleAds, manyReviews]);
  assert.deepEqual([noProblem.disposition, noProblem.nextStep, noProblem.topProblem], ['warm', 'write_email', null]);
  const noEmail = check(business(), site(null), [complaint, googleAds]);
  assert.deepEqual([noEmail.disposition, noEmail.nextStep, noEmail.contactability], ['warm', 'contact_by_hand', 'C5']);
  assert.match(noEmail.reason, /no email address/i);
  const formOnly = check(business(), site(null, { contactDiscovery: { emails: [], phones: [], contactPages: [], contactForms: ['https://smithtree.com/contact'], whatsappLinks: [] } }), [complaint, googleAds]);
  assert.deepEqual([formOnly.nextStep, formOnly.contactability], ['contact_by_hand', 'C4']);

  // A dead address is no address.
  const dead = check(business({ contactVerification: { email: 'invalid' } }), site('old@smithtree.com'), [complaint, googleAds]);
  assert.deepEqual([dead.nextStep, dead.contactability], ['contact_by_hand', 'C5']);

  // Two pieces missing: keep it for later, with a reason that a person can read.
  for (const [email, signals] of [['info@smithtree.com', []], [null, [complaint]], [null, [googleAds]]] as Array<[string | null, any[]]>) {
    const later = check(business(), site(email), signals, 0);
    assert.deepEqual([later.disposition, later.nextStep, later.priority], ['nurture', 'wait', 'P4']);
    assert.ok(later.reason.includes(' ') && !/_/.test(later.reason), later.reason);
    assert.ok(Date.parse(later.recheckAfter!) > NOW.getTime());
  }

  // Only hard facts reject. A closed shop can open again.
  assert.equal(check(business({ businessStatus: 'CLOSED_PERMANENTLY' }), site(), [complaint, googleAds]).nextStep, 'stop');
  assert.equal(check(business({ entityType: 'directory' }), site(), [complaint, googleAds]).disposition, 'reject');
  assert.equal(check(business({ entityType: 'government_entity' }), site(), [complaint, googleAds]).priority, 'REJECT');
  assert.equal(check(business({ businessStatus: 'CLOSED_TEMPORARILY' }), site(), [complaint, googleAds]).nextStep, 'wait');

  // An open question about who this is stops the email, but only a promising lead asks for the user's time.
  const webOnly = { verificationStatus: 'web_unverified' };
  assert.ok(best.identityConfidence >= 90 && check(business(webOnly), site(), [complaint, googleAds]).identityConfidence <= 70);
  assert.equal(check(business(webOnly), site(), [complaint, googleAds]).nextStep, 'check_identity');
  assert.equal(check(business({ possibleDuplicateUnresolved: true }), site(), [complaint, googleAds]).nextStep, 'check_identity');
  assert.equal(check(business(webOnly), site(null), [googleAds]).nextStep, 'wait');

  // The minimum that the user chose, in words.
  const tooLow = check(business({ category: 'Barber shop' }), site(), [signal('pain', 'closed_evenings_evening_demand', 30), signal('money', 'aggregator_listing', 20)], 75);
  assert.deepEqual([tooLow.disposition, tooLow.nextStep], ['nurture', 'wait']);
  assert.match(tooLow.reason, new RegExp(`${tooLow.score}.*75`));

  // They already have a text-back tool: a weaker lead, unless customers still get no answer.
  const structural = signal('pain', 'no_online_booking_appointment_trade', 40);
  const podium = { siteTools: [{ name: 'Podium', kind: 'text_back' }] };
  assert.ok(check(business(), site('info@smithtree.com', podium), [structural, googleAds]).score < check(business(), site(), [structural, googleAds]).score);
  assert.equal(check(business(), site('info@smithtree.com', podium), [complaint, googleAds]).score, check(business(), site(), [complaint, googleAds]).score);

  // Trades that get sales emails every day come later, but they are not banned.
  const roofer = check(business({ category: 'Roofing contractor' }), site(), [complaint, googleAds, manyReviews]);
  const fencer = check(business({ category: 'Fence contractor' }), site(), [complaint, googleAds, manyReviews]);
  assert.ok(roofer.score < fencer.score && roofer.disposition === 'hot');

  // Someone who used the demo wants to talk, whatever else is known.
  const demo = check(business({ userRatingsTotal: 5 }), site(), [signal('engagement', 'demo_engaged', 50)]);
  assert.deepEqual([demo.disposition, demo.priority], ['hot', 'P1']);

  // Old facts are not sent to anybody.
  const old = decideLead({ raw: business(), enrichment: site(), harvest: harvest([complaint, googleAds], daysAgo(120)), minScore: 0, now: NOW });
  assert.equal(old.nextStep, 'wait');
  assert.match(old.reason, /120 days/);
  seen.push(old);

  // A page that did not load says nothing about the business, so it is tried again soon.
  const unread = check(business(), site(null, { websiteExistenceStatus: 'inaccessible', unreadReason: 'no_answer' }), []);
  assert.ok(Date.parse(unread.recheckAfter!) <= NOW.getTime() + 15 * 86_400_000);
  assert.match(unread.reason, /website/i);

  // Credits for finding an address go only to leads that could reach the minimum.
  assert.equal(noEmail.worthFindingEmail, true);
  assert.equal(check(business(), site(null), []).worthFindingEmail, false);
  assert.equal(check(business({ businessStatus: 'CLOSED_PERMANENTLY' }), site(null), [complaint, googleAds]).worthFindingEmail, false);

  // The same rules for every lead above: the four labels agree, and the score is the sum of what the screen shows.
  const agreed: Record<string, Array<[string, string | null]>> = { hot: [['P1', 'S']], warm: [['P2', 'A'], ['P3', 'B']], nurture: [['P4', null]], reject: [['REJECT', null]] };
  for (const lead of seen) {
    assert.ok(agreed[lead.disposition].some(([priority, tier]) => priority === lead.priority && tier === lead.tier), `${lead.disposition} ${lead.priority} ${lead.tier}`);
    const shown = Object.values(lead.breakdown).reduce((sum, part) => sum + part!.score, 0) + lead.adjustments.reduce((sum, item) => sum + item.points, 0);
    assert.equal(lead.score, Math.max(0, Math.min(100, shown)));
    assert.ok(lead.reason.length > 10 && !/_/.test(lead.reason), lead.reason);
    const saved = decisionFields(lead);
    assert.equal(saved.finalScore, lead.score);
    assert.equal(saved.scoring?.priority, saved.priority);
    assert.equal(saved.contactabilityGrade, saved.contactability);
    assert.equal(Boolean(saved.nurtureReason), lead.disposition === 'nurture');
  }

  // The contact ladder is about email, because that is how the first message goes out.
  const grade = (raw: object, email: string | null) => contactGrade(buildContactRoutes(business(raw), site(email)));
  assert.equal(grade(checked, 'mike@smithtree.com'), 'C1');
  assert.equal(grade(checkedOn('mike@smithtree.com', 40), 'mike@smithtree.com'), 'C2', 'a check of 40 days ago says nothing about today');
  assert.equal(grade(checkedOn('smithtreecare@gmail.com'), 'smithtreecare@gmail.com'), 'C1');
  assert.equal(grade({}, 'mike@smithtree.com'), 'C2');
  assert.equal(grade(checkedOn('info@smithtree.com'), 'info@smithtree.com'), 'C3');
  assert.equal(grade({}, 'bookings@smithtree.com'), 'C3');
  assert.equal(grade({}, 'hello@another-agency.com'), 'C5');
  assert.equal(grade({ phone: '' }, null), 'C0');
}
