import assert from 'node:assert/strict';
import dns from 'node:dns/promises';
import { runEnrichmentAgent } from '../agents/enrichment/pipeline';
import { parseFeaturesAndSignals } from '../agents/enrichment/featureParser';
import { findCompanyNumber, findSignedOwner } from '../agents/enrichment/lib/siteFacts';
import { siteAgreement } from '../agents/enrichment/lib/siteIdentity';
import { detectStructuralInquiryLoss } from '../lib/signals/structuralInquiryLoss';
import { lookUpCompany } from '../server/services/externalSources/companiesHouse';
import { LLMClient } from '../lib/core/llmClient';
import type { RawLeadData } from '../src/types';

const SITE = 'https://203.0.113.21/';
const page = (body: string) => `<html><head><title>Smith Tree Care</title><meta name="viewport" content="width=device-width"></head><body><h1>Smith Tree Care</h1>
  <p>We are the best and the service is great. Contact us about our services and the price. ${'Trees are trimmed and removed by a careful crew. '.repeat(6)}</p>${body}</body></html>`;
const lead = (extra: Partial<RawLeadData> = {}): RawLeadData => ({
  placeId: 'p1', name: 'Smith Tree Care', address: '1201 S Congress Ave, Austin, TX 78704', phone: '(512) 555-0142', website: null,
  city: 'Austin', country: 'United States', category: 'Tree service', rating: 4.6, userRatingsTotal: 120, verificationStatus: 'directory_verified', ...extra,
} as RawLeadData);

async function withFetch<T>(reply: (url: string) => { status?: number; body?: string; json?: unknown } | undefined, run: () => Promise<T>): Promise<T> {
  const original = globalThis.fetch;
  globalThis.fetch = (async (input: any) => {
    const url = String(input?.url || input);
    const found = reply(url) || { status: 404, body: 'not found' };
    return new Response(found.json ? JSON.stringify(found.json) : found.body ?? '', { status: found.status ?? 200, headers: { 'content-type': found.json ? 'application/json' : 'text/html' } });
  }) as any;
  try { return await run(); } finally { globalThis.fetch = original; }
}

