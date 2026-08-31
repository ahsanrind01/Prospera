import { CustomerIntentSignal, EnrichmentOutput, RawLeadData } from '../../../src/types';
import { fetchDuckDuckGoSearch } from '../../webSearchFinder';
import { logger } from '../../../lib/core/logger';

const probes = [
  { suffix: 'booking', intent: 'appointment_booking' as const, capability: 'No easy online appointment or booking path detected', terms: /dentist|dental|clinic|medical|doctor|salon|spa|fitness|therapy|repair|service/ },
  { suffix: 'appointment', intent: 'appointment_booking' as const, capability: 'No easy online appointment or booking path detected', terms: /dentist|dental|clinic|medical|doctor|salon|spa|fitness|therapy|repair|service/ },
  { suffix: 'prices', intent: 'pricing' as const, capability: 'No clear pricing or quote path detected', terms: /dentist|dental|clinic|medical|doctor|law|legal|hvac|roof|contract|repair|service|consult/ },
  { suffix: 'ordering', intent: 'online_ordering' as const, capability: 'No online ordering or checkout path detected', terms: /restaurant|cafe|bakery|food|pizza|takeout|catering|retail|store/ },
  { suffix: 'reservation', intent: 'reservation' as const, capability: 'No reservation path detected', terms: /restaurant|cafe|bar|hotel|salon|spa/ },
  { suffix: 'quote', intent: 'quote_request' as const, capability: 'No quote or enquiry intake path detected', terms: /hvac|roof|contract|plumb|repair|agency|consult|law|legal/ },
];

function relevantProbes(lead: RawLeadData, enrichment: EnrichmentOutput) {
  const category = `${lead.category || ''} ${lead.name || ''}`.toLowerCase();
  return probes.filter((probe) => probe.terms.test(category) && (
    (probe.intent === 'appointment_booking' && enrichment.bookingDetectionStatus !== 'present') ||
    (probe.intent === 'online_ordering' && !enrichment.detectedFeatures?.hasOnlineOrderingOrShop) ||
    (probe.intent === 'reservation' && !enrichment.detectedFeatures?.hasBookingOrSchedule) ||
    (probe.intent === 'pricing' && !enrichment.detectedFeatures?.hasPricingOrMenu) ||
    (probe.intent === 'quote_request' && !enrichment.detectedFeatures?.hasQuoteRequest)
  ));
}

/** Performs a small, opt-in branded-intent probe. It never reports search volume. */
export async function collectCustomerIntentSignals(lead: RawLeadData, enrichment: EnrichmentOutput): Promise<CustomerIntentSignal[]> {
  const now = new Date().toISOString();
  const signals: CustomerIntentSignal[] = [];
  const textCorpus = `${enrichment.summary} ${(enrichment.signals || []).join(' ')} ${(enrichment.evidence || []).map((item) => `${item.claim} ${item.evidence}`).join(' ')}`;
  if (/customers? (?:ask|request)|frequently asked|how much|price|booking|appointment|reservation|order online|unanswered/i.test(textCorpus)) {
    signals.push({ intent: 'customer_question', source: 'website', evidence: ['Customer-request language was observed in the existing public evidence corpus'], capabilityGap: 'Customer request requires a clearer digital answer or conversion path', confidence: 0.52, observedAt: now, sourceUrl: lead.website || null });
  }
  if (process.env.CUSTOMER_INTENT_SEARCH_ENABLED !== 'true') return signals;
  const minimumScore = Number(process.env.CUSTOMER_INTENT_MIN_PREQUALIFICATION_SCORE || '75');
  if ((lead.prequalificationScore || 0) < minimumScore) return signals;
  for (const probe of relevantProbes(lead, enrichment).slice(0, 3)) {
    const query = `"${lead.name}" ${probe.suffix}`;
    try {
      const response = await fetchDuckDuckGoSearch(query);
      const results = response.status === 'success' ? response.results : [];
      if (!results.length) continue;
      const first = results[0];
      signals.push({ intent: probe.intent, query, source: 'search_probe', evidence: [`Public search results were returned for the branded intent probe "${query}"`, first.snippet ? `Result snippet: ${first.snippet.slice(0, 240)}` : 'A public result matched the branded query'], capabilityGap: probe.capability, confidence: results.length >= 3 ? 0.72 : 0.62, observedAt: now, sourceUrl: first.url || null });
    } catch (error: any) {
      logger.info({ query, err: error.message }, '[CustomerIntent] Search probe skipped');
    }
  }
  return signals.slice(0, 8);
}
