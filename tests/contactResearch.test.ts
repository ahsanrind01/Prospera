import assert from 'node:assert/strict';
import { applyContactResearch, pickHunterEmail, researchContacts } from '../agents/contactStrategy/lib/contactResearch';
import { assessContactVerification } from '../agents/enrichment/lib/contactVerification';
import { resetProviderCircuits } from '../lib/budget/providerCircuitBreaker';
import { buildContactRoutes, emailCheck, emailRoute } from '../lib/leadEngine/contactRoutes';
import { clearWebSearchCache } from '../lib/search/webSearch';

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

/** One path to one checked address: published, web search, Hunter, confirmed guess. */
export async function testContactResearch() {
  const originalFetch = globalThis.fetch;
  const originalEnv = { ...process.env };
  const tag = Date.now().toString(36);
  let calls: URL[] = [];
  const hosts = () => calls.map((url) => url.hostname);
  const checked = () => calls.map((url) => url.searchParams.get('email')).filter(Boolean);

  /** Fake outside world. `mailboxes` lists the checker's answer for each address; anything else does not exist. */
  const world = (options: {
    mailboxes?: Record<string, string>; checkerStatus?: number; hunter?: object[]; search?: Array<{ title: string; url: string; snippet: string }>; zero?: object;
  } = {}) => {
    calls = [];
    clearWebSearchCache();
    resetProviderCircuits();
    globalThis.fetch = (async (input: any) => {
      const url = new URL(String(input));
      calls.push(url);
      if (url.hostname === 'api.quickemailverification.com') {
        if (options.checkerStatus) return json({ message: 'low credit' }, options.checkerStatus);
        const answer = options.mailboxes?.[url.searchParams.get('email')!] || 'invalid';
        return json({ result: answer === 'accept_all' ? 'valid' : answer, accept_all: String(answer === 'accept_all'), disposable: 'false', success: 'true' });
      }
      if (url.hostname === 'api.zerobounce.net') return json(options.zero || { status: 'valid', sub_status: '' });
      if (url.hostname === 'api.hunter.io') return json({ data: { emails: options.hunter || [] } });
      if (url.hostname === 'api.tavily.com') return json({ results: (options.search || []).map((item) => ({ title: item.title, url: item.url, content: item.snippet })) });
      throw new Error(`Unexpected request to ${url.hostname}`);
    }) as any;
  };
  const accepts = async () => true as const;
  const lead = (name: string, extra: object = {}): any => {
    const slug = name.toLowerCase().replace(/[^a-z]+/g, '');
    return { placeId: `${slug}-${tag}`, name, city: 'Austin', country: 'US', address: '12 Oak St, Austin, TX 78701', phone: '(512) 555-0142', website: `https://${slug}-${tag}.com`, ...extra };
  };
  const domainOf = (raw: any) => new URL(raw.website).hostname;
  const site = (...emails: string[]): any => ({
    detectedEmail: emails[0], contactDiscovery: { emails: emails.map((value) => ({ value, kind: 'email', source: 'official_site', sourceUrl: 'https://site.test/contact', observedAt: '2026-12-01T00:00:00Z', match: 'official_domain' })), phones: [], contactPages: [], contactForms: [], whatsappLinks: [] },
  });

  try {
    for (const key of Object.keys(process.env)) if (/^(HUNTER|SNOV|ZEROBOUNCE|QUICKEMAIL|VERIPHONE|TWILIO|TAVILY|FIRECRAWL|SERPAPI|CONTACT_RESEARCH)/.test(key)) delete process.env[key];
    process.env.HUNTER_API_KEY = 'h'; process.env.QUICKEMAILVERIFICATION_API_KEY = 'q'; process.env.ZEROBOUNCE_API_KEY = 'z'; process.env.TAVILY_API_KEY = 't';
    // Old paid phone services must stay untouched even when their keys are still set.
    process.env.VERIPHONE_API_KEY = 'v'; process.env.TWILIO_ACCOUNT_SID = 'a'; process.env.TWILIO_AUTH_TOKEN = 'b'; process.env.SNOV_API_USER_ID = 's'; process.env.SNOV_API_SECRET = 's';

    // 1. A live address on the business's own site ends the search after one free check.
    const oak = lead('Oak Tree Service');
    world({ mailboxes: { [`office@${domainOf(oak)}`]: 'valid' } });
    let result = await researchContacts(oak, site(`office@${domainOf(oak)}`), accepts);
    assert.equal(result.email, `office@${domainOf(oak)}`);
    assert.equal(result.emailStatus, 'valid');
    assert.equal(result.evidence?.source, 'official_site');
    assert.deepEqual(hosts(), ['api.quickemailverification.com']);

    // 2. A dead published address gives way to the next published one, before any paid search.
    const elm = lead('Elm Septic');
    world({ mailboxes: { 'elmseptic@comcast.net': 'valid' } });
    result = await researchContacts(elm, site(`old@${domainOf(elm)}`, 'elmseptic@comcast.net'), accepts);
    assert.equal(result.email, 'elmseptic@comcast.net');
    assert.ok(!hosts().includes('api.hunter.io') && !hosts().includes('api.tavily.com'));

    // 3. An address of the web agency that built the site is never the business.
    const fir = lead('Fir Locksmith');
    world({ hunter: [{ value: `info@${domainOf(fir)}`, type: 'generic', confidence: 90, verification: { status: 'valid' } }] });
    result = await researchContacts(fir, site('support@brightpixelagency.com'), accepts);
    assert.equal(result.email, `info@${domainOf(fir)}`);
    assert.ok(!checked().includes('support@brightpixelagency.com'));
    // Hunter had already checked its address, so no second check is paid for.
    assert.ok(!checked().includes(`info@${domainOf(fir)}`));

    // 4. A domain without a mail server is dead, and costs no credit to find out.
    const ash = lead('Ash Paving');
    world();
    result = await researchContacts(ash, site(`info@${domainOf(ash)}`), async () => false);
    assert.equal(result.emailStatus, 'invalid');
    assert.deepEqual(checked(), []);

    // 5. ZeroBounce answers only when the first checker cannot.
    const bay = lead('Bay Plumbing');
    world({ checkerStatus: 402 });
    result = await researchContacts(bay, site(`info@${domainOf(bay)}`), accepts);
    assert.deepEqual(hosts(), ['api.quickemailverification.com', 'api.zerobounce.net']);
    assert.equal(result.emailStatus, 'valid');

    // 6. Search results: another firm's address is refused, this firm's is accepted.
    const cedar = lead('Cedar Garage Doors');
    const cedarMail = 'cedargaragedoors@gmail.com';
    world({
      mailboxes: { [cedarMail]: 'valid', 'dallasdoors@gmail.com': 'valid' },
      search: [
        { title: 'Best garage doors in Dallas', url: 'https://dallasdoors.com/', snippet: 'Email dallasdoors@gmail.com today' },
        { title: 'Cedar Garage Doors - Austin, TX', url: 'https://www.facebook.com/cedargaragedoors', snippet: `Call (512) 555-0142 or write to ${cedarMail}` },
      ],
    });
    result = await researchContacts(cedar, site(), accepts);
    assert.equal(result.email, cedarMail);
    assert.equal(result.evidence?.source, 'web_search');
    assert.ok(!checked().includes('dallasdoors@gmail.com'));

    // 7. Another business's domain is not adopted just because one word matches.
    const pine = lead('Pine Ridge Fencing', { website: null });
    world({ search: [{ title: 'Ridge Runner Bikes', url: `https://ridgerunner-${tag}.com/`, snippet: 'Austin bike shop. hello@ridgerunner.com' }] });
    result = await researchContacts(pine, site(), accepts);
    assert.equal(result.email, null);
    assert.ok(!hosts().includes('api.hunter.io'));
    // Its own domain is, when the result names the business and its town.
    const palm = lead('Palm Harbor Movers', { website: null });
    const palmDomain = `palmharbormovers${tag}.com`;
    world({ search: [{ title: 'Palm Harbor Movers | Austin', url: `https://${palmDomain}/`, snippet: 'Local movers in Austin, TX' }], hunter: [{ value: `sam@${palmDomain}`, type: 'personal', position: 'Owner', confidence: 92, verification: { status: 'valid' } }] });
    result = await researchContacts(palm, site(), accepts);
    assert.equal(result.email, `sam@${palmDomain}`);
    assert.equal(result.evidence?.source, 'hunter');

    // 8. A guess counts only when the checker confirms that exact mailbox. The owner's own name goes first.
    const gum = lead('Gum Creek Towing');
    world({ mailboxes: { [`mike@${domainOf(gum)}`]: 'valid', [`info@${domainOf(gum)}`]: 'valid' } });
    result = await researchContacts(gum, { ...site(), ownerName: 'Mike Alvarez' }, accepts);
    assert.equal(result.email, `mike@${domainOf(gum)}`);
    assert.equal(result.evidence?.source, 'prospera_inference');
    // A server that accepts every name proves nothing, so guessing stops after one try.
    const yew = lead('Yew Pest Control');
    world({ mailboxes: Object.fromEntries(['info', 'office', 'contact', 'hello'].map((name) => [`${name}@${domainOf(yew)}`, 'accept_all'])) });
    result = await researchContacts(yew, site(), accepts);
    assert.equal(result.email, null);
    assert.equal(checked().length, 1);
    // Without any checker nothing is guessed.
    delete process.env.QUICKEMAILVERIFICATION_API_KEY; delete process.env.ZEROBOUNCE_API_KEY;
    const oakley = lead('Oakley Chimney');
    world();
    result = await researchContacts(oakley, site(), accepts);
    assert.equal(result.email, null);

    // 9. A second look at the same business is free; a new checker key asks again.
    const birch = lead('Birch Appliance Repair');
    world();
    await researchContacts(birch, site(`info@${domainOf(birch)}`), accepts);
    const before = calls.length;
    await researchContacts(birch, site(`info@${domainOf(birch)}`), accepts);
    assert.equal(calls.length, before);
    process.env.QUICKEMAILVERIFICATION_API_KEY = 'q';
    world({ mailboxes: { [`info@${domainOf(birch)}`]: 'valid' } });
    result = await researchContacts(birch, site(`info@${domainOf(birch)}`), accepts);
    assert.equal(result.emailStatus, 'valid');

    // 10. The result is written to the lead in one place, with its true source.
    const enrichment = site(`old@${domainOf(gum)}`);
    const raw = { ...gum, contactVerification: assessContactVerification(gum, enrichment) };
    applyContactResearch(raw, enrichment, {
      email: `mike@${domainOf(gum)}`, emailStatus: 'valid', records: [],
      evidence: { value: `mike@${domainOf(gum)}`, kind: 'email', source: 'prospera_inference', sourceUrl: gum.website, observedAt: '2026-12-01T00:00:00Z', match: 'official_domain' },
    });
    assert.equal(enrichment.detectedEmail, `mike@${domainOf(gum)}`);
    assert.equal(enrichment.contactDiscovery.emails[0].source, 'prospera_inference');
    assert.equal(raw.contactVerification.email, 'provider_verified');
    applyContactResearch(raw, enrichment, { email: `mike@${domainOf(gum)}`, emailStatus: 'invalid', records: [], evidence: null });
    assert.equal(emailRoute(raw, enrichment), null);

    // A mailbox that existed in spring can be gone in summer, so a check counts for 30 days, and only for the address that was checked.
    const confirmed = site(`mike@${domainOf(gum)}`);
    const business = { ...gum };
    applyContactResearch(business, confirmed, { email: `mike@${domainOf(gum)}`, emailStatus: 'valid', records: [], evidence: null });
    const trust = (days: number, enrichment: any = confirmed) => buildContactRoutes(business, enrichment, Date.now() + days * 86_400_000).find((route) => route.type === 'email')?.confidence;
    assert.deepEqual([trust(1), trust(29), trust(31)], ['verified', 'verified', 'likely']);
    assert.equal(emailCheck(business, confirmed, Date.now() + 45 * 86_400_000)?.daysAgo, 45);
    assert.equal(trust(1, site(`new@${domainOf(gum)}`)), 'likely', 'the website shows another address now, which nobody checked');
    // Leads from before this rule have the date in the list of checks. Without any date, nobody knows how old the check is.
    const older = { ...gum, contactVerification: { ...business.contactVerification!, emailConfirmed: undefined } };
    const record = { provider: 'quickemailverification', status: 'completed', email: `mike@${domainOf(gum)}`, emailStatus: 'valid', evidence: [], observedAt: new Date(Date.now() - 10 * 86_400_000).toISOString() };
    assert.equal(emailCheck(older, { ...confirmed, contactResearch: [record] } as any)?.fresh, true);
    assert.equal(emailCheck(older, { ...confirmed, contactResearch: [] } as any), null);
    // Hunter says when it checked an address. An old "valid" is asked again.
    const day = (ago: number) => new Date(Date.now() - ago * 86_400_000).toISOString().slice(0, 10);
    const listed = (date: string) => pickHunterEmail([{ value: 'mike@smith.com', type: 'personal', confidence: 90, verification: { status: 'valid', date } }], 'smith.com')!.status;
    assert.deepEqual([listed(day(5)), listed(day(200))], ['valid', 'unknown']);

    // 11. An internet-provider mailbox is usable for the first email. The web agency's address is not.
    assert.equal(emailRoute(elm, { detectedEmail: 'elmseptic@comcast.net' } as any), 'elmseptic@comcast.net');
    assert.equal(emailRoute(elm, { detectedEmail: 'support@brightpixelagency.com' } as any), null);

    // 12. Phone facts come from the number plan, for any town, at no cost.
    const phone = assessContactVerification({ ...elm, city: 'Boise', address: '1 Main St, Boise, ID 83702', phone: '(208) 342-1234' });
    assert.equal(phone.phoneNormalized, '+12083421234');
    assert.equal(phone.phoneValid, true);
    assert.equal(assessContactVerification({ ...elm, country: 'UK', city: 'Leeds', address: 'Leeds, UK', phone: '07911 123456' }).phoneLineType, 'mobile');
    assert.equal(assessContactVerification({ ...elm, phone: '000-000-0000' }).phone, 'invalid');

    // The app looks at good leads every week. A check counts for 30 days, so it is not bought again each time, and a day
    // without free checks does not make a good address "not checked".
    const maple = lead('Maple Plumbing');
    const owner = `mike@${domainOf(maple)}`;
    world({ mailboxes: { [owner]: 'valid' }, hunter: [{ value: owner, type: 'personal', position: 'Owner', confidence: 95 }] });
    const first = site();
    applyContactResearch(maple, first, await researchContacts(maple, first, accepts));
    assert.equal(emailCheck(maple, first)?.fresh, true);
    let copies = 0;
    const checkedDaysAgo = (days: number) => {
      const copy = structuredClone(maple);
      const at = new Date(Date.now() - days * 86_400_000).toISOString();
      copy.placeId += `-${copies++}`;
      Object.assign(copy.contactVerification.emailConfirmed, { at, record: { ...copy.contactVerification.emailConfirmed.record, observedAt: at } });
      return copy;
    };
    const again = async (raw: any, options: object) => {
      world(options);
      const enrichment = site();
      applyContactResearch(raw, enrichment, await researchContacts(raw, enrichment, accepts));
      return emailCheck(raw, enrichment);
    };
    assert.deepEqual(await again(checkedDaysAgo(8), {}), { daysAgo: 8, fresh: true }, 'it stays the check of that day');
    assert.equal(calls.length, 0, 'a check of last week costs nothing');
    assert.equal((await again(checkedDaysAgo(20), { mailboxes: { [owner]: 'valid' }, hunter: [{ value: owner, type: 'generic', confidence: 90 }] }))?.daysAgo, 0, 'renewed before it runs out');
    assert.deepEqual(await again(checkedDaysAgo(20), { checkerStatus: 402, zero: { error: 'out of credits' } }), { daysAgo: 20, fresh: true });
    const closed = checkedDaysAgo(20);
    await again(closed, { mailboxes: {}, hunter: [{ value: owner, type: 'generic', confidence: 90 }] });
    assert.notEqual(closed.contactVerification.email, 'provider_verified', 'a new "no such mailbox" wins');
    const bounced = checkedDaysAgo(3);
    bounced.bouncedEmails = [owner];
    assert.equal(await again(bounced, {}), null, 'an email that came back wins over every check');
    console.log('✅ Contact research: one checked address, never another firm\'s.');
  } finally {
    globalThis.fetch = originalFetch;
    for (const key of Object.keys(process.env)) if (!(key in originalEnv)) delete process.env[key];
    Object.assign(process.env, originalEnv);
    resetProviderCircuits();
    clearWebSearchCache();
  }
}
