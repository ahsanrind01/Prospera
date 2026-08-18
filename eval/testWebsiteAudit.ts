import { buildWebsiteAuditScore, parseFeaturesAndSignals } from '../agents/enrichment';

async function main() {
  const html = `<!doctype html><html><head><title>ABC Dental</title></head><body><h1>ABC Dental</h1><p>Call us for dental care.</p></body></html>`;
  const scraped = await parseFeaturesAndSignals(html, 'https://abcdental.example', true, false, false, 200, false);
  const audit = buildWebsiteAuditScore(scraped);
  if (audit.score < 0 || audit.score > 100) throw new Error(`Invalid audit score: ${audit.score}`);
  if (audit.dimensions.bookingCapability.score !== 0) throw new Error('Booking capability should be zero when no booking markers are present');
  if (!audit.deficiencies.some((item) => /booking/i.test(item))) throw new Error('Booking deficiency was not recorded');
  if (audit.dimensions.security.score !== 8) throw new Error('HTTPS security score was not recorded');

  const uncertain = await parseFeaturesAndSignals(html, 'https://abcdental.example', true, false, false, 200, true);
  const uncertainAudit = buildWebsiteAuditScore(uncertain);
  if (uncertainAudit.dimensions.mobileUx.status !== 'unknown') throw new Error('Uncertain mobile audit was treated as observed');
  if (uncertainAudit.coverage >= audit.coverage) throw new Error('Uncertain audit should have lower evidence coverage');
  console.log(`Website audit tests passed (${audit.score}/100, ${audit.coverage}% coverage).`);
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
