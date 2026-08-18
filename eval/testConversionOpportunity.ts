import { detectConversionOpportunities, parseFeaturesAndSignals } from '../agents/enrichment';
import { RawLeadData } from '../src/types';

async function main() {
  const html = `<!doctype html><html><head><title>Marco's Cafe</title><meta name="viewport" content="width=device-width"></head><body><h1>Marco's Cafe</h1><p>Fresh food and coffee in town.</p><a href="tel:+15555550100">Call us</a></body></html>`;
  const scraped = await parseFeaturesAndSignals(html, 'https://marcos.example', true, false, false, 200, false);
  const lead: RawLeadData = {
    placeId: 'test_marcos', name: "Marco's Cafe", address: '1 Main St', city: 'Austin', category: 'Restaurant', phone: '+1 555-555-0100', website: 'https://marcos.example', userRatingsTotal: 500, rating: 4.7,
    socialDiscovery: { instagramHandle: 'marcoscafe', discoverySource: 'social_first' },
  };
  const opportunities = detectConversionOpportunities(lead, scraped);
  if (!opportunities.some((item) => item.type === 'online_ordering')) throw new Error('Restaurant ordering opportunity was not detected');
  if (!opportunities.some((item) => item.type === 'reservation_system')) throw new Error('Restaurant reservation opportunity was not detected');
  if (!opportunities.every((item) => item.evidence.length > 0 && item.confidence > 0)) throw new Error('Opportunity evidence/confidence is incomplete');
  console.log(`Conversion opportunity tests passed (${opportunities.length} opportunities).`);
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
