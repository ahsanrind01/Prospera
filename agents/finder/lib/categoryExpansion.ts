import { LLMClient } from '../../../lib/core/llmClient';
import { logger } from '../../../lib/core/logger';
import { Type } from '@google/genai';

const categoryCache = new Map<string, string[]>();

/**
 * Expands a natural language business category into 2-4 realistic search query phrasings.
 * Caches results in-memory. Falls back to [category] on error.
 */
export async function expandCategoryToQueries(category: string): Promise<string[]> {
  const normCategory = category.toLowerCase().trim();
  if (categoryCache.has(normCategory)) {
    return categoryCache.get(normCategory)!;
  }

  try {
    const prompt = `
You are the SEARCH QUERY EXPANDER for Prospera's business lead finder.
Given the business category "${category}", generate 2 to 4 realistic search query variants that business owners or customers might use on Google Maps.
The first item in the list MUST be the exact original category term "${category}".

Examples:
- "dentist" -> ["dentist", "dental clinic", "dental surgeon", "orthodontist"]
- "bakery" -> ["bakery", "artisan bakery", "cake shop", "pastry shop"]
- "hvac repair" -> ["hvac repair", "heating and cooling contractor", "ac repair service"]

Return JSON only matching the schema.`;

    const schema = {
      type: Type.OBJECT,
      properties: {
        queries: {
          type: Type.ARRAY,
          items: { type: Type.STRING },
          description: '2-4 category query variants starting with the original term',
        },
      },
      required: ['queries'],
    };

    const res = await LLMClient.generate<{ queries: string[] }>('finder', prompt, schema, {
      temperature: 0.1,
      // Category expansion is optional enrichment. If the model is slow or
      // rate-limited, fall back quickly to the exact query instead of holding
      // the entire Finder behind a 45-second LLM timeout.
      maxWaitMs: 5000,
      timeoutMs: Math.max(3000, Math.min(15000, Number(process.env.FINDER_CATEGORY_EXPANSION_TIMEOUT_MS || 8000))),
      systemInstruction: 'You expand business categories into Google Maps search queries. Return JSON only.',
    });

    if (res && Array.isArray(res.queries) && res.queries.length > 0) {
      const cleanQueries = Array.from(
        new Set([category, ...res.queries.map((q) => q.trim()).filter(Boolean)])
      ).slice(0, 4);

      categoryCache.set(normCategory, cleanQueries);
      return cleanQueries;
    }
  } catch (err: any) {
    logger.warn({ err: err.message, category }, '[CategoryExpansion] LLM expansion failed, using fallback');
  }

  const fallback = [category];
  categoryCache.set(normCategory, fallback);
  return fallback;
}
