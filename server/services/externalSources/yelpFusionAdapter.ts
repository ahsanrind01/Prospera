import { PublicReviewSnippet, RawLeadData } from '../../../src/types';
import { logger } from '../../../lib/core/logger';

/**
 * Yelp Fusion Adapter (§9.1, §19)
 *
 * Feature flag: ENABLE_YELP_FUSION (default false).
 * Enriches local businesses with Yelp ratings, price tiers, and customer review snippets.
 */

export interface YelpBusinessResult {
  id: string;
  name: string;
  rating: number;
  reviewCount: number;
  price?: string; // '$', '$$', '$$$', '$$$$'
  url?: string;
  isClosed: boolean;
  reviews?: PublicReviewSnippet[];
}

export function isYelpFusionEnabled(): boolean {
  return process.env.ENABLE_YELP_FUSION === 'true' && Boolean(process.env.YELP_API_KEY);
}

export async function searchYelpBusiness(
  name: string,
  city: string,
  country = 'US'
): Promise<YelpBusinessResult | null> {
  if (!isYelpFusionEnabled()) {
    // Return null or simulated data when disabled
    return null;
  }

  const apiKey = process.env.YELP_API_KEY || '';
  const url = `https://api.yelp.com/v3/businesses/search?term=${encodeURIComponent(name)}&location=${encodeURIComponent(city)}&limit=1`;

  try {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 5000);
    const res = await fetch(url, {
      headers: { Authorization: `Bearer ${apiKey}` },
      signal: controller.signal,
    });
    clearTimeout(timeout);

    if (!res.ok) {
      logger.warn({ status: res.status }, '[YelpFusionAdapter] Yelp API returned error status');
      return null;
    }

    const data: any = await res.json();
    const business = data.businesses?.[0];
    if (!business) return null;

    return {
      id: business.id,
      name: business.name,
      rating: business.rating,
      reviewCount: business.review_count,
      price: business.price,
      url: business.url,
      isClosed: Boolean(business.is_closed),
    };
  } catch (err: any) {
    logger.warn({ err: err?.message }, '[YelpFusionAdapter] Yelp search request failed');
    return null;
  }
}
