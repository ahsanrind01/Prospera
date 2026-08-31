import { logger } from '../../../lib/core/logger';

/**
 * UK Companies House Adapter (§9.2, §19)
 *
 * Feature flag: ENABLE_COMPANIES_HOUSE (default false).
 * Enriches UK leads with official government incorporation status, filing status,
 * and company number verification.
 */

export interface CompaniesHouseRecord {
  companyNumber: string;
  companyName: string;
  companyStatus: 'active' | 'dissolved' | 'liquidation' | 'receivership' | 'unknown';
  companyType: string;
  dateOfCreation?: string;
  hasInsolvencyHistory: boolean;
  addressSnippet?: string;
}

export function isCompaniesHouseEnabled(): boolean {
  return process.env.ENABLE_COMPANIES_HOUSE === 'true' && Boolean(process.env.COMPANIES_HOUSE_API_KEY);
}

export async function searchCompaniesHouse(companyName: string): Promise<CompaniesHouseRecord | null> {
  if (!isCompaniesHouseEnabled()) {
    return null;
  }

  const apiKey = process.env.COMPANIES_HOUSE_API_KEY || '';
  const url = `https://api.company-information.service.gov.uk/search/companies?q=${encodeURIComponent(companyName)}&items_per_page=1`;

  try {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 5000);
    const authHeader = `Basic ${Buffer.from(`${apiKey}:`).toString('base64')}`;
    const res = await fetch(url, {
      headers: { Authorization: authHeader },
      signal: controller.signal,
    });
    clearTimeout(timeout);

    if (!res.ok) {
      logger.warn({ status: res.status }, '[CompaniesHouseAdapter] API returned non-200 status');
      return null;
    }

    const data: any = await res.json();
    const item = data.items?.[0];
    if (!item) return null;

    return {
      companyNumber: item.company_number,
      companyName: item.title,
      companyStatus: ['active', 'dissolved', 'liquidation', 'receivership'].includes(item.company_status) ? item.company_status : 'unknown',
      companyType: item.company_type || 'ltd',
      dateOfCreation: item.date_of_creation,
      hasInsolvencyHistory: Boolean(item.has_insolvency_history),
      addressSnippet: item.address_snippet,
    };
  } catch (err: any) {
    logger.warn({ err: err?.message }, '[CompaniesHouseAdapter] Companies House lookup failed');
    return null;
  }
}
