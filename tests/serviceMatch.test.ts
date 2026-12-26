import assert from 'node:assert/strict';
import { manualMessage, planContact } from '../agents/contactStrategy/contactPlan';
import { plainMessages, runDraftingAgent } from '../agents/drafting/pipeline';
import { buildBrief } from '../agents/drafting/talkingPoints';
import { messageFaults } from '../agents/drafting/validators';
import { parseFeaturesAndSignals } from '../agents/enrichment/featureParser';
import { inspectWebsiteUncached } from '../agents/enrichment/inspector';
import { LLMClient } from '../lib/core/llmClient';
import { decideLead } from '../lib/leadEngine/leadDecision';
import { buildDecisionSummary } from '../lib/leadEngine/decisionSummary';
import { matchServices, SERVICES, serviceById, serviceOf, servicesOf } from '../lib/leadEngine/services';
import { findTrade } from '../lib/leadEngine/trades';
import { scoreSignals } from '../lib/signals/signalClusters';
import { detectSignals } from '../lib/signals/signalHarvester';
import { SIGNALS, signalLabel } from '../lib/signals/signalList';
import { lookUpApp } from '../server/services/externalSources/appStore';
import { findAppComplaint, findComplaints } from '../server/services/reviews/complaintPatterns';
import { analyzeReviewIntelligence } from '../server/services/reviews/reviewIntelligence';
import { buildProofPage } from '../server/services/proof/proofAssetRenderer';
import { DEFAULT_FILTERS, filterLeads } from '../src/lib/boardFilters';
import type { EnrichmentOutput, HarvestedSignal, LeadRecord, RawLeadData } from '../src/types';

const NOW = new Date();
const daysAgo = (days: number) => new Date(NOW.getTime() - days * 86_400_000).toISOString();

const business = (extra: object = {}): RawLeadData => ({
  placeId: 'p1', name: 'Bright Minds Academy', category: 'Learning center', address: '12 Oak St, Dallas, TX 75201', city: 'Dallas', country: 'US',
  phone: '+12145550134', website: 'https://brightminds.example/', rating: 4.3, userRatingsTotal: 90, googleMapsUrl: 'https://maps.google.com/?cid=1',
  verificationStatus: 'directory_verified', entityType: 'commercial_business', commercialEligibility: 'eligible', ...extra,
} as unknown as RawLeadData);
const site = (extra: object = {}): EnrichmentOutput => ({
  hasWebsite: true, websiteQuality: 'decent', websiteExistenceStatus: 'exists', sslStatus: 'https', signals: [], summary: '',
  detectedEmail: 'office@brightminds.example', bookingDetectionStatus: 'present', hasBookingOrPayment: true, ...extra,
} as unknown as EnrichmentOutput);
const signal = (kind: HarvestedSignal['kind'], type: string, weight: number, value: unknown = null): HarvestedSignal =>
  ({ kind, type, weight, strength: 'strong', detail: `${type}.`, value, source: 'local_html', observedAt: NOW.toISOString(), corroborated: false } as unknown as HarvestedSignal);
const signalsOf = (raw: RawLeadData, enrichment: EnrichmentOutput) => detectSignals(raw, enrichment);
const harvestOf = (signals: HarvestedSignal[]): any => ({ mode: 'reviews', signals, ...scoreSignals(signals), stagesCompleted: [], skipped: [], harvestedAt: NOW.toISOString() });
const best = (raw: RawLeadData, enrichment: EnrichmentOutput) => matchServices(signalsOf(raw, enrichment), raw)[0]?.id ?? null;
const reviews = (raw: RawLeadData, ...texts: string[]) => analyzeReviewIntelligence(raw, texts.map((text, index) => ({ text, rating: 1, publishedAt: daysAgo(20 + index), sourceUrl: `https://maps.google.com/r${index}` })))!;

const page = (body: string, head = '') =>
  `<html><head><title>Bright Minds Academy</title><meta name="viewport" content="width=device-width">${head}</head><body><h1>Bright Minds Academy</h1><p>We are the best and the service is great. Contact us about services.</p>${body}</body></html>`;
