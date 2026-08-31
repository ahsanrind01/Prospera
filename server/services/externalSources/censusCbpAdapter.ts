import { logger } from '../../../lib/core/logger';

/**
 * US Census County Business Patterns (CBP) Adapter (§9.4, §19)
 *
 * Feature flag: ENABLE_CENSUS_CBP (default false).
 * Provides establishment counts and employee size cohorts by NAICS industry codes.
 */

export interface CensusCohortBenchmark {
  naicsCode: string;
  industryTitle: string;
  totalEstablishmentsInCounty?: number;
  averageEmployeesPerEstablishment?: number;
  dataSource: 'census_cbp_api' | 'local_estimate';
}

export function isCensusCbpEnabled(): boolean {
  return process.env.ENABLE_CENSUS_CBP === 'true' && Boolean(process.env.CENSUS_API_KEY);
}

export async function getCensusCohortBenchmark(
  naicsCode: string,
  stateFips: string,
  countyFips?: string
): Promise<CensusCohortBenchmark | null> {
  if (!isCensusCbpEnabled()) {
    return null;
  }

  const apiKey = process.env.CENSUS_API_KEY || '';
  const url = `https://api.census.gov/data/2021/cbp?get=ESTAB,EMP&for=county:${countyFips || '*'}&in=state:${stateFips}&NAICS2017=${naicsCode}&key=${apiKey}`;

  try {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 5000);
    const res = await fetch(url, { signal: controller.signal });
    clearTimeout(timeout);

    if (!res.ok) return null;

    const data: any = await res.json();
    if (!Array.isArray(data) || data.length < 2) return null;

    const estabIndex = data[0].indexOf('ESTAB');
    const empIndex = data[0].indexOf('EMP');
    const row = data[1];

    const estabs = estabIndex >= 0 ? parseInt(row[estabIndex], 10) : 0;
    const emp = empIndex >= 0 ? parseInt(row[empIndex], 10) : 0;

    return {
      naicsCode,
      industryTitle: `NAICS ${naicsCode}`,
      totalEstablishmentsInCounty: Number.isFinite(estabs) ? estabs : undefined,
      averageEmployeesPerEstablishment: estabs > 0 ? Math.round(emp / estabs) : undefined,
      dataSource: 'census_cbp_api',
    };
  } catch (err: any) {
    logger.warn({ err: err?.message }, '[CensusCbpAdapter] Census CBP lookup failed');
    return null;
  }
}
