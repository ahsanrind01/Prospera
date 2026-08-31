import { logger } from '../../../lib/core/logger';

export type LobstrSocialPlatform = 'facebook' | 'linkedin' | 'tiktok' | 'youtube' | 'x';

export interface LobstrSocialProfile {
  platform: LobstrSocialPlatform;
  handle?: string;
  followerCount?: number;
  bio?: string;
  isVerified?: boolean;
  lastPostDate?: string;
  linkedWebsiteOrContact?: string;
  raw: Record<string, unknown>;
}

const BASE_URL = 'https://api.lobstr.io/v1';

function jsonHeaders(apiKey: string): Record<string, string> {
  return { Authorization: `Token ${apiKey}`, 'Content-Type': 'application/json' };
}

async function readJson(response: Response): Promise<any> {
  try { return await response.json(); } catch { return {}; }
}

function numeric(...values: unknown[]): number | undefined {
  const value = values.find((item) => typeof item === 'number' || (typeof item === 'string' && item.trim() !== ''));
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : undefined;
}

function platformSquid(platform: LobstrSocialPlatform): string | null {
  const envName = `LOBSTR_${platform === 'x' ? 'X' : platform.toUpperCase()}_SQUID_ID`;
  const value = process.env[envName]?.trim();
  return value || null;
}

function isDone(payload: any): boolean {
  return payload?.is_done === true || ['done', 'completed', 'success', 'succeeded', 'failed', 'aborted', 'error'].includes(String(payload?.status || '').toLowerCase());
}

function normalizeProfile(platform: LobstrSocialPlatform, row: any, sourceUrl: string): LobstrSocialProfile {
  const handle = String(row?.handle || row?.username || row?.screen_name || row?.public_identifier || row?.slug || '').trim() || undefined;
  const bio = String(row?.bio || row?.biography || row?.about || row?.description || '').trim() || undefined;
  const linkedWebsiteOrContact = String(row?.website || row?.external_url || row?.externalUrl || row?.website_url || '').trim() || undefined;
  const lastPostDate = String(row?.last_post_date || row?.lastPostDate || row?.latest_post_date || row?.updated_at || '').trim() || undefined;
  return {
    platform,
    handle: handle || sourceUrl,
    followerCount: numeric(row?.followers, row?.follower_count, row?.followers_count, row?.followersCount),
    bio,
    isVerified: typeof row?.is_verified === 'boolean' ? row.is_verified : typeof row?.verified === 'boolean' ? row.verified : undefined,
    lastPostDate,
    linkedWebsiteOrContact,
    raw: row && typeof row === 'object' ? row : {},
  };
}

/** Scrape one public social URL through a preconfigured Lobstr squid. */
export async function scrapeLobstrSocialProfile(platform: LobstrSocialPlatform, sourceUrl: string): Promise<LobstrSocialProfile | null> {
  const apiKey = process.env.LOBSTR_API_KEY?.trim();
  const squid = platformSquid(platform);
  if (!apiKey || !squid || !/^https?:\/\//i.test(sourceUrl)) return null;

  const headers = jsonHeaders(apiKey);
  let taskId: string | null = null;
  try {
    const taskResponse = await fetch(`${BASE_URL}/tasks`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ squid, tasks: [{ url: sourceUrl }] }),
    });
    const taskPayload = await readJson(taskResponse);
    if (!taskResponse.ok) throw new Error(taskPayload?.detail || taskPayload?.message || `Lobstr task creation failed (${taskResponse.status})`);
    taskId = taskPayload?.tasks?.[0]?.id || null;

    const runResponse = await fetch(`${BASE_URL}/runs`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ squid }),
    });
    const runPayload = await readJson(runResponse);
    if (!runResponse.ok || !runPayload?.id) throw new Error(runPayload?.detail || runPayload?.message || `Lobstr run start failed (${runResponse.status})`);
    const runId = String(runPayload.id);

    let runState = runPayload;
    for (let attempt = 0; attempt < 30 && !isDone(runState); attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, 2000));
      const statusResponse = await fetch(`${BASE_URL}/runs/${encodeURIComponent(runId)}`, { headers });
      runState = await readJson(statusResponse);
      if (!statusResponse.ok) throw new Error(runState?.detail || runState?.message || `Lobstr run status failed (${statusResponse.status})`);
    }
    if (!isDone(runState) || ['failed', 'aborted', 'error'].includes(String(runState?.status || '').toLowerCase())) {
      throw new Error(`Lobstr run did not complete successfully (${runState?.status || 'timeout'})`);
    }

    const resultsResponse = await fetch(`${BASE_URL}/results?run=${encodeURIComponent(runId)}&page=1&limit=10`, { headers });
    const resultsPayload = await readJson(resultsResponse);
    if (!resultsResponse.ok) throw new Error(resultsPayload?.detail || resultsPayload?.message || `Lobstr results request failed (${resultsResponse.status})`);
    const row = Array.isArray(resultsPayload?.data) ? resultsPayload.data[0] : null;
    return row ? normalizeProfile(platform, row, sourceUrl) : null;
  } catch (err: any) {
    logger.warn({ platform, sourceUrl, err: err?.message || String(err) }, '[Lobstr] Social profile scrape failed');
    throw err;
  } finally {
    if (taskId) {
      try {
        await fetch(`${BASE_URL}/tasks/${encodeURIComponent(taskId)}`, { method: 'DELETE', headers });
      } catch (err: any) {
        logger.debug({ taskId, err: err?.message || String(err) }, '[Lobstr] Could not clean up social task');
      }
    }
  }
}

export function hasLobstrSocialConfiguration(platform: LobstrSocialPlatform): boolean {
  return Boolean(process.env.LOBSTR_API_KEY?.trim() && platformSquid(platform));
}
