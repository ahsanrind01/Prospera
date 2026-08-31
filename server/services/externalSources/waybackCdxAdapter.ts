import { logger } from '../../../lib/core/logger';

/**
 * Wayback Machine CDX Server Adapter (§9.3, §19)
 *
 * Feature flag: ENABLE_WAYBACK_CDX (default false).
 * Queries the free Internet Archive CDX API for historical domain domain existence & age.
 */

export interface WaybackHistoryResult {
  firstSeenArchiveDate?: string | null;
  totalSnapshots: number;
  oldestSnapshotUrl?: string | null;
  domainAgeYears?: number | null;
}

export function isWaybackCdxEnabled(): boolean {
  return process.env.ENABLE_WAYBACK_CDX === 'true';
}

export async function queryWaybackDomainHistory(domain: string): Promise<WaybackHistoryResult | null> {
  if (!isWaybackCdxEnabled()) {
    return null;
  }

  const cleanHost = domain.replace(/^https?:\/\//i, '').replace(/\/.*$/, '').replace(/^www\./i, '').toLowerCase();
  if (!cleanHost) return null;

  const url = `https://web.archive.org/cdx/search/cdx?url=${encodeURIComponent(cleanHost)}&output=json&limit=5&showDupeCount=true`;

  try {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 6000);
    const res = await fetch(url, { signal: controller.signal });
    clearTimeout(timeout);

    if (!res.ok) return null;

    const data: any = await res.json();
    if (!Array.isArray(data) || data.length < 2) {
      return { totalSnapshots: 0 };
    }

    // Row 0 is header ['urlkey', 'timestamp', 'original', 'mimetype', 'statuscode', 'digest', 'length']
    const firstRow = data[1];
    const rawTimestamp = String(firstRow[1] || ''); // e.g. "20150312010203"
    let firstSeenArchiveDate: string | null = null;
    let domainAgeYears: number | null = null;

    if (rawTimestamp.length >= 8) {
      const year = parseInt(rawTimestamp.slice(0, 4), 10);
      const month = parseInt(rawTimestamp.slice(4, 6), 10) - 1;
      const day = parseInt(rawTimestamp.slice(6, 8), 10);
      const parsedDate = new Date(Date.UTC(year, month, day));
      firstSeenArchiveDate = parsedDate.toISOString();
      domainAgeYears = Math.max(0, Math.floor((Date.now() - parsedDate.getTime()) / (365.25 * 86400000)));
    }

    return {
      firstSeenArchiveDate,
      totalSnapshots: data.length - 1,
      oldestSnapshotUrl: `https://web.archive.org/web/${rawTimestamp}/${firstRow[2]}`,
      domainAgeYears,
    };
  } catch (err: any) {
    logger.warn({ err: err?.message }, '[WaybackCdxAdapter] CDX request failed');
    return null;
  }
}
