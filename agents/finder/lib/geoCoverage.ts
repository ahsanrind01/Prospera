import { LLMClient } from '../../../lib/core/llmClient';
import { logger } from '../../../lib/core/logger';
import { Type } from '@google/genai';

const geoCache = new Map<string, string[]>();

/**
 * Returns 1-4 geographic area qualifiers for a given city to ensure balanced Google Maps search coverage.
 * For large cities, returns sub-area/district qualifiers (e.g., ["Downtown, Denver, CO", "South Denver, CO"]).
 * For smaller cities or on LLM failure, returns [city] unchanged.
 */
export async function getCitySubAreas(city: string): Promise<string[]> {
  const normCity = city.toLowerCase().trim();
  if (geoCache.has(normCity)) {
    return geoCache.get(normCity)!;
  }

  try {
    const prompt = `
You are the GEOGRAPHIC COVERAGE MANAGER for Prospera's business lead finder.
Given the target city "${city}", determine if it is a major city with distinct sub-areas/districts.
If it is a larger city, provide 2 to 4 distinct major sub-areas/district query qualifiers (e.g. "Downtown Denver, CO", "South Denver, CO").
If it is a small town or single compact area, return just [ "${city}" ].

Examples:
- "Denver, CO" -> ["Downtown Denver, CO", "Tech Center, Denver, CO", "North Denver, CO"]
- "Austin, TX" -> ["Downtown Austin, TX", "South Congress, Austin, TX", "North Austin, TX"]
- "Little Town, PA" -> ["Little Town, PA"]

Return JSON matching the schema.`;

    const schema = {
      type: Type.OBJECT,
      properties: {
        areas: {
          type: Type.ARRAY,
          items: { type: Type.STRING },
          description: '1-4 geographic area qualifiers for Google Maps search',
        },
      },
      required: ['areas'],
    };

    const res = await LLMClient.generate<{ areas: string[] }>('finder', prompt, schema, {
      temperature: 0.1,
      systemInstruction: 'You determine geographic sub-areas for local business search. Return JSON only.',
    });

    if (res && Array.isArray(res.areas) && res.areas.length > 0) {
      const cleanAreas = Array.from(
        new Set(res.areas.map((a) => a.trim()).filter(Boolean))
      ).slice(0, 4);

      if (cleanAreas.length > 0) {
        geoCache.set(normCity, cleanAreas);
        return cleanAreas;
      }
    }
  } catch (err: any) {
    logger.warn({ err: err.message, city }, '[GeoCoverage] LLM sub-area generation failed, using fallback');
  }

  const fallback = [city];
  geoCache.set(normCity, fallback);
  return fallback;
}
