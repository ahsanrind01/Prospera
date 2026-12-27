import assert from 'node:assert';
import { manualMessage, planContact } from '../agents/contactStrategy/contactPlan';
import { plainMessages, runDraftingAgent, type DraftRequest } from '../agents/drafting/pipeline';
import { buildBrief } from '../agents/drafting/talkingPoints';
import { messageFaults, wordCount } from '../agents/drafting/validators';
import { LLMClient } from '../lib/core/llmClient';
import { decideLead } from '../lib/leadEngine/leadDecision';
import { INQUIRY_LOSS_SIGNALS } from '../lib/leadEngine/leadGenModes';
import { marketOf, permissionNeeded } from '../lib/leadEngine/permission';
import { MISSING_SENDER, publicBaseUrl } from '../lib/leadEngine/sender';
import { SIGNALS } from '../lib/signals/signalList';
import type { EnrichmentOutput, HarvestedSignal, RawLeadData, SignalHarvestOutput } from '../src/types';

const QUOTE = 'Called three times over two weeks and nobody picked up.';
const RAW = {
  placeId: 'place_writer', name: 'Alvarez Septic', category: 'Septic system service', city: 'Austin', country: 'US', address: '1 Main St, Austin, TX 78701, USA',
  phone: '+15125550144', website: 'https://alvarezseptic.example.com/', rating: 4.4, userRatingsTotal: 212,
  decisionMakerResearch: { name: 'Mike Alvarez', role: 'owner', confidence: 80 },
} as unknown as RawLeadData;

const signal = (kind: HarvestedSignal['kind'], type: string, weight: number, value: Record<string, unknown> = {}): HarvestedSignal => ({
  kind, type, weight, strength: 'strong', detail: `${type}.`, value, source: 'website', observedAt: new Date().toISOString(), corroborated: true,
} as unknown as HarvestedSignal);

const COMPLAINT = signal('pain', 'customer_reported_unreachable', 50, { unreachableReviewCount: 1, topQuote: QUOTE, publishedAt: '2025-11-03T00:00:00Z' });
const CLOSED = signal('pain', 'closed_evenings_evening_demand', 30, { closesEarlyEveryDay: true, closedWeekend: true });
const ADS = signal('money', 'google_ads_pixel', 35);
const REVIEWS = signal('money', 'high_review_volume', 30, { reviewCount: 212 });