const parse = (body: string, head?: string) => parseFeaturesAndSignals(page(body, head), 'https://brightminds.example/', true, false, false, 200, false, { isWholeSite: true });

const reply = (body: unknown, status = 200) => new Response(typeof body === 'string' ? body : JSON.stringify(body), { status, headers: { 'content-type': 'text/html' } });
async function withFetch<T>(answer: (url: string) => Response | Error, run: () => Promise<T>): Promise<T> {
  const original = globalThis.fetch;
  globalThis.fetch = (async (input: any) => {
    const result = answer(String(input?.url || input));
    if (result instanceof Error) throw result;
    return result;
  }) as any;
  try { return await run(); } finally { globalThis.fetch = original; }
}

/** The app sells every service on swarmforge.agency, so every clue must lead to the service that solves it. */
export async function testServiceMatch() {
  // 0. A chat that the site already has is known to every message about it. We do not offer a second one.
  const withChat = signalsOf(business({ category: 'Dentist' }), site({ bookingDetectionStatus: 'not_detected', siteTools: [{ name: 'Tidio', kind: 'chat' }] }));
  assert.equal((withChat.find((item) => item.type === 'no_online_booking_appointment_trade')!.value as any).chat, 'Tidio');
  assert.doesNotMatch(buildBrief({ ...business(), pickedService: 'assistant' } as RawLeadData, withChat).points[0].offer, /chat/);
  // A form that nobody answers is no reason for a new website.
  const ignored = business();
  assert.equal(best(ignored, site({ reviewIntelligence: reviews(ignored, 'The online form is useless, they ignore your questions.') })), 'assistant');

  // 1. The list is the list on the website, and every problem that we can find has a service that solves it.
  assert.deepEqual(SERVICES.map((service) => service.id), ['assistant', 'website', 'web_app', 'mobile_app', 'maintenance', 'testing', 'ui_ux', 'ai_feature', 'ai_app']);
  const pointed = new Set(SERVICES.flatMap((service) => Object.keys(service.signals)));
  for (const type of pointed) assert.ok(type in SIGNALS, `"${type}" is a signal that the app can find`);
  // A low rating or an unclear complaint says that something is wrong, but not what we could sell.
  const unclear = ['rating_below_threshold', 'directional_review_pain'];
  for (const [type, info] of Object.entries(SIGNALS)) if (info.kind === 'pain' && !unclear.includes(type)) assert.ok(pointed.has(type), `"${type}" leads to a service`);

  // 2. What a website shows about the work behind it.
  const office = await parse(`
    <a href="/files/student-registration-2026.pdf">Student Registration Form (PDF)</a> <a href="/menu.pdf">Menu</a> <a href="/careers/employment-application.pdf">Employment Application</a>
    <a href="https://forms.gle/abc123">Enroll here</a> <p>Please email the completed form to our office.</p>
    <a href="https://portal.brightminds.example/login">Student Portal</a> <a href="https://clients.mindbodyonline.com/x">Client Login</a>
    <a href="https://apps.apple.com/us/app/bright-minds/id1234567890">App Store</a> <a href="https://play.google.com/store/apps/details?id=com.brightminds.app">Google Play</a>
    <p>We are hiring! We are looking for a receptionist to join us.</p>`, '<meta name="generator" content="WordPress 5.8.3">');
  assert.deepEqual(office.softwareClues!.paperForms, [{ label: 'Student Registration Form', url: 'https://brightminds.example/files/student-registration-2026.pdf' }]);
  assert.deepEqual(office.softwareClues!.googleForm, { label: 'Enroll here', url: 'https://forms.gle/abc123' });
  assert.match(office.softwareClues!.formsByEmail!, /email the completed form/);
  assert.equal(office.softwareClues!.portal, 'https://portal.brightminds.example/login', 'a login at another company is not their own software');
  assert.deepEqual([office.softwareClues!.appStoreIds, office.softwareClues!.playStoreIds], [['1234567890'], ['com.brightminds.app']]);
  assert.equal(office.softwareClues!.wordpress, '5.8');
  assert.equal(office.softwareClues!.officeJob, 'receptionist');
  const quiet = await parse('<a href="/brochure.pdf">Our brochure</a> <a href="/login">Login</a> <p>Meet our receptionist Jane. Fill in the form and we call you.</p>');
  assert.deepEqual(quiet.softwareClues, { paperForms: [], googleForm: null, formsByEmail: null, officeJob: null, portal: null, appStoreIds: [], playStoreIds: [], wordpress: null });

  // 3. What customers write about the office and about an app.
  const themes = (text: string) => findComplaints(text, 1).map((item) => item.theme);
  for (const text of [
    'They lost my paperwork and asked me to fill in the same forms again.', 'We were double booked twice this month.', 'I was charged twice for the same class.',
    'They had no record of my appointment.', 'They mixed up our schedule and nobody told us the class was cancelled.', 'The office is completely disorganized.', 'I had to call five times to get an update.',
  ]) assert.ok(themes(text).includes('office_mistakes'), text);
  for (const text of ['They messed up my order and the fries were cold.', 'The technician was rude.', 'My tree fell on the fence.', 'Never had any mix up with bookings.']) {
    assert.ok(!themes(text).includes('office_mistakes'), text);
  }
  assert.ok(themes('Their app crashes every time I open it.').includes('app_problem'));
  assert.ok(!themes('I paid with Cash App and it did not work.').includes('app_problem'));
  assert.ok(themes('I wish they had an app to see the schedule.').includes('wants_app'));
  assert.deepEqual([findAppComplaint('Keeps crashing. I cannot log in since the update.')?.kind, findAppComplaint('So confusing. Impossible to find anything.')?.kind, findAppComplaint('I love it')], ['faulty', 'hard_to_use', null]);

  // 4. Apple's list of apps: free, without a key. Only an app that carries the name of the business counts.
  const record = {
    trackName: 'Bright Minds Academy', sellerName: 'Bright Minds Academy LLC', artistName: 'Bright Minds Academy LLC', averageUserRating: 2.4, userRatingCount: 61,
    currentVersionReleaseDate: daysAgo(900), version: '1.2', trackViewUrl: 'https://apps.apple.com/us/app/id1234567890',
  };
  const entry = (rating: string, title: string, content: string) => ({ 'im:rating': { label: rating }, title: { label: title }, content: { label: content }, updated: { label: daysAgo(40) } });
  const apple = (result: object, entries: unknown = []) => (url: string) => url.includes('/lookup') ? reply(`\n\n\n${JSON.stringify({ resultCount: 1, results: [result] })}`) : reply({ feed: { entry: entries } });
  const asked: string[] = [];
  const own = (await withFetch((url) => { asked.push(url); return apple(record, [entry('5', 'Good', 'Love it, never crashes'), entry('1', 'Broken', 'It crashes when I open my timetable.')])(url); },
    () => lookUpApp(business(), { appStoreIds: ['1234567890'], playStoreIds: [] })))!;
  assert.deepEqual([own.name, own.rating, own.ratingCount, own.publishedByThem], ['Bright Minds Academy', 2.4, 61, true]);
  assert.deepEqual(own.complaints.map((item) => [item.kind, item.quote]), [['faulty', 'It crashes when I open my timetable.']]);
  assert.ok(asked.every((url) => url.startsWith('https://itunes.apple.com/') && !url.includes('Minds')), 'only the number of the app leaves the computer');
  const ask = (raw: RawLeadData, result: object, id = '1') => withFetch(apple(result), () => lookUpApp(raw, { appStoreIds: [id], playStoreIds: [] }));
  assert.equal(await ask(business(), { ...record, trackName: 'Mindbody', sellerName: 'Mindbody Inc', artistName: 'Mindbody Inc' }, '2'), null, 'the app of a booking service is not theirs');
  assert.equal(await ask(business(), { ...record, userRatingCount: 90_000 }, '3'), null, 'an app with 90,000 ratings does not belong to one small office');
  assert.equal((await ask(business(), { ...record, sellerName: 'Gym Apps Ltd', artistName: 'Gym Apps Ltd' }, '4'))!.publishedByThem, false);
  assert.equal(await withFetch(() => new TypeError('offline'), () => lookUpApp(business(), { appStoreIds: ['5'], playStoreIds: [] })), null);
  assert.equal((await lookUpApp(business(), { appStoreIds: [], playStoreIds: ['com.brightminds.app'] }))!.rating, null, 'Google Play has no free list, so we only know that the app exists');
  // One review comes as an object and not as a list.
  assert.equal((await withFetch(apple(record, entry('2', 'Bad', 'Confusing menu')), () => lookUpApp(business(), { appStoreIds: ['6'], playStoreIds: [] })))!.complaints.length, 1);

  // 5. "No HTTPS" is said only when the secure address really fails. Google often lists the old http address.
  const HOME = page('<p>Students learn here in small groups. Our teachers help them with school work every day of the week. </p>'.repeat(4));
  const noBrowser = async (url: string) => ({ html: '', finalUrl: url });
  const secureWorks = await withFetch(() => reply(HOME), () => inspectWebsiteUncached('http://203.0.113.21/', noBrowser));
  assert.equal(secureWorks.sslStatus, 'https');
  assert.ok(!secureWorks.heuristicFlags.some((flag) => /HTTPS/.test(flag)));
  const refused = Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNREFUSED' } });
  const noSecure = await withFetch((url) => url.startsWith('https:') ? refused : reply(HOME), () => inspectWebsiteUncached('http://203.0.113.22/', noBrowser));
  assert.equal(noSecure.sslStatus, 'http_only');
  const slow = await withFetch((url) => url.startsWith('https:') ? new DOMException('late', 'TimeoutError') : reply(HOME), () => inspectWebsiteUncached('http://203.0.113.23/', noBrowser));
  assert.equal(slow.sslStatus, 'unknown', 'no answer in time proves nothing');
  const failsWith = (code: string) => withFetch(() => Object.assign(new TypeError('fetch failed'), { cause: { code } }), () => inspectWebsiteUncached('https://203.0.113.24/', noBrowser));
  assert.equal((await failsWith('CERT_HAS_EXPIRED')).sslStatus, 'https_invalid_certificate', 'also when no browser is installed');
  assert.equal((await failsWith('UNABLE_TO_VERIFY_LEAF_SIGNATURE')).sslStatus, 'unknown', 'browsers repair this one by themselves');

  // 6. Each kind of business lands at the service that solves its problem.
  assert.equal(findTrade('Language school')?.name, 'Language school');
  assert.equal(findTrade('Martial arts school')?.regulars, true);
  const appFacts = { name: 'Bright Minds', publisher: 'Bright Minds Academy LLC', publishedByThem: true, url: 'https://apps.apple.com/app/id1', rating: 4.6, ratingCount: 40, updatedAt: daysAgo(60), complaints: [], observedAt: NOW.toISOString() };
  const bad = (kind: string, quote: string) => ({ kind, quote, rating: 1, publishedAt: daysAgo(30) });
  const clues = (extra: object) => ({ softwareClues: { paperForms: [], googleForm: null, formsByEmail: null, officeJob: null, portal: null, appStoreIds: [], playStoreIds: [], wordpress: null, ...extra } });
  const cases: Array<[string, RawLeadData, EnrichmentOutput, string | null]> = [
    ['no website', business({ website: null }), site({ hasWebsite: false, websiteExistenceStatus: 'none', websiteQuality: 'none' }), 'website'],
    // A missing or broken certificate is a repair. A new website for that alone would be too much.
    ['no secure connection', business(), site({ sslStatus: 'http_only' }), 'maintenance'],
    ['a certificate that is not valid', business(), site({ sslStatus: 'https_invalid_certificate' }), 'maintenance'],
    ['no secure connection and bad on phones', business(), site({ sslStatus: 'http_only', inquiryPathAudit: { bookingStatus: 'working', formStatus: 'working', phoneStatus: 'working', whatsappStatus: 'missing', mobileStatus: 'degraded', failureReasons: [] } }), 'website'],
    ['a customer says that the website is wrong', business(), site({ reviewIntelligence: reviews(business(), 'The website is outdated and shows prices from years ago.') }), 'website'],
    ['paper forms', business(), site(clues({ paperForms: [{ label: 'Registration Form', url: 'https://brightminds.example/r.pdf' }] })), 'web_app'],
    ['the office loses things', business(), site({ reviewIntelligence: reviews(business(), 'They lost my paperwork twice.', 'We were double booked again.') }), 'web_app'],
    ['an app that crashes', business(), site({ ownApp: { ...appFacts, rating: 2.4, complaints: [bad('faulty', 'It crashes when I open it.')] } }), 'testing'],
    ['an app that nobody understands', business(), site({ ownApp: { ...appFacts, rating: 4.1, complaints: [bad('hard_to_use', 'So confusing to find anything.')] } }), 'ui_ux'],
    ['an app that nobody updates', business(), site({ ownApp: { ...appFacts, updatedAt: daysAgo(900) } }), 'maintenance'],
    ['a good app of its own', business(), site({ ownApp: appFacts }), 'ai_feature'],
    ['customers ask for an app', business(), site({ reviewIntelligence: reviews(business(), 'I wish they had an app to see the timetable.') }), 'mobile_app'],
    ['a booking link that is broken', business(), site({ inquiryPathAudit: { bookingStatus: 'broken', formStatus: 'working', phoneStatus: 'working', whatsappStatus: 'missing', failureReasons: [] } }), 'maintenance'],
    ['an old WordPress', business(), site(clues({ wordpress: '5.8' })), 'maintenance'],
    ['nobody answers', business(), site({ reviewIntelligence: reviews(business(), 'I called three times and nobody answered the phone.') }), 'assistant'],
    ['nothing to see', business({ category: 'Tree service', userRatingsTotal: 12 }), site(), null],
  ];
  for (const [name, raw, enrichment, expected] of cases) assert.equal(best(raw, enrichment), expected, name);

  // Many clues together: the strongest problem decides, and the rest is kept as a second choice.
  const mixedRaw = business();
  const mixed = site({ ...clues({ paperForms: [{ label: 'Registration Form', url: 'https://brightminds.example/r.pdf' }] }), sslStatus: 'http_only', reviewIntelligence: reviews(mixedRaw, 'Called three times and nobody picked up.', 'No one answers the phone, ever.', 'They lost my paperwork.') });
  const ranked = matchServices(signalsOf(mixedRaw, mixed), mixedRaw);
  assert.deepEqual([ranked[0].strength, ranked.slice(0, 3).map((item) => item.id).sort()], ['clear', ['assistant', 'maintenance', 'web_app']]);
  assert.ok(ranked[0].score >= ranked[1].score && ranked[1].score >= ranked[2].score);
  // A guess is never called a clear problem: many regular customers and no app.
  const guess = matchServices(signalsOf(business({ userRatingsTotal: 400, category: 'Martial arts school' }), site(clues({}))), business());
  assert.deepEqual([guess[0].id, guess[0].strength], ['mobile_app', 'clue']);
  // An app that another company publishes cannot be repaired by us.
  assert.notEqual(best(business(), site({ ownApp: { ...appFacts, publishedByThem: false, rating: 2.1, complaints: [bad('faulty', 'It crashes.')] } })), 'testing');

  // 7. The decision, the price, the email, the call and the page all speak about that one service.
  const generate = LLMClient.generate;
  const env = { ...process.env };
  (LLMClient as any).generate = async () => { throw new Error('quota reached'); };
  try {
    Object.assign(process.env, { OUTREACH_SENDER_MODE: 'personal', OUTREACH_PERSONAL_NAME: 'Sam Reed' });
    const raw = business({ userRatingsTotal: 180 });
    const enrichment = site(clues({ paperForms: [{ label: 'Registration Form', url: 'https://brightminds.example/r.pdf' }] }));
    const harvest = harvestOf(signalsOf(raw, enrichment));
    const decision = decideLead({ raw, enrichment, harvest });
    assert.deepEqual([decision.service?.id, decision.topProblem?.type, decision.disposition, decision.nextStep], ['web_app', 'manual_paperwork', 'hot', 'write_email']);
    const summary = buildDecisionSummary(decision, raw, harvest);
    assert.equal(summary.service, 'web_app');
    assert.match(summary.oneExtraCustomerMath, /\$1,200/);
    const email = await runDraftingAgent({ raw, signals: harvest.signals, kind: 'sequence' });
    assert.match(email.message!, /"Registration Form"[\s\S]+web app/);
    assert.doesNotMatch(Object.values(email.sequence).map((touch) => touch!.message).join('\n'), /caller|missed call|chat/i, 'an email about paper forms does not sell a text after a missed call');
    assert.match(email.sequence.touch3!.message, /Forex Official Academy/, 'the proof is the one that fits');
    const page = buildProofPage({ raw, signalHarvest: harvest } as unknown as LeadRecord)!;
    assert.match(page.offers.join(' '), /web app/);
    const noAddress = site({ ...enrichment, detectedEmail: null });
    const byHand = decideLead({ raw, enrichment: noAddress, harvest });
    assert.match(manualMessage(raw, harvest.signals, planContact({ raw, decision: byHand }))!.message, /Registration Form[\s\S]+web app/);

    // An app of their own is no problem, so nobody asks whether it is solved.
    const appOwner = [signal('money', 'own_software', 25, { app: 'Bright' })];
    const appCall = manualMessage(raw, appOwner, planContact({ raw, decision: decideLead({ raw, enrichment: noAddress, harvest: harvestOf(appOwner) }) }))!.message;
    assert.match(appCall, /app of your own/);
    assert.doesNotMatch(appCall, /still a problem/);
    // "Also" needs something before it.
    const adsOnly = buildBrief({ ...raw, pickedService: 'website' } as RawLeadData, [signal('money', 'google_ads_active', 45)]);
    assert.match(adsOnly.demand!, /^You run ads on Google/);

    // The user can choose another service. Then everything is about that one, also when we found no problem for it.
    for (const service of SERVICES) {
      const picked = { ...raw, pickedService: service.id } as RawLeadData;
      const chosen = decideLead({ raw: picked, enrichment, harvest });
      assert.equal(chosen.service?.id, service.id);
      assert.equal(chosen.nextStep, 'write_email', `the user wants to pitch ${service.name}, so there is an email`);
      if (service.id === 'testing') assert.equal(chosen.breakdown.inquiryLoss!.score, 0, 'paper forms are no proof that they need testing');
      const brief = buildBrief(picked, harvest.signals);
      for (const message of plainMessages(brief, { kind: chosen.disposition === 'hot' ? 'sequence' : 'single' })) {
        const facts = [brief.business, brief.demand, brief.offer, brief.question, brief.proof, 'Google', ...brief.points.flatMap((point) => [point.subject, point.fact, point.offer])].join(' . ');
        assert.deepEqual(messageFaults(message.text, { facts, mention: message.mention, maxWords: message.maxWords }), [], `${service.id}: ${message.text}`);
      }
    }
  } finally {
    LLMClient.generate = generate;
    for (const name of ['OUTREACH_SENDER_MODE', 'OUTREACH_PERSONAL_NAME']) { if (env[name] === undefined) delete process.env[name]; else process.env[name] = env[name]; }
  }

  // The score follows the same rule: only what we can solve gives points, and hints alone give at most half of them.
  const judge = (raw: RawLeadData, enrichment: EnrichmentOutput) => {
    const harvest = harvestOf(signalsOf(raw, enrichment));
    const decision = decideLead({ raw, enrichment, harvest });
    return { ...decision, problemPoints: decision.breakdown.inquiryLoss!.score, summary: buildDecisionSummary(decision, raw, harvest) };
  };
  const noSite = judge(business({ website: null, userRatingsTotal: 60 }), site({ hasWebsite: false, websiteExistenceStatus: 'none', websiteQuality: 'none', detectedEmail: null, bookingDetectionStatus: 'unknown' }));
  assert.deepEqual([noSite.service?.id, noSite.disposition, noSite.nextStep], ['website', 'warm', 'contact_by_hand'], 'many customers and no website: worth a call');
  assert.equal(judge(business({ rating: 3.2 }), site()).problemPoints, judge(business({ rating: 4.8 }), site()).problemPoints, 'no service of ours repairs a low rating');
  const hints = judge(business({ userRatingsTotal: 400, category: 'Martial arts school' }), site(clues({ officeJob: 'receptionist' })));
  assert.equal(hints.topProblem, null);
  assert.ok(hints.problemPoints <= 20, `${hints.problemPoints} points for hints only`);
  assert.match(hints.summary.door, /^Only a hint: /);
  const deskJob = judge(business({ userRatingsTotal: 90 }), site({ ...clues({ officeJob: 'receptionist' }), bookingDetectionStatus: 'missing', inquiryPathAudit: { bookingStatus: 'missing', formStatus: 'working', phoneStatus: 'working', whatsappStatus: 'missing', failureReasons: [] } }));
  assert.deepEqual([deskJob.service?.id, deskJob.summary.door], ['assistant', 'Only a hint: looks for office staff'], 'a job advert says more than a missing booking page');
  assert.equal(judge(business({ userRatingsTotal: 5 }), site()).summary.door, 'No clear problem found');

  // 8. The board can show one service, and older leads get a service from the signals that they already have.
  const lead = (id: string, signals: HarvestedSignal[], extra: object = {}): LeadRecord =>
    ({ id, runId: 'r', status: 'awaiting_approval', raw: business(), createdAt: NOW.toISOString(), updatedAt: NOW.toISOString(), signalHarvest: harvestOf(signals), ...extra } as unknown as LeadRecord);
  const calls = lead('calls', [signal('pain', 'customer_reported_unreachable', 50), signal('pain', 'manual_paperwork', 35)]);
  const paper = lead('paper', [signal('pain', 'manual_paperwork', 35)]);
  const sent = lead('sent', [signal('pain', 'manual_paperwork', 35)], { decisionSummary: { service: 'website' } });
  const nothing = lead('nothing', []);
  const all = [calls, paper, sent, nothing];
  const show = (filters: object) => filterLeads(all, { ...DEFAULT_FILTERS, ...filters }).map((item) => item.id);
  assert.equal(serviceOf(calls), 'assistant');
  assert.equal(serviceOf(sent), 'website', 'the service that the email was about stays the service of the lead');
  assert.equal(serviceOf({ ...sent, raw: { ...sent.raw, pickedService: 'ui_ux' } } as LeadRecord), 'ui_ux', 'the user has the last word');
  assert.deepEqual(servicesOf(calls).map((item) => item.id), ['assistant', 'web_app']);
  assert.deepEqual(show({ service: 'web_app' }), ['paper']);
  assert.deepEqual(show({ service: 'web_app', alsoFits: true }), ['calls', 'paper', 'sent']);
  assert.deepEqual(show({ service: 'none' }), ['nothing']);
  assert.deepEqual(show({ clue: 'customer_reported_unreachable' }), ['calls']);
  assert.deepEqual(show({ trade: findTrade('Learning center')!.name }), ['calls', 'paper', 'sent', 'nothing']);
  assert.deepEqual(show({ trade: 'Roofer' }), []);

  assert.equal(serviceById('nonsense'), null);
  assert.ok(signalLabel('manual_paperwork'));
}
