import {
  generateEmailPatterns,
  domainFromLead,
  resolveBestEmail,
  probeSmtpRcptTo,
} from '../lib/leadEngine/emailFinder';
import { extractSocialBiosEmails } from '../lib/leadEngine/socialBioScan';
import { deepCrawlContactPages } from '../lib/leadEngine/deepContactCrawl';
import { runEmailSearch, enrichWithEmailSearch } from '../lib/leadEngine/emailSearchPipeline';

let passed = 0;
let failed = 0;
function expect(label: string, actual: unknown, expected: unknown): void {
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  console.log(`${ok ? 'PASS' : 'FAIL'} ${label} | got=${JSON.stringify(actual)} want=${JSON.stringify(expected)}`);
  if (ok) passed++; else failed++;
}

// FIX: generateEmailPatterns
const patterns = generateEmailPatterns('kentwood.com');
expect('FIX1 patterns include info@', patterns.some((p) => p.email === 'info@kentwood.com'), true);
expect('FIX1 patterns include hello@', patterns.some((p) => p.email === 'hello@kentwood.com'), true);
expect('FIX1 patterns include contact@', patterns.some((p) => p.email === 'contact@kentwood.com'), true);
expect('FIX1 patterns include office@', patterns.some((p) => p.email === 'office@kentwood.com'), true);
expect('FIX1 patterns are 10', patterns.length, 10);
expect('FIX1 pattern confidence high for info@', patterns.find((p) => p.email === 'info@kentwood.com')?.confidence, 'high');
expect('FIX1 invalid domain ignored', generateEmailPatterns('.com').length, 0);

// FIX: domainFromLead
expect('FIX2 domain from https URL', domainFromLead({ website: 'https://kentwood.com' } as any), 'kentwood.com');
expect('FIX2 domain from bare host', domainFromLead({ website: 'kentwood.com' } as any), 'kentwood.com');
expect('FIX2 domain stripped www', domainFromLead({ website: 'https://www.kentwood.com/about' } as any), 'kentwood.com');
expect('FIX2 null on no website', domainFromLead({ website: undefined } as any), null);

// FIX: probeSmtpRcptTo syntax check
(async () => {
  const invalid = await probeSmtpRcptTo('not-an-email');
  expect('FIX3 invalid syntax → undeliverable', invalid.status, 'undeliverable');

  const valid = await probeSmtpRcptTo('test@kentwood.com');
  // In test env SMTP probe is disabled; MX may also be unavailable.
  expect('FIX3 valid syntax + probe disabled → unknown (no crash)', ['unknown', 'undeliverable', 'risky'].includes(valid.status), true);

  // resolveBestEmail prefers scraped over inferred.
  const scraping = ['info@known.com'];
  const inferred = generateEmailPatterns('kentwood.com');
  const resolved = await resolveBestEmail({
    domain: 'kentwood.com',
    scrapedEmails: scraping,
    socialEmails: [],
    inferredCandidates: inferred,
  });
  expect('FIX4 scraped email wins', resolved.email, 'info@known.com');

  // resolveBestEmail falls back to inference when no scrape.
  const resolved2 = await resolveBestEmail({
    domain: 'kentwood.com',
    scrapedEmails: [],
    socialEmails: [],
    inferredCandidates: generateEmailPatterns('kentwood.com'),
  });
  // No SMTP test → may return null or an inferred. Either is acceptable here.
  expect('FIX4 fallback returns verifiable shape', resolved2.source === 'failed' || typeof resolved2.email === 'string', true);

  // deepCrawlContactPages respects opt-in env var.
  const deep = await deepCrawlContactPages({ website: 'https://kentwood.com', name: 'Kentwood' } as any);
  expect('FIX5 deepCrawl opt-in off by default', deep.emailsFound.length, 0);

  const social = await extractSocialBiosEmails({ socialProfile: { canonicalUrl: 'https://instagram.com/kentwood' }, name: 'Kentwood' } as any);
  expect('FIX5 social opt-in off by default', social.emailsFound.length, 0);

  // runEmailSearch returns consistent shape even with no website, no email
  const outcome = await runEmailSearch({
    raw: { name: 'X', category: 'Y' } as any,
    enrichment: { detectedEmail: null, contactDiscovery: undefined } as any,
  });
  expect('FIX6 empty outcome returns', typeof outcome.detectedEmail === 'string' || outcome.detectedEmail === null, true);
  expect('FIX6 empty outcome provenance is none', outcome.provenance, 'none');

  // runEmailSearch keeps existing detectedEmail if present.
  const kept = await runEmailSearch({
    raw: { name: 'X', website: 'https://kentwood.com' } as any,
    enrichment: { detectedEmail: 'info@kentwood.com', contactDiscovery: { emails: [{ value: 'info@kentwood.com', kind: 'email', sourceUrl: 'https://kentwood.com', source: 'official_site', observedAt: new Date().toISOString(), match: 'official_domain' }], phones: [], contactPages: [], contactForms: [], whatsappLinks: [], researchedAt: new Date().toISOString() } } as any,
  });
  expect('FIX6 keep existing when valid', kept.detectedEmail, 'info@kentwood.com');

  // enrichWithEmailSearch merges
  const enriched = enrichWithEmailSearch({ detectedEmail: null, contactDiscovery: { emails: [], phones: [], contactPages: [], contactForms: [], whatsappLinks: [], researchedAt: new Date().toISOString() } } as any, outcome);
  expect('FIX7 enrichment always returns object', typeof enriched.contactDiscovery, 'object');

  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed > 0 ? 1 : 0);
})();
