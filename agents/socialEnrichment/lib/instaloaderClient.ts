import child_process from 'child_process';
import path from 'path';
import fs from 'fs';
import { logger } from '../../../lib/core/logger';
import { InstagramProfileData } from './apifySocialClient';

let hasLoggedNotInstalledWarning = false;
const PARSER_VERSION = '2';
const profileCache = new Map<string, { expiresAt: number; value: InstagramProfileData | null }>();

function cacheTtlMs(success: boolean): number {
  const configuredDays = Number(process.env.INSTALOADER_CACHE_DAYS || 7);
  const successTtl = Math.max(1, Number.isFinite(configuredDays) ? configuredDays : 7) * 24 * 60 * 60 * 1000;
  const failureTtl = Math.max(15, Number(process.env.INSTALOADER_FAILURE_COOLDOWN_MINUTES || 360)) * 60 * 1000;
  return success ? successTtl : failureTtl;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Scrapes an Instagram profile using local Python script and Instaloader.
 * Returns null if INSTALOADER_ENABLED is not "true", if instaloader is not installed,
 * or if profile lookup fails / encounters an error.
 */
export async function scrapeInstagramProfileLocal(
  username: string
): Promise<InstagramProfileData | null> {
  if (process.env.INSTALOADER_ENABLED !== 'true') {
    return null;
  }

  const cleanUsername = username
    .replace(/^https?:\/\/(?:www\.)?instagram\.com\//i, '')
    .replace(/^@/, '')
    .replace(/\/.*$/, '')
    .trim();

  if (!cleanUsername) return null;

  const sessionFile = process.env.INSTALOADER_SESSION_FILE?.trim();
  const sessionClass = sessionFile ? 'session' : 'anonymous';
  const cacheKey = `${cleanUsername.toLowerCase()}:${PARSER_VERSION}:${sessionClass}`;
  const cached = profileCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) {
    return cached.value ? { ...cached.value } : null;
  }

  const scriptPath = path.join(process.cwd(), 'scripts', 'instaloaderFetch.py');
  const args = [scriptPath, cleanUsername];
  if (sessionFile) {
    args.push(sessionFile);
  }

  const venvPython = path.join(process.cwd(), '.venv', 'bin', 'python3');
  const pythonExecutable = fs.existsSync(venvPython) ? venvPython : 'python3';

  let profileData: InstagramProfileData | null = null;
  let attempted = false;

  try {
    attempted = true;
    const rawOutput = await new Promise<string>((resolve, reject) => {
      child_process.execFile(
        pythonExecutable,
        args,
        { timeout: 30000, maxBuffer: 1024 * 1024 },
        (error, stdout, stderr) => {
          if (error && !stdout) {
            return reject(error);
          }
          resolve(stdout);
        }
      );
    });

    if (!rawOutput || !rawOutput.trim()) {
      logger.warn({ handle: cleanUsername }, '[Instaloader] Empty output returned from instaloader script');
    } else {
      let parsed: any;
      try {
        parsed = JSON.parse(rawOutput.trim());
      } catch (err: any) {
        logger.warn({ handle: cleanUsername, rawOutput }, '[Instaloader] Failed to parse JSON output from instaloader script');
      }

      if (parsed) {
        if (parsed.error) {
          if (typeof parsed.error === 'string' && parsed.error.includes('not installed')) {
            if (!hasLoggedNotInstalledWarning) {
              logger.warn("Instaloader not available — install with 'pip install instaloader' or set INSTALOADER_ENABLED=false");
              hasLoggedNotInstalledWarning = true;
            }
          } else {
            logger.warn({ handle: cleanUsername, error: parsed.error }, '[Instaloader] Profile scrape error');
          }
        } else {
          const strictBoolean = (value: unknown): boolean | undefined => typeof value === 'boolean' ? value : typeof value === 'string' && /^(true|false)$/i.test(value) ? value.toLowerCase() === 'true' : undefined;
          const count = (value: unknown): number | undefined => typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 2_000_000_000 ? Math.floor(value) : undefined;
          const date = typeof parsed.lastPostDate === 'string' ? new Date(parsed.lastPostDate) : null;
          profileData = {
            handle: typeof parsed.handle === 'string' && parsed.handle.trim() ? parsed.handle.trim() : cleanUsername,
            followerCount: count(parsed.followerCount),
            followingCount: count(parsed.followingCount),
            postCount: count(parsed.postCount),
            bio: typeof parsed.bio === 'string' ? parsed.bio : undefined,
            isVerified: strictBoolean(parsed.isVerified),
            externalUrl: typeof parsed.externalUrl === 'string' ? parsed.externalUrl : undefined,
            profilePicUrl: typeof parsed.profilePicUrl === 'string' ? parsed.profilePicUrl : undefined,
            lastPostDate: date && Number.isFinite(date.getTime()) && date.getTime() <= Date.now() + 86_400_000 ? date.toISOString() : undefined,
          };
          logger.info(
            { handle: cleanUsername, followers: profileData.followerCount },
            '[Instaloader] Successfully scraped Instagram profile via local Instaloader'
          );
        }
      }
    }
  } catch (err: any) {
    if (!hasLoggedNotInstalledWarning) {
      logger.warn("Instaloader not available — install with 'pip install instaloader' or set INSTALOADER_ENABLED=false");
      hasLoggedNotInstalledWarning = true;
    }
  } finally {
    // Fixed delay of 3-5 seconds after each call completes (before returning) to space out
    // consecutive requests within a batch and reduce rate-limit / account-risk exposure.
    // NOTE: This delay is intentional and should NOT be removed to "speed things up."
    if (attempted) await sleep(Number(process.env.INSTALOADER_MIN_DELAY_MS || 3500));
  }

  profileCache.set(cacheKey, { expiresAt: Date.now() + cacheTtlMs(Boolean(profileData)), value: profileData });

  return profileData;
}