/** The research step writes down what it saw. It never asks an AI and never invents a gap. */
export async function testResearch() {
  const before = { ...process.env };
  const generate = LLMClient.generate;
  const lookup = dns.lookup;
  (dns as any).lookup = async () => [{ address: '203.0.113.30', family: 4 }];
  (LLMClient as any).generate = async () => { throw new Error('research must not ask an AI'); };
  process.env.WEBSITE_HEADLESS_FIRST = 'false';
  delete process.env.FIRECRAWL_API_KEY;
  try {
    // A site with only a phone number: facts, and nothing about "trust gaps" or "digital dominance".
    const read = await withFetch((url) => (url === SITE ? { body: page('<a href="tel:+15125550142">Call (512) 555-0142</a><footer>1201 South Congress Avenue, Austin</footer>') } : undefined),
      () => runEnrichmentAgent(lead({ website: SITE })));
    assert.equal(read.websiteExistenceStatus, 'exists');
    assert.equal(read.summary, 'The website opens. A customer can only phone.');
    assert.ok(read.signals.includes('Customers cannot book online'), read.signals.join(' | '));
    assert.equal(read.websiteCrawl?.pagesInspected, 1);
    for (const gone of ['commercialGaps', 'trustGaps', 'seoGaps', 'recommendedImprovements', 'websiteOpportunitySummary', 'conversionOpportunities', 'digitalPainOpportunity']) {
      assert.equal((read as any)[gone], undefined, gone);
    }

    // Google shows a booking page that the site itself does not link to. "No online booking" would be a false claim.
    const booking = 'https://booksy.com/en-us/1_smith-tree-care';
    const booked = await withFetch((url) => (url === SITE ? { body: page('<a href="tel:+15125550142">Call (512) 555-0142</a>') } : url === booking ? { body: 'ok' } : undefined),
      () => runEnrichmentAgent(lead({ website: SITE, bookingLink: booking })));
    assert.deepEqual([booked.bookingDetectionStatus, booked.bookingProvider, booked.contactDiscovery?.bookingLinks], ['present', 'Booksy', [booking]]);
    assert.ok(!booked.signals.includes('Customers cannot book online'));
    assert.equal(booked.summary, 'The website opens. A customer can book online or phone.');
    assert.ok(!detectStructuralInquiryLoss(booked, lead({ category: 'Hair salon' })).some((signal) => signal.type === 'no_online_booking_appointment_trade'));

    // Google lists a page of links. The real website is one of them, so nobody is told "you have no website".
    const viaLinks = lead({ linkPage: 'https://linktr.ee/smithtreecare' });
    const linked = await withFetch((url) => (url === viaLinks.linkPage
      ? { body: `<link rel="stylesheet" href="https://assets.example.net/a.css"><a href="https://www.instagram.com/smithtree/">Photos</a><a href="mailto:hello@smithtree.example.com">Write</a><a href="${SITE}">Our website</a>` }
      : url === SITE ? { body: page('') } : undefined), () => runEnrichmentAgent(viaLinks));
    assert.deepEqual([viaLinks.website, linked.websiteExistenceStatus], [SITE.replace(/\/$/, ''), 'exists']);
    assert.ok(linked.contactDiscovery?.emails.some((email) => email.value === 'hello@smithtree.example.com' && email.source === 'link_hub'));
    assert.ok(viaLinks.socialLinks?.some((link) => link.platform === 'instagram'));

    // The same phone or the same street proves that a site belongs to a listing. The same town does not.
    const parse = (body: string) => parseFeaturesAndSignals(page(body), SITE, true, false, false, 200, false, { isWholeSite: true });
    const same = siteAgreement(lead(), await parse('<p>Find us at 1201 South Congress Avenue in Austin</p>'));
    assert.deepEqual([same.phone, same.street, same.name], [false, true, true]);
    const other = siteAgreement(lead(), await parse('<p>Call (512) 555-0199. 88 Oak Street, Austin, TX 78704</p>'));
    assert.deepEqual([other.phone, other.street], [false, false]);
    assert.equal(siteAgreement(lead(), await parse('<p>Call 512.555.0142 now</p>')).phone, true);

    // A business that was found by web search counts as confirmed once its own site shows its name and number.
    const found = lead({ placeId: 'web_search_x', website: 'https://203.0.113.22/', verificationStatus: 'web_unverified', address: '' });
    await withFetch((url) => (url === found.website ? { body: page('<p>Call (512) 555-0142</p>') } : undefined), () => runEnrichmentAgent(found));
    assert.equal(found.verificationStatus, 'observed');
    const stranger = lead({ placeId: 'web_search_y', website: 'https://203.0.113.23/', verificationStatus: 'web_unverified', address: '' });
    await withFetch((url) => (url === stranger.website ? { body: page('<p>Call (512) 555-0777</p>') } : undefined), () => runEnrichmentAgent(stranger));
    assert.equal(stranger.verificationStatus, 'web_unverified');

    // A listing without a website may still have one. It is used only when its phone or street is the same.
    process.env.TAVILY_API_KEY = 'tvly-test';
    process.env.SERPAPI_KEY = '';
    process.env.SERPAPI_API_KEY = '';
    const search = (name: string, site: string, body: string) => (url: string) => {
      if (url.includes('api.tavily.com')) return { json: { results: [{ title: `${name} - Austin`, url: `${site}/`, content: `${name} in Austin, TX` }], usage: { credits: 1 } } };
      return url.startsWith(site) && !url.includes('robots') ? { body } : undefined;
    };
    const hidden = lead();
    await withFetch(search('Smith Tree Care', 'https://smithtreecare.com', page('<p>Call (512) 555-0142</p>')), () => runEnrichmentAgent(hidden));
    assert.equal(hidden.website, 'https://smithtreecare.com');
    const namesake = lead({ placeId: 'p2', name: 'Oakley Tree Care' });
    const kept = await withFetch(search('Oakley Tree Care', 'https://oakleytreecare.com', page('<p>Call (512) 555-0199</p>')), () => runEnrichmentAgent(namesake));
    assert.equal(namesake.website, null);
    assert.equal(kept.possibleWebsite, 'https://oakleytreecare.com');
    assert.equal(kept.websiteExistenceStatus, 'none');

    // The owner signs the reply. The customer who is thanked in it is not the owner.
    assert.equal(findSignedOwner(['Glad to help, Sarah! Mike Alvarez, Owner'], 'Smith Tree Care'), 'Mike Alvarez');
    assert.equal(findSignedOwner(['Thank you Sarah Miller - Owner', 'Thanks, Sarah Miller - Owner', 'This is not acceptable, the manager will call you.'], 'Smith Tree Care'), null);

    // British companies print their number on their website. VAT and phone numbers are not company numbers.
    assert.equal(findCompanyNumber('Smith Tree Care Ltd. Registered in England and Wales No. 9876543. VAT No. 123456789'), '09876543');
    assert.equal(findCompanyNumber('Company Registration No: SC123456'), 'SC123456');
    assert.equal(findCompanyNumber('Our company has served Leeds since 1998. Call 0113 4960000'), null);
    assert.equal(findCompanyNumber('Registered charity number 1234567'), null);

    // The register names the director. One found only by name must also share the postcode.
    process.env.COMPANIES_HOUSE_API_KEY = 'ch-key';
    const register = (url: string) => {
      if (url.includes('/search/companies')) return { json: { items: [{ title: 'SMITH TREE CARE LIMITED', company_number: '01111111', company_status: 'active', address: { postal_code: 'LS1 4AP' } }] } };
      if (url.includes('/officers')) return { json: { items: [
        { name: 'OLD, Peter', officer_role: 'director', appointed_on: '2001-01-01', resigned_on: '2010-01-01' },
        { name: 'SMITH, Janet Rose', officer_role: 'director', appointed_on: '2012-05-01' },
        { name: 'SMITH, Lee', officer_role: 'secretary', appointed_on: '2012-05-01' }] } };
      if (url.includes('/company/')) return { json: { company_name: 'SMITH TREE CARE LIMITED', company_number: '09876543', company_status: 'liquidation', date_of_creation: '2012-05-01' } };
      return undefined;
    };
    await withFetch(register, async () => {
      const byNumber = await lookUpCompany({ name: 'Smith Tree Care', address: 'York YO1 7HH', companyNumber: '09876543' });
      assert.deepEqual([byNumber?.status, byNumber?.director, byNumber?.matchedBy], ['liquidation', 'Janet Smith', 'number_on_website']);
      const byName = await lookUpCompany({ name: 'Smith Tree Care', address: '1 Park Row, Leeds LS1 4AP' });
      assert.deepEqual([byName?.number, byName?.matchedBy], ['01111111', 'name_and_postcode']);
      assert.equal(await lookUpCompany({ name: 'Smith Tree Care', address: '1 High Street, Truro TR1 2AA' }), null, 'a company with the same name in another town is another company');
    });
  } finally {
    (LLMClient as any).generate = generate;
    (dns as any).lookup = lookup;
    process.env = before;
  }
}
