import { logger } from '../../../lib/core/logger';

/**
 * US Business Licenses & State Registry Adapter (§9.5, §19)
 *
 * Feature flag: ENABLE_US_BUSINESS_LICENSES (default false).
 * Enriches US businesses with state license status, registration date, and active standing.
 */

export interface BusinessLicenseRecord {
  licenseNumber: string;
  state: string;
  status: 'active' | 'expired' | 'suspended' | 'cancelled' | 'unknown';
  entityName: string;
  expirationDate?: string;
  sourceRegistry: string;
}

export function isUsBusinessLicensesEnabled(): boolean {
  return process.env.ENABLE_US_BUSINESS_LICENSES === 'true' && Boolean(process.env.US_BUSINESS_LICENSES_API_KEY);
}

export async function lookupBusinessLicense(
  businessName: string,
  state: string
): Promise<BusinessLicenseRecord | null> {
  if (!isUsBusinessLicensesEnabled()) {
    return null;
  }

  const endpoint = process.env.US_BUSINESS_LICENSES_API_URL;
  if (!endpoint) return null;
  try {
    logger.info({ businessName, state }, '[UsBusinessLicensesAdapter] Querying state business registry');
    const url = new URL(endpoint);
    url.searchParams.set('businessName', businessName);
    url.searchParams.set('state', state);
    const response = await fetch(url, { headers: { Authorization: `Bearer ${process.env.US_BUSINESS_LICENSES_API_KEY}` } });
    if (!response.ok) return null;
    const data = await response.json() as Partial<BusinessLicenseRecord>;
    if (!data.licenseNumber || !data.entityName) return null;
    return { ...data, state: data.state || state.toUpperCase(), status: data.status || 'unknown', sourceRegistry: data.sourceRegistry || endpoint } as BusinessLicenseRecord;
  } catch (error: any) {
    logger.warn({ err: error?.message, businessName, state }, '[UsBusinessLicensesAdapter] Registry lookup failed');
    return null;
  }
}
