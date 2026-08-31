import { RawLeadData } from '../../../src/types';
import { searchYelpBusiness, YelpBusinessResult, isYelpFusionEnabled } from './yelpFusionAdapter';
import { searchCompaniesHouse, CompaniesHouseRecord, isCompaniesHouseEnabled } from './companiesHouseAdapter';
import { queryWaybackDomainHistory, WaybackHistoryResult, isWaybackCdxEnabled } from './waybackCdxAdapter';
import { getCensusCohortBenchmark, CensusCohortBenchmark, isCensusCbpEnabled } from './censusCbpAdapter';
import { lookupBusinessLicense, BusinessLicenseRecord, isUsBusinessLicensesEnabled } from './usBusinessLicensesAdapter';

export * from './yelpFusionAdapter';
export * from './companiesHouseAdapter';
export * from './waybackCdxAdapter';
export * from './censusCbpAdapter';
export * from './usBusinessLicensesAdapter';

export interface ExternalSourceEnrichment {
  yelp?: YelpBusinessResult | null;
  companiesHouse?: CompaniesHouseRecord | null;
  wayback?: WaybackHistoryResult | null;
  censusCbp?: CensusCohortBenchmark | null;
  license?: BusinessLicenseRecord | null;
  sourcesEvaluated: string[];
}

/**
 * Coordinated external source enrichment pass (§9, §19).
 * Evaluates all feature-flagged external adapters in parallel with timeouts and circuit breakers.
 */
export async function fetchExternalSourceEnrichment(lead: RawLeadData): Promise<ExternalSourceEnrichment> {
  const sourcesEvaluated: string[] = [];

  const yelpPromise = (async () => {
    if (isYelpFusionEnabled() && lead.name && lead.city) {
      sourcesEvaluated.push('yelp_fusion');
      return await searchYelpBusiness(lead.name, lead.city, lead.country || 'US');
    }
    return null;
  })();

  const companiesHousePromise = (async () => {
    const isUk = (lead.country || '').toUpperCase() === 'GB' || (lead.country || '').toUpperCase() === 'UK';
    if (isCompaniesHouseEnabled() && isUk && lead.name) {
      sourcesEvaluated.push('companies_house');
      return await searchCompaniesHouse(lead.name);
    }
    return null;
  })();

  const waybackPromise = (async () => {
    if (isWaybackCdxEnabled() && lead.website) {
      sourcesEvaluated.push('wayback_cdx');
      return await queryWaybackDomainHistory(lead.website);
    }
    return null;
  })();

  const censusPromise = (async () => {
    const naicsCode = process.env.DEFAULT_NAICS_CODE || '';
    if (isCensusCbpEnabled() && /^\d{2,6}$/.test(naicsCode)) {
      sourcesEvaluated.push('census_cbp');
      return await getCensusCohortBenchmark(naicsCode, process.env.DEFAULT_CENSUS_STATE_FIPS || '00', process.env.DEFAULT_CENSUS_COUNTY_FIPS);
    }
    return null;
  })();

  const licensePromise = (async () => {
    const isUs = (lead.country || 'US').toUpperCase() === 'US';
    if (isUs && isUsBusinessLicensesEnabled() && process.env.US_BUSINESS_LICENSES_API_URL && lead.name && lead.city) {
      sourcesEvaluated.push('us_business_licenses');
      return await lookupBusinessLicense(lead.name, process.env.DEFAULT_LICENSE_STATE || lead.country || 'US');
    }
    return null;
  })();

  const [yelp, companiesHouse, wayback, censusCbp, license] = await Promise.all([
    yelpPromise,
    companiesHousePromise,
    waybackPromise,
    censusPromise,
    licensePromise,
  ]);

  return {
    yelp,
    companiesHouse,
    wayback,
    censusCbp,
    license,
    sourcesEvaluated,
  };
}
