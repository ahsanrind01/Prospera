import assert from 'node:assert/strict';
import { assessClaimCorroboration, makeTruthClaim } from '../lib/leadEngine/leadTruth';
import { harvestSignals } from '../lib/signals/signalHarvester';
import { factInWords, findingInWords, newsOf, notKnown, openingTimes, ownerReplies, socialPages, softwareFacts, waysIn, weakPoints, whyNotRead } from '../src/lib/leadFacts';
import type { LeadRecord, LeadTruthSourceKind } from '../src/types';

const NOW = Date.parse('2026-12-25T12:00:00Z');

/** What the lead window says about a fact must be what the sources really say. */
export async function testLeadFacts() {
  // 1. "Two sources agree" needs two different sources with the same value, for every kind of fact.
  const claim = (predicate: string, value: unknown, sourceKind: LeadTruthSourceKind, sourceUrl: string) => makeTruthClaim({
    leadId: 'l', domain: 'contact', predicate, value, sourceKind, sourceUrl, observation: predicate, confidence: { level: 'high', score: 0.9 },
  } as Parameters<typeof makeTruthClaim>[0]);
  const listed = claim('phone_number', '+15125550101', 'directory', 'https://maps.example/p');
  const onSite = claim('phone_number', '+15125550101', 'website', 'https://oak.example/contact');
  const samePage = claim('phone_number', '+15125550101', 'website', 'https://www.oak.example/');
  const other = claim('phone_number', '+15125550199', 'website', 'https://oak.example/contact');
  const quality = claim('website_quality', 'poor', 'website', 'https://oak.example');
  const all = [listed, onSite, samePage, other, quality];
  assert.deepEqual(all.map((item) => assessClaimCorroboration(item, all).corroborated), [true, true, true, false, false]);
  assert.equal(assessClaimCorroboration(onSite, [onSite, samePage]).corroborated, false, 'two pages of one site are one source');

  // 2. Two unrelated money signs do not confirm each other. A Google Ads tag and an ad that Google showed do.
  const business: any = {
    placeId: 'p', name: 'Oak Plumbing', category: 'Plumber', address: '1 Oak St, Austin, TX 78701', phone: '+15125550101', website: 'https://oak.example',
    rating: 4.6, userRatingsTotal: 400,
  };
  const site: any = {
    hasWebsite: true, websiteExistenceStatus: 'exists', websiteQuality: 'decent', signals: [], summary: '', adTags: { googleAds: true, metaPixel: false, tiktokPixel: false },
    inquiryPathAudit: { bookingStatus: 'missing', formStatus: 'missing', phoneStatus: 'working', whatsappStatus: 'missing', mobileStatus: 'usable', checks: [], failureReasons: [] },
  };
  const found = async (raw: any) => Object.fromEntries((await harvestSignals({ leadId: `facts_${Math.random()}`, runId: 'facts_run', mode: 'reviews', raw, enrichment: site })).signals.map((signal) => [signal.type, signal.corroborated]));
  const alone = await found(business);
  assert.deepEqual([alone.google_ads_pixel, alone.high_review_volume, alone.ads_to_weak_landing], [false, false, false]);
  const both = await found({ ...business, googleAds: { kind: 'search', detail: 'Google showed an ad.', sourceUrl: null, observedAt: new Date().toISOString() } });
  assert.deepEqual([both.google_ads_pixel, both.google_ads_active, both.high_review_volume, both.ads_to_weak_landing], [true, true, false, true]);

  // 3. "Something new" comes from the changes that the app noticed, while they still count.
  const lead = (signals: object[]) => ({ signalHarvest: { signals } }) as unknown as LeadRecord;
  const change = { kind: 'change', type: 'rating_declined', weight: 35, detail: 'The Google rating fell from 4.6 to 4.3.', expiresAt: '2027-01-20T00:00:00Z' };
  assert.equal(newsOf(lead([{ kind: 'pain', detail: 'x', weight: 90 }, change]), NOW), change.detail);
  assert.equal(newsOf(lead([{ ...change, expiresAt: '2026-12-01T00:00:00Z' }]), NOW), null);
  assert.equal(newsOf({} as LeadRecord, NOW), null);

  // 4. Nobody called the number, so it is "listed" and not "working".
  const ways = Object.fromEntries(waysIn(site).map((way) => [way.name, way.words]));
  assert.deepEqual(ways, { 'Book online': 'Not found', 'Send a form': 'Not found', Phone: 'Listed, not called' });
  assert.deepEqual(waysIn({ ...site, inquiryPathAudit: { ...site.inquiryPathAudit, bookingStatus: 'broken', formStatus: 'uncertain', phoneStatus: 'broken', whatsappStatus: 'working' } }).map((way) => way.words),
    ['Link does not work', 'Not known', 'Number cannot exist', 'Yes']);
  assert.deepEqual(waysIn(undefined), []);

  // 5. Days with the same hours stand together.
  const day = (name: string, hours: string) => ({ day: name, hours });
  assert.deepEqual(openingTimes([...['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday'].map((name) => day(name, '8 AM to 5 PM')), day('Saturday', 'Closed'), day('Sunday', 'Closed')]),
    [{ days: 'Monday to Friday', hours: '8 AM to 5 PM' }, { days: 'Saturday, Sunday', hours: 'Closed' }]);
  assert.deepEqual(openingTimes(undefined), []);

  // 6. A site that was not read says why.
  assert.equal(whyNotRead('robots'), 'The site asks robots not to read it, so only you can look at it.');
  assert.equal(whyNotRead(undefined), null);

  // 7. Facts read as sentences, without ids and without code words.
  const words = (predicate: string, value: unknown, observation = '') => Object.values(factInWords({ predicate, value, observation })).join(': ');
  assert.deepEqual([
    words('signal_customer_reported_unreachable', { reviewId: 'r_ChIJ', topQuote: 'x' }, 'One customer says that nobody answers.'),
    words('review_intelligence', [{ theme: 'customer_reported_unreachable', count: 1, quotes: [{ reviewId: 'r_ChIJ' }] }]),
    words('website_crawl_coverage', { provider: 'native', pagesInspected: 2, pageTypes: ['home', 'contact'] }),
    words('booking_capability', 'not_detected'), words('website_audit_score', 41), words('business_address', '1 Oak St'),
  ], [
    'Customers say nobody answers: One customer says that nobody answers.', 'Complaints in reviews: Customers say nobody answers: 1 review',
    'Pages that we read: 2 (home, contact)', 'Online booking: Not found on the pages that we read', 'Website score: 41 of 100', 'Address: 1 Oak St',
  ]);

  // 8. The same social page is shown once, also when two sources write its address in a different way.
  const pages = socialPages({ raw: { socialLinks: [{ platform: 'facebook', url: 'https://www.facebook.com/oakplumbing/', source: 'website' }] },
    enrichment: { detectedSocialUrls: ['https://facebook.com/OakPlumbing', 'https://x.com/oak', 'javascript:alert(1)'] } } as unknown as LeadRecord);
  assert.deepEqual(pages.map((page) => page.platform), ['Facebook', 'X']);

  // 9. The website check in plain words, also on leads that were checked long ago, and nothing twice.
  const part = (deficiencies: string[], status = 'observed') => ({ score: 1, max: 8, status, confidence: 'high', deficiencies, evidence: [] });
  assert.deepEqual(weakPoints({ ...site, signals: ['Customers cannot book online', 'The site uses a free website-builder address'], websiteAudit: { dimensions: {
    seo: part(['Missing meta description', 'No description for the results on Google']), bookingCapability: part(['No online booking']),
    accessibility: part(['2 image(s) lack explicit alt text']), trust: part(['Trust signals could not be fully verified'], 'unknown'),
  } } }), ['The site uses a free website-builder address', 'No description for the results on Google']);
  // A business without a website has no weak website, and nobody asks how one books on it.
  const none = { ...site, hasWebsite: false, signals: ['The business profile lists no website.'], websiteAudit: { dimensions: { contentQuality: part(['Very little text (6 words)']) } }, inquiryPathAudit: { bookingStatus: 'uncertain', formStatus: 'missing', phoneStatus: 'working', whatsappStatus: 'missing', failureReasons: [] } } as any;
  assert.deepEqual(weakPoints(none), []);
  assert.deepEqual(waysIn(none).map((way) => way.name), ['Phone']);
  // Its own software and its paper forms stand in the window as well.
  const software = softwareFacts({ softwareClues: { paperForms: [{ label: 'Registration', url: 'https://oak.example/r.pdf' }], googleForm: null, formsByEmail: null, officeJob: 'receptionist', portal: null, appStoreIds: ['1'], playStoreIds: [], wordpress: '5.8' },
    ownApp: { name: 'Oak', publisher: 'Mindbody', publishedByThem: false, url: 'https://apps.apple.com/app/id1', rating: 2.3, ratingCount: 48, updatedAt: null, complaints: [], observedAt: '' } } as any);
  assert.deepEqual(software.map((fact) => `${fact.name}: ${fact.words}`), ['App: Oak, 2.3★ from 48 ratings, published by Mindbody, not by them', 'Paper forms: Registration', 'Looks for: receptionist', 'WordPress: Version 5.8']);
  assert.deepEqual(softwareFacts({ softwareClues: undefined } as any), []);
  assert.equal(findingInWords('Thin visible content (130 words inspected)'), 'Very little text (130 words)');
  assert.equal(ownerReplies({ negativeReviewCount: 3, unansweredNegativeReviewCount: 3 } as any), 'We read 3 bad reviews, and the owner answered none of them.');
  assert.equal(ownerReplies({ negativeReviewCount: 0 } as any), null);

  // 10. What is missing is said once, with the reason, and never for something that is there.
  const known = { raw: { ...business, openingHours: [day('Monday', 'Closed')], decisionMakerResearch: { name: 'Ann Oak' } }, enrichment: { ...site, detectedEmail: 'ann@oak.example', pageSpeed: {}, reviewIntelligence: { analyzedReviewCount: 3 } } };
  assert.deepEqual(notKnown(known as any), []);
  assert.equal(notKnown({ raw: { name: 'Oak' }, enrichment: { ...site } } as any).length, 7);
}