export async function testOutreachWriter() {
  const generate = LLMClient.generate;
  const env = { ...process.env };
  const answers: unknown[] = [];
  const prompts: string[] = [];
  (LLMClient as any).generate = async (_agent: string, prompt: string) => {
    prompts.push(prompt);
    const answer = answers.shift();
    if (!answer) throw new Error('quota reached');
    return structuredClone(answer);
  };
  const write = (request: Partial<DraftRequest> = {}) => runDraftingAgent({ raw: RAW, signals: [ADS, CLOSED, COMPLAINT, REVIEWS], kind: 'sequence', ...request });

  try {
    Object.assign(process.env, { OUTREACH_SENDER_MODE: 'personal', OUTREACH_PERSONAL_NAME: 'Sam Reed', OUTREACH_POSTAL_ADDRESS: 'PO Box 12, Denver, CO 80201' });

    // 1. Without AI the email still says the strongest fact, in the customer's own words.
    const plain = await write();
    const { touch1, touch2, touch3, touch4 } = plain.sequence;
    assert.ok(touch1.message.includes(`"${QUOTE}"`), 'the review is quoted word for word');
    assert.ok(touch1.message.startsWith('Hi Mike,\n\nOne of your Google reviews from November 2025 says'), touch1.message);
    assert.match(touch1.message, /Google Ads/, 'and it says why missed calls cost this business more');
    assert.deepEqual([touch1, touch2, touch3, touch4].map((touch) => touch?.delayDays), [0, 3, 8, 15]);
    assert.match(touch3!.message, /close before 6 pm/, 'the third message brings a second fact, not the first one again');
    for (const touch of [touch1, touch2, touch3, touch4]) {
      assert.ok(touch!.message.includes('Sam Reed\nhttps://swarmforge.agency\nPO Box 12, Denver, CO 80201'), 'every email says who writes, where to look them up and from where');
      assert.match(touch!.message, /Reply "no" and I will not write again/, 'and how to say no');
      assert.deepEqual(touch!.message.match(/https?:\S+/g), ['https://swarmforge.agency'], 'no other link without a public page');
      assert.ok(touch!.message.includes('\n\n'), 'the paragraphs are kept');
    }
    assert.ok(wordCount(touch1.subject!) <= 7);
    assert.match(touch1.message, /\n\nI'm Sam Reed, a software engineer\. I can set up/, 'the first email says who offers this');
    for (const later of [touch2, touch3, touch4]) assert.doesNotMatch(later!.message, /software engineer/, 'and only the first one');

    // 2. A lead where one sign is weak gets one short email, and a lead without a problem gets a question.
    const single = await write({ signals: [CLOSED, REVIEWS], kind: 'single' });
    assert.deepEqual(Object.keys(single.sequence), ['touch1']);
    assert.ok(wordCount(single.message!) < 100, single.message);
    assert.match(single.message!, /Should I send you a short example for Alvarez Septic\?/, 'it asks for a small yes');
    const question = await write({ raw: { ...RAW, decisionMakerResearch: undefined }, signals: [REVIEWS], kind: 'single' });
    assert.match(question.message!, /^Hello,\n\nWith 212 Google reviews[\s\S]+What happens to a call when nobody can pick up\?/);

    // 3. The AI may only change the wording. Its text is used when every fact in it is ours.
    const good = {
      subject: 'the review from November 2025',
      messages: [
        `One of your Google reviews from November 2025 says: "${QUOTE}"\n\nYour website counts clicks from Google Ads, so some of those callers may cost you money.\n\nI can set up a small fix: the caller gets a text right away and can answer it.\n\nShould I send you a short example?`,
        'Do you want to see how the text after a missed call would look for Alvarez Septic?',
        'One more thing. Google shows that you close before 6 pm on most days and are closed on Saturday and Sunday. People who call then could get an answer right away. Is that useful?',
        'This is my last email about this. Should I leave it there?',
      ],
    };
    answers.push(good);
    const byAi = await write();
    assert.equal(byAi.subject, good.subject);
    assert.ok(byAi.message!.includes(good.messages[0].replace('I can set up', "I'm Sam Reed, a software engineer. I can set up")), 'the text stays as written, with its paragraphs');
    // The introduction never lands inside the words of a customer.
    const words = 'Nobody came. I can not recommend them to anyone.';
    const quoted = { ...good, messages: [`One of your Google reviews from November 2025 says: "${words}"\n\nA text to the caller would help here.\n\nShould I send you a short example for Alvarez Septic?`, ...good.messages.slice(1)] };
    answers.push(quoted);
    const besideQuote = await write({ signals: [ADS, CLOSED, { ...COMPLAINT, value: { ...COMPLAINT.value as object, topQuote: words } } as HarvestedSignal, REVIEWS] });
    assert.match(besideQuote.languageNotes, /^Written by AI/);
    assert.ok(besideQuote.message!.includes(`"${words}"`), besideQuote.message);
    assert.match(besideQuote.message!, /\n\nI'm Sam Reed, a software engineer\.\n\nShould I send/);
    assert.match(byAi.languageNotes, /^Written by AI/);

    const spoil = (change: (text: string) => string) => ({ ...good, messages: [change(good.messages[0]), ...good.messages.slice(1)] });
    const bad: Array<[string, ReturnType<typeof spoil>, RegExp]> = [
      ['a changed quote', spoil((text) => text.replace('three times', 'five times')), /not word for word/],
      ['a number that nobody measured', spoil((text) => text.replace('some of those callers', '14 of those callers')), /not in the facts: 14/],
      ['a name that we do not know', spoil((text) => text.replace('I can set up', 'Like for Baker Plumbing, I can set up')), /not in the facts: Baker/],
      ['a promise', spoil((text) => text.replace('I can set up', 'I guarantee it and can set up')), /claim or a promise/],
      ['a link', spoil((text) => `Look at https://example.com first.\n\n${text}`), /link/],
      ['a message about something else', spoil(() => 'Your website could look much nicer on a phone.\n\nShould I show you how?'), /main fact/],
    ];
    for (const [name, answer, fault] of bad) {
      answers.push(answer, answer);
      prompts.length = 0;
      const draft = await write();
      assert.equal(draft.message, plain.message, `${name} is not sent: the standard text takes its place`);
      assert.equal(draft.subject, plain.subject, 'the subject of a refused text is not used either');
      assert.equal(prompts.length, 2, 'the AI gets one second chance');
      assert.match(prompts[1], fault, `the second question names the fault: ${name}`);
    }
    answers.push({ ...good, subject: 'Re: quick question about 40% more revenue!' });
    assert.equal((await write()).subject, plain.subject, 'a subject like in mass emails is not used');

    // 4. Our own standard text passes the same checks, for every problem that we can write about.
    const values: Record<string, unknown> = {
      unreachableReviewCount: 2, topQuote: QUOTE, publishedAt: '2025-11-03', closesEarlyEveryDay: true, closedWeekend: true,
      problem: 'it has no form and no online booking', unansweredNegativeReviewCount: 3, reviewCount: 212, gone: true,
    };
    for (const type of INQUIRY_LOSS_SIGNALS) {
      const brief = buildBrief(RAW, [signal('pain', type, 40, values), ADS]);
      assert.equal(brief.points[0]?.type, type, `there are words for ${type}`);
      for (const message of plainMessages(brief, { kind: 'sequence' })) {
        const facts = [brief.business, brief.demand, 'Google', ...brief.points.flatMap((point) => [point.subject, point.fact, point.offer])].join(' . ');
        assert.deepEqual(messageFaults(message.text, { facts, mention: message.mention, maxWords: message.maxWords }), [], `${type}, ${message.key}: ${message.text}`);
      }
    }
    assert.ok(Object.keys(SIGNALS).length > INQUIRY_LOSS_SIGNALS.length);

    // 4b. A site that has a chat is not offered one, and no sentence speaks about jobs: a law firm has clients.
    for (const type of ['no_online_booking_appointment_trade', 'no_booking_capability', 'booking_complaint', 'booking_path_broken', 'inquiry_form_broken', 'form_capture_at_risk']) {
      const offer = (extra = {}) => buildBrief({ ...RAW, pickedService: 'assistant' }, [signal('pain', type, 40, { ...values, ...extra })]).points[0].offer;
      assert.match(offer(), /add a small chat/, type);
      assert.doesNotMatch(offer(), /on a job/, type);
      assert.doesNotMatch(offer({ chat: 'Tidio' }), /chat/, type);
    }

    // 4e. We say what we looked for and did not find. Nobody knows from a website that there is no other way.
    for (const type of ['no_online_booking_appointment_trade', 'no_booking_capability', 'phone_only_no_digital_capture']) {
      const { fact } = buildBrief({ ...RAW, pickedService: 'assistant' }, [signal('pain', type, 40, values)]).points[0];
      assert.match(fact, /\bI found\b/, type);
      assert.doesNotMatch(fact, /every|only way|has no/, type);
    }

    // 4c. "9 months ago" gives no month. Only a real date does.
    const read = (publishedAt: string) => buildBrief({ ...RAW, publicReviewSnippets: [{ text: `Bad. ${QUOTE}`, rating: 1, publishedAt }] } as RawLeadData, [COMPLAINT]).points[0];
    assert.equal(read('a year ago').fact, `One of your Google reviews says: "${QUOTE}"`);
    assert.equal(read('a year ago').subject, 'one of your reviews');
    assert.match(read('2025-11-03T10:00:00Z').fact, /from November 2025/);

    // 4d. Quotation marks are for the words of a customer, not for a sentence of our own.
    const ownWords = 'Your website has no online booking.';
    const check = (text: string) => messageFaults(`${text} Is that right for you today?`, { facts: `${ownWords} . One of your Google reviews says: "${QUOTE}"`, maxWords: 60 });
    assert.deepEqual(check(`A customer says: "${QUOTE}"`), []);
    assert.match(check(`I noticed this: "${ownWords}"`).join(' '), /no customer wrote/);

    // 5. A link goes in only when other people can open it.
    process.env.PUBLIC_BASE_URL = 'http://localhost:3000';
    assert.equal(publicBaseUrl(), null, 'the address in the example settings opens on nobody else\'s computer');
    process.env.PUBLIC_BASE_URL = 'https://prospera.example.com/';
    const linked = await write({ proofUrl: `${publicBaseUrl()}/proof/abc` });
    assert.ok(linked.message!.includes('https://prospera.example.com/proof/abc'));

    // 6. A message without a sender name cannot be mistaken for a finished one.
    process.env.OUTREACH_SENDER_MODE = '';
    assert.ok((await write()).message!.includes(MISSING_SENDER));
    process.env.OUTREACH_SENDER_MODE = 'personal';

    // 7. Who may be written to first.
    const site = { hasWebsite: true } as EnrichmentOutput;
    const uk = { ...RAW, country: 'United Kingdom', address: '4 Mill Lane, Leeds LS1 4AP, UK' };
    assert.equal(permissionNeeded(RAW, site, 'email'), null);
    assert.match(permissionNeeded(uk, site, 'email')!, /sole trader/);
    assert.equal(permissionNeeded({ ...uk, name: 'Alvarez Drainage Ltd' }, site, 'email'), null);
    assert.equal(permissionNeeded(uk, { companyNumber: '01234567' }, 'email'), null, 'the website prints a company number');
    assert.match(permissionNeeded({ ...RAW, country: 'Germany' }, site, 'email')!, /permission/);
    assert.equal(permissionNeeded(uk, site, 'phone' as never), null);
    assert.equal(marketOf({ address: '12 New England Ave, Boston, MA 02118' } as RawLeadData), 'US', 'a street name does not move a business to England');
    assert.equal(marketOf({ address: '4 Mill Lane, Leeds LS1 4AP' } as RawLeadData), 'GB');

    // 8. The plan follows from the decision, and a call uses the same facts as an email.
    const harvest = { mode: 'reviews', signals: [COMPLAINT, CLOSED, ADS, REVIEWS], moneyScore: 65, painScore: 80, changeScore: 0, painClusters: [], stagesCompleted: ['stage0_local'], skipped: [], harvestedAt: new Date().toISOString() } as unknown as SignalHarvestOutput;
    const withEmail = { hasWebsite: true, websiteExistenceStatus: 'exists', detectedEmail: 'mike@alvarezseptic.example.com', signals: [], summary: '' } as unknown as EnrichmentOutput;
    const plan = planContact({ raw: RAW, decision: decideLead({ raw: RAW, enrichment: withEmail, harvest }) });
    assert.deepEqual([plan.recommendedChannel, plan.primaryRoute?.destination, plan.backupRoute?.channel, plan.decision], ['email', 'mike@alvarezseptic.example.com', 'phone', 'contact']);
    assert.equal(plan.targetRole, 'Mike Alvarez, owner');
    assert.equal(manualMessage(RAW, harvest.signals, plan), undefined, 'an email needs no phone script');

    const soleTrader = decideLead({ raw: uk, enrichment: withEmail, harvest });
    assert.equal(soleTrader.nextStep, 'contact_by_hand', 'a possible sole trader is called, not emailed');
    const callPlan = planContact({ raw: uk, decision: soleTrader });
    assert.equal(callPlan.recommendedChannel, 'phone');
    const script = manualMessage(uk, harvest.signals, callPlan)!;
    assert.equal(script.type, 'phone_script');
    assert.ok(script.message.includes(QUOTE) && script.message.includes('Is Mike there?') && script.message.includes('Sam Reed'), script.message);
    assert.match(script.instructions[0], /TPS/, 'the UK has a list of numbers that must not be called');

    // 8b. A contact form gets the whole message: the fact, who we are, the offer, a small question and where to look us up.
    process.env.OUTREACH_SENDER_MODE = 'hybrid';
    process.env.OUTREACH_AGENCY_NAME = 'SwarmForge';
    const lawFirm = { ...RAW, name: 'Hale Law', category: 'Law firm', decisionMakerResearch: undefined } as RawLeadData;
    const form = manualMessage(lawFirm, [signal('pain', 'no_online_booking_appointment_trade', 40)], { ...callPlan, recommendedChannel: 'contact_form' })!;
    assert.equal(form.message, [
      'Hello,', 'I found no way to book a time on your website.',
      "I'm Sam Reed, a software engineer. I can add a small chat to your website that answers questions and offers a time, also when nobody is free to answer.",
      'Should I send you a short example for Hale Law?', 'Sam Reed\nSwarmForge\nhttps://swarmforge.agency',
    ].join('\n\n'));
    assert.match(form.instructions.join(' '), /refuses the link/);
    const noProblem = manualMessage(lawFirm, [REVIEWS], { ...callPlan, recommendedChannel: 'contact_form' })!;
    assert.match(noProblem.message, /What happens to a call when nobody can pick up\?\n\nSam Reed/, 'without a clue it asks our question');
    process.env.OUTREACH_SENDER_MODE = 'agency';
    assert.match(manualMessage(lawFirm, [REVIEWS], { ...callPlan, recommendedChannel: 'contact_form' })!.message, /I'm a software engineer\. I can/, 'a company has no first name');
    process.env.OUTREACH_SENDER_MODE = 'personal';

    const blocked = planContact({ raw: RAW, decision: decideLead({ raw: RAW, enrichment: withEmail, harvest }), suppression: { isSuppressed: true, doNotContact: true, inCooldown: false, reason: 'They said no.' } });
    assert.deepEqual([blocked.recommendedChannel, blocked.decision, blocked.reason], ['avoid', 'avoid_outreach', 'They said no.']);
  } finally {
    LLMClient.generate = generate;
    for (const name of ['OUTREACH_SENDER_MODE', 'OUTREACH_PERSONAL_NAME', 'OUTREACH_AGENCY_NAME', 'OUTREACH_POSTAL_ADDRESS', 'PUBLIC_BASE_URL']) {
      if (env[name] === undefined) delete process.env[name];
      else process.env[name] = env[name];
    }
  }
}
