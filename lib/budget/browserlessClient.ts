import { logger } from '../core/logger';
import { tryReserve, settleReservation } from './providerBudgetTracker';

export interface BrowserlessScreenshotOptions {
  viewport?: { width: number; height: number };
  fullPage?: boolean;
  timeoutMs?: number;
  waitForTimeoutMs?: number;
  userAgent?: string;
  isMobile?: boolean;
}

export interface BrowserlessScreenshotResult {
  buffer: Buffer;
  tokenUsed: string;
  accountName: string;
  durationMs: number;
}

const BROWSERLESS_ACCOUNT_NAMES = Array.from({ length: 20 }, (_, index) => `name${index + 1}`);

function isUsableToken(value: string | undefined): value is string {
  return Boolean(value && value.trim() && !/^YOUR_|^MY_|^your_|^my_/i.test(value.trim()));
}

export interface BrowserlessAccount {
  accountName: string;
  token: string;
}

/**
 * Discovers and returns all configured Browserless tokens in failover order (1 to 20).
 */
export function getBrowserlessAccounts(): BrowserlessAccount[] {
  const accounts: BrowserlessAccount[] = [];

  for (const name of BROWSERLESS_ACCOUNT_NAMES) {
    const num = name.replace('name', '');
    const token =
      process.env[`BROWSERLESS_${name.toUpperCase()}_API_TOKEN`] ||
      process.env[`BROWSERLESS_NAME${num}_API_TOKEN`] ||
      process.env[`BROWSERLESS_API_KEY_${num}`] ||
      process.env[`BROWSERLESS_API_TOKEN_${num}`] ||
      (num === '1' ? process.env.BROWSERLESS_API_KEY || process.env.BROWSERLESS_API_TOKEN : undefined);

    if (isUsableToken(token)) {
      accounts.push({ accountName: name, token: token.trim() });
    }
  }

  return accounts;
}

/**
 * Captures a screenshot of a webpage using Browserless's cloud REST API with automatic 20-key failover.
 */
export async function captureBrowserlessScreenshot(
  url: string,
  options: BrowserlessScreenshotOptions = {}
): Promise<BrowserlessScreenshotResult> {
  const accounts = getBrowserlessAccounts();
  if (accounts.length === 0) {
    throw new Error('No valid Browserless API token configured in environment (checked BROWSERLESS_NAME1_API_TOKEN..20)');
  }

  const reservationId = tryReserve('browserless', 1);
  if (!reservationId) {
    throw new Error('[Browserless] Monthly credit budget cap reached; cannot capture cloud screenshot');
  }

  let captured = false;
  try {
    const perAccount = Math.max(1, Number(process.env.BROWSERLESS_CONCURRENCY) || 2);
    const res = await withCaptureSlot(perAccount * accounts.length, () => executeBrowserlessScreenshot(url, accounts, options));
    captured = true;
    settleReservation(reservationId, 1);
    return res;
  } finally {
    if (!captured) {
      settleReservation(reservationId, 0);
    }
  }
}

let accountRotationCounter = 0;

// The old chrome.browserless.io address now serves private fleets only and
// answers 401 to normal keys. London and Amsterdam: production-lon, production-ams.
function browserlessBaseUrl(): string {
  return (process.env.BROWSERLESS_URL?.trim() || 'https://production-sfo.browserless.io').replace(/\/+$/, '');
}

// The free plan runs two browsers at once; a third request is refused.
let activeCaptures = 0;
const waitingCaptures: Array<() => void> = [];
async function withCaptureSlot<T>(slots: number, run: () => Promise<T>): Promise<T> {
  while (activeCaptures >= slots) await new Promise<void>((resolve) => waitingCaptures.push(resolve));
  activeCaptures += 1;
  try {
    return await run();
  } finally {
    activeCaptures -= 1;
    waitingCaptures.shift()?.();
  }
}

async function executeBrowserlessScreenshot(
  url: string,
  accounts: BrowserlessAccount[],
  options: BrowserlessScreenshotOptions = {}
): Promise<BrowserlessScreenshotResult> {
  const startIndex = Math.abs(accountRotationCounter++) % accounts.length;

  const {
    viewport = { width: 1280, height: 800 },
    fullPage = false,
    timeoutMs = 25000,
    waitForTimeoutMs = 1500,
    userAgent,
    isMobile = false,
  } = options;

  let lastError: Error | null = null;

  for (let i = 0; i < accounts.length; i++) {
    const accountIndex = (startIndex + i) % accounts.length;
    const { accountName, token } = accounts[accountIndex];
    const startedAt = Date.now();
    const endpoint = `${browserlessBaseUrl()}/screenshot?token=${encodeURIComponent(token)}`;

    try {
      const controller = new AbortController();
      const timeoutTimer = setTimeout(() => controller.abort(), timeoutMs);

      const requestBody = {
        url,
        // Unknown top-level fields are refused with 400, so the mobile switch
        // belongs inside viewport.
        viewport: isMobile ? { ...viewport, isMobile: true, hasTouch: true } : viewport,
        options: {
          fullPage,
          type: 'png',
        },
        gotoOptions: {
          waitUntil: 'domcontentloaded',
          timeout: timeoutMs - 5000 > 5000 ? timeoutMs - 5000 : timeoutMs,
        },
        waitForTimeout: waitForTimeoutMs,
        ...(userAgent ? { setExtraHTTPHeaders: { 'User-Agent': userAgent } } : {}),
      };

      const response = await fetch(endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Cache-Control': 'no-cache',
        },
        body: JSON.stringify(requestBody),
        signal: controller.signal,
      }).finally(() => clearTimeout(timeoutTimer));

      if (response.ok) {
        const arrayBuffer = await response.arrayBuffer();
        const buffer = Buffer.from(arrayBuffer);
        const durationMs = Date.now() - startedAt;

        logger.debug(
          { accountName, url, durationMs, bytes: buffer.byteLength },
          '[Browserless] Cloud screenshot captured successfully'
        );

        return {
          buffer,
          tokenUsed: token,
          accountName,
          durationMs,
        };
      }

      const errorText = await response.text().catch(() => '');
      const statusCode = response.status;
      logger.warn(
        { accountName, statusCode, errorText: errorText.slice(0, 300), url },
        `[Browserless] Request failed on ${accountName} (status ${statusCode}).`
      );

      lastError = new Error(`Browserless API error on ${accountName} (${statusCode}): ${errorText.slice(0, 200)}`);
      // Another account only helps when this one is refused or used up. A bad
      // request or an unreachable website fails the same way everywhere.
      if (![401, 402, 403, 429].includes(statusCode)) break;
    } catch (err: any) {
      logger.warn(
        { accountName, error: err.message, url },
        '[Browserless] Request did not complete.'
      );
      lastError = err;
      break;
    }
  }

  throw new Error(`Browserless could not capture "${url}": ${lastError?.message}`);
}
