import { expandCategoryToQueries } from '../finder/lib/categoryExpansion';
import { getCitySubAreas } from '../finder/lib/geoCoverage';

/**
 * Builds 3-5 bounded query variants for Instagram or Facebook discovery.
 */
export async function buildSocialDiscoveryQueryPlan(
  platform: 'instagram' | 'facebook',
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

  const prefix = platform === 'instagram'
    ? 'site:instagram.com'
    : 'site:facebook.com/';

  const negativeFilters = platform === 'instagram'
    ? '-inurl:p/ -inurl:reel/ -inurl:stories/ -inurl:explore/ -inurl:accounts/'
    : '-inurl:groups -inurl:events -inurl:posts -inurl:watch -inurl:share -inurl:help';

  const rawQueries: string[] = [];

  // 1. Exact category + city
  rawQueries.push(`${prefix} "${cleanCategory}" "${cleanCity}"${locationQualifier} ${negativeFilters}`);

  // 2. Synonym variant
  for (const syn of categoryTerms.slice(0, 2)) {
    if (syn.toLowerCase() !== cleanCategory.toLowerCase()) {
      rawQueries.push(`${prefix} "${syn}" "${cleanCity}"${locationQualifier} ${negativeFilters}`);
      break;
    }
  }

  // 3. Neighborhood variant
  for (const area of areas.slice(0, 2)) {
    if (area.toLowerCase() !== cleanCity.toLowerCase()) {
      rawQueries.push(`${prefix} "${cleanCategory}" "${area}" ${negativeFilters}`);
      break;
    }
  }

  // 4. Service-Intent variant (terms surfacing businesses soliciting contact)
  const serviceIntents = '("order" OR "WhatsApp" OR "DM" OR "book")';
  rawQueries.push(`${prefix} "${cleanCategory}" "${cleanCity}" ${serviceIntents} ${negativeFilters}`);

  // Deduplicate and filter
  const normalizedQueries = Array.from(
    new Set(
      rawQueries
        .map((q) => q.replace(/\b(near me|best)\b/gi, '').replace(/\s+/g, ' ').trim())
        .filter((q) => q.length >= 10)
    )
  ).slice(0, 5);

  return normalizedQueries;
}
