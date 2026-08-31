import { expandCategoryToQueries } from '../finder/lib/categoryExpansion';
import { getCitySubAreas } from '../finder/lib/geoCoverage';

export async function buildDiscoveryQueryPlan(
  category: string,
  city: string,
  country?: string
): Promise<string[]> {
  const cleanCategory = category.trim().replace(/\b(near me|best|top rated|cheapest|find)\b/gi, '').replace(/\s+/g, ' ').trim();
  const cleanCity = city.trim();
  const locationQualifier = country?.trim() ? ` "${country.trim()}"` : '';

  const [categoryTerms, areas] = await Promise.all([
    expandCategoryToQueries(cleanCategory),
    getCitySubAreas(cleanCity),
  ]);

  const rawQueries: string[] = [];

  // 1. Exact Category in Target City
  rawQueries.push(`"${cleanCategory}" "${cleanCity}"${locationQualifier}`);

  // 2. Expanded Category Synonyms
  for (const term of categoryTerms.slice(0, 3)) {
    if (term.toLowerCase() !== cleanCategory.toLowerCase()) {
      rawQueries.push(`"${term}" "${cleanCity}"${locationQualifier}`);
    }
  }

  // 3. Neighborhood / Sub-Area Variants
  for (const area of areas.slice(0, 2)) {
    if (area.toLowerCase() !== cleanCity.toLowerCase()) {
      rawQueries.push(`"${cleanCategory}" "${area}"${locationQualifier}`);
    }
  }

  // 4. Service-Intent Phrases
  const serviceIntents = ['repairs', 'services', 'emergency', 'contractor', 'installation'];
  for (const intent of serviceIntents.slice(0, 2)) {
    rawQueries.push(`"${cleanCategory}" "${cleanCity}"${locationQualifier} ${intent}`);
  }

  // 5. Contact & Official Website Terms
  rawQueries.push(`"${cleanCategory}" "${cleanCity}"${locationQualifier} contact phone`);
  rawQueries.push(`"${cleanCategory}" "${cleanCity}"${locationQualifier} "official website"`);

  // Deduplicate and filter out 'near me' or 'best'
  const normalizedQueries = Array.from(
    new Set(
      rawQueries
        .map((q) => q.replace(/\b(near me|best)\b/gi, '').replace(/\s+/g, ' ').trim())
        .filter((q) => q.length >= 5)
    )
  ).slice(0, 8);

  return normalizedQueries;
}
